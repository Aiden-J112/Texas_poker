import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { TalibusDecisionEvent } from '../server/createPokerServer';
import { AIDecisionService } from '../src/app/ai/engine/AIDecisionService';
import type { TalibusInference, TalibusModelInput } from '../src/app/ai/talibus/policy';
import { GameClient, startWsGame } from './helpers/wsGame';

type PokerOptions = NonNullable<Parameters<typeof startWsGame>[0]>;

function policyOutput(...slots: number[]) {
  const output = new Float32Array(13);
  for (const slot of slots) output[slot] = 1;
  return output;
}

function deferredInference() {
  type Request = { input: TalibusModelInput; signal: AbortSignal; resolve: (output: Float32Array) => void };
  const pending: Request[] = [];
  const infer: TalibusInference = (input, signal) => new Promise(resolve => pending.push({ input, signal, resolve }));
  const next = async () => {
    const deadline = performance.now() + 2000;
    while (!pending.length && performance.now() < deadline) await sleep(5);
    const request = pending.shift();
    assert.ok(request, 'a computer player requested an inference');
    return request;
  };
  return { infer, next };
}

async function withTable(options: PokerOptions, seatCount: number, run: (table: Awaited<ReturnType<typeof joinTable>>) => Promise<void>) {
  const poker = await startWsGame({ stageTransitionDelayMs: 10, ...options });
  const originalRandom = Math.random;
  Math.random = () => 0.999999;
  try {
    await run(await joinTable(poker.url, seatCount));
  } finally {
    Math.random = originalRandom;
    await poker.close();
  }
}

async function joinTable(url: string, seatCount: number) {
  const host = await GameClient.connect(url);
  const guest = await GameClient.connect(url);
  host.send({ type: 'create_room', seatCount, botCount: seatCount - 2, botProfiles: Array.from({ length: seatCount - 2 }, () => 'talibus') });
  const joined = await host.waitFor(message => message.type === 'room_joined');
  guest.send({ type: 'join_room', code: joined.code });
  const guestJoined = await guest.waitFor(message => message.type === 'room_joined');
  return { host, guest, joined, guestJoined };
}

const actor = async (client: GameClient, after = 0) => (await client.waitFor(message =>
  message.type === 'game_state' && message.state.canHumanAct, after)).state;

const action = (client: GameClient, type: string, amount?: number) =>
  client.send({ type: 'player_action', action: type, amount });

{
  const originalDecide = AIDecisionService.prototype.decideAction;
  AIDecisionService.prototype.decideAction = function (...args) {
    return { ...originalDecide.apply(this, args), action: 'raise', amount: 1 };
  };
  const events: TalibusDecisionEvent[] = [];
  try {
    await withTable({
      talibus: { infer: async () => { throw new Error('model failed to load'); } },
      onTalibusDecision: event => events.push(event)
    }, 3, async ({ host, guest }) => {
      host.send({ type: 'start_game' });
      await actor(host);
      action(host, 'call');
      await actor(guest);
      const cursor = host.messages.length;
      action(guest, 'call');
      const advanced = await host.waitFor(message => message.type === 'game_state' &&
        message.state.stage === 'flop', cursor);
      assert.equal(advanced.state.pot, 30);
      assert.deepEqual(events.map(({ source, action, amount, ...event }) => ({
        source, action, amount, reason: 'reason' in event ? event.reason : undefined
      })), [{ source: 'safe-fallback', action: 'check', amount: 0, reason: 'model-unavailable' }]);
    });
  } finally {
    AIDecisionService.prototype.decideAction = originalDecide;
  }
}

{
  const model = deferredInference();
  const events: TalibusDecisionEvent[] = [];
  await withTable({ talibus: { infer: model.infer, timeoutMs: 1000 }, onTalibusDecision: event => events.push(event) }, 6,
    async ({ host, guest, joined, guestJoined }) => {
      host.send({ type: 'start_game' });
      const first = await model.next();
      const opening = (await host.waitFor(message => message.type === 'game_state')).state;
      const before = host.messages.length;
      host.send({ type: 'start_game', handNumber: opening.handNumber });
      host.send({ type: 'player_action', action: 'call' });
      await host.waitFor(message => message.type === 'error' && message.message === 'Not your turn.', before);
      assert.equal(host.messages.slice(before).filter(message => message.type === 'error').length, 2);

      guest.send({ type: 'leave_room', membershipId: guestJoined.membershipId });
      await guest.waitFor(message => message.type === 'room_left');
      const replacement = await model.next();
      assert.ok(first.signal.aborted, 'a forced fold supersedes the pending decision even when the actor is unchanged');
      first.resolve(policyOutput(7));
      replacement.resolve(policyOutput(2));
      const nextBot = await model.next();
      const applied = (await host.waitFor(message => message.type === 'game_state' &&
        message.state.currentPlayerId !== opening.currentPlayerId, before)).state;
      assert.equal(applied.pot, 25, 'only the replacement call is charged');
      assert.deepEqual(events.map(({ playerId, action }) => [playerId, action]), [[opening.currentPlayerId, 'call']]);

      host.send({ type: 'leave_room', membershipId: joined.membershipId });
      await host.waitFor(message => message.type === 'room_left', before);
      assert.ok(nextBot.signal.aborted);
      const reopenAt = host.messages.length;
      host.send({ type: 'create_room', seatCount: 4, botCount: 3, botProfiles: ['talibus', 'talibus', 'talibus'] });
      const reopened = await host.waitFor(message => message.type === 'room_joined', reopenAt);
      assert.equal(reopened.code, joined.code, 'the fixed random source reuses the closed room code');
      host.send({ type: 'start_game' });
      await model.next();
      const reopenedHand = (await host.waitFor(message => message.type === 'game_state', reopenAt)).state;
      nextBot.resolve(policyOutput(7));
      await sleep(40);
      assert.equal(events.length, 1, 'a closed room cannot commit a late decision');
      assert.equal(host.messages.slice(reopenAt).filter(message => message.type === 'game_state').length, 1);
      assert.ok(reopenedHand.handNumber > opening.handNumber);
      assert.equal(reopenedHand.pot, 15);
    });
}

{
  const model = deferredInference();
  const events: TalibusDecisionEvent[] = [];
  await withTable({ talibus: { infer: model.infer, timeoutMs: 40 }, onTalibusDecision: event => events.push(event) }, 3,
    async ({ host, guest }) => {
      host.send({ type: 'start_game' });
      await actor(host);
      action(host, 'call');
      await actor(guest);
      const before = host.messages.length;
      action(guest, 'call');
      const late = await model.next();
      const afterFallback = (await host.waitFor(message => message.type === 'game_state' &&
        (message.state.stage !== 'pre-flop' || message.state.pot > 30), before)).state;
      assert.ok(late.signal.aborted);
      assert.equal(events.length, 1);
      assert.equal(events[0].source, 'jax-fallback');
      assert.equal(events[0].reason, 'timeout');
      const cursor = host.messages.length;
      late.resolve(policyOutput(7));
      await sleep(15);
      assert.equal(events.length, 1, 'a late model reply after the timeout cannot apply a second action');
      assert.equal(host.latestState().pot, afterFallback.pot);
      assert.ok(host.messages.slice(cursor).every(message => message.type !== 'game_state' || message.state.pot === afterFallback.pot));
    });
}

{
  let raised = false;
  let shortMask: number[] | undefined;
  const model = deferredInference();
  let pauseSecondHand = false;
  const infer: TalibusInference = async (input, signal) => {
    if (pauseSecondHand) return model.infer(input, signal);
    if (!raised) {
      raised = true;
      return policyOutput(7); // Big blind raises the limped 10 to 20.
    }
    if (input.features[104] === 1) {
      shortMask = [...input.actionMask];
      return policyOutput(2, 7); // The attempted raise weight must be ignored after the short all-in.
    }
    return policyOutput(input.actionMask[1] ? 1 : 2);
  };
  const events: TalibusDecisionEvent[] = [];
  await withTable({ initialChips: [1000, 27, 1000], talibus: { infer, random: () => 0.9999 }, onTalibusDecision: event => events.push(event) }, 3,
    async ({ host, guest, joined, guestJoined }) => {
      host.send({ type: 'start_game' });
      await actor(host);
      let hostCursor = host.messages.length;
      action(host, 'call');
      await actor(guest);
      let guestCursor = guest.messages.length;
      action(guest, 'call');
      const facingRaise = (await host.waitFor(message => message.type === 'game_state' &&
        message.state.canHumanAct && message.state.currentBet === 20, hostCursor)).state;
      assert.equal(facingRaise.currentBet, 20);
      hostCursor = host.messages.length;
      action(host, 'call');
      const facingShortRaise = (await guest.waitFor(message => message.type === 'game_state' &&
        message.state.canHumanAct && message.state.currentBet === 20, guestCursor)).state;
      assert.equal(facingShortRaise.currentBet, 20);
      guestCursor = guest.messages.length;
      action(guest, 'raise', 7);
      const afterShort = (await host.waitFor(message => message.type === 'game_state' &&
        message.state.canHumanAct && message.state.currentBet === 27, hostCursor)).state;
      assert.equal(afterShort.currentBet, 27);
      assert.deepEqual(afterShort.humanValidActions, ['fold', 'call']);
      assert.deepEqual(shortMask, [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      assert.equal(events.at(-1)?.action, 'call');

      hostCursor = host.messages.length;
      action(host, 'call');
      for (const stage of ['flop', 'turn', 'river']) {
        const waiting = (await host.waitFor(message => message.type === 'game_state' &&
          message.state.stage === stage && message.state.canHumanAct, hostCursor)).state;
        hostCursor = host.messages.length;
        assert.equal(waiting.currentPlayerId, joined.playerId);
        action(host, stage === 'flop' ? 'raise' : 'check', stage === 'flop' ? 10 : undefined);
      }
      const settled = (await host.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown', hostCursor)).state;
      assert.deepEqual(settled.showdownSummary.pots.map((pot: any) => pot.amount), [81, 20]);
      assert.deepEqual(settled.players.map((player: any) => player.chips), [1064, 0, 963]);
      assert.ok(events.every(event => event.source === 'talibus'));
      await guest.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown', guestCursor);

      pauseSecondHand = true;
      guestCursor = guest.messages.length;
      host.send({ type: 'start_game', handNumber: settled.handNumber });
      const stale = await model.next();
      const watching = (await guest.waitFor(message => message.type === 'game_state' && message.state.handNumber > settled.handNumber, guestCursor)).state;
      const spectator = watching.players.find((player: any) => player.id === guestJoined.playerId);
      assert.equal(spectator.isSittingOut, true);
      assert.deepEqual(spectator.cards, []);
      guest.send({ type: 'leave_room', membershipId: guestJoined.membershipId });
      await guest.waitFor(message => message.type === 'room_left');
      const replacement = await model.next();
      assert.ok(stale.signal.aborted, 'zero-chip departure also supersedes and re-drives the current bot');
      stale.resolve(policyOutput(7));
      replacement.resolve(policyOutput(2));
      const next = (await host.waitFor(message => message.type === 'game_state' &&
        message.state.handNumber === watching.handNumber && message.state.canHumanAct, hostCursor)).state;
      assert.equal(next.handNumber, watching.handNumber);
      assert.equal(next.pot, 20);
    });
}

// 规则型档位（简单／Jax）的房间从不调用模型。
// 建房不传档位时走大厅缺省（普通 Talibus），属于模型档位，因此不在这一组里。
for (const profile of ['simple', 'jax'] as const) {
  let talibusCalls = 0;
  let talibusEvents = 0;
  const poker = await startWsGame({
    stageTransitionDelayMs: 10,
    talibus: { infer: async () => { talibusCalls += 1; return policyOutput(2); } },
    onTalibusDecision: () => { talibusEvents += 1; }
  });
  try {
    const host = await GameClient.connect(poker.url);
    host.send({ type: 'create_room', seatCount: 2, botCount: 1, botProfiles: profile ? [profile] : undefined });
    // 未指定档位时建房走大厅缺省（普通 Talibus），不是协议补齐的 simple。
    const expected = profile ?? 'talibus';
    const joined = await host.waitFor(message => message.type === 'room_joined');
    assert.deepEqual(joined.botProfiles, [expected]);
    host.send({ type: 'start_game' });
    const opening = await actor(host);
    const nextProfile = expected === 'simple' ? 'jax' : 'simple';
    const lockCursor = host.messages.length;
    host.send({ type: 'configure_room', seatCount: 2, botCount: 1, botProfiles: [nextProfile] });
    const locked = await host.waitFor(message => message.type === 'error', lockCursor);
    assert.match(locked.message, /档位保持不变/);
    assert.deepEqual(host.latestState().botProfiles, [expected], 'the table keeps its locked profiles');

    const cursor = host.messages.length;
    action(host, 'call');
    const advanced = await host.waitFor(message => message.type === 'game_state' &&
      (message.state.stage !== 'pre-flop' || message.state.currentBet > opening.currentBet), cursor);
    assert.deepEqual(advanced.state.botProfiles, [expected]);
    if (advanced.state.stage !== 'showdown') {
      await actor(host, host.messages.indexOf(advanced));
      action(host, 'fold');
    }
    const settled = (await host.waitFor(message => message.type === 'game_state' && message.state.stage === 'showdown', cursor)).state;
    const next = host.messages.length;
    host.send({ type: 'start_game', handNumber: settled.handNumber });
    const newHand = (await host.waitFor(message => message.type === 'game_state' && message.state.handNumber > settled.handNumber, next)).state;
    assert.deepEqual(newHand.botProfiles, [expected], 'profiles stay unchanged in later hands');
    assert.equal(talibusCalls, 0, 'rule-based rooms never call the model');
    assert.equal(talibusEvents, 0, 'rule-based rooms emit no Talibus decisions');
  } finally {
    await poker.close();
  }
}

console.log('PASS Talibus WS timeout, late reply, duplicate start, guest leave, room close, short all-in, side pot and seated spectator');
console.log('PASS WS explicit simple/Jax profiles and the started-room profile lock');
