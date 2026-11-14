import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createTalibusServerRuntime } from '../server/talibusRuntime';
import {
  AIDecisionService,
  type AIAction,
  type TalibusDecision
} from '../src/app/ai/engine/AIDecisionService';
import type { TalibusInference } from '../src/app/ai/talibus/policy';
import {
  DEFAULT_TALIBUS_PLUS_CONFIG,
  searchTalibusAction,
  type TalibusSearchConfig
} from '../src/app/ai/talibus/search';
import { GameStateManager } from '../src/app/services/GameStateManager';
import { settleShowdownHand } from '../src/app/services/showdownSettlement';
import type { Card, GameStateSnapshot } from '../src/app/types/gameTypes';

const policies = ['talibus', 'talibus-plus'] as const;
const defaultSearchTimeLimitMs = DEFAULT_TALIBUS_PLUS_CONFIG.timeLimitMs;
assert.ok(defaultSearchTimeLimitMs !== undefined, 'DEFAULT_TALIBUS_PLUS_CONFIG.timeLimitMs 必须设置');
type Policy = typeof policies[number];
type Move = { action: AIAction; amount: number };
type Street = 'preflop' | 'flop' | 'turn' | 'river';
const streets: Street[] = ['preflop', 'flop', 'turn', 'river'];

const seed = 'texas-poker-29-talibus-plus-v1';
const blinds = { small: 5, big: 10 };
const startingChips = 1000;
const actionLimit = 512;
const dealerSeat = 5;
const maxSensitivityCases = 5;

export const lineupA: Policy[] = ['talibus', 'talibus', 'talibus', 'talibus-plus', 'talibus-plus', 'talibus-plus'];
export const lineupB: Policy[] = [...lineupA].reverse();
const lineups = [lineupA, lineupB];

export function seededRandom(scope: string): () => number {
  let value = createHash('sha256').update(scope).digest().readUInt32LE();
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(value ^ (value >>> 15), value | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function dealScope(deal: number): string {
  return `${seed}/fixed/${deal}`;
}

export interface DecisionSeeds {
  action: () => number;
  search: () => number;
  /** 第一次调用取原模型动作随机数，其后一律取搜索随机流。 */
  combined: () => number;
}

/**
 * 原模型动作与搜索使用互不相同的随机流：搜索无论消耗多少随机数，
 * 都不会改变原模型动作的抽样结果，且同一局面 + 同一 scope 完全可复现。
 */
export function decisionSeeds(scope: string, street: Street, seat: number, occurrence: number): DecisionSeeds {
  const action = seededRandom(`${scope}/action/${street}/${seat}/${occurrence}`);
  const search = seededRandom(`${scope}/search/${street}/${seat}/${occurrence}`);
  let drawn = false;
  return {
    action,
    search,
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

/** 异步决策期间保持受控随机流，覆盖原模型、搜索和异步 Jax 回退。 */
async function withAsyncRandom<T>(random: () => number, run: () => Promise<T>): Promise<T> {
  const original = Math.random;
  Math.random = random;
  try {
    return await run();
  } finally {
    Math.random = original;
  }
}

function count(counts: Record<string, number>, reason: string) {
  counts[reason] = (counts[reason] ?? 0) + 1;
}

function streetOf(state: string): Street {
  if (state === 'betting') return 'preflop';
  assert.ok(streets.includes(state as Street), `意外牌桌状态 ${state}`);
  return state as Street;
}

interface StreetCounts {
  decisions: number;
  searchAttempts: number;
  changed: number;
  kept: number;
  skipped: Record<string, number>;
  failed: Record<string, number>;
  fallbacks: number;
}

interface PolicyStats {
  decisions: number;
  byStreet: Record<Street, StreetCounts>;
  searchDurationsMs: number[];
  searchSamples: number[];
  fallbacks: Record<string, number>;
  illegalProposals: number;
  engineRejected: number;
  safeActions: number;
}

function createPolicyStats(): PolicyStats {
  return {
    decisions: 0,
    byStreet: Object.fromEntries(streets.map(street => [street, {
      decisions: 0,
      searchAttempts: 0,
      changed: 0,
      kept: 0,
      skipped: {},
      failed: {},
      fallbacks: 0
    }])) as Record<Street, StreetCounts>,
    searchDurationsMs: [],
    searchSamples: [],
    fallbacks: {},
    illegalProposals: 0,
    engineRejected: 0,
    safeActions: 0
  };
}

type Totals = { seatHands: number; netChips: number };
const emptyTotals = (): Totals => ({ seatHands: 0, netChips: 0 });

interface SensitivityCapture {
  deal: number;
  lineup: number;
  street: Street;
  seat: number;
  searchSeed: string;
  snapshot: GameStateSnapshot;
  validActions: string[];
  original: Move;
  jaxAction: Move;
}

interface Table {
  game: GameStateManager;
  lineup: Policy[];
  services: Record<Policy, AIDecisionService>;
  stats: Record<Policy, PolicyStats>;
}

function createTable(lineup: Policy[], stats: Record<Policy, PolicyStats>): Table {
  const game = new GameStateManager({ blinds, startingChips, minBet: blinds.big });
  for (let id = 0; id < lineup.length; id++) {
    assert.ok(game.addPlayer({ id, chips: startingChips, name: `Seat ${id}`, isAI: true }));
  }
  game.setDealer(dealerSeat);
  const services = {
    talibus: AIDecisionService.fromProfile('jax', -1),
    'talibus-plus': AIDecisionService.fromProfile('jax', -1)
  };
  return { game, lineup, services, stats };
}

function cardLabels(cards: readonly Card[]): string[] {
  return cards.map(({ rank, suit }) => `${rank}${suit[0]}`);
}

type ProposalOutcome = 'applied' | 'illegal' | 'engine-rejected';

function applyProposal(game: GameStateManager, playerId: number, snapshot: GameStateSnapshot, move: Move): ProposalOutcome {
  const valid = game.getValidActions(playerId);
  const player = snapshot.players.find(player => player.id === playerId);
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

interface HandResult {
  lineup: Policy[];
  initial: number[];
  final: number[];
  dealer: number | undefined;
  dealt: string[];
  board: string[];
  actions: unknown[];
  totals: Record<Policy, Totals>;
}

async function playHand(
  table: Table,
  scope: string,
  infer: TalibusInference,
  searchConfig: TalibusSearchConfig,
  deal: number,
  lineupIndex: number,
  captures: SensitivityCapture[]
): Promise<HandResult> {
  const { game, lineup, services, stats } = table;
  const initial = game.getPlayers().map(player => player.chips);
  assert.ok(withRandom(seededRandom(`${scope}/deck`), () => game.startGame()), `${scope} 无法开始手牌`);
  const opened = game.getSnapshot();
  const dealt = opened.players.map(player => cardLabels(player.cards));
  const actions: unknown[] = [];
  const turns = new Map<string, number>();
  for (const policy of policies) services[policy].beginHand(opened);

  while (game.getState() !== 'showdown') {
    if (game.isBettingRoundComplete()) {
      game.nextState();
      continue;
    }
    assert.ok(actions.length < actionLimit, `${scope} 超过 ${actionLimit} 个动作`);
    const full = game.getSnapshot();
    const player = full.players[full.currentPlayerIndex];
    const policy = lineup[player.id];
    const service = services[policy];
    const summary = stats[policy];
    const valid = game.getValidActions(player.id);
    assert.ok(valid.length, `${scope} 座位 ${player.id} 没有合法动作`);
    const visible: GameStateSnapshot = {
      ...full,
      players: full.players.map(seat => seat.id === player.id ? seat : { ...seat, cards: [] })
    };
    const street = streetOf(full.state);
    const turnKey = `${street}/${player.id}`;
    const occurrence = (turns.get(turnKey) ?? 0) + 1;
    turns.set(turnKey, occurrence);
    const seeds = decisionSeeds(scope, street, player.id, occurrence);
    const random = policy === 'talibus-plus' ? seeds.combined : seeds.action;
    const started = performance.now();
    // 默认对打不设墙钟上限，原模型与搜索都只按固定轮数和种子推进；
    // 显式 --time-limit 时才恢复 3 秒原模型超时来测量试玩预算。
    const decisionTimeout = searchConfig.timeLimitMs === undefined
      ? { timeoutMs: Number.POSITIVE_INFINITY }
      : {};
    // 决策内部（含异步 Jax 回退）也只读本决策的动作随机流。
    const decision = await withAsyncRandom(seeds.action, () => policy === 'talibus-plus'
      ? service.decideTalibusPlusAction(visible, player.id, valid, {
          ...decisionTimeout,
          infer,
          random,
          search: searchConfig
        })
      : service.decideBotAction(visible, player.id, valid, {
          ...decisionTimeout,
          infer,
          random: seeds.action
        }));
    summary.decisions++;
    summary.byStreet[street].decisions++;

    let proposed: Move = { action: decision.action, amount: decision.amount };
    let applied = proposed;
    let illegal = false;
    let outcome: ProposalOutcome;
    try {
      outcome = applyProposal(game, player.id, full, proposed);
    } catch (error) {
      summary.engineRejected++;
      throw error;
    }
    if (outcome !== 'applied') {
      if (outcome === 'engine-rejected') {
        summary.engineRejected++;
      } else {
        summary.illegalProposals++;
        illegal = true;
      }
      const safe: Move = { action: valid.includes('check') ? 'check' : valid.includes('call') ? 'call' : 'fold', amount: 0 };
      let safeOutcome: ProposalOutcome;
      try {
        safeOutcome = applyProposal(game, player.id, full, safe);
      } catch (error) {
        summary.engineRejected++;
        throw error;
      }
      if (safeOutcome === 'engine-rejected') summary.engineRejected++;
      assert.equal(safeOutcome, 'applied', `${scope} 座位 ${player.id} 安全动作被拒绝`);
      summary.safeActions++;
      applied = safe;
    }

    if (decision.source !== 'talibus') {
      summary.fallbacks[`${decision.source}/${decision.reason}`] =
        (summary.fallbacks[`${decision.source}/${decision.reason}`] ?? 0) + 1;
      summary.byStreet[street].fallbacks++;
    }
    const search = decision.search;
    if (search) {
      const counts = summary.byStreet[street];
      counts.searchAttempts++;
      summary.searchDurationsMs.push(search.durationMs);
      summary.searchSamples.push(search.samples);
      if (search.status === 'changed') counts.changed++;
      else if (search.status === 'kept') counts.kept++;
      else if (search.status === 'skipped') count(counts.skipped, search.reason ?? 'unknown');
      else count(counts.failed, search.reason ?? 'unknown');
      if (search.changed && search.status === 'changed' && captures.length < maxSensitivityCases) {
        captures.push({
          deal,
          lineup: lineupIndex,
          street,
          seat: player.id,
          searchSeed: `${scope}/search/${street}/${player.id}/${occurrence}`,
          snapshot: structuredClone(visible),
          validActions: [...valid],
          original: { ...search.original },
          jaxAction: { action: decision.action, amount: decision.amount }
        });
      }
    }

    for (const observer of policies) services[observer].recordAction(full, player.id, applied.action);
    actions.push([
      player.id, street, proposed.action, proposed.amount, applied.action, applied.amount,
      decision.source, search?.status ?? null, search?.reason ?? null, illegal
    ]);
    if (!game.isBettingRoundComplete()) game.nextPlayer();
  }

  const board = cardLabels(game.getCommunityCards());
  settleShowdownHand(game);
  const final = game.getPlayers().map(player => player.chips);
  assert.equal(final.reduce((total, chips) => total + chips, 0),
    initial.reduce((total, chips) => total + chips, 0), `${scope} 筹码不守恒`);
  assert.equal(game.getPot(), 0, `${scope} 底池未清空`);
  const totals = {
    talibus: emptyTotals(),
    'talibus-plus': emptyTotals()
  } as Record<Policy, Totals>;
  for (const [id, chips] of initial.entries()) {
    totals[lineup[id]].seatHands += Number(chips > 0);
    totals[lineup[id]].netChips += final[id] - chips;
  }
  return {
    lineup,
    initial,
    final,
    dealer: opened.players.find(player => player.isDealer)?.id,
    dealt: dealt.flat(),
    board,
    actions,
    totals
  };
}

function bb100(totals: Totals): number | null {
  return totals.seatHands ? 100 * totals.netChips / (blinds.big * totals.seatHands) : null;
}

function percentile(samples: number[], fraction: number): number | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? null;
}

function standardDeviation(samples: number[]): number | null {
  if (samples.length < 2) return null;
  const mean = samples.reduce((total, sample) => total + sample, 0) / samples.length;
  return Math.sqrt(samples.reduce((total, sample) => total + (sample - mean) ** 2, 0) / (samples.length - 1));
}

function summarizeStats(stats: PolicyStats) {
  const duration = {
    p50Ms: percentile(stats.searchDurationsMs, 0.5),
    p95Ms: percentile(stats.searchDurationsMs, 0.95),
    maxMs: stats.searchDurationsMs.length ? Math.max(...stats.searchDurationsMs) : null
  };
  const byStreet = Object.fromEntries(streets.map(street => {
    const counts = stats.byStreet[street];
    return [street, {
      ...counts,
      searchAttempts: counts.searchAttempts,
      searchRate: counts.decisions ? counts.searchAttempts / counts.decisions : null
    }];
  }));
  const streetCounts = Object.values(stats.byStreet);
  const sumSkipped = (reason: string) =>
    streetCounts.reduce((sum, counts) => sum + (counts.skipped[reason] ?? 0), 0);
  return {
    decisions: stats.decisions,
    byStreet,
    searchAttempts: stats.searchDurationsMs.length,
    searchDurations: duration,
    searchSamples: {
      min: stats.searchSamples.length ? Math.min(...stats.searchSamples) : null,
      p50: percentile(stats.searchSamples, 0.5),
      max: stats.searchSamples.length ? Math.max(...stats.searchSamples) : null
    },
    fallbacks: stats.fallbacks,
    illegalProposals: stats.illegalProposals,
    engineRejected: stats.engineRejected,
    safeActions: stats.safeActions,
    incomplete: {
      timeout: sumSkipped('timeout'),
      insufficientSamples: sumSkipped('insufficient-samples'),
      unsupportedState: sumSkipped('unsupported-state'),
      failed: streetCounts.reduce((sum, counts) =>
        sum + Object.values(counts.failed).reduce((inner, amount) => inner + amount, 0), 0)
    }
  };
}

function numberOption(name: string, fallback: number): number {
  const argument = process.argv.slice(2).find(value => value.startsWith(`--${name}=`));
  const value = argument ? Number(argument.slice(name.length + 3)) : fallback;
  assert.ok(Number.isFinite(value) && value > 0, `--${name} 必须是正数`);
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

/**
 * 默认按固定轮数与种子对打，不设墙钟上限，保证同一配置可逐位复现；
 * 显式 --time-limit 才启用单机试玩的 6 秒搜索预算（含单次推理上限）。
 */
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
  const deals = Math.floor(numberOption('deals', 6));
  const searchConfig = searchConfigFromArgs();
  const startedAt = performance.now();
  const stats = {
    talibus: createPolicyStats(),
    'talibus-plus': createPolicyStats()
  } as Record<Policy, PolicyStats>;
  const captures: SensitivityCapture[] = [];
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
  const digest = createHash('sha256');
  const deckDigest = createHash('sha256');
  const dealsDetail: { deal: number; dealer: number | undefined; dealt: string[]; board: string[] }[] = [];
  const samplesByDeal: Record<Policy, Totals>[] = [];
  let completedHands = 0;
  let observedDealer: number | undefined;

  try {
    for (let deal = 1; deal <= deals; deal++) {
      const scope = dealScope(deal);
      const totals = { talibus: emptyTotals(), 'talibus-plus': emptyTotals() } as Record<Policy, Totals>;
      let dealt: string[] | undefined;
      let board: string[] = [];
      for (const [lineupIndex, lineup] of lineups.entries()) {
        const hand = await playHand(
          createTable(lineup, stats), scope, infer, searchConfig, deal, lineupIndex, captures
        );
        dealt ??= hand.dealt;
        assert.deepEqual(hand.dealt, dealt, `${scope} 两桌牌序不一致`);
        const common = Math.min(board.length, hand.board.length);
        assert.deepEqual(hand.board.slice(0, common), board.slice(0, common), `${scope} 公共牌不一致`);
        if (hand.board.length > board.length) board = hand.board;
        observedDealer ??= hand.dealer;
        assert.equal(hand.dealer, observedDealer, `${scope} 庄位不一致`);
        digest.update(JSON.stringify({ lineup: hand.lineup, dealt: hand.dealt, board: hand.board, actions: hand.actions }));
        for (const policy of policies) {
          totals[policy].seatHands += hand.totals[policy].seatHands;
          totals[policy].netChips += hand.totals[policy].netChips;
        }
        completedHands++;
      }
      assert.equal(totals.talibus.seatHands, 3 * lineups.length, `${scope} Talibus 座位手数异常`);
      assert.equal(totals['talibus-plus'].seatHands, 3 * lineups.length, `${scope} Talibus+ 座位手数异常`);
      assert.ok(dealt, `${scope} 没有记录发牌`);
      dealsDetail.push({ deal, dealer: observedDealer, dealt, board });
      deckDigest.update(JSON.stringify({ deal, dealt }));
      samplesByDeal.push(totals);
    }

    const rangeSensitivity = [];
    for (const capture of captures) {
      const result = await searchTalibusAction({
        snapshot: capture.snapshot,
        playerId: capture.seat,
        validActions: capture.validActions,
        original: capture.original,
        infer,
        random: seededRandom(capture.searchSeed),
        config: { ...searchConfig, rangeMode: 'uniform' }
      });
      rangeSensitivity.push({
        deal: capture.deal,
        lineup: lineups[capture.lineup] === lineupA ? 'A' : 'B',
        street: capture.street,
        seat: capture.seat,
        original: capture.original,
        jaxAction: capture.jaxAction,
        uniformAction: { action: result.action.action, amount: result.action.amount },
        uniformStatus: result.status,
        uniformReason: result.reason ?? null,
        uniformSamples: result.samples,
        actionChanged: result.action.action !== capture.jaxAction.action
          || result.action.amount !== capture.jaxAction.amount
      });
    }

    const policySummaries = Object.fromEntries(policies.map(policy => {
      const totals = samplesByDeal.reduce((sum, sample) => ({
        seatHands: sum.seatHands + sample[policy].seatHands,
        netChips: sum.netChips + sample[policy].netChips
      }), emptyTotals());
      return [policy, {
        ...totals,
        bb100: bb100(totals),
        sampleSdBB100: standardDeviation(
          samplesByDeal.map(sample => bb100(sample[policy]))
            .filter((rate): rate is number => rate !== null)
        ),
        stats: summarizeStats(stats[policy])
      }];
    }));
    const netDiff = policySummaries['talibus-plus'].netChips - policySummaries.talibus.netChips;
    const report = {
      seed,
      replaySha256: digest.digest('hex'),
      dealtSha256: deckDigest.digest('hex'),
      dealsDetail,
      environment: {
        platform: process.platform,
        release: release(),
        arch: process.arch,
        node: process.version,
        cpu: cpus()[0]?.model
      },
      blinds,
      startingChips,
      deals,
      completedHands,
      tableHands: deals * lineups.length,
      lineups: { A: lineupA, B: lineupB },
      dealer: {
        configuredSeat: dealerSeat,
        observedSeat: observedDealer,
        note: '每手新建牌桌并 setDealer(5)，startGame 的 rotateDealer 将按钮转到座位 0；两桌一致'
      },
      deterministic: searchConfig.timeLimitMs === undefined && !Number.isFinite(searchConfig.inferenceTimeoutMs),
      searchConfig: {
        ...searchConfig,
        timeLimitMs: searchConfig.timeLimitMs ?? null,
        inferenceTimeoutMs: Number.isFinite(searchConfig.inferenceTimeoutMs ?? Number.POSITIVE_INFINITY)
          ? searchConfig.inferenceTimeoutMs
          : null
      },
      firstInference,
      policySummaries,
      netChipsDifference: netDiff,
      samplesByDeal,
      rangeSensitivity,
      capturedChanges: captures.length,
      wallClockMs: performance.now() - startedAt
    };
    const output = JSON.stringify(report, null, 2);
    const out = stringOption('out');
    if (out) await writeFile(new URL(`../${out}`, import.meta.url), `${output}\n`, 'utf8');
    console.log(output);
    const illegal = policies.reduce((sum, policy) => sum + stats[policy].illegalProposals, 0);
    const rejected = policies.reduce((sum, policy) => sum + stats[policy].engineRejected, 0);
    assert.equal(illegal, 0, `存在 ${illegal} 个非法动作提案`);
    assert.equal(rejected, 0, `引擎拒绝 ${rejected} 个动作`);
  } finally {
    await runtime.close();
  }
}

const isMain = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) await main();
