import type { Card, GameStateSnapshot, PlayerState } from '../../types/gameTypes';
import { GameStateManager } from '../../services/GameStateManager';
import { settleShowdownHand } from '../../services/showdownSettlement';
import {
  collectRangeEvidence,
  combination,
  deck as cardDeck,
  rangeWeight,
  scoreBoardCombinations,
  type HoleCombination,
  type RangeEvidence
} from '../evaluation/opponentRange';
import {
  encodeTalibusDecision,
  getTalibusDistribution,
  type TalibusInference,
  type TalibusModelInput
} from './policy';
import type { AIAction } from '../engine/aiTypes';
import {
  opponentMemoryPhase,
  opponentMemoryStreet,
  type OpponentMemorySnapshot
} from '../learning/opponentMemory';
import {
  adjustOpponentDistribution,
  DEFAULT_OPPONENT_MEMORY_TUNING,
  describeOpponentEvidence,
  type MemoryEstimate,
  type OpponentMemoryTuning
} from './memoryAdjustment';
import { createSeededRandom, seedFrom } from './seededRandom';

export type TalibusSearchAction = AIAction;

export interface TalibusActionChoice {
  action: TalibusSearchAction;
  amount: number;
}

export interface TalibusSearchConfig {
  rounds: number;
  timeLimitMs?: number;
  /** 单次模拟推理上限；与 timeLimitMs 同时为无限值时不做时间截断（固定轮数对打）。 */
  inferenceTimeoutMs?: number;
  maxSimulationActions: number;
  minSamples: number;
  batchSize: number;
  advantageThreshold: number;
  batchWinRatio: number;
  rangeMode?: 'jax' | 'uniform';
}

/**
 * Talibus+ 首版实测参数（2026-11-14，#29 六人桌固定牌序自动对打）：
 * 目标 32 个完整配对轮次、搜索段 6 秒上限、至少 16 轮完整样本；
 * 平均收益需超过原动作 2 筹码，且按 8 轮分批后 62.5% 批次占优才改选。
 * 实测（12 组固定牌序 / 24 手）全部搜索都完成 32 轮：p50 约 1.0-1.5 秒、
 * p95 约 1.8-3.6 秒、最大可达 6.0 秒（随机器负载波动，接近搜索段上限）；
 * 6 秒只约束搜索段，整次决策另含原模型调用（默认 3 秒超时），
 * 因此单次决策总耗时可能超过 6 秒。详见
 * docs/bot模型优化/Talibus+首版对打报告_2026-11-14.md。
 * 这是首版时间预算内的可复现配置，不是长期牌力结论。
 */
export const DEFAULT_TALIBUS_PLUS_CONFIG: TalibusSearchConfig = {
  rounds: 32,
  /** 仅约束搜索段；整次决策另含原模型调用（默认 3 秒超时）。 */
  timeLimitMs: 6000,
  /** 单次模拟推理上限，避免某一轮卡死拖住整段搜索。 */
  inferenceTimeoutMs: 3000,
  maxSimulationActions: 80,
  minSamples: 16,
  batchSize: 8,
  advantageThreshold: 2,
  batchWinRatio: 0.625,
  rangeMode: 'jax'
};

export type TalibusSearchStatus = 'changed' | 'kept' | 'skipped' | 'failed';
export type TalibusSearchReason =
  | 'timeout'
  | 'insufficient-samples'
  | 'unsupported-state'
  | 'decision-error'
  | 'engine-rejected';

export interface TalibusSearchCandidateSummary {
  action: TalibusSearchAction;
  amount: number;
  averageProfit: number;
  samples: number;
}

export type TalibusMemoryStat = 'fold' | 'aggression';

export interface TalibusMemoryReference {
  playerId: number;
  phase: 'preflop' | 'postflop';
  stat: TalibusMemoryStat;
  /** 记忆估计的倾向比例。 */
  rate: number;
  /** 参与加权的观察条数（受观察窗口上限约束）。 */
  samples: number;
  /** 该类机会的累计次数，用于说明样本窗口之外的观察规模。 */
  opportunities: number;
  /** 证据强度（0-1）。 */
  strength: number;
}

export interface TalibusMemoryUsage {
  /** 模拟中拥有可用对手证据的决策次数。 */
  adjustments: number;
  /** 其中实际移动了概率质量的次数。 */
  shifted: number;
  opponents: number[];
  references: TalibusMemoryReference[];
}

export interface TalibusSearchResult {
  status: TalibusSearchStatus;
  reason?: TalibusSearchReason;
  action: TalibusActionChoice;
  original: TalibusActionChoice;
  changed: boolean;
  samples: number;
  durationMs: number;
  candidates?: TalibusSearchCandidateSummary[];
  /** 启用对手记忆时的模拟参考统计。 */
  memory?: TalibusMemoryUsage;
}

export interface TalibusWorld {
  holeCards: ReadonlyMap<number, readonly Card[]>;
  /** 下一次 deck.pop() 的顺序：烧牌与后续公共牌按此顺序被发出。 */
  deck: readonly Card[];
}

export interface TalibusWorldContext {
  round: number;
  snapshot: GameStateSnapshot;
  playerId: number;
  knownCards: readonly Card[];
  opponentIds: readonly number[];
}

export type TalibusWorldSampler = (context: TalibusWorldContext) => TalibusWorld | null;

/**
 * 一次模拟决策的抽样记录。
 * 只有传入 worldSeed 的确定性搜索才会产生，用于验证「相同输入 + 相同掩码 ⇒ 相同抽样」。
 */
export interface TalibusDecisionSample {
  round: number;
  /** 该候选分支内的决策步序；只用于定位，不参与抽样。 */
  step: number;
  playerId: number;
  /** 决策输入指纹：特征与合法动作掩码的哈希。 */
  inputKey: number;
  /** 本次决策实际使用的 [0,1) 随机数。 */
  roll: number;
}

export interface TalibusSearchArgs {
  snapshot: GameStateSnapshot;
  playerId: number;
  validActions: readonly string[];
  original: TalibusActionChoice;
  infer: TalibusInference;
  random: () => number;
  signal?: AbortSignal;
  config?: Partial<TalibusSearchConfig>;
  sampleWorld?: TalibusWorldSampler;
  /** 决策时冻结的对手记忆快照；模拟只读，不允许回写。 */
  opponentMemory?: OpponentMemorySnapshot;
  /** 当前真实牌桌手牌序号，用于记忆新旧加权。 */
  currentHand?: number;
  memoryTuning?: Partial<OpponentMemoryTuning>;
  /**
   * 假想世界抽样的种子基数。每轮用「种子基数 + 轮次」派生独立随机流，
   * 使发牌结果只取决于局面与轮次，不受模拟行动分支长度影响。
   *
   * 传了种子时，模拟行动抽样也改为「按决策输入派生」的独立随机数：
   * 相同输入与合法动作掩码必然拿到相同的 roll，与前一分支走了几步无关。
   * 不传时保持路线一契约：发牌与模拟行动都从 `random` 这条流里取数。
   */
  worldSeed?: number;
  /** 每轮抽样出假想世界后的回调，供配对复核校验两侧发牌是否一致。 */
  onWorld?: (round: number, world: TalibusWorld) => void;
  /** 每次模拟决策抽样的回调，供配对复核校验两侧抽样输入是否一致。 */
  onDecisionSample?: (sample: TalibusDecisionSample) => void;
}

interface OpponentMemorySearchContext {
  searcherId: number;
  memory: OpponentMemorySnapshot;
  currentHand: number;
  tuning: OpponentMemoryTuning;
  usage: {
    adjustments: number;
    shifted: number;
    opponents: Set<number>;
    references: Map<string, TalibusMemoryReference>;
  };
}

const COLLISION_RETRIES = 12;
const ALL_COMBINATIONS: readonly HoleCombination[] = cardDeck.flatMap((_, first) =>
  cardDeck.slice(first + 1).map((__, offset) => combination(first, first + offset + 1)));

const cardIdByKey = new Map(cardDeck.map((card, id) => [`${card.rank}:${card.suit}`, id]));

function cardId(card: Card): number | undefined {
  return cardIdByKey.get(`${card.rank}:${card.suit}`);
}

function cardFromId(id: number): Card {
  return { rank: cardDeck[id].rank, suit: cardDeck[id].suit };
}

function clampRoll(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(0.999999999, Math.max(0, value));
}

function clampRandom(random: () => number): number {
  return clampRoll(random());
}

/**
 * 决策输入指纹：把特征向量与合法动作掩码折成一个稳定整数。
 * 同一局面下同一决策点必然得到同一指纹，因此由它派生的抽样随机数也必然一致，
 * 与「这条分支在此之前走了几步」完全无关。
 */
function hashDecisionInput(input: TalibusModelInput): number {
  let hash = 2166136261 >>> 0;
  const features = input.features;
  const words = new Uint32Array(features.buffer, features.byteOffset, features.length);
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    for (let shift = 0; shift < 32; shift += 8) {
      hash ^= (word >>> shift) & 0xff;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
  }
  const mask = input.actionMask;
  for (let index = 0; index < mask.length; index++) {
    hash ^= mask[index] > 0 ? 1 : 0;
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/** 模拟行动抽样的随机数来源。 */
interface DecisionRollSource {
  deterministic: boolean;
  roll(args: { round: number; step: number; playerId: number; inputKey: number }): number;
}

/** 单次模拟（某一轮假想世界中的某个候选分支）的抽样上下文。 */
interface DecisionSampling {
  round: number;
  source: DecisionRollSource;
  onDecisionSample?: (sample: TalibusDecisionSample) => void;
}

/**
 * 确定性抽样：roll 只由「世界种子 + 轮次 + 决策座位 + 决策输入指纹」派生，
 * 与这条分支此前走了几步无关。相同模拟决策（同输入、同掩码）必然拿到同一 roll。
 */
function deterministicRollSource(worldSeed: number): DecisionRollSource {
  return {
    deterministic: true,
    roll: ({ round, playerId, inputKey }) =>
      createSeededRandom(seedFrom(worldSeed, round, playerId, inputKey))()
  };
}

/** 路线一契约：未传世界种子时，模拟行动仍从调用方注入的 `random` 流里取数。 */
function legacyRollSource(random: () => number): DecisionRollSource {
  return {
    deterministic: false,
    roll: () => clampRandom(random)
  };
}

function drawUnused(available: readonly number[], used: Uint8Array, random: () => number): number {
  let remaining = 0;
  for (const id of available) if (!used[id]) remaining++;
  if (remaining <= 0) throw new Error('搜索没有足够的未知牌');
  let index = Math.floor(clampRandom(random) * remaining);
  if (index >= remaining) index = remaining - 1;
  for (const id of available) {
    if (used[id]) continue;
    if (index-- === 0) {
      used[id] = 1;
      return id;
    }
  }
  throw new Error('搜索抽牌失败');
}

function drawWeighted(combos: readonly HoleCombination[], cumulative: Float64Array, random: () => number) {
  const total = cumulative[cumulative.length - 1];
  let target = clampRandom(random) * total;
  if (target >= total) target = Math.max(0, total - Number.EPSILON * total);
  let low = 0;
  let high = cumulative.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (cumulative[middle] > target) high = middle;
    else low = middle + 1;
  }
  return combos[low];
}

function positionAllowance(snapshot: GameStateSnapshot, player: PlayerState): number {
  // 与 jaxEquity 相同的按钮位置修正；座位与按钮在弃牌后仍保留在快照里。
  const seats = snapshot.publicHand?.seats ?? [];
  const dealerId = snapshot.players.find(seat => seat.isDealer)?.id;
  const dealerIndex = seats.findIndex(seat => seat.playerId === dealerId);
  const playerIndex = seats.findIndex(seat => seat.playerId === player.id);
  if (dealerIndex < 0 || playerIndex < 0) return 0;
  const offset = (playerIndex - dealerIndex + seats.length) % seats.length;
  if (offset === 0) return 0.18;
  if (offset <= 2) return 0.02;
  if (offset === seats.length - 1) return 0.14;
  return offset === seats.length - 2 ? 0.07 : 0;
}

function activeOpponents(snapshot: GameStateSnapshot, playerId: number): PlayerState[] {
  return snapshot.players.filter(player =>
    player.id !== playerId && player.inGame && player.isActive);
}

function futureDealCount(boardLength: number): number {
  if (boardLength >= 5) return 0;
  if (boardLength === 4) return 2; // 烧牌 + 河牌
  if (boardLength === 3) return 4; // 烧牌 + 转牌 + 烧牌 + 河牌
  if (boardLength === 0) return 8; // 烧牌 + 3 张翻牌 + 转牌 + 河牌
  return -1;
}

function makeCumulativeWeights(
  combos: readonly HoleCombination[],
  evidence: readonly RangeEvidence[],
  boards: ReturnType<typeof scoreBoardCombinations>,
  position: number
): Float64Array | undefined {
  let total = 0;
  const cumulative = Float64Array.from(combos, (combo, index) => {
    total += rangeWeight(combo, index, evidence, boards, position);
    return total;
  });
  return Number.isFinite(total) && total > 0 ? cumulative : undefined;
}

/**
 * 默认抽牌器：对手底牌沿用 Jax 本手范围权重，缺少线索时等概率；
 * 未知牌无放回，行动者底牌与已发公共牌不会进入假想世界。
 */
export function sampleTalibusWorld(args: {
  snapshot: GameStateSnapshot;
  playerId: number;
  /** 抽样随机流；给了 seed 时忽略它，改用 seed 新建的独立流。 */
  random?: () => number;
  /**
   * 独立抽样种子：同一局面与同一种子必然抽出同一假想世界，
   * 与模拟行动的随机消耗完全隔离（配对复核与校准复现都依赖这一点）。
   */
  seed?: number;
  rangeMode?: 'jax' | 'uniform';
}): TalibusWorld | null {
  const { snapshot, playerId } = args;
  const random = args.seed === undefined
    ? args.random
    : createSeededRandom(args.seed);
  if (!random) return null;
  const hero = snapshot.players.find(player => player.id === playerId);
  const opponents = activeOpponents(snapshot, playerId);
  const board = snapshot.communityCards;
  const dealCount = futureDealCount(board.length);
  if (!hero || hero.cards.length !== 2 || dealCount < 0 || opponents.length > 5) return null;

  const knownIds = [...hero.cards, ...board].map(cardId);
  if (knownIds.some(id => id === undefined) || new Set(knownIds).size !== knownIds.length) return null;
  const known = new Set(knownIds as number[]);

  const used = new Uint8Array(52);
  for (const id of known) used[id] = 1;
  const available = cardDeck.flatMap((_, id) => used[id] ? [] : [id]);

  const useWeightedRanges = args.rangeMode !== 'uniform';
  const actions = snapshot.publicHand?.actions;
  const evidence = useWeightedRanges && actions
    ? collectRangeEvidence(actions, Math.max(1, snapshot.blinds.big))
    : undefined;
  const combos = evidence
    ? ALL_COMBINATIONS.filter(({ first, second }) => !known.has(first) && !known.has(second))
    : [];
  const modeledStreets = new Set(
    opponents.flatMap(player => evidence?.get(player.id)?.map(action => action.stage) ?? [])
  );
  const boards = combos.length
    ? scoreBoardCombinations(combos, knownIds.slice(2) as number[], modeledStreets)
    : new Map();
  const ranges = opponents.map(player => {
    const playerEvidence = evidence?.get(player.id) ?? [];
    return combos.length && playerEvidence.length
      ? makeCumulativeWeights(combos, playerEvidence, boards, positionAllowance(snapshot, player))
      : undefined;
  });

  const holeCards = new Map<number, Card[]>();
  for (const [index, opponent] of opponents.entries()) {
    const cumulative = ranges[index];
    if (cumulative) {
      for (let attempt = 0; attempt < COLLISION_RETRIES; attempt++) {
        const { first, second } = drawWeighted(combos, cumulative, random);
        if (used[first] || used[second]) continue;
        used[first] = used[second] = 1;
        holeCards.set(opponent.id, [cardFromId(first), cardFromId(second)]);
        break;
      }
    }
    if (!holeCards.has(opponent.id)) {
      holeCards.set(opponent.id, [
        cardFromId(drawUnused(available, used, random)),
        cardFromId(drawUnused(available, used, random))
      ]);
    }
  }

  const dealOrder: number[] = [];
  let remainingBoard = board.length;
  while (remainingBoard < 5) {
    dealOrder.push(drawUnused(available, used, random)); // burn
    const count = remainingBoard === 0 ? 3 : 1;
    for (let index = 0; index < count; index++) {
      dealOrder.push(drawUnused(available, used, random));
    }
    remainingBoard += count;
  }
  const rest = available.filter(id => !used[id]);
  return {
    holeCards,
    deck: [...dealOrder, ...rest].map(cardFromId)
  };
}

function validateWorld(
  world: TalibusWorld,
  snapshot: GameStateSnapshot,
  opponents: readonly PlayerState[],
  knownIds: readonly number[]
): { holeCards: Map<number, Card[]>; deck: Card[] } | null {
  const used = new Set(knownIds);
  const holeCards = new Map<number, Card[]>();
  for (const opponent of opponents) {
    const cards = world.holeCards.get(opponent.id);
    if (!cards || cards.length !== 2) return null;
    const ids: number[] = [];
    for (const card of cards) {
      const id = cardId(card);
      if (id === undefined || used.has(id)) return null;
      used.add(id);
      ids.push(id);
    }
    holeCards.set(opponent.id, ids.map(cardFromId));
  }
  const needed = futureDealCount(snapshot.communityCards.length);
  if (needed < 0) return null;
  const deck: Card[] = [];
  const deckIds: number[] = [];
  for (const card of world.deck) {
    const id = cardId(card);
    if (id === undefined || used.has(id)) return null;
    used.add(id);
    deckIds.push(id);
    deck.push(cardFromId(id));
  }
  if (deckIds.length < needed) return null;
  return { holeCards, deck };
}

function publicSnapshotOf(snapshot: GameStateSnapshot, playerId: number): GameStateSnapshot {
  return {
    ...snapshot,
    players: snapshot.players.map(player => player.id === playerId
      ? { ...player, cards: player.cards.map(card => ({ ...card })) }
      : { ...player, cards: [] }),
    communityCards: snapshot.communityCards.map(card => ({ ...card })),
    blinds: { ...snapshot.blinds },
    ...(snapshot.publicHand ? {
      publicHand: {
        startingStack: snapshot.publicHand.startingStack,
        seats: snapshot.publicHand.seats.map(seat => ({ ...seat })),
        actions: snapshot.publicHand.actions.map(action => ({ ...action }))
      }
    } : {})
  };
}

function chipsOf(game: GameStateManager, playerId: number): number {
  return game.getPlayers().find(player => player.id === playerId)?.chips ?? Number.NaN;
}

function applyAction(game: GameStateManager, playerId: number, choice: TalibusActionChoice): boolean {
  switch (choice.action) {
    case 'fold': return game.fold(playerId).success;
    case 'check': return game.check(playerId).success;
    case 'call': return game.call(playerId).success;
    case 'raise': return game.raise(playerId, choice.amount).success;
    default: return false;
  }
}

function advanceAfterAction(game: GameStateManager): void {
  if (game.getState() === 'showdown' || game.getState() === 'waiting') return;
  if (game.isBettingRoundComplete()) game.nextState();
  else game.nextPlayer();
}

type SimulationOutcome =
  | { ok: true }
  | { ok: false; reason: 'timeout' | 'decision-error' | 'engine-rejected' | 'unsupported-state' };

async function inferDistribution(
  encoded: NonNullable<ReturnType<typeof encodeTalibusDecision>>,
  infer: TalibusInference,
  signal: AbortSignal | undefined,
  deadline: number,
  inferenceTimeoutMs: number | undefined
): Promise<NonNullable<ReturnType<typeof getTalibusDistribution>> | { reason: 'timeout' | 'decision-error' }> {
  const startedAt = performance.now();
  const inferenceTimeout = typeof inferenceTimeoutMs === 'number' && Number.isFinite(inferenceTimeoutMs)
    ? Math.max(1, inferenceTimeoutMs)
    : Number.POSITIVE_INFINITY;
  const inferenceDeadline = Math.min(deadline, startedAt + inferenceTimeout);
  if (signal?.aborted || startedAt >= inferenceDeadline) return { reason: 'timeout' };

  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = () => controller.signal.aborted || performance.now() >= inferenceDeadline;
  try {
    const interruption = signal || Number.isFinite(inferenceDeadline)
      ? new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
          if (Number.isFinite(inferenceDeadline)) {
            timer = setTimeout(cancel, Math.ceil(inferenceDeadline - startedAt));
          }
        })
      : undefined;
    // 将同步异常也纳入 race，保证定时器和取消监听始终得到清理。
    const inference = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return infer(encoded.input, controller.signal);
    });
    const output = await (interruption ? Promise.race([inference, interruption]) : inference);
    // 主线程繁忙时，推理的 Promise 可能先于已到期的定时器执行。
    if (expired()) return { reason: 'timeout' };
    return getTalibusDistribution(output, encoded.actions) ?? { reason: 'decision-error' };
  } catch {
    return { reason: expired() ? 'timeout' : 'decision-error' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

function pickDistributionAction(
  distribution: NonNullable<ReturnType<typeof getTalibusDistribution>>,
  roll: number
): TalibusActionChoice {
  let remaining = clampRoll(roll);
  for (const candidate of distribution) {
    remaining -= candidate.probability;
    if (remaining < 0) return { action: candidate.action, amount: candidate.amount };
  }
  const last = distribution[distribution.length - 1];
  return { action: last.action, amount: last.amount };
}

function adjustForOpponentMemory(
  game: GameStateManager,
  distribution: NonNullable<ReturnType<typeof getTalibusDistribution>>,
  playerId: number,
  validActions: readonly string[],
  memory: OpponentMemorySearchContext
): NonNullable<ReturnType<typeof getTalibusDistribution>> {
  const street = opponentMemoryStreet(game.getState());
  if (!street) return distribution;
  const snapshot = game.getSnapshot();
  const player = snapshot.players.find(candidate => candidate.id === playerId);
  if (!player) return distribution;
  const amountToCall = Math.max(0, snapshot.currentBet - player.chipsInPot);
  const phase = opponentMemoryPhase(street);
  const context = {
    playerId,
    phase,
    pressure: snapshot.pot > 0 ? amountToCall / snapshot.pot : 0,
    canRaise: validActions.includes('raise'),
    // 主动下注与面对下注是两种机会：按当前是否面对下注选取对应口径，
    // 避免零压力场景拿「面对下注且只跟注」的样本（审查意见 P2）。
    facingPressure: amountToCall > 0,
    currentHand: memory.currentHand
  };
  const evidence = describeOpponentEvidence(memory.memory, context, memory.tuning);
  if (!evidence) return distribution;

  const adjusted = adjustOpponentDistribution(distribution, memory.memory, context, memory.tuning);
  // 只有概率真的被改动，才算「参考生效」：审查要求按实际生效的调整计数与展示。
  const shifted = adjusted.some(
    (entry, index) => Math.abs(entry.probability - distribution[index].probability) > 1e-12
  );
  if (!shifted) return distribution;

  memory.usage.adjustments += 1;
  memory.usage.shifted += 1;
  memory.usage.opponents.add(playerId);
  const reference = (stat: TalibusMemoryStat, estimate: MemoryEstimate | null) => {
    if (!estimate) return;
    const key = `${playerId}:${phase}:${stat}`;
    const existing = memory.usage.references.get(key);
    if (!existing || estimate.samples > existing.samples) {
      memory.usage.references.set(key, {
        playerId,
        phase,
        stat,
        rate: estimate.rate,
        samples: estimate.samples,
        opportunities: estimate.opportunities,
        strength: estimate.strength
      });
    }
  };
  reference('fold', evidence.fold);
  reference('aggression', evidence.aggression);
  return adjusted;
}

async function playToSettlement(
  game: GameStateManager,
  infer: TalibusInference,
  sampling: DecisionSampling,
  signal: AbortSignal | undefined,
  config: TalibusSearchConfig,
  deadline: number,
  memory?: OpponentMemorySearchContext
): Promise<SimulationOutcome> {
  let steps = 0;
  while (game.getState() !== 'showdown') {
    if (game.getState() === 'waiting') return { ok: false, reason: 'unsupported-state' };
    if (performance.now() >= deadline) return { ok: false, reason: 'timeout' };
    if (signal?.aborted) return { ok: false, reason: 'timeout' };
    if (game.isBettingRoundComplete()) {
      game.nextState();
      continue;
    }
    const current = game.getCurrentPlayer();
    if (!current) return { ok: false, reason: 'unsupported-state' };
    const validActions = game.getValidActions(current.id);
    if (!validActions.length) return { ok: false, reason: 'engine-rejected' };
    const encoded = encodeTalibusDecision(
      publicSnapshotOf(game.getSnapshot(), current.id),
      current.id,
      validActions
    );
    if (!encoded || encoded.actions.size === 0) return { ok: false, reason: 'decision-error' };
    const distribution = await inferDistribution(encoded, infer, signal, deadline, config.inferenceTimeoutMs);
    if ('reason' in distribution) return { ok: false, reason: distribution.reason };
    const adjusted =
      memory && current.id !== memory.searcherId
        ? adjustForOpponentMemory(game, distribution, current.id, validActions, memory)
        : distribution;
    // 抽样输入指纹取自「调整前」的模型输入：记忆侧与基线侧在同一决策点必然得到同一指纹，
    // 因此同一模拟决策拿到同一 roll，不受前一分支走了几步影响。
    const inputKey = hashDecisionInput(encoded.input);
    const roll = sampling.source.roll({
      round: sampling.round,
      step: steps,
      playerId: current.id,
      inputKey
    });
    sampling.onDecisionSample?.({ round: sampling.round, step: steps, playerId: current.id, inputKey, roll });
    const choice = pickDistributionAction(adjusted, roll);
    if (!applyAction(game, current.id, choice)) return { ok: false, reason: 'engine-rejected' };
    advanceAfterAction(game);
    steps++;
    if (steps > config.maxSimulationActions) return { ok: false, reason: 'decision-error' };
  }
  return { ok: true };
}

function mean(values: readonly number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

export async function searchTalibusAction(args: TalibusSearchArgs): Promise<TalibusSearchResult> {
  const startedAt = performance.now();
  const config: TalibusSearchConfig = { ...DEFAULT_TALIBUS_PLUS_CONFIG, ...args.config };
  const deadline = config.timeLimitMs === undefined
    ? Number.POSITIVE_INFINITY
    : startedAt + Math.max(0, config.timeLimitMs);
  const deadlineReached = () => args.signal?.aborted || performance.now() >= deadline;
  const original = { ...args.original };
  const memory: OpponentMemorySearchContext | undefined =
    args.opponentMemory && typeof args.currentHand === 'number'
      ? {
          searcherId: args.playerId,
          memory: args.opponentMemory,
          currentHand: args.currentHand,
          tuning: { ...DEFAULT_OPPONENT_MEMORY_TUNING, ...args.memoryTuning },
          usage: {
            adjustments: 0,
            shifted: 0,
            opponents: new Set<number>(),
            references: new Map<string, TalibusMemoryReference>()
          }
        }
      : undefined;
  const finish = (
    status: TalibusSearchStatus,
    reason?: TalibusSearchReason,
    action: TalibusActionChoice = original,
    samples = 0,
    candidates?: TalibusSearchCandidateSummary[]
  ): TalibusSearchResult => {
    const finishedAt = performance.now();
    if (args.signal?.aborted || finishedAt >= deadline) {
      status = 'skipped';
      reason = 'timeout';
      action = original;
    }
    return {
      status,
      ...(reason ? { reason } : {}),
      action: { ...action },
      original: { ...original },
      changed: action.action !== original.action || action.amount !== original.amount,
      samples,
      durationMs: finishedAt - startedAt,
      ...(candidates ? { candidates } : {}),
      ...(memory
        ? {
            memory: {
              adjustments: memory.usage.adjustments,
              shifted: memory.usage.shifted,
              opponents: [...memory.usage.opponents].sort((left, right) => left - right),
              references: [...memory.usage.references.values()].sort(
                (left, right) =>
                  left.playerId - right.playerId ||
                  left.phase.localeCompare(right.phase) ||
                  left.stat.localeCompare(right.stat)
              )
            }
          }
        : {})
    };
  };

  const actor = args.snapshot.players.find(player => player.id === args.playerId);
  if (!actor || actor.cards.length !== 2 || args.snapshot.currentPlayerIndex >= args.snapshot.players.length
    || args.snapshot.players[args.snapshot.currentPlayerIndex]?.id !== args.playerId
    || !['betting', 'flop', 'turn', 'river'].includes(args.snapshot.state)) {
    return finish('skipped', 'unsupported-state');
  }
  if (deadlineReached()) {
    return finish('skipped', 'timeout');
  }

  const visible = publicSnapshotOf(args.snapshot, args.playerId);
  const encoded = encodeTalibusDecision(visible, args.playerId, args.validActions);
  if (!encoded || encoded.actions.size === 0) return finish('skipped', 'unsupported-state');

  const candidates: TalibusActionChoice[] = [];
  for (const action of encoded.actions.values()) {
    if (candidates.some(candidate => candidate.action === action.action && candidate.amount === action.amount)) {
      continue;
    }
    candidates.push({ action: action.action, amount: action.amount });
  }
  const originalIndex = candidates.findIndex(candidate =>
    candidate.action === original.action && candidate.amount === original.amount);
  if (originalIndex < 0) return finish('skipped', 'unsupported-state');

  const opponents = activeOpponents(args.snapshot, args.playerId);
  const knownIds = [...actor.cards, ...args.snapshot.communityCards].map(cardId);
  if (knownIds.some(id => id === undefined) || new Set(knownIds).size !== knownIds.length
    || futureDealCount(args.snapshot.communityCards.length) < 0) {
    return finish('skipped', 'unsupported-state');
  }

  let base: GameStateManager;
  try {
    base = GameStateManager.fromSnapshot(visible);
  } catch {
    return finish('failed', 'decision-error');
  }
  const profits: number[][] = candidates.map(() => []);
  let completed = 0;
  let failure: Exclude<TalibusSearchReason, 'insufficient-samples'> | null = null;
  let timedOut = false;
  // 传了世界种子时走确定性派生抽样（配对复核要求两侧同决策点同 roll）；
  // 未传时保持路线一契约，继续从 args.random 取数。
  const rollSource = args.worldSeed === undefined
    ? legacyRollSource(args.random)
    : deterministicRollSource(args.worldSeed);

  for (let round = 0; round < Math.max(0, config.rounds); round++) {
    if (deadlineReached()) {
      timedOut = true;
      break;
    }
    const context: TalibusWorldContext = {
      round,
      snapshot: visible,
      playerId: args.playerId,
      knownCards: knownIds.map(id => cardFromId(id as number)),
      opponentIds: opponents.map(player => player.id)
    };
    let world: TalibusWorld | null;
    try {
      // 传了世界种子时，每轮用「世界种子基数 + 轮次」新建独立随机流：发牌只取决于局面与轮次，
      // 不再与模拟行动共用一条流，一侧提前弃牌不会改变后续轮次的假想牌。
      // 未传时保持路线一契约：发牌继续从调用方注入的 random 流里取数。
      world = args.sampleWorld
        ? args.sampleWorld(context)
        : args.worldSeed === undefined
          ? sampleTalibusWorld({
              snapshot: visible,
              playerId: args.playerId,
              random: args.random,
              rangeMode: config.rangeMode
            })
          : sampleTalibusWorld({
              snapshot: visible,
              playerId: args.playerId,
              seed: seedFrom(args.worldSeed, round, args.playerId),
              rangeMode: config.rangeMode
            });
      if (world) args.onWorld?.(round, world);
    } catch {
      failure = 'decision-error';
      break;
    }
    if (!world) {
      failure = 'unsupported-state';
      break;
    }
    const validated = validateWorld(world, visible, opponents, knownIds as number[]);
    if (!validated) {
      failure = 'unsupported-state';
      break;
    }

    const roundProfits: number[] = [];
    let roundComplete = true;
    try {
      for (const candidate of candidates) {
        if (deadlineReached()) {
          timedOut = true;
          roundComplete = false;
          break;
        }
        const simulation = base.createSimulationCopy({
          holeCards: new Map([
            [args.playerId, actor.cards],
            ...validated.holeCards
          ]),
          deck: validated.deck
        });
        const decisionChips = chipsOf(simulation, args.playerId);
        if (!applyAction(simulation, args.playerId, candidate)) {
          failure = 'engine-rejected';
          roundComplete = false;
          break;
        }
        advanceAfterAction(simulation);
        const outcome = await playToSettlement(
          simulation,
          args.infer,
          { round, source: rollSource, onDecisionSample: args.onDecisionSample },
          args.signal,
          config,
          deadline,
          memory
        );
        if (!outcome.ok) {
          if (outcome.reason === 'timeout') timedOut = true;
          else failure = outcome.reason;
          roundComplete = false;
          break;
        }
        settleShowdownHand(simulation);
        const gain = chipsOf(simulation, args.playerId) - decisionChips;
        if (!Number.isFinite(gain)) {
          failure = 'decision-error';
          roundComplete = false;
          break;
        }
        roundProfits.push(gain);
      }
    } catch {
      failure = 'decision-error';
      roundComplete = false;
    }
    if (!roundComplete) break;
    if (deadlineReached()) {
      timedOut = true;
      break;
    }
    for (const [index, gain] of roundProfits.entries()) profits[index].push(gain);
    completed++;
  }

  const samples = completed;
  const summaries: TalibusSearchCandidateSummary[] = candidates.map((candidate, index) => ({
    action: candidate.action,
    amount: candidate.amount,
    averageProfit: mean(profits[index]),
    samples: profits[index].length
  }));
  const summariesOrUndefined = samples > 0 ? summaries : undefined;

  // 超时是整段搜索未完成的信号：即使已经攒够完整轮次，也不能拿被截断的样本来改选。
  if (timedOut || deadlineReached()) {
    return finish('skipped', 'timeout', original, samples, summariesOrUndefined);
  }
  if (failure === 'unsupported-state') return finish('skipped', 'unsupported-state', original, samples);
  if (failure) return finish('failed', failure, original, samples, summariesOrUndefined);
  if (samples < config.minSamples) {
    return finish('skipped', 'insufficient-samples', original, samples, summariesOrUndefined);
  }

  const averages = summaries.map(summary => summary.averageProfit);
  let bestIndex = 0;
  for (let index = 1; index < averages.length; index++) {
    if (averages[index] > averages[bestIndex]) bestIndex = index;
  }
  const advantage = averages[bestIndex] - averages[originalIndex];
  let changed = false;
  if (bestIndex !== originalIndex && advantage > config.advantageThreshold) {
    const batchSize = Math.max(1, Math.floor(config.batchSize));
    const batches = Math.floor(samples / batchSize);
    let winningBatches = 0;
    for (let batch = 0; batch < batches; batch++) {
      const start = batch * batchSize;
      const end = start + batchSize;
      if (mean(profits[bestIndex].slice(start, end)) > mean(profits[originalIndex].slice(start, end))) {
        winningBatches++;
      }
    }
    const ratio = batches > 0 ? winningBatches / batches : 0;
    changed = ratio >= config.batchWinRatio;
  }

  return finish(changed ? 'changed' : 'kept', undefined, changed ? candidates[bestIndex] : original, samples, summaries);
}
