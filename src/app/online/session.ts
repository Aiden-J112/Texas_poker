/**
 * 本机保存的联机会话。
 *
 * 只保存「自己是谁」：房间号、玩家 ID 与重连凭据。
 * 不保存其他人的暗牌或整桌状态——整桌状态始终由房主进程持有。
 */

const STORAGE_KEY = 'texaspoker.online.session.v1';

export interface SavedSession {
  /** 房间号，用于 APK 端按房间号重连。 */
  code: string;
  playerId: number;
  /** 重连凭据；泄漏等同于座位被接管，只在本人设备上保存。 */
  sessionId: string;
  /** 房主地址，形如 `ws://192.168.1.23:8090/ws`；电脑联机服务场景可省略。 */
  wsUrl?: string;
}

const safeStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // 部分浏览器在隐私模式下访问 localStorage 会抛错。
    return null;
  }
};

export const loadSavedSession = (): SavedSession | null => {
  const storage = safeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSession>;
    if (typeof parsed.code !== 'string' || !parsed.code) return null;
    if (typeof parsed.sessionId !== 'string' || !parsed.sessionId) return null;
    if (typeof parsed.playerId !== 'number') return null;
    return {
      code: parsed.code,
      playerId: parsed.playerId,
      sessionId: parsed.sessionId,
      wsUrl: typeof parsed.wsUrl === 'string' ? parsed.wsUrl : undefined
    };
  } catch {
    return null;
  }
};

export const saveSession = (session: SavedSession): void => {
  try {
    safeStorage()?.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // 即使存储被禁用，当前页面仍可在内存中保留会话。
  }
};

export const clearSavedSession = (): void => {
  try {
    safeStorage()?.removeItem(STORAGE_KEY);
  } catch {
    // 存储不可用时仍允许返回大厅。
  }
};

/** 昵称单独保存：重连时不需要重新输入。 */
const NICKNAME_KEY = 'texaspoker.online.nickname.v1';

export const loadNickname = (): string => {
  try {
    return safeStorage()?.getItem(NICKNAME_KEY) ?? '';
  } catch {
    return '';
  }
};

export const saveNickname = (nickname: string): void => {
  const trimmed = nickname.trim();
  try {
    if (trimmed) safeStorage()?.setItem(NICKNAME_KEY, trimmed);
  } catch {
    // 保存失败不影响本次入座。
  }
};
