import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { basename } from 'node:path';
import { createTalibusServerRuntime } from '../server/talibusRuntime';
import { AIDecisionService, type AIAction } from '../src/app/ai/engine/AIDecisionService';
import { TALIBUS_MODEL_PATH } from '../src/app/ai/talibus/modelContract.js';
import type { TalibusInference } from '../src/app/ai/talibus/policy';
import { GameStateManager } from '../src/app/services/GameStateManager';
import type { Card, GameStateSnapshot } from '../src/app/types/gameTypes';
import { settleBenchmarkHand } from './bot-benchmark-table';

const policies = ['legacy', 'talibus', 'jax'] as const;
type Policy = typeof policies[number];
type Move = { action: AIAction; amount: number };
const blinds = { small: 5, big: 10 };
const startingChips = 1000;
const seed = 'texas-poker-16-v1';
const actionLimit = 512;

function byPolicy<T>(create: (policy: Policy) => T): Record<Policy, T> {
  return { legacy: create('legacy'), talibus: create('talibus'), jax: create('jax') };
}

function seededRandom(scope: string): () => number {
  let value = createHash('sha256').update(scope).digest().readUInt32LE();
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(value ^ (value >>> 15), value | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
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

function createStats() {
  return {
    decisionsMs: [] as number[],
    illegalProposals: 0,
    engineRejected: 0,
    safeActions: 0,
    modelActions: 0,
    talibusFallbacks: {} as Record<string, number>,
    jaxEquity: {} as Record<string, number>,
    jaxCollisionFallbacks: 0
  };
}

function count(counts: Record<string, number>, reason: string) {
  counts[reason] = (counts[reason] ?? 0) + 1;
}

function createTable(lineup: readonly Policy[], stacks: readonly number[], stats: Record<Policy, ReturnType<typeof createStats>>) {
  const game = new GameStateManager({ blinds, startingChips, minBet: blinds.big });
  for (const [id, chips] of stacks.entries()) {
    assert.ok(game.addPlayer({ id, chips, name: `Seat ${id}`, isAI: true }));
  }
  game.setDealer(stacks.length - 1);
  const services = byPolicy(policy => AIDecisionService.fromProfile('jax', -1, {
    ...(policy === 'legacy' ? { jaxEquity: 'legacy' } : {}),
    onJaxRangeDecision: ({ source, fallbackReason, collisionFallbacks }) => {
      count(stats[policy].jaxEquity, fallbackReason ? `${source}/${fallbackReason}` : source);
      stats[policy].jaxCollisionFallbacks += collisionFallbacks;
    }
  }));
  return { game, lineup, stats, services };
}

type Table = ReturnType<typeof createTable>;
type Totals = { seatHands: number; netChips: number };
const emptyTotals = () => ({ seatHands: 0, netChips: 0 });
const cardLabels = (cards: readonly Card[]) => cards.map(({ rank, suit }) => `${rank}${suit[0]}`);

async function playHand(table: Table, scope: string, infer: TalibusInference) {
  const { game, lineup, stats, services } = table;
  const initial = game.getPlayers().map(player => player.chips);
  assert.ok(withRandom(seededRandom(`${scope}/deck`), () => game.startGame()));
  const opened = game.getSnapshot();
  const dealt = opened.players.map(player => cardLabels(player.cards));
  assert.equal(dealt.flat().length, 2 * initial.filter(chips => chips > 0).length);
  assert.ok(opened.players.every(player => player.cards.length === (initial[player.id] > 0 ? 2 : 0)));
  const actions: unknown[] = [];
  const turns = new Map<string, number>();
  for (const policy of policies) services[policy].beginHand(opened);

  while (game.getState() !== 'showdown') {
    if (game.isBettingRoundComplete()) {
      game.nextState();
      continue;
    }
    assert.ok(actions.length < actionLimit, `${scope} exceeded ${actionLimit} actions`);
    const full = game.getSnapshot();
    const player = full.players[full.currentPlayerIndex];
    const policy = lineup[player.id];
    const service = services[policy];
    const summary = stats[policy];
    const valid = game.getValidActions(player.id);
    assert.ok(valid.length, `${scope} has no legal actions for seat ${player.id}`);
    const visible: GameStateSnapshot = {
      ...full,
      players: full.players.map(seat => seat.id === player.id ? seat : { ...seat, cards: [] })
    };
    const turn = `${full.state}/${player.id}`;
    const occurrence = (turns.get(turn) ?? 0) + 1;
    turns.set(turn, occurrence);
    const random = seededRandom(`${scope}/action/${turn}/${occurrence}`);
    const jax = () => withRandom(random, () => service.decideAction(visible, player.id, valid));
    const started = performance.now();
    // No other table or decision runs concurrently. The fallback uses the same
    // decision RNG, even when the worker replies asynchronously.
    let talibus;
    if (policy === 'talibus') {
      const original = Math.random;
      Math.random = random;
      try {
        talibus = await service.decideBotAction(visible, player.id, valid, { infer, random });
      } finally {
        Math.random = original;
      }
    }
    const proposed: Move = talibus ?? jax();
    let applied: Move = proposed;
    let model = talibus?.source === 'talibus';
    let fallback = talibus && talibus.source !== 'talibus' ? talibus.reason : undefined;

    const tryApply = (move: Move) => {
      const toCall = Math.max(0, full.currentBet - player.chipsInPot);
      const maxRaise = player.chips - toCall;
      const legalSize = move.action === 'raise'
        ? Number.isSafeInteger(move.amount) && move.amount >= Math.min(full.lastRaiseSize, maxRaise) &&
          move.amount > 0 && move.amount <= maxRaise
        : move.amount === 0;
      if (!valid.includes(move.action) || !legalSize) {
        summary.illegalProposals++;
        return false;
      }
      const result = move.action === 'raise'
        ? game.raise(player.id, move.amount)
        : game[move.action](player.id);
      if (!result.success) summary.engineRejected++;
      return result.success;
    };
    if (!tryApply(proposed)) {
      const retry = model ? jax() : undefined;
      model = false;
      if (policy === 'talibus') fallback = 'engine-rejected';
      if (retry && tryApply(retry)) {
        applied = retry;
      } else {
        const action = valid.includes('check') ? 'check' : valid.includes('call') ? 'call' : 'fold';
        applied = { action, amount: 0 };
        assert.ok(tryApply(applied), `${scope} rejected safe action ${action}`);
        summary.safeActions++;
      }
    }
    summary.decisionsMs.push(performance.now() - started);
    if (model) summary.modelActions++;
    if (fallback) count(summary.talibusFallbacks, fallback);
    for (const observer of policies) services[observer].recordAction(full, player.id, applied.action);
    actions.push([player.id, full.state, proposed.action, proposed.amount, applied.action, applied.amount,
      model ? 'model' : fallback ?? policy]);
    if (!game.isBettingRoundComplete()) game.nextPlayer();
  }
  const board = cardLabels(game.getCommunityCards());
  const cardShowdown = game.getActiveInGamePlayers().length > 1;
  const layers = game.getPotBreakdown();
  settleBenchmarkHand(game);
  const final = game.getPlayers().map(player => player.chips);
  assert.equal(final.reduce((total, chips) => total + chips, 0), initial.reduce((total, chips) => total + chips, 0));
  const totals = byPolicy(emptyTotals);
  for (const [id, chips] of initial.entries()) {
    totals[lineup[id]].seatHands += Number(chips > 0);
    totals[lineup[id]].netChips += final[id] - chips;
  }
  return {
    lineup, initial, final, dealer: opened.players.find(player => player.isDealer)?.id,
    dealt, board, actions, cardShowdown, layers, totals
  };
}

function createSettlementCounts() {
  return { cardShowdowns: 0, handsWithMultipleContestedLayers: 0, handsWithUncalledReturns: 0 };
}

function countSettlement(counts: ReturnType<typeof createSettlementCounts>, hand: Awaited<ReturnType<typeof playHand>>) {
  counts.cardShowdowns += Number(hand.cardShowdown);
  counts.handsWithMultipleContestedLayers += Number(hand.layers.filter(layer => !layer.isUncalled).length > 1);
  counts.handsWithUncalledReturns += Number(hand.layers.some(layer => layer.isUncalled));
}

function bb100({ netChips, seatHands }: Totals) {
  return seatHands ? 100 * netChips / (blinds.big * seatHands) : null;
}

function standardDeviation(samples: number[]) {
  if (samples.length < 2) return null;
  const mean = samples.reduce((total, sample) => total + sample, 0) / samples.length;
  return Math.sqrt(samples.reduce((total, sample) => total + (sample - mean) ** 2, 0) / (samples.length - 1));
}

function summarize(
  stats: Record<Policy, ReturnType<typeof createStats>>,
  samples: Record<Policy, Totals>[],
  excludeFirstDecision: boolean
) {
  return byPolicy(policy => {
    const series = samples.map(sample => sample[policy]);
    const total = series.reduce((sum, sample) => ({
      seatHands: sum.seatHands + sample.seatHands,
      netChips: sum.netChips + sample.netChips
    }), emptyTotals());
    const { decisionsMs, ...counts } = stats[policy];
    const warm = decisionsMs.slice(excludeFirstDecision ? 1 : 0).sort((a, b) => a - b);
    const percentile = (fraction: number) => warm[Math.ceil(warm.length * fraction) - 1] ?? null;
    const fallbackCount = Object.values(counts.talibusFallbacks).reduce((sum, amount) => sum + amount, 0);
    const decisions = decisionsMs.length;
    const rangeEvaluations = Object.values(counts.jaxEquity).reduce((sum, amount) => sum + amount, 0);
    const uniformEvaluations = Object.entries(counts.jaxEquity).reduce((sum, [source, amount]) =>
      source.startsWith('uniform/') ? sum + amount : sum, 0);
    if (policy === 'talibus') assert.equal(counts.modelActions + fallbackCount, decisions);
    return {
      ...total, bb100: bb100(total),
      sampleSdBB100: standardDeviation(series.map(bb100).filter((rate): rate is number => rate !== null)),
      decisions, ...counts,
      talibusFallbackRate: policy === 'talibus' && decisions ? fallbackCount / decisions : null,
      jaxUniformRate: rangeEvaluations ? uniformEvaluations / rangeEvaluations : null,
      firstDecisionMs: decisionsMs[0] ?? null,
      warmDecisions: warm.length,
      p50Ms: percentile(0.50), p95Ms: percentile(0.95)
    };
  });
}

function addTotals(total: Record<Policy, Totals>, hand: Record<Policy, Totals>) {
  for (const policy of policies) {
    total[policy].netChips += hand[policy].netChips;
    total[policy].seatHands += hand[policy].seatHands;
  }
}

async function describeAssets() {
  const model = new URL(`../public/${TALIBUS_MODEL_PATH}`, import.meta.url);
  const onnxModule = new URL(import.meta.resolve('onnxruntime-web/wasm'));
  const wasmLoader = new URL('./ort-wasm-simd-threaded.mjs', onnxModule);
  const wasm = new URL('./ort-wasm-simd-threaded.wasm', onnxModule);
  const worker = new URL('../server/talibus.worker.js', import.meta.url);
  const modelContract = new URL('../src/app/ai/talibus/modelContract.js', import.meta.url);
  const { version } = JSON.parse(await readFile(new URL('../package.json', onnxModule), 'utf8')) as { version: string };
  const assets = await Promise.all([model, onnxModule, wasmLoader, wasm, worker, modelContract].map(async url => ({
    file: basename(url.pathname),
    bytes: (await stat(url)).size,
    sha256: createHash('sha256').update(await readFile(url)).digest('hex')
  })));
  return { onnxRuntimeWebVersion: version, files: assets, bytes: assets.reduce((sum, asset) => sum + asset.bytes, 0) };
}

function option(name: string, defaultValue: number) {
  const argument = process.argv.slice(2).find(value => value.startsWith(`--${name}=`));
  const value = argument ? Number(argument.slice(name.length + 3)) : defaultValue;
  assert.ok(Number.isSafeInteger(value) && value > 0, `--${name} must be a positive integer`);
  return value;
}

const fixedDeals = option('fixed-deals', 12);
const carryMaxHands = option('carry-max-hands', 100);
const fixedStats = byPolicy(createStats);
const carryStats = byPolicy(createStats);
const baselineRssBytes = process.memoryUsage.rss();
const runtime = createTalibusServerRuntime();
const digest = createHash('sha256');
let firstInference: { ms: number; rssBytes: number; succeeded: boolean } | undefined;
const infer: TalibusInference = async (input, signal) => {
  if (firstInference) return runtime.infer(input, signal);
  const started = performance.now();
  let succeeded = false;
  try {
    const output = await runtime.infer(input, signal);
    succeeded = true;
    return output;
  } finally {
    firstInference = { ms: performance.now() - started, rssBytes: process.memoryUsage.rss(), succeeded };
  }
};

const fixedSamples = [];
const fixedSettlements = createSettlementCounts();
const fixedLineups = [
  ['legacy', 'talibus', 'jax', 'legacy', 'talibus', 'jax'],
  ['legacy', 'jax', 'talibus', 'legacy', 'jax', 'talibus']
].flatMap(order => [0, 1, 2].map(offset => [...order.slice(offset), ...order.slice(0, offset)] as Policy[]));
const fixedStacks = Array<number>(6).fill(startingChips);
const carryStacks = [1000, 1000, 1000, 70, 250, 30];
const carry = createTable(fixedLineups[0], carryStacks, carryStats);
const carrySamples = [];
const carrySettlements = createSettlementCounts();
const carryHandsBySeats: Record<string, number> = {};
const eliminations: { hand: number; seat: number; policy: Policy }[] = [];
try {
  for (let deal = 1; deal <= fixedDeals; deal++) {
    const scope = `${seed}/fixed/${deal}`;
    const total = byPolicy(emptyTotals);
    let dealt: string[][] | undefined;
    let board: string[] = [];
    for (const lineup of fixedLineups) {
      const hand = await playHand(createTable(lineup, fixedStacks, fixedStats), scope, infer);
      dealt ??= hand.dealt;
      assert.deepEqual(hand.dealt, dealt);
      const commonCards = Math.min(board.length, hand.board.length);
      assert.deepEqual(hand.board.slice(0, commonCards), board.slice(0, commonCards));
      if (hand.board.length > board.length) board = hand.board;
      countSettlement(fixedSettlements, hand);
      digest.update(JSON.stringify(hand));
      addTotals(total, hand.totals);
    }
    assert.ok(policies.every(policy => total[policy].seatHands === 12));
    fixedSamples.push(total);
  }
  for (let handNumber = 1; handNumber <= carryMaxHands && carry.game.getHandStartAvailability().canStartHand; handNumber++) {
    const hand = await playHand(carry, `${seed}/carry/${handNumber}`, infer);
    carrySamples.push(hand.totals);
    countSettlement(carrySettlements, hand);
    count(carryHandsBySeats, String(hand.initial.filter(chips => chips > 0).length));
    for (const [seat, chips] of hand.initial.entries()) {
      if (chips > 0 && hand.final[seat] === 0) eliminations.push({ hand: handNumber, seat, policy: hand.lineup[seat] });
    }
    digest.update(JSON.stringify(hand));
  }
  const memory = {
    baselineRssBytes,
    endRssBytes: process.memoryUsage.rss(),
    peakRssKiB: process.resourceUsage().maxRSS
  };
  const nextHand = carry.game.getHandStartAvailability();
  assert.ok(firstInference?.succeeded && fixedStats.talibus.modelActions > 0, 'Fixed comparison requires real Talibus model actions');
  assert.ok(carryStats.talibus.modelActions > 0, 'Carry comparison requires real Talibus model actions');
  console.log(JSON.stringify({
    seed, replaySha256: digest.digest('hex'),
    environment: { platform: process.platform, release: release(), arch: process.arch, node: process.version, cpu: cpus()[0]?.model },
    blinds, assets: await describeAssets(), firstInference, memory,
    fixed: {
      independentDeals: fixedDeals, tableHands: fixedDeals * fixedLineups.length, lineups: fixedLineups,
      startStacks: fixedStacks, settlements: fixedSettlements, samplesByDeal: fixedSamples,
      policies: summarize(fixedStats, fixedSamples, true)
    },
    carry: {
      tableHands: carrySamples.length, maxHands: carryMaxHands, lineup: carry.lineup,
      startStacks: carryStacks, finalStacks: carry.game.getPlayers().map(player => player.chips),
      handsBySeats: carryHandsBySeats, eliminations, settlements: carrySettlements,
      stopReason: nextHand.startHandBlockedReason ?? 'hand-limit',
      policies: summarize(carryStats, carrySamples, false)
    }
  }, null, 2));
} finally {
  await runtime.close();
}
