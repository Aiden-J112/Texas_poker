/**
 * 局域网房主能力的运行时探测与封装。
 *
 * 只有装在安卓 APK 里的 WebView 才具备 `LanHost` 原生插件；
 * 用浏览器打开的网页、以及电脑上的联机服务都没有这个插件。
 * 因此这里的所有入口都必须能在「插件不存在」时安静降级。
 */

/** 原生插件的客户端 ID → 传输句柄。 */
export interface LanHostService {
  roomCode: string;
  host: string;
  port: number;
  name: string;
}

export interface LanHostHandle {
  port: number;
  urls: string[];
}

export interface LanHostMessage {
  clientId: string;
  data: string;
}

export interface LanHostPlugin {
  startHost(options: { port?: number }): Promise<LanHostHandle>;
  stopHost(): Promise<void>;
  send(options: { clientId: string; data: string }): Promise<void>;
  closeClient(options: { clientId: string }): Promise<void>;
  publishRoom(options: { port: number; roomCode: string; name: string }): Promise<void>;
  unpublishRoom(): Promise<void>;
  discoverRooms(options?: { timeoutMs?: number }): Promise<{ services: LanHostService[] }>;
  addListener(
    eventName: 'connect' | 'disconnect' | 'message' | 'appState',
    listener: (payload: any) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

interface CapacitorGlobal {
  Plugins?: { LanHost?: LanHostPlugin };
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}

const getCapacitor = (): CapacitorGlobal | undefined =>
  (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;

/** 当前运行环境是否具备 APK 房主能力（安卓原生 WebView 且插件已注册）。 */
export const getLanHost = (): LanHostPlugin | null => {
  const Capacitor = getCapacitor();
  if (!Capacitor?.isNativePlatform?.()) return null;
  if (Capacitor.getPlatform?.() !== 'android') return null;
  return Capacitor.Plugins?.LanHost ?? null;
};

export const isAndroidHostAvailable = (): boolean => getLanHost() !== null;

/** 把原生拒绝的错误码翻成用户能照做的提示。 */
export const describeLanHostError = (error: unknown): string => {
  const code = (error as { code?: string })?.code;
  switch (code) {
    case 'LAN_PERMISSION_DENIED':
      return '系统拒绝了局域网权限。请在系统设置里允许本应用访问局域网，然后重试。';
    case 'PORT_UNAVAILABLE':
      return '本机端口都被占用了。请关闭其他占用端口的应用后重试。';
    case 'NSD_UNAVAILABLE':
      return '这台设备的系统服务发现不可用，其他安卓设备无法用房间号搜到本桌；浏览器仍可通过链接加入。';
    default:
      return (error as { message?: string })?.message || '局域网服务启动失败，请重试。';
  }
};
