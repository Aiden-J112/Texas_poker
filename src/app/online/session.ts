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

/**
 * 一份凭据的身份：房间号 + 凭据本身。
 *
 * 座位凭据每次重连都会轮换，所以「同一个座位」在存储里可能已经换成了新凭据。
 * 判断两个凭据是否同一次入座时只看这两项，不看昵称、地址等非身份字段。
 */
export type SessionIdentity = Pick<SavedSession, 'code' | 'sessionId'>;

/** 两份凭据是否指向同一次入座（同房间、同凭据）。 */
export const isSameSession = (
  left: SessionIdentity | null | undefined,
  right: SessionIdentity | null | undefined
): boolean => {
  if (!left || !right) return false;
  return left.code === right.code && left.sessionId === right.sessionId;
};

/**
 * 本机存储里的凭据是否已被另一个页面换走。
 *
 * 同一设备的多个标签页共享 localStorage：后开的页面重连成功后会写入新凭据，
 * 先前那一页手里的旧凭据随即失效。这时**不是**座位没了，而是座位换了一条连接，
 * 不能按「凭据失效」处理，更不能删掉另一个页面正在用的新凭据。
 */
export const isSessionSuperseded = (
  stored: SessionIdentity | null | undefined,
  sent: SessionIdentity | null | undefined
): boolean => {
  if (!stored || !sent) return false;
  return stored.code === sent.code && !isSameSession(stored, sent);
};

/**
 * 凭据被服务端拒绝后，本机该怎么收尾。
 *
 * 三种情况必须分开，否则会把另一个页面仍在用的凭据删掉（#56 复审 P2）：
 * - `room-ended`：整张桌都没了，本机这一份无论归谁都该清；
 * - `superseded`：座位还在，只是被同一设备的另一个标签页接手了，本页只清自己；
 * - `expired`：凭据真的失效（座位已销毁、被踢），清掉本机这份。
 */
export type SessionExpiryOutcome =
  /** 房间已结束：清掉本机属于这一桌的凭据。 */
  | { kind: 'room-ended' }
  /** 座位被同一设备的另一页接管：只清本页，不动共享存储。 */
  | { kind: 'superseded' }
  /** 凭据真的失效：清掉本页发出的那一份。 */
  | { kind: 'expired' };

/**
 * 判定 `session_expired` 该走哪条收尾路径。
 *
 * `stored` 是本机存储现状，`sent` 是本页发出的凭据。房间已结束优先于「被接管」：
 * 桌子都没了，凭据轮换与否都不再有座位可回，不能拿「另一个标签页」去解释一个已结束的房间。
 */
export const classifySessionExpiry = (input: {
  stored: SessionIdentity | null | undefined;
  sent: SessionIdentity | null | undefined;
  roomEnded: boolean;
}): SessionExpiryOutcome => {
  if (input.roomEnded) return { kind: 'room-ended' };
  if (isSessionSuperseded(input.stored, input.sent)) return { kind: 'superseded' };
  return { kind: 'expired' };
};

/** 「座位已在别处继续」的提示；保留回到这一桌与换桌两条出路。 */
export const describeSupersededSession = (roomCode: string): string => {
  const room = roomCode.trim();
  const where = room ? `（房间 ${room}）` : '';
  return `这个座位已在另一个标签页继续${where}，本页不再占用。`
    + '刷新本页或点「加入房间」可以回到这一桌；想换桌请用房主的新邀请链接。';
};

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

/**
 * 清除本机保存的凭据，仅当它仍是 `ifMatches` 这一份。
 *
 * 同一设备的多个标签页共享存储，旧页面重连被拒时不能顺手删掉另一个页面刚换到的
 * 有效凭据（#56 复审 P2）。返回是否真的删除了。
 */
export const clearSavedSessionIfMatches = (ifMatches: SessionIdentity): boolean => {
  try {
    const storage = safeStorage();
    if (!storage) return false;
    const stored = loadSavedSession();
    if (!stored || !isSameSession(stored, ifMatches)) return false;
    storage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    // 存储不可用时仍允许返回大厅。
    return false;
  }
};

/**
 * 清除属于某一桌的凭据。
 *
 * 用于「这一桌结束了」：只清本机记着的那一桌，不动同一设备上另一个标签页正在玩的
 * 别的房间。返回是否真的删除了。
 */
export const clearSavedSessionForRoom = (roomCode: string): boolean => {
  try {
    const storage = safeStorage();
    if (!storage) return false;
    const stored = loadSavedSession();
    if (!stored || stored.code !== roomCode) return false;
    storage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    // 存储不可用时仍允许返回大厅。
    return false;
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
