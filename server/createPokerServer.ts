import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { createPokerHub, type HubTransport } from './pokerHub';
import { createTalibusServerRuntime } from './talibusRuntime';

export type { TalibusDecisionEvent } from './pokerHub';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * 电脑联机服务：把牌局 Hub 接到 Node 的 HTTP + `ws` 传输上。
 *
 * Hub 本身与传输无关，同一份裁决代码也被 APK 房主使用；
 * 这里只负责静态托管、WebSocket 握手、心跳与进程级关闭。
 */
export const createPokerServer = (options: Parameters<typeof createPokerHub>[0] = {}) => {
  const talibusRuntime = createTalibusServerRuntime();
  const hub = createPokerHub({ ...options, infer: options.infer ?? talibusRuntime.infer });

  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const distDir = path.resolve(__dirname, '../dist');
  app.use(express.static(distDir));
  app.get('*', (req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });

  /** 每个 WebSocket 连接对应一个 Hub 连接；断开即走 Hub 的掉线保座路径。 */
  const connectionsBySocket = new Map<WebSocket, ReturnType<typeof hub.attachConnection>>();

  wss.on('connection', ws => {
    const transport: HubTransport = {
      isOpen: () => ws.readyState === WebSocket.OPEN,
      send: data => {
        if (ws.readyState === WebSocket.OPEN) ws.send(data);
      },
      close: () => ws.close()
    };
    const connection = hub.attachConnection(transport);
    connectionsBySocket.set(ws, connection);

    ws.on('pong', () => {
      connection.awaitingPong = false;
    });

    ws.on('message', message => {
      hub.handleMessage(connection, message.toString());
    });

    ws.on('close', () => {
      connectionsBySocket.delete(ws);
      hub.detachConnection(connection);
    });
  });

  // 网络中断可能不触发 close 事件，靠心跳把死连接踢掉，再由 close 走保座路径。
  const heartbeat = setInterval(() => {
    for (const [ws, connection] of connectionsBySocket) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (connection.awaitingPong) {
        ws.terminate();
        continue;
      }
      connection.awaitingPong = true;
      ws.ping();
    }
  }, options.heartbeatIntervalMs ?? 15_000);
  heartbeat.unref();
  wss.once('close', () => clearInterval(heartbeat));

  return {
    server,
    close: async () => {
      clearInterval(heartbeat);
      hub.close();
      await Promise.all([
        new Promise<void>((resolve, reject) => wss.close(error => error ? reject(error) : resolve())),
        new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        talibusRuntime.close()
      ]);
    }
  };
};
