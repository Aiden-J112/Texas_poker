/**
 * 联机传输的抽象。
 *
 * 电脑联机服务、APK 房主、浏览器/APK 客人都走同一套消息协议；
 * 区别只在「消息怎么送到裁决进程」，由这里的 Transport 决定。
 */

export type TransportStatus = 'connecting' | 'connected' | 'disconnected';

export interface GameTransport {
  /** 当前状态，供界面显示。 */
  status(): TransportStatus;
  /** 发送一条消息；未连接时安静丢弃，由重连逻辑负责补送。 */
  send(message: object): void;
  /** 关闭并释放资源。 */
  dispose(): void;
  onStatusChange(listener: (status: TransportStatus) => void): () => void;
  onMessage(listener: (message: any) => void): () => void;
}

/** 浏览器与 APK 客人共用的 WebSocket 传输，支持按退避自动重连。 */
export interface WebSocketTransportOptions {
  url: string;
  /** 重连退避：第 n 次重试等待 min(maxDelayMs, baseDelayMs * 2^n)。 */
  baseDelayMs?: number;
  maxDelayMs?: number;
  onOpen?: () => void;
}

const HEARTBEAT_INTERVAL_MS = 5_000;
const HEARTBEAT_TIMEOUT_MS = 18_000;

export const createWebSocketTransport = (options: WebSocketTransportOptions): GameTransport => {
  const baseDelayMs = options.baseDelayMs ?? 500;
  const maxDelayMs = options.maxDelayMs ?? 8_000;
  const statusListeners = new Set<(status: TransportStatus) => void>();
  const messageListeners = new Set<(message: any) => void>();

  let socket: WebSocket | null = null;
  let currentStatus: TransportStatus = 'connecting';
  let disposed = false;
  let retry = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const clearHeartbeat = () => {
    if (heartbeatTimer === null) return;
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  };

  const setStatus = (status: TransportStatus) => {
    if (currentStatus === status) return;
    currentStatus = status;
    for (const listener of statusListeners) listener(status);
  };

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (disposed) return;
    clearRetry();
    const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** retry);
    retry += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (disposed) return;
    setStatus('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(options.url);
    } catch {
      setStatus('disconnected');
      scheduleReconnect();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (disposed) return;
      retry = 0;
      let lastReceived = Date.now();
      ws.addEventListener('message', () => { lastReceived = Date.now(); });
      heartbeatTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (Date.now() - lastReceived >= HEARTBEAT_TIMEOUT_MS) {
          socket = null;
          clearHeartbeat();
          ws.close();
          setStatus('disconnected');
          scheduleReconnect();
          return;
        }
        ws.send(JSON.stringify({ type: 'ping' }));
      }, HEARTBEAT_INTERVAL_MS);
      setStatus('connected');
      options.onOpen?.();
    };
    ws.onerror = () => {
      if (disposed || socket !== ws) return;
      setStatus('disconnected');
    };
    ws.onclose = () => {
      if (disposed || socket !== ws) return;
      socket = null;
      clearHeartbeat();
      setStatus('disconnected');
      scheduleReconnect();
    };
    ws.onmessage = event => {
      if (disposed || socket !== ws) return;
      let message: unknown;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      for (const listener of messageListeners) listener(message);
    };
  };

  connect();

  return {
    status: () => currentStatus,
    send: message => {
      if (socket?.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify(message));
    },
    dispose: () => {
      disposed = true;
      clearRetry();
      clearHeartbeat();
      statusListeners.clear();
      messageListeners.clear();
      socket?.close();
      socket = null;
    },
    onStatusChange: listener => {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onMessage: listener => {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    }
  };
};
