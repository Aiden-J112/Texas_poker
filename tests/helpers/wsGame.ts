import { WebSocket, type ClientOptions } from 'ws';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPokerServer } from '../../server/createPokerServer';

// WebSocket I/O still needs real time when a test advances the server's clock manually.
const realSetTimeout = setTimeout;

export class GameClient {
  readonly messages: any[] = [];

  private constructor(readonly ws: WebSocket) {
    ws.on('message', data => this.messages.push(JSON.parse(data.toString())));
  }

  static async connect(url: string, options?: ClientOptions) {
    const client = new GameClient(new WebSocket(url, options));
    await new Promise<void>((resolve, reject) => {
      client.ws.once('open', resolve);
      client.ws.once('error', reject);
    });
    return client;
  }

  send(message: object) {
    this.ws.send(JSON.stringify(message));
  }

  async waitFor(predicate: (message: any) => boolean, after = 0) {
    const deadline = performance.now() + 3000;
    while (performance.now() < deadline) {
      const found = this.messages.slice(after).find(predicate);
      if (found) return found;
      await new Promise(resolve => realSetTimeout(resolve, 5));
    }
    throw new Error(`Timed out waiting for a WebSocket message; received ${JSON.stringify(this.messages.slice(after))}`);
  }

  latestState() {
    return this.messages.filter(message => message.type === 'game_state').at(-1)?.state;
  }
}

export async function startWsGame(options: Parameters<typeof createPokerServer>[0] = {}) {
  const poker = createPokerServer(options);
  await new Promise<void>(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const address = poker.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test server address');
  return { ...poker, url: `ws://127.0.0.1:${address.port}/ws` };
}

export interface DriveOptions {
  /** 最多推进多少次行动，防止死循环。 */
  maxSteps?: number;
  /** 每次行动之间的轮询间隔。 */
  intervalMs?: number;
  /** 返回 true 时停止推进（例如已完成目标手数或出现摊牌）。 */
  stop?: () => boolean;
  /** 每次轮到可行动的真人时调用；默认过牌或跟注。 */
  act?: (state: any) => 'fold' | 'check' | 'call' | 'raise';
}

/**
 * 驱动一桌里「当前能行动的那个客户端」执行动作。
 *
 * 联机牌桌的真人不一定是房主，固定只驱动 host 会让牌局停在另一位的行动位；
 * 多真人场景统一走这里。已经对同一行动点发过动作时跳过，避免重复提交。
 */
export async function driveHumans(clients: GameClient[], options: DriveOptions = {}) {
  const maxSteps = options.maxSteps ?? 900;
  const intervalMs = options.intervalMs ?? 5;
  const stop = options.stop ?? (() => false);
  const pickAction = options.act ?? ((state: any) =>
    (state.humanValidActions.includes('check') ? 'check' : 'call'));
  let sentTurn: string | undefined;

  for (let step = 0; step < maxSteps; step++) {
    if (stop()) return true;
    const views = clients.map(client => client.latestState());
    const acting = views.findIndex(state => state?.canHumanAct);
    if (acting >= 0) {
      const state = views[acting];
      const turn = `${state.handNumber}:${state.stage}:${state.currentPlayerId}`;
      if (turn !== sentTurn) {
        sentTurn = turn;
        clients[acting].send({ type: 'player_action', action: pickAction(state) });
      }
    }
    await sleep(intervalMs);
  }
  return stop();
}

