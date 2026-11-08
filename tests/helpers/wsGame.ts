import { WebSocket, type ClientOptions } from 'ws';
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
