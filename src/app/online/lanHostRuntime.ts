import { createPokerHub, type HubTransport } from '../../../server/pokerHub';
import { createTalibusBrowserRuntime } from '../ai/talibus/browserRuntime';
import {
  describeLanHostError,
  getLanHost,
  type LanHostHandle,
  type LanHostPlugin,
  type LanHostService
} from './lanHost';

/**
 * APK 房主：在 WebView 里跑牌局裁决，把原生 `LanHost` 的每条连接接成 Hub 的传输。
 *
 * 分工（见 docs/android-apk/online-reconnect-protocol.md）：
 * - 原生：监听端口、静态托管网页、收发 WebSocket 文本帧、NSD 房间号发现；
 * - 本模块：把收到的文本帧交给 `PokerHub`，再把 Hub 的回复写回同一客户端。
 * 原生层不解析任何牌局消息，因此规则只有一份。
 */

export interface LanHostStatus {
  port: number | null;
  urls: string[];
  roomCode: string | null;
  /** 启动失败时的可执行提示；成功时为 null。 */
  error: string | null;
}

export interface LanHostController {
  start(): Promise<LanHostHandle | null>;
  stop(): Promise<void>;
  publishRoom(roomCode: string, name: string): Promise<void>;
  discoverRooms(timeoutMs?: number): Promise<LanHostService[]>;
  status(): LanHostStatus;
}

const createLanHostController = (): LanHostController => {
  const plugin: LanHostPlugin | null = getLanHost();
  const talibusRuntime = createTalibusBrowserRuntime();
  let handle: LanHostHandle | null = null;
  let currentStatus: LanHostStatus = { port: null, urls: [], roomCode: null, error: null };
  const cleanup: Array<() => Promise<void>> = [];

  // clientId → Hub 连接；未入座的连接也在这里，掉线时统一摘掉。
  const hub = createPokerHub({
    infer: talibusRuntime.infer,
    onTalibusDecision: event => {
      // APK 内没有控制台，把决策留在内存里方便排查；不写盘。
      if (import.meta.env.DEV) console.info('[Talibus]', event);
    }
  });

  const connections = new Map<string, ReturnType<typeof hub.attachConnection>>();

  const attachClient = (clientId: string) => {
    if (connections.has(clientId)) return;
    const transport: HubTransport = {
      isOpen: () => connections.has(clientId),
      send: data => {
        // 断开后 Hub 可能仍持有句柄，写失败不应打断牌局。
        void plugin?.send({ clientId, data }).catch(() => {});
      },
      close: () => {
        cleanupClient(clientId);
        void plugin?.closeClient({ clientId }).catch(() => {});
      }
    };
    connections.set(clientId, hub.attachConnection(transport));
  };

  const cleanupClient = (clientId: string) => {
    const connection = connections.get(clientId);
    if (!connection) return;
    connections.delete(clientId);
    hub.detachConnection(connection);
  };

  const start = async (): Promise<LanHostHandle | null> => {
    if (!plugin) {
      currentStatus = { ...currentStatus, error: '当前环境不是安卓 APK，无法作为局域网房主。' };
      return null;
    }
    if (handle) return handle;

    try {
      const onConnect = await plugin.addListener('connect', ({ clientId }: { clientId: string }) => {
        attachClient(clientId);
      });
      cleanup.push(() => onConnect.remove());

      const onMessage = await plugin.addListener('message', ({ clientId, data }: { clientId: string; data: string }) => {
        const connection = connections.get(clientId);
        if (connection) hub.handleMessage(connection, data);
      });
      cleanup.push(() => onMessage.remove());

      const onDisconnect = await plugin.addListener('disconnect', ({ clientId }: { clientId: string }) => {
        cleanupClient(clientId);
      });
      cleanup.push(() => onDisconnect.remove());

      handle = await plugin.startHost({});
      currentStatus = {
        port: handle.port,
        urls: handle.urls,
        roomCode: null,
        error: handle.urls.length === 0 ? '本机没有可用的局域网地址：请先连接 Wi-Fi 或开启热点。' : null
      };
      return handle;
    } catch (error) {
      await stop();
      currentStatus = { ...currentStatus, error: describeLanHostError(error) };
      return null;
    }
  };

  const stop = async () => {
    for (const remove of cleanup.splice(0)) {
      await remove().catch(() => {});
    }
    hub.close();
    talibusRuntime.dispose();
    handle = null;
    await plugin?.stopHost().catch(() => {});
    currentStatus = { port: null, urls: [], roomCode: null, error: null };
  };

  const publishRoom = async (roomCode: string, name: string) => {
    currentStatus = { ...currentStatus, roomCode };
    if (!plugin || !handle) return;
    try {
      await plugin.publishRoom({ port: handle.port, roomCode, name: name || `Texas Poker ${roomCode}` });
    } catch (error) {
      // 发布失败时浏览器仍可用链接加入，只影响 APK 房间号搜索。
      currentStatus = { ...currentStatus, error: describeLanHostError(error) };
    }
  };

  const discoverRooms = async (timeoutMs = 4000) => {
    if (!plugin) throw new Error('当前环境不是安卓 APK，无法搜索局域网牌桌。');
    const result = await plugin.discoverRooms({ timeoutMs });
    return result.services ?? [];
  };

  return {
    start,
    stop,
    publishRoom,
    discoverRooms,
    status: () => currentStatus
  };
};

let controller: LanHostController | null = null;

/** 进程内单例：一个 APK 只主持一桌。 */
export const getLanHostController = (): LanHostController => {
  controller ??= createLanHostController();
  return controller;
};
