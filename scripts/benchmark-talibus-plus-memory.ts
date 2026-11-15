import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createTalibusServerRuntime } from '../server/talibusRuntime';
import {
  AIDecisionService,
  type AIAction
} from '../src/app/ai/engine/AIDecisionService';
import {
  OpponentMemory,
  opponentMemoryPhase,
  type OpponentMemoryPhase,
  type OpponentMemorySnapshot
} from '../src/app/ai/learning/opponentMemory';
import type { TalibusInference } from '../src/app/ai/talibus/policy';
import { compareDecisionSamples } from '../src/app/ai/talibus/memoryPairReview';
import {
  DEFAULT_OPPONENT_MEMORY_TUNING,
  describeOpponentEvidence,
  type MemoryEstimate
} from '../src/app/ai/talibus/memoryAdjustment';
import {
  DEFAULT_TALIBUS_PLUS_CONFIG,
  searchTalibusAction,
  type TalibusDecisionSample,
  type TalibusSearchConfig,
  type TalibusSearchStatus,
  type TalibusWorld
} from '../src/app/ai/talibus/search';
import { GameStateManager } from '../src/app/services/GameStateManager';
import { settleShowdownHand } from '../src/app/services/showdownSettlement';
import type { Card, GameStateSnapshot, PlayerState } from '../src/app/types/gameTypes';

/**
 * #34：单机 Talibus+ 对手记忆的完整对局校准。
 *
 * 两份对照：
 * 1. 全模型镜像牌桌：六座位都是同一版 Talibus+，A 桌 0-2 开记忆、B 桌 3-5 开记忆，
 *    两桌共用同一副固定牌序，抵消座位与庄位差异。
 * 2. 已知风格牌桌：0-2 为 Talibus+（A 桌开记忆、B 桌关记忆），3-5 为脚本化
 *    nit / sticky / aggressive，中局轮换风格，观察记忆的适应方向与速度。
 *
 * 默认不设墙钟上限，搜索只按固定轮数与固定随机流推进；所有公开行动按适配器口径
 * 写入同一份牌桌记忆。配对复选用同一快照、原动作、模拟发牌与搜索随机流，分别带
 * 记忆和不带记忆重算，只有最终动作不同才计「配对确认改选」。
 */

const seed = 'texas-poker-34-talibus-plus-memory-v1';
const blinds = { small: 5, big: 10 };
let startingChips = 1000;
const actionLimit = 512;
const dealerSeat = 5;
const seatCount = 6;
const maxCaptures = 240;

type Move = { action: AIAction; amount: number };
type Street = 'preflop' | 'flop' | 'turn' | 'river';
type Role = 'talibus-plus' | 'style';
type StyleName = 'nit' | 'sticky' | 'aggressive';
type SessionKind = 'models' | 'style';
type TableLabel = 'A' | 'B';
type Variant = 'memory' | 'baseline';

const streets: Street[] = ['preflop', 'flop', 'turn', 'river'];

const styleProfiles: Record<StyleName, { foldRate: number; raiseRate: number; betRate: number }> = {
  nit: { foldRate: 0.9, raiseRate: 0.05, betRate: 0.1 },
  sticky: { foldRate: 0.1, raiseRate: 0.1, betRate: 0.2 },
  aggressive: { foldRate: 0.2, raiseRate: 0.6, betRate: 0.7 }
};
const styleStart: Record<number, StyleName> = { 3: 'nit', 4: 'sticky', 5: 'aggressive' };
const styleFlipped: Record<number, StyleName> = { 3: 'sticky', 4: 'aggressive', 5: 'nit' };

function seededRandom(scope: string): () => number {
  let value = createHash('sha256').update(scope).digest().readUInt32LE();
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(value ^ (value >>> 15), value | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** 由作用域名派生的 32 位种子：假想发牌与动作抽样都用它复现。 */
function seedNumber(scope: string): number {
  return createHash('sha256').update(scope).digest().readUInt32LE();
}

interface DecisionSeeds {
  action: () => number;
  search: () => number;
  /** 假想发牌种子基数：与搜索动作流分离，配对回放才能逐轮对上。 */
  world: number;
  /** 第一次调用取原模型动作随机数，其后一律取搜索随机流。 */
  combined: () => number;
}

function decisionSeeds(scope: string, street: Street, seat: number, occurrence: number): DecisionSeeds {
  const action = seededRandom(`${scope}/action/${street}/${seat}/${occurrence}`);
  const searchScope = `${scope}/search/${street}/${seat}/${occurrence}`;
  const search = seededRandom(searchScope);
  let drawn = false;
  return {
    action,
    search,
    world: seedNumber(searchScope),
    combined: () => {
      if (drawn) return search();
      drawn = true;
      return action();
    }
  };
}

function withRandom<T>(random: () => number, run: () => T): T {
  const original = Math.random;
  Math.random = random;
  try {
    return run();
  } finally {
    Math.random = original;
  }
}

async function withAsyncRandom<T>(random: () => number, run: () => Promise<T>): Promise<T> {
  const original = Math.random;
  Math.random = random;
  try {
    return await run();
  } finally {
    Math.random = original;
  }
}

function count(counts: Record<string, number>, reason: string): void {
  counts[reason] = (counts[reason] ?? 0) + 1;
}

function streetOf(state: string): Street {
  if (state === 'betting') return 'preflop';
  assert.ok(streets.includes(state as Street), `意外牌桌状态 ${state}`);
  return state as Street;
}

function cardLabels(cards: readonly Card[]): string[] {
  return cards.map(({ rank, suit }) => `${rank}${suit[0]}`);
}

function percentile(samples: number[], fraction: number): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
}

function standardDeviation(samples: number[]): number | null {
  if (samples.length < 2) return null;
  const mean = samples.reduce((total, sample) => total + sample, 0) / samples.length;
  return Math.sqrt(samples.reduce((total, sample) => total + (sample - mean) ** 2, 0) / (samples.length - 1));
}

interface Totals {
  seatHands: number;
  netChips: number;
}

const emptyTotals = (): Totals => ({ seatHands: 0, netChips: 0 });

function bb100(totals: Totals): number | null {
  return totals.seatHands ? 100 * totals.netChips / (blinds.big * totals.seatHands) : null;
}

interface StreetStats {
  decisions: number;
  searchAttempts: number;
  changed: number;
  kept: number;
  skipped: Record<string, number>;
  failed: Record<string, number>;
}

interface VariantStats {
  decisions: number;
  byStreet: Record<Street, StreetStats>;
  searchAttempts: number;
  durationsMs: number[];
  samples: number[];
  fallbacks: Record<string, number>;
  illegalProposals: number;
  engineRejected: number;
  safeActions: number;
  memoryDecisions: number;
  referencedDecisions: number;
  shiftedDecisions: number;
  adjustments: number;
  shiftedSimulations: number;
  referenceKeys: Record<string, number>;
  referenceStrengths: number[];
  referenceRates: number[];
  referenceSamples: number[];
}

function createVariantStats(): VariantStats {
  return {
    decisions: 0,
    byStreet: Object.fromEntries(streets.map(street => [street, {
      decisions: 0,
      searchAttempts: 0,
      changed: 0,
      kept: 0,
      skipped: {},
      failed: {}
    }])) as Record<Street, StreetStats>,
    searchAttempts: 0,
    durationsMs: [],
    samples: [],
    fallbacks: {},
    illegalProposals: 0,
    engineRejected: 0,
    safeActions: 0,
    memoryDecisions: 0,
    referencedDecisions: 0,
    shiftedDecisions: 0,
    adjustments: 0,
    shiftedSimulations: 0,
    referenceKeys: {},
    referenceStrengths: [],
    referenceRates: [],
    referenceSamples: []
  };
}

function mergeVariantStats(target: VariantStats, source: VariantStats): void {
  target.decisions += source.decisions;
  target.searchAttempts += source.searchAttempts;
  target.illegalProposals += source.illegalProposals;
  target.engineRejected += source.engineRejected;
  target.safeActions += source.safeActions;
  target.memoryDecisions += source.memoryDecisions;
  target.referencedDecisions += source.referencedDecisions;
  target.shiftedDecisions += source.shiftedDecisions;
  target.adjustments += source.adjustments;
  target.shiftedSimulations += source.shiftedSimulations;
  target.durationsMs.push(...source.durationsMs);
  target.samples.push(...source.samples);
  target.referenceStrengths.push(...source.referenceStrengths);
  target.referenceRates.push(...source.referenceRates);
  target.referenceSamples.push(...source.referenceSamples);
  for (const street of streets) {
    const destination = target.byStreet[street];
    const origin = source.byStreet[street];
    destination.decisions += origin.decisions;
    destination.searchAttempts += origin.searchAttempts;
    destination.changed += origin.changed;
    destination.kept += origin.kept;
    for (const [reason, amount] of Object.entries(origin.skipped)) {
      destination.skipped[reason] = (destination.skipped[reason] ?? 0) + amount;
    }
    for (const [reason, amount] of Object.entries(origin.failed)) {
      destination.failed[reason] = (destination.failed[reason] ?? 0) + amount;
    }
  }
  for (const [reason, amount] of Object.entries(source.fallbacks)) {
    target.fallbacks[reason] = (target.fallbacks[reason] ?? 0) + amount;
  }
  for (const [key, amount] of Object.entries(source.referenceKeys)) {
    target.referenceKeys[key] = (target.referenceKeys[key] ?? 0) + amount;
  }
}

interface PhaseOpportunities {
  pressure: number;
  folds: number;
  continues: number;
  calls: number;
  raises: number;
  limitedContinues: number;
  aggression: number;
  aggressionRaises: number;
}

const emptyPhaseOpportunities = (): PhaseOpportunities => ({
  pressure: 0,
  folds: 0,
  continues: 0,
  calls: 0,
  raises: 0,
  limitedContinues: 0,
  aggression: 0,
  aggressionRaises: 0
});

interface MemorySummary {
  lastRecordedHand: number;
  players: number;
  preflop: PhaseOpportunities;
  postflop: PhaseOpportunities;
  total: PhaseOpportunities;
}

function addOpportunities(target: PhaseOpportunities, source: PhaseOpportunities): void {
  target.pressure += source.pressure;
  target.folds += source.folds;
  target.continues += source.continues;
  target.calls += source.calls;
  target.raises += source.raises;
  target.limitedContinues += source.limitedContinues;
  target.aggression += source.aggression;
  target.aggressionRaises += source.aggressionRaises;
}

function phaseOpportunities(snapshot: OpponentMemorySnapshot, phase: OpponentMemoryPhase): PhaseOpportunities {
  const summary = emptyPhaseOpportunities();
  for (const player of snapshot.players) {
    const stats = player[phase];
    summary.pressure += stats.pressure.opportunities;
    summary.folds += stats.pressure.folds;
    summary.continues += stats.pressure.continues;
    summary.calls += stats.pressure.calls;
    summary.raises += stats.pressure.raises;
    summary.limitedContinues += stats.pressure.limitedContinues;
    summary.aggression += stats.aggression.opportunities;
    summary.aggressionRaises += stats.aggression.raises;
  }
  return summary;
}

function summarizeMemory(snapshot: OpponentMemorySnapshot): MemorySummary {
  const preflop = phaseOpportunities(snapshot, 'preflop');
  const postflop = phaseOpportunities(snapshot, 'postflop');
  const total = emptyPhaseOpportunities();
  addOpportunities(total, preflop);
  addOpportunities(total, postflop);
  return {
    lastRecordedHand: snapshot.lastRecordedHand,
    players: snapshot.players.length,
    preflop,
    postflop,
    total
  };
}

function sumMemorySummaries(summaries: readonly MemorySummary[]): MemorySummary {
  const preflop = emptyPhaseOpportunities();
  const postflop = emptyPhaseOpportunities();
  let lastRecordedHand = 0;
  let players = 0;
  for (const summary of summaries) {
    lastRecordedHand = Math.max(lastRecordedHand, summary.lastRecordedHand);
    players = Math.max(players, summary.players);
    addOpportunities(preflop, summary.preflop);
    addOpportunities(postflop, summary.postflop);
  }
  const total = emptyPhaseOpportunities();
  addOpportunities(total, preflop);
  addOpportunities(total, postflop);
  return { lastRecordedHand, players, preflop, postflop, total };
}

interface StyleBehavior {
  style: StyleName;
  phase: OpponentMemoryPhase;
  actions: number;
  pressureOpportunities: number;
  folds: number;
  continues: number;
  aggressionOpportunities: number;
  raises: number;
}

interface BehaviorCounters {
  pressureOpportunities: number;
  folds: number;
  continues: number;
  aggressionOpportunities: number;
  raises: number;
}

const emptyBehaviorCounters = (): BehaviorCounters => ({
  pressureOpportunities: 0,
  folds: 0,
  continues: 0,
  aggressionOpportunities: 0,
  raises: 0
});

interface PairCandidate {
  session: number;
  kind: SessionKind;
  table: TableLabel;
  hand: number;
  street: Street;
  playerId: number;
  searchSeed: string;
  /** 假想发牌种子基数；配对回放两侧必须一致，否则发牌会分叉。 */
  worldSeed: number;
  snapshot: GameStateSnapshot;
  validActions: string[];
  original: Move;
  final: Move;
  status: TalibusSearchStatus;
  memorySnapshot: OpponentMemorySnapshot;
  currentHand: number;
}

interface Table {
  session: number;
  kind: SessionKind;
  label: TableLabel;
  roles: Role[];
  memoryEnabled: boolean[];
  styleFlipHand: number | null;
  game: GameStateManager;
  service: AIDecisionService;
  memory: OpponentMemory;
  stats: Record<Variant, VariantStats>;
  styleBehavior: Record<string, StyleBehavior>;
  seatBehavior: Record<string, BehaviorCounters>;
  memoryRecordedActions: number;
  memorySkippedRecords: number;
}

interface HandRecord {
  session: number;
  kind: SessionKind;
  hand: number;
  dealer: number | undefined;
  dealt: string[];
  board: string[];
  actions: unknown[];
  totals: Record<Variant, Totals>;
}

interface EstimateSummary {
  rate: number;
  samples: number;
  weight: number;
  strength: number;
}

interface StyleEstimatePoint {
  session: number;
  hand: number;
  styles: Record<number, StyleName>;
  estimates: Record<string, { fold: EstimateSummary | null; aggression: EstimateSummary | null }>;
}

interface SessionResult {
  session: number;
  kind: SessionKind;
  handsRequested: number;
  handsPlayed: number;
  stoppedReason: string | null;
  styleFlipHand: number | null;
  variants: Record<Variant, Totals>;
  stats: Record<Variant, VariantStats>;
  memory: Record<TableLabel, MemorySummary>;
  memoryRecordedActions: number;
  memorySkippedRecords: number;
  styleTrajectory: StyleEstimatePoint[];
  styleBehavior: StyleBehavior[];
}

type ProposalOutcome = 'applied' | 'illegal' | 'engine-rejected';

function applyProposal(
  game: GameStateManager,
  playerId: number,
  snapshot: GameStateSnapshot,
  move: Move
): ProposalOutcome {
  const valid = game.getValidActions(playerId);
  const player = snapshot.players.find(seat => seat.id === playerId);
  assert.ok(player);
  const toCall = Math.max(0, snapshot.currentBet - player.chipsInPot);
  const maxRaise = player.chips - toCall;
  const legalSize = move.action === 'raise'
    ? Number.isSafeInteger(move.amount) && move.amount >= Math.min(snapshot.lastRaiseSize, maxRaise)
      && move.amount > 0 && move.amount <= maxRaise
    : move.amount === 0;
  if (!valid.includes(move.action) || !legalSize) return 'illegal';
  const result = move.action === 'raise'
    ? game.raise(playerId, move.amount)
    : game[move.action](playerId);
  return result.success ? 'applied' : 'engine-rejected';
}

/**
 * 每手新建牌桌：所有座位回到 `startingChips`，按钮按手数轮转。
 * 记忆挂在 `Table` 上跨手保留，筹码不跨手累积，避免某座位爆仓导致整局提前结束，
 * 同时让每个手牌成为独立样本、并覆盖不同座位位置。
 */
function freshTableGame(hand: number): GameStateManager {
  const game = new GameStateManager({ blinds, startingChips, minBet: blinds.big });
  for (let id = 0; id < seatCount; id++) {
    assert.ok(game.addPlayer({ id, chips: startingChips, name: `Seat ${id}`, isAI: true }));
  }
  // startGame 会从当前按钮再轮转一位，因此这里回退一手以让第 hand 手的按钮落在 dealerSeat + hand。
  game.setDealer((dealerSeat + hand - 1) % seatCount);
  return game;
}

function createTable(options: {
  session: number;
  kind: SessionKind;
  label: TableLabel;
  roles: Role[];
  memoryEnabled: boolean[];
  styleFlipHand: number | null;
}): Table {
  return {
    ...options,
    game: freshTableGame(1),
    service: AIDecisionService.fromProfile('jax', -1),
    memory: new OpponentMemory(),
    stats: { memory: createVariantStats(), baseline: createVariantStats() },
    styleBehavior: {},
    seatBehavior: {},
    memoryRecordedActions: 0,
    memorySkippedRecords: 0
  };
}

function activeStyle(table: Table, seat: number, hand: number): StyleName {
  const flipped = table.styleFlipHand !== null && hand > table.styleFlipHand;
  return (flipped ? styleFlipped : styleStart)[seat];
}

function raiseAmount(snapshot: GameStateSnapshot, player: PlayerState): number {
  const toCall = Math.max(0, snapshot.currentBet - player.chipsInPot);
  const maxRaise = player.chips - toCall;
  const minimum = Math.min(snapshot.lastRaiseSize, maxRaise);
  return Math.min(maxRaise, Math.max(minimum, Math.round(snapshot.pot * 0.5)));
}

function styleMove(
  snapshot: GameStateSnapshot,
  player: PlayerState,
  valid: readonly string[],
  style: StyleName,
  random: () => number
): Move {
  const profile = styleProfiles[style];
  const toCall = Math.max(0, snapshot.currentBet - player.chipsInPot);
  const canRaise = valid.includes('raise');
  const maxRaise = player.chips - toCall;
  if (toCall > 0 && valid.includes('call')) {
    if (valid.includes('fold') && random() < profile.foldRate) return { action: 'fold', amount: 0 };
    if (canRaise && maxRaise > 0 && random() < profile.raiseRate) {
      return { action: 'raise', amount: raiseAmount(snapshot, player) };
    }
    return { action: 'call', amount: 0 };
  }
  if (canRaise && maxRaise > 0 && random() < profile.betRate) {
    return { action: 'raise', amount: raiseAmount(snapshot, player) };
  }
  if (valid.includes('check')) return { action: 'check', amount: 0 };
  if (valid.includes('call')) return { action: 'call', amount: 0 };
  return { action: 'fold', amount: 0 };
}

function recordStyleBehavior(
  table: Table,
  seat: number,
  hand: number,
  snapshot: GameStateSnapshot,
  valid: readonly string[],
  applied: Move
): void {
  const street = streetOf(snapshot.state);
  const phase = opponentMemoryPhase(street);
  const style = activeStyle(table, seat, hand);
  const key = `${style}/${phase}`;
  const behavior = table.styleBehavior[key] ?? {
    style,
    phase,
    actions: 0,
    pressureOpportunities: 0,
    folds: 0,
    continues: 0,
    aggressionOpportunities: 0,
    raises: 0
  };
  behavior.actions++;
  const toCall = Math.max(0, snapshot.currentBet
    - (snapshot.players.find(player => player.id === seat)?.chipsInPot ?? 0));
  const facingPressure = toCall > 0 && valid.includes('call');
  if (facingPressure) {
    behavior.pressureOpportunities++;
    if (applied.action === 'fold') behavior.folds++;
    else behavior.continues++;
  }
  if (valid.includes('raise')) {
    behavior.aggressionOpportunities++;
    if (applied.action === 'raise') behavior.raises++;
  }
  table.styleBehavior[key] = behavior;

  const seatKey = `${seat}/${phase}`;
  const seatBehavior = table.seatBehavior[seatKey] ?? emptyBehaviorCounters();
  if (facingPressure) {
    seatBehavior.pressureOpportunities++;
    if (applied.action === 'fold') seatBehavior.folds++;
    else seatBehavior.continues++;
  }
  if (valid.includes('raise')) {
    seatBehavior.aggressionOpportunities++;
    if (applied.action === 'raise') seatBehavior.raises++;
  }
  table.seatBehavior[seatKey] = seatBehavior;
}

function summarizeEstimate(estimate: MemoryEstimate | null): EstimateSummary | null {
  return estimate
    ? { rate: estimate.rate, samples: estimate.samples, weight: estimate.weight, strength: estimate.strength }
    : null;
}

function styleEstimatePoint(table: Table, hand: number): StyleEstimatePoint {
  const snapshot = table.memory.getSnapshot();
  const styles: Record<number, StyleName> = {};
  const estimates: StyleEstimatePoint['estimates'] = {};
  for (const seat of [3, 4, 5]) {
    styles[seat] = activeStyle(table, seat, hand);
    for (const phase of ['preflop', 'postflop'] as const) {
      const description = describeOpponentEvidence(snapshot, {
        playerId: seat,
        phase,
        pressure: 0.5,
        canRaise: true,
        currentHand: hand
      }, DEFAULT_OPPONENT_MEMORY_TUNING);
      estimates[`${seat}/${phase}`] = {
        fold: summarizeEstimate(description?.fold ?? null),
        aggression: summarizeEstimate(description?.aggression ?? null)
      };
    }
  }
  return { session: table.session, hand, styles, estimates };
}

function verifyStyleRecording(table: Table): number {
  if (!table.roles.includes('style')) return 0;
  const snapshot = table.memory.getSnapshot();
  let mismatches = 0;
  for (const seat of [3, 4, 5]) {
    const player = snapshot.players.find(entry => entry.playerId === seat);
    for (const phase of ['preflop', 'postflop'] as const) {
      const behavior = table.seatBehavior[`${seat}/${phase}`] ?? emptyBehaviorCounters();
      const stats = player?.[phase];
      if ((stats?.pressure.opportunities ?? 0) !== behavior.pressureOpportunities) mismatches++;
      if ((stats?.aggression.opportunities ?? 0) !== behavior.aggressionOpportunities) mismatches++;
    }
  }
  return mismatches;
}

async function playHand(
  table: Table,
  scope: string,
  hand: number,
  infer: TalibusInference,
  searchConfig: TalibusSearchConfig,
  captures: PairCandidate[]
): Promise<HandRecord> {
  const { roles, memoryEnabled, service, memory, stats } = table;
  // 每手重置筹码与按钮，记忆对象跨手保留（同一牌桌连续对局）。
  const game = freshTableGame(hand);
  table.game = game;
  const initial = game.getPlayers().map(player => player.chips);
  assert.ok(withRandom(seededRandom(`${scope}/deck`), () => game.startGame()), `${scope} 无法开始手牌`);
  const opened = game.getSnapshot();
  const dealt = opened.players.map(player => cardLabels(player.cards));
  assert.equal(dealt.flat().length, seatCount * 2, `${scope} 发牌数异常`);
  service.beginHand(opened);
  const actions: unknown[] = [];
  const turns = new Map<string, number>();
  const styleRandom = new Map<number, () => number>();
  const randomForStyle = (seat: number): (() => number) => {
    const existing = styleRandom.get(seat);
    if (existing) return existing;
    const created = seededRandom(`${scope}/style/${seat}`);
    styleRandom.set(seat, created);
    return created;
  };

  while (game.getState() !== 'showdown') {
    if (game.isBettingRoundComplete()) {
      game.nextState();
      continue;
    }
    assert.ok(actions.length < actionLimit, `${scope} 超过 ${actionLimit} 个动作`);
    const full = game.getSnapshot();
    const player = full.players[full.currentPlayerIndex];
    assert.ok(player, `${scope} 没有当前行动者`);
    const valid = game.getValidActions(player.id);
    assert.ok(valid.length, `${scope} 座位 ${player.id} 没有合法动作`);
    const street = streetOf(full.state);
    const turnKey = `${street}/${player.id}`;
    const occurrence = (turns.get(turnKey) ?? 0) + 1;
    turns.set(turnKey, occurrence);
    const visible: GameStateSnapshot = {
      ...full,
      players: full.players.map(seat => seat.id === player.id ? seat : { ...seat, cards: [] })
    };
    const role = roles[player.id];
    const memoryOn = memoryEnabled[player.id];
    const variant: Variant | null = role === 'talibus-plus' ? (memoryOn ? 'memory' : 'baseline') : null;

    let proposed: Move;
    let decisionSource: string;
    let searchStatus: TalibusSearchStatus | null = null;
    let searchReason: string | null = null;
    let referenceKeys: string[] = [];
    let illegal = false;

    if (role === 'style') {
      const style = activeStyle(table, player.id, hand);
      proposed = styleMove(full, player, valid, style, randomForStyle(player.id));
      decisionSource = `style/${style}`;
    } else {
      assert.ok(variant);
      const summary = stats[variant];
      const seeds = decisionSeeds(scope, street, player.id, occurrence);
      const memorySnapshot = memoryOn ? memory.getSnapshot() : undefined;
      const decision = await withAsyncRandom(seeds.action, () =>
        service.decideTalibusPlusAction(visible, player.id, valid, {
          timeoutMs: Number.POSITIVE_INFINITY,
          infer,
          random: seeds.combined,
          searchRandom: seeds.search,
          worldSeed: seeds.world,
          search: searchConfig,
          opponentMemory: memorySnapshot,
          currentHand: hand
        }));
      proposed = { action: decision.action, amount: decision.amount };
      decisionSource = decision.source;
      summary.decisions++;
      summary.byStreet[street].decisions++;
      const search = decision.search;
      if (search) {
        summary.searchAttempts++;
        summary.byStreet[street].searchAttempts++;
        summary.durationsMs.push(search.durationMs);
        summary.samples.push(search.samples);
        searchStatus = search.status;
        searchReason = search.reason ?? null;
        if (search.status === 'changed') summary.byStreet[street].changed++;
        else if (search.status === 'kept') summary.byStreet[street].kept++;
        else if (search.status === 'skipped') count(summary.byStreet[street].skipped, search.reason ?? 'unknown');
        else count(summary.byStreet[street].failed, search.reason ?? 'unknown');

        const usage = search.memory;
        if (usage) {
          summary.memoryDecisions++;
          summary.adjustments += usage.adjustments;
          summary.shiftedSimulations += usage.shifted;
          if (usage.references.length > 0) summary.referencedDecisions++;
          if (usage.shifted > 0) summary.shiftedDecisions++;
          referenceKeys = usage.references.map(reference =>
            `${reference.playerId}/${reference.phase}/${reference.stat}`);
          for (const reference of usage.references) {
            const key = `${reference.phase}/${reference.stat}`;
            summary.referenceKeys[key] = (summary.referenceKeys[key] ?? 0) + 1;
            summary.referenceRates.push(reference.rate);
            summary.referenceSamples.push(reference.samples);
            summary.referenceStrengths.push(reference.strength);
          }
          if (memorySnapshot && usage.adjustments > 0
            && (search.status === 'changed' || search.status === 'kept')
            && captures.length < maxCaptures) {
            captures.push({
              session: table.session,
              kind: table.kind,
              table: table.label,
              hand,
              street,
              playerId: player.id,
              searchSeed: `${scope}/search/${street}/${player.id}/${occurrence}`,
              worldSeed: seeds.world,
              snapshot: structuredClone(visible),
              validActions: [...valid],
              original: { ...search.original },
              final: { action: decision.action, amount: decision.amount },
              status: search.status,
              memorySnapshot: structuredClone(memorySnapshot),
              currentHand: hand
            });
          }
        }
      }
      if (decision.source !== 'talibus') {
        const key = `${decision.source}/${decision.reason}`;
        summary.fallbacks[key] = (summary.fallbacks[key] ?? 0) + 1;
      }
    }

    let applied = proposed;
    let outcome: ProposalOutcome;
    try {
      outcome = applyProposal(game, player.id, full, proposed);
    } catch (error) {
      if (variant) stats[variant].engineRejected++;
      throw error;
    }
    if (outcome !== 'applied') {
      if (outcome === 'engine-rejected') {
        if (variant) stats[variant].engineRejected++;
      } else {
        if (variant) stats[variant].illegalProposals++;
        illegal = true;
      }
      const safe: Move = {
        action: valid.includes('check') ? 'check' : valid.includes('call') ? 'call' : 'fold',
        amount: 0
      };
      let safeOutcome: ProposalOutcome;
      try {
        safeOutcome = applyProposal(game, player.id, full, safe);
      } catch (error) {
        if (variant) stats[variant].engineRejected++;
        throw error;
      }
      if (safeOutcome === 'engine-rejected') {
        if (variant) stats[variant].engineRejected++;
      }
      assert.equal(safeOutcome, 'applied', `${scope} 座位 ${player.id} 安全动作被拒绝`);
      if (variant) stats[variant].safeActions++;
      applied = safe;
    }

    const actionsBefore = full.publicHand?.actions.length ?? 0;
    const publicActions = game.getSnapshot().publicHand?.actions ?? [];
    if (publicActions.length === actionsBefore + 1) {
      const executed = publicActions[publicActions.length - 1];
      const recorded = memory.record({
        playerId: player.id,
        hand,
        street: full.state,
        action: executed.action,
        amountToCall: Math.max(0, full.currentBet - player.chipsInPot),
        potBeforeAction: full.pot,
        amount: executed.amount,
        validActions: valid
      });
      if (recorded) table.memoryRecordedActions++;
    } else {
      table.memorySkippedRecords++;
    }

    if (role === 'style') recordStyleBehavior(table, player.id, hand, full, valid, applied);
    service.recordAction(full, player.id, applied.action);
    actions.push([
      player.id,
      role,
      memoryOn ? 1 : 0,
      street,
      proposed.action,
      proposed.amount,
      applied.action,
      applied.amount,
      decisionSource,
      searchStatus,
      searchReason,
      illegal,
      referenceKeys
    ]);
    if (!game.isBettingRoundComplete()) game.nextPlayer();
  }

  const board = cardLabels(game.getCommunityCards());
  settleShowdownHand(game);
  const final = game.getPlayers().map(player => player.chips);
  assert.equal(
    final.reduce((total, chips) => total + chips, 0),
    initial.reduce((total, chips) => total + chips, 0),
    `${scope} 筹码不守恒`
  );
  assert.equal(game.getPot(), 0, `${scope} 底池未清空`);
  const totals: Record<Variant, Totals> = { memory: emptyTotals(), baseline: emptyTotals() };
  for (const [seat, chips] of initial.entries()) {
    if (roles[seat] !== 'talibus-plus') continue;
    const key: Variant = memoryEnabled[seat] ? 'memory' : 'baseline';
    totals[key].seatHands += Number(chips > 0);
    totals[key].netChips += final[seat] - chips;
  }
  return {
    session: table.session,
    kind: table.kind,
    hand,
    dealer: opened.players.find(entry => entry.isDealer)?.id,
    dealt: dealt.flat(),
    board,
    actions,
    totals
  };
}

function rolesFor(kind: SessionKind): Role[] {
  return kind === 'models'
    ? ['talibus-plus', 'talibus-plus', 'talibus-plus', 'talibus-plus', 'talibus-plus', 'talibus-plus']
    : ['talibus-plus', 'talibus-plus', 'talibus-plus', 'style', 'style', 'style'];
}

function memorySeats(kind: SessionKind, table: TableLabel): boolean[] {
  if (kind === 'models') {
    return table === 'A'
      ? [true, true, true, false, false, false]
      : [false, false, false, true, true, true];
  }
  return table === 'A'
    ? [true, true, true, false, false, false]
    : [false, false, false, false, false, false];
}

async function runSession(options: {
  session: number;
  kind: SessionKind;
  hands: number;
  infer: TalibusInference;
  searchConfig: TalibusSearchConfig;
  captures: PairCandidate[];
  digest: ReturnType<typeof createHash>;
  deckDigest: ReturnType<typeof createHash>;
  dealsDetail: unknown[];
}): Promise<SessionResult> {
  const { session, kind, hands, infer, searchConfig, captures, digest, deckDigest, dealsDetail } = options;
  const styleFlipHand = kind === 'style' ? Math.ceil(hands / 2) : null;
  const roles = rolesFor(kind);
  const tableA = createTable({
    session, kind, label: 'A', roles, memoryEnabled: memorySeats(kind, 'A'), styleFlipHand
  });
  const tableB = createTable({
    session, kind, label: 'B', roles, memoryEnabled: memorySeats(kind, 'B'), styleFlipHand
  });
  const styleTrajectory: StyleEstimatePoint[] = [];
  const handsPlayed: HandRecord[] = [];
  let stoppedReason: string | null = null;

  for (let hand = 1; hand <= hands; hand++) {
    const scope = `${seed}/session/${kind}/${session}/hand/${hand}`;
    console.error(`[对局] ${kind} session ${session} hand ${hand}/${hands}`);
    const handA = await playHand(tableA, scope, hand, infer, searchConfig, captures);
    const handB = await playHand(tableB, scope, hand, infer, searchConfig, captures);
    assert.deepEqual(handA.dealt, handB.dealt, `${scope} 两桌牌序不一致`);
    assert.equal(handA.dealer, handB.dealer, `${scope} 两桌庄位不一致`);
    const common = Math.min(handA.board.length, handB.board.length);
    assert.deepEqual(handA.board.slice(0, common), handB.board.slice(0, common), `${scope} 公共牌前缀不一致`);
    handsPlayed.push(handA, handB);
    if (kind === 'style') styleTrajectory.push(styleEstimatePoint(tableA, hand));

    deckDigest.update(JSON.stringify({ session, kind, hand, dealt: handA.dealt }));
    digest.update(JSON.stringify({
      session,
      kind,
      hand,
      dealer: handA.dealer,
      dealt: handA.dealt,
      A: { board: handA.board, actions: handA.actions },
      B: { board: handB.board, actions: handB.actions }
    }));
    dealsDetail.push({
      session,
      kind,
      hand,
      dealer: handA.dealer,
      dealt: handA.dealt,
      board: handA.board.length >= handB.board.length ? handA.board : handB.board
    });
  }

  assert.equal(tableA.memorySkippedRecords, 0, `session ${session} A 桌存在未按 +1 记录的公开行动`);
  assert.equal(tableB.memorySkippedRecords, 0, `session ${session} B 桌存在未按 +1 记录的公开行动`);
  if (kind === 'style') {
    assert.equal(verifyStyleRecording(tableA), 0, `session ${session} A 桌风格行为与记忆计数不一致`);
    assert.equal(verifyStyleRecording(tableB), 0, `session ${session} B 桌风格行为与记忆计数不一致`);
  }

  const variants: Record<Variant, Totals> = { memory: emptyTotals(), baseline: emptyTotals() };
  for (const record of handsPlayed) {
    variants.memory.seatHands += record.totals.memory.seatHands;
    variants.memory.netChips += record.totals.memory.netChips;
    variants.baseline.seatHands += record.totals.baseline.seatHands;
    variants.baseline.netChips += record.totals.baseline.netChips;
  }
  assert.equal(
    variants.memory.seatHands,
    variants.baseline.seatHands,
    `session ${session} 两档座位手数不一致`
  );
  const stats: Record<Variant, VariantStats> = {
    memory: createVariantStats(),
    baseline: createVariantStats()
  };
  mergeVariantStats(stats.memory, tableA.stats.memory);
  mergeVariantStats(stats.memory, tableB.stats.memory);
  mergeVariantStats(stats.baseline, tableA.stats.baseline);
  mergeVariantStats(stats.baseline, tableB.stats.baseline);
  const styleBehavior = [...Object.values(tableA.styleBehavior), ...Object.values(tableB.styleBehavior)];
  return {
    session,
    kind,
    handsRequested: hands,
    handsPlayed: handsPlayed.length / 2,
    stoppedReason,
    styleFlipHand,
    variants,
    stats,
    memory: {
      A: summarizeMemory(tableA.memory.getSnapshot()),
      B: summarizeMemory(tableB.memory.getSnapshot())
    },
    memoryRecordedActions: tableA.memoryRecordedActions + tableB.memoryRecordedActions,
    memorySkippedRecords: tableA.memorySkippedRecords + tableB.memorySkippedRecords,
    styleTrajectory,
    styleBehavior
  };
}

function sameMove(left: Move, right: Move): boolean {
  return left.action === right.action && left.amount === right.amount;
}

/** 逐轮假想世界指纹：对手底牌与后续发牌顺序，用于验证两侧抽样输入一致。 */
function worldSignature(world: TalibusWorld): string {
  const hole = [...world.holeCards.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([playerId, cards]) => `${playerId}:${cards.map(card => `${card.rank}${card.suit}`).join(',')}`)
    .join('|');
  return `${hole}#${world.deck.map(card => `${card.rank}${card.suit}`).join(',')}`;
}

/**
 * 按索引均匀跳取。注意：候选本身是「按运行顺序先收满 240 个」的，不是分层抽样，
 * 所以跳取只是在运行顺序上铺开，并不代表各组等比例；报告必须按实测的组别构成描述。
 */
function sampleEvenly<T>(items: readonly T[], limit: number): T[] {
  if (limit <= 0) return [];
  if (items.length <= limit) return [...items];
  const sampled: T[] = [];
  for (let index = 0; index < limit; index++) {
    sampled.push(items[Math.floor(index * items.length / limit)]);
  }
  return sampled;
}

function countKinds(items: readonly PairCandidate[]): Record<SessionKind, number> {
  const counts: Record<SessionKind, number> = { models: 0, style: 0 };
  for (const item of items) counts[item.kind] += 1;
  return counts;
}

interface PairResult {
  session: number;
  kind: SessionKind;
  table: TableLabel;
  hand: number;
  street: Street;
  playerId: number;
  original: Move;
  final: Move;
  status: TalibusSearchStatus;
  memoryAction: Move;
  baselineAction: Move;
  memoryStatus: TalibusSearchStatus;
  baselineStatus: TalibusSearchStatus;
  memoryReplayMatches: boolean;
  /** 两侧逐轮模拟发牌是否完全一致：不一致说明对照条件不成立。 */
  worldsMatch: boolean;
  /** 两侧都出现、且抽样输入相同的模拟决策个数（审查意见 P1 的实测覆盖）。 */
  sharedSamples: number;
  /** 两侧对应模拟决策是否拿到同一 roll：不一致说明抽样仍受分支长度影响。 */
  samplesMatch: boolean;
  confirmedChange: boolean;
}

async function replayPairs(
  candidates: readonly PairCandidate[],
  limit: number,
  infer: TalibusInference,
  searchConfig: TalibusSearchConfig
): Promise<{
  candidates: number;
  candidateKinds: Record<SessionKind, number>;
  selected: number;
  selectedKinds: Record<SessionKind, number>;
  completed: number;
  memoryReplayMatches: number;
  worldsMatch: number;
  samplesMatch: number;
  sharedSamples: number;
  confirmedChanges: number;
  results: PairResult[];
}> {
  const selected = sampleEvenly(candidates, limit);
  const results: PairResult[] = [];
  for (const candidate of selected) {
    console.error(`[配对] ${candidate.kind} session ${candidate.session} hand ${candidate.hand} seat ${candidate.playerId}`);
    // 逐轮收集两侧假想世界指纹：审查要求验证「对应行动使用一致的抽样输入」。
    const memoryWorlds: string[] = [];
    const baselineWorlds: string[] = [];
    const memorySamples: TalibusDecisionSample[] = [];
    const baselineSamples: TalibusDecisionSample[] = [];
    const memoryResult = await searchTalibusAction({
      snapshot: candidate.snapshot,
      playerId: candidate.playerId,
      validActions: candidate.validActions,
      original: candidate.original,
      infer,
      random: seededRandom(candidate.searchSeed),
      worldSeed: candidate.worldSeed,
      config: searchConfig,
      opponentMemory: candidate.memorySnapshot,
      currentHand: candidate.currentHand,
      onWorld: (_round, world) => memoryWorlds.push(worldSignature(world)),
      onDecisionSample: sample => memorySamples.push(sample)
    });
    const baselineResult = await searchTalibusAction({
      snapshot: candidate.snapshot,
      playerId: candidate.playerId,
      validActions: candidate.validActions,
      original: candidate.original,
      infer,
      random: seededRandom(candidate.searchSeed),
      worldSeed: candidate.worldSeed,
      config: searchConfig,
      onWorld: (_round, world) => baselineWorlds.push(worldSignature(world)),
      onDecisionSample: sample => baselineSamples.push(sample)
    });
    const sampleComparison = compareDecisionSamples(memorySamples, baselineSamples);
    const memoryAction = { action: memoryResult.action.action, amount: memoryResult.action.amount };
    const baselineAction = { action: baselineResult.action.action, amount: baselineResult.action.amount };
    results.push({
      session: candidate.session,
      kind: candidate.kind,
      table: candidate.table,
      hand: candidate.hand,
      street: candidate.street,
      playerId: candidate.playerId,
      original: candidate.original,
      final: candidate.final,
      status: candidate.status,
      memoryAction,
      baselineAction,
      memoryStatus: memoryResult.status,
      baselineStatus: baselineResult.status,
      memoryReplayMatches: sameMove(memoryAction, candidate.final),
      worldsMatch: memoryWorlds.length === baselineWorlds.length
        && memoryWorlds.every((signature, index) => signature === baselineWorlds[index]),
      sharedSamples: sampleComparison.shared,
      // 空比较（两侧没有任何可对应的模拟决策）不算通过：抽样不变量必须被实际验证。
      samplesMatch: !sampleComparison.diverged && sampleComparison.shared > 0,
      confirmedChange: !sameMove(memoryAction, baselineAction)
    });
  }
  const completed = results.filter(result =>
    result.memoryStatus !== 'failed' && result.memoryStatus !== 'skipped'
    && result.baselineStatus !== 'failed' && result.baselineStatus !== 'skipped').length;
  const memoryReplayMatches = results.filter(result => result.memoryReplayMatches).length;
  const worldsMatch = results.filter(result => result.worldsMatch).length;
  const samplesMatch = results.filter(result => result.samplesMatch).length;
  const sharedSamples = results.reduce((sum, result) => sum + result.sharedSamples, 0);
  const confirmedChanges = results.filter(result => result.confirmedChange).length;
  assert.equal(completed, results.length, '配对回放存在失败或跳过的搜索');
  assert.equal(memoryReplayMatches, results.length, '配对回放的记忆侧与原始决策不一致');
  assert.equal(worldsMatch, results.length, '配对回放两侧的逐轮模拟发牌不一致');
  assert.equal(samplesMatch, results.length, '配对回放两侧对应模拟决策的抽样不一致或没有可对应的模拟决策');
  // 逐条校验：任何一条配对都必须真的比对到至少一个对应模拟决策，
  // 否则「抽样一致」只是空比较，不能用来支撑结论（复审问题 2）。
  for (const result of results) {
    assert.ok(
      result.sharedSamples > 0,
      `配对回放 ${result.session}/${result.table}/${result.hand}/${result.street}/${result.playerId} 没有可对应的模拟决策`
    );
  }
  assert.ok(sharedSamples > 0, '配对回放没有产生任何共享的模拟决策，抽样不变量未被实际验证');
  return {
    candidates: candidates.length,
    candidateKinds: countKinds(candidates),
    selected: selected.length,
    selectedKinds: countKinds(selected),
    completed,
    memoryReplayMatches,
    worldsMatch,
    samplesMatch,
    sharedSamples,
    confirmedChanges,
    results
  };
}

function summarizeVariant(stats: VariantStats) {
  const streetCounts = Object.values(stats.byStreet);
  const sumSkipped = (reason: string) =>
    streetCounts.reduce((sum, counts) => sum + (counts.skipped[reason] ?? 0), 0);
  const sumFailed = () =>
    streetCounts.reduce((sum, counts) =>
      sum + Object.values(counts.failed).reduce((inner, amount) => inner + amount, 0), 0);
  const changed = streetCounts.reduce((sum, counts) => sum + counts.changed, 0);
  const kept = streetCounts.reduce((sum, counts) => sum + counts.kept, 0);
  const numeric = (values: number[]) => ({
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: values.length ? Math.max(...values) : null
  });
  return {
    decisions: stats.decisions,
    byStreet: stats.byStreet,
    searchAttempts: stats.searchAttempts,
    changed,
    kept,
    skipped: {
      timeout: sumSkipped('timeout'),
      insufficientSamples: sumSkipped('insufficient-samples'),
      unsupportedState: sumSkipped('unsupported-state')
    },
    failed: sumFailed(),
    searchSamples: {
      min: stats.samples.length ? Math.min(...stats.samples) : null,
      p50: percentile(stats.samples, 0.5),
      max: stats.samples.length ? Math.max(...stats.samples) : null
    },
    durations: numeric(stats.durationsMs),
    fallbacks: stats.fallbacks,
    illegalProposals: stats.illegalProposals,
    engineRejected: stats.engineRejected,
    safeActions: stats.safeActions,
    memory: {
      decisionsWithMemory: stats.memoryDecisions,
      referencedDecisions: stats.referencedDecisions,
      shiftedDecisions: stats.shiftedDecisions,
      simulatedAdjustments: stats.adjustments,
      simulatedShifts: stats.shiftedSimulations,
      referencesByPhaseStat: stats.referenceKeys,
      referenceRates: numeric(stats.referenceRates),
      referenceSamples: numeric(stats.referenceSamples),
      referenceStrengths: numeric(stats.referenceStrengths)
    }
  };
}

function summarizeStyleBehavior(behaviors: readonly StyleBehavior[]) {
  const aggregate: Record<string, {
    style: StyleName;
    phase: OpponentMemoryPhase;
    actions: number;
    pressureOpportunities: number;
    folds: number;
    foldRate: number | null;
    continues: number;
    aggressionOpportunities: number;
    raises: number;
    raiseRate: number | null;
  }> = {};
  for (const behavior of behaviors) {
    const key = `${behavior.style}/${behavior.phase}`;
    const target = aggregate[key] ?? {
      style: behavior.style,
      phase: behavior.phase,
      actions: 0,
      pressureOpportunities: 0,
      folds: 0,
      foldRate: null,
      continues: 0,
      aggressionOpportunities: 0,
      raises: 0,
      raiseRate: null
    };
    target.actions += behavior.actions;
    target.pressureOpportunities += behavior.pressureOpportunities;
    target.folds += behavior.folds;
    target.continues += behavior.continues;
    target.aggressionOpportunities += behavior.aggressionOpportunities;
    target.raises += behavior.raises;
    aggregate[key] = target;
  }
  for (const target of Object.values(aggregate)) {
    target.foldRate = target.pressureOpportunities ? target.folds / target.pressureOpportunities : null;
    target.raiseRate = target.aggressionOpportunities ? target.raises / target.aggressionOpportunities : null;
  }
  return aggregate;
}

function numberOption(name: string, fallback: number): number {
  const argument = process.argv.slice(2).find(value => value.startsWith(`--${name}=`));
  const value = argument ? Number(argument.slice(name.length + 3)) : fallback;
  assert.ok(Number.isFinite(value) && value > 0, `--${name} 必须是正数`);
  return value;
}

function integerOption(name: string, fallback: number, minimum = 1): number {
  const argument = process.argv.slice(2).find(value => value.startsWith(`--${name}=`));
  const value = argument ? Number(argument.slice(name.length + 3)) : fallback;
  assert.ok(Number.isInteger(value) && value >= minimum, `--${name} 必须是 >= ${minimum} 的整数`);
  return value;
}

function optionalNumberOption(name: string): number | undefined {
  const argument = process.argv.slice(2).find(value => value.startsWith(`--${name}=`));
  if (!argument) return undefined;
  const value = Number(argument.slice(name.length + 3));
  assert.ok(Number.isFinite(value) && value > 0, `--${name} 必须是正数`);
  return value;
}

function stringOption(name: string): string | undefined {
  const argument = process.argv.slice(2).find(value => value.startsWith(`--${name}=`));
  return argument?.slice(name.length + 3);
}

function searchConfigFromArgs(): TalibusSearchConfig {
  const timeLimitMs = optionalNumberOption('time-limit');
  const inferenceTimeoutMs = optionalNumberOption('inference-timeout')
    ?? (timeLimitMs === undefined ? Number.POSITIVE_INFINITY : DEFAULT_TALIBUS_PLUS_CONFIG.inferenceTimeoutMs);
  return {
    rounds: Math.floor(numberOption('rounds', DEFAULT_TALIBUS_PLUS_CONFIG.rounds)),
    timeLimitMs,
    inferenceTimeoutMs,
    maxSimulationActions: Math.floor(numberOption('max-simulation-actions', DEFAULT_TALIBUS_PLUS_CONFIG.maxSimulationActions)),
    minSamples: Math.floor(numberOption('min-samples', DEFAULT_TALIBUS_PLUS_CONFIG.minSamples)),
    batchSize: Math.floor(numberOption('batch-size', DEFAULT_TALIBUS_PLUS_CONFIG.batchSize)),
    advantageThreshold: numberOption('advantage-threshold', DEFAULT_TALIBUS_PLUS_CONFIG.advantageThreshold),
    batchWinRatio: numberOption('batch-win-ratio', DEFAULT_TALIBUS_PLUS_CONFIG.batchWinRatio),
    rangeMode: 'jax'
  };
}

async function main() {
  const modelSessions = integerOption('sessions', 4);
  const modelHands = integerOption('hands', 18);
  const styleSessions = integerOption('style-sessions', 2, 0);
  const styleHands = integerOption('style-hands', 24);
  const pairLimit = integerOption('pair-limit', 16, 0);
  startingChips = Math.floor(numberOption('starting-chips', startingChips));
  const searchConfig = searchConfigFromArgs();
  const startedAt = performance.now();
  const captures: PairCandidate[] = [];
  const sessionResults: SessionResult[] = [];
  const dealsDetail: unknown[] = [];
  const digest = createHash('sha256');
  const deckDigest = createHash('sha256');
  const runtime = createTalibusServerRuntime();
  let firstInference: { ms: number; succeeded: boolean } | undefined;
  const infer: TalibusInference = async (input, signal) => {
    if (firstInference) return runtime.infer(input, signal);
    const started = performance.now();
    try {
      const output = await runtime.infer(input, signal);
      firstInference = { ms: performance.now() - started, succeeded: true };
      return output;
    } catch (error) {
      firstInference = { ms: performance.now() - started, succeeded: false };
      throw error;
    }
  };

  try {
    for (let session = 1; session <= modelSessions; session++) {
      sessionResults.push(await runSession({
        session, kind: 'models', hands: modelHands, infer, searchConfig,
        captures, digest, deckDigest, dealsDetail
      }));
    }
    for (let session = 1; session <= styleSessions; session++) {
      sessionResults.push(await runSession({
        session, kind: 'style', hands: styleHands, infer, searchConfig,
        captures, digest, deckDigest, dealsDetail
      }));
    }

    const paired = await replayPairs(captures, pairLimit, infer, searchConfig);
    const variantStats: Record<Variant, VariantStats> = {
      memory: createVariantStats(),
      baseline: createVariantStats()
    };
    for (const result of sessionResults) {
      mergeVariantStats(variantStats.memory, result.stats.memory);
      mergeVariantStats(variantStats.baseline, result.stats.baseline);
    }

    const aggregate = sessionResults.reduce((total, result) => {
      total.variants.memory.seatHands += result.variants.memory.seatHands;
      total.variants.memory.netChips += result.variants.memory.netChips;
      total.variants.baseline.seatHands += result.variants.baseline.seatHands;
      total.variants.baseline.netChips += result.variants.baseline.netChips;
      return total;
    }, { variants: { memory: emptyTotals(), baseline: emptyTotals() } });

    const sessionBb100 = sessionResults.map(result => {
      const seatHands = result.variants.memory.seatHands;
      return seatHands
        ? 100 * (result.variants.memory.netChips - result.variants.baseline.netChips) / (blinds.big * seatHands)
        : null;
    }).filter((value): value is number => value !== null);
    const sessionMean = sessionBb100.length
      ? sessionBb100.reduce((sum, value) => sum + value, 0) / sessionBb100.length
      : null;
    const sessionSd = standardDeviation(sessionBb100);
    const standardError = sessionSd !== null && sessionBb100.length
      ? sessionSd / Math.sqrt(sessionBb100.length)
      : null;
    const differenceBb100 = aggregate.variants.memory.seatHands
      ? 100 * (aggregate.variants.memory.netChips - aggregate.variants.baseline.netChips)
        / (blinds.big * aggregate.variants.memory.seatHands)
      : null;

    const report = {
      seed,
      environment: {
        platform: process.platform,
        release: release(),
        arch: process.arch,
        node: process.version,
        cpu: cpus()[0]?.model
      },
      config: {
        modelSessions,
        modelHands,
        styleSessions,
        styleHands,
        pairLimit,
        startingChips,
        blinds,
        dealerSeat,
        seatCount,
        searchConfig: {
          ...searchConfig,
          timeLimitMs: searchConfig.timeLimitMs ?? null,
          inferenceTimeoutMs: Number.isFinite(searchConfig.inferenceTimeoutMs ?? Number.POSITIVE_INFINITY)
            ? searchConfig.inferenceTimeoutMs
            : null
        },
        memoryTuning: DEFAULT_OPPONENT_MEMORY_TUNING,
        styles: styleProfiles,
        styleStart,
        styleFlipped
      },
      deterministic: searchConfig.timeLimitMs === undefined
        && !Number.isFinite(searchConfig.inferenceTimeoutMs ?? Number.POSITIVE_INFINITY),
      firstInference,
      replaySha256: digest.digest('hex'),
      dealtSha256: deckDigest.digest('hex'),
      completedSessions: sessionResults.length,
      completedHands: sessionResults.reduce((sum, result) => sum + result.handsPlayed, 0),
      tableHands: sessionResults.reduce((sum, result) => sum + result.handsPlayed * 2, 0),
      sessions: sessionResults.map(result => ({
        session: result.session,
        kind: result.kind,
        handsRequested: result.handsRequested,
        handsPlayed: result.handsPlayed,
        stoppedReason: result.stoppedReason,
        styleFlipHand: result.styleFlipHand,
        variants: result.variants,
        memory: result.memory,
        memoryRecordedActions: result.memoryRecordedActions
      })),
      variants: {
        memory: {
          stats: summarizeVariant(variantStats.memory),
          chips: { ...aggregate.variants.memory, bb100: bb100(aggregate.variants.memory) }
        },
        baseline: {
          stats: summarizeVariant(variantStats.baseline),
          chips: { ...aggregate.variants.baseline, bb100: bb100(aggregate.variants.baseline) }
        }
      },
      memoryObservations: {
        memoryTables: sumMemorySummaries(sessionResults.flatMap(result => result.kind === 'models'
          ? [result.memory.A, result.memory.B]
          : [result.memory.A])),
        allTables: sumMemorySummaries(sessionResults.flatMap(result => [result.memory.A, result.memory.B])),
        byKind: {
          models: sumMemorySummaries(sessionResults.filter(result => result.kind === 'models')
            .flatMap(result => [result.memory.A, result.memory.B])),
          style: sumMemorySummaries(sessionResults.filter(result => result.kind === 'style')
            .flatMap(result => [result.memory.A, result.memory.B]))
        }
      },
      paired,
      chips: {
        memory: {
          ...aggregate.variants.memory,
          bb100: bb100(aggregate.variants.memory)
        },
        baseline: {
          ...aggregate.variants.baseline,
          bb100: bb100(aggregate.variants.baseline)
        },
        difference: {
          netChips: aggregate.variants.memory.netChips - aggregate.variants.baseline.netChips,
          bb100: differenceBb100,
          sessionBb100,
          sessionMean,
          sessionSd,
          standardError,
          ci95Low: sessionMean !== null && standardError !== null ? sessionMean - 1.96 * standardError : null,
          ci95High: sessionMean !== null && standardError !== null ? sessionMean + 1.96 * standardError : null
        }
      },
      style: {
        realized: summarizeStyleBehavior(sessionResults.flatMap(result => result.styleBehavior)),
        trajectories: sessionResults.filter(result => result.kind === 'style').map(result => ({
          session: result.session,
          flipHand: result.styleFlipHand,
          points: result.styleTrajectory
        }))
      },
      captures: {
        count: captures.length,
        // 候选是「按运行顺序先收满 240 个」，不是分层抽样：报告必须用这里的实测构成，
        // 不能默认各组等比例。
        kinds: countKinds(captures)
      },
      dealsDetail,
      wallClockMs: performance.now() - startedAt
    };
    const output = JSON.stringify(report, null, 2);
    const out = stringOption('out');
    if (out) {
      await writeFile(new URL(`../${out}`, import.meta.url), `${output}\n`, 'utf8');
      console.log(JSON.stringify({
        out,
        replaySha256: report.replaySha256,
        dealtSha256: report.dealtSha256,
        completedHands: report.completedHands,
        paired: {
          candidates: paired.candidates,
          candidateKinds: paired.candidateKinds,
          selected: paired.selected,
          selectedKinds: paired.selectedKinds,
          memoryReplayMatches: paired.memoryReplayMatches,
          worldsMatch: paired.worldsMatch,
          samplesMatch: paired.samplesMatch,
          sharedSamples: paired.sharedSamples,
          confirmedChanges: paired.confirmedChanges
        },
        chips: report.chips.difference,
        wallClockMs: report.wallClockMs
      }, null, 2));
    } else {
      console.log(output);
    }
  } finally {
    await runtime.close();
  }
}

const isMain = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) await main();
