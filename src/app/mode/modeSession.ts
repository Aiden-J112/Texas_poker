import type { AppEntryDecision, EntryMode, EntryScreen } from './appModeEntry';

/**
 * 入口 → 玩法界面的会话状态（#43）。
 *
 * 单机和联机必须是两个互斥的界面实例：
 * - 同一时刻只渲染一个 screen，另一个被卸载，`SimpleGameAdapter.dispose()` 随之执行；
 * - 每次进入玩法都自增 `session`，作为 React `key` 强制重挂载，重复进入也不会继承上一次的牌桌；
 * - 回入口时清空联机意图与恢复地址，避免把上一桌的房主地址带进下一次进入。
 *
 * 这一层是纯函数，`tests/appModeEntry.test.ts` 直接覆盖，不依赖浏览器。
 */
export type AppScreen = 'picker' | 'solo' | 'online';

export type OnlineIntent = Exclude<EntryMode, 'solo'>;

export interface ModeSessionState {
  screen: AppScreen;
  /** 每次进入玩法自增；作为 React key，保证上一个界面的状态被卸载。 */
  session: number;
  /** 进入联机时选择的入口；只影响本次进入。 */
  onlineIntent: OnlineIntent | null;
  /** 「继续牌桌」要连的房主地址；其它入口为 null。 */
  resumeTarget: string | null;
}

const SCREEN_BY_MODE: Record<EntryMode, EntryScreen> = {
  solo: 'solo',
  'create-room': 'online',
  'join-room': 'online',
  'resume-session': 'online'
};

export const createModeSession = (decision: AppEntryDecision): ModeSessionState => ({
  screen: decision.kind === 'picker' ? 'picker' : decision.screen,
  session: 1,
  onlineIntent: null,
  resumeTarget: null
});

/** 进入某个玩法：界面互斥，且 session 自增，上一次的牌桌不会被复用。 */
export const enterMode = (
  state: ModeSessionState,
  mode: EntryMode,
  options: { resumeTarget?: string | null } = {}
): ModeSessionState => {
  const screen = SCREEN_BY_MODE[mode];
  return {
    screen,
    session: state.session + 1,
    onlineIntent: mode === 'solo' ? null : mode,
    resumeTarget: mode === 'resume-session' ? options.resumeTarget ?? null : null
  };
};

/** 回入口：清空本次的联机意图与恢复地址。 */
export const backToPicker = (state: ModeSessionState): ModeSessionState => ({
  screen: 'picker',
  session: state.session,
  onlineIntent: null,
  resumeTarget: null
});
