import { isAndroidHostAvailable } from '../online/lanHost';
import { loadSavedSession } from '../online/session';
import type { ModeEntryInput, ModeRuntimeFacts } from './appModeEntry';

/**
 * 把「运行时环境探测」从入口判定里分离出来（#43）。
 *
 * `appModeEntry.ts` 只做纯判定；这里的 IO 结果直接喂给它。
 * 探测本身不启动任何原生服务：`isAndroidHostAvailable()` 只读 Capacitor 的注册表，
 * 因此单机路径不会触发 `LanHost.startHost()`，也就不会申请局域网权限。
 */

interface CapacitorLike {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
}

const getCapacitor = (): CapacitorLike | undefined =>
  (globalThis as { Capacitor?: CapacitorLike }).Capacitor;

/** 纯函数：把 Capacitor 事实翻成入口需要的运行时事实，便于不经浏览器直接测试。 */
export const describeModeRuntime = (
  capacitor: CapacitorLike | undefined,
  lanHostAvailable: boolean
): ModeRuntimeFacts => {
  const isNativePlatform = capacitor?.isNativePlatform?.() === true;
  return {
    isNativePlatform,
    platform: isNativePlatform ? (capacitor?.getPlatform?.() ?? null) : null,
    hasLanHost: lanHostAvailable
  };
};

export const probeModeRuntime = (): ModeRuntimeFacts =>
  // 插件不存在（未注册／系统不支持／权限被拒）时这里安静返回 false，不抛错。
  describeModeRuntime(getCapacitor(), isAndroidHostAvailable());

export const createModeEntryInput = (): ModeEntryInput => ({
  runtime: probeModeRuntime(),
  forcedMode: (import.meta.env.VITE_GAME_MODE as string | undefined) ?? null,
  savedSession: loadSavedSession()
});
