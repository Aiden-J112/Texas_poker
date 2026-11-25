/**
 * 应用入口判定（#43）。
 *
 * 之前 `App.tsx` 只按构建期的 `VITE_GAME_MODE` 二选一，APK 用
 * `vite build --mode online` 打包后就只剩联机界面。这里把「该显示哪个入口」
 * 抽成纯函数：输入是运行时环境事实，输出是入口决策，组件只负责渲染。
 *
 * 约束（见 Issue #43）：
 * - APK 的模式入口是运行时判定，不看构建期环境变量；
 * - 局域网能力只影响联机入口，单人对战必须在任何环境可用；
 * - 浏览器保持原有行为，不出现 APK 专属入口；
 * - 有可恢复会话时优先回原座位，而不是重开新房。
 */

/** 入口需要的运行时事实；由 IO 层探测后注入，便于测试。 */
export interface ModeRuntimeFacts {
  /** Capacitor 是否运行在原生壳里。 */
  isNativePlatform: boolean;
  /** `android` / `ios` / `web`；非原生环境为 null。 */
  platform: string | null;
  /** 原生 `LanHost` 插件是否已注册（权限是否授予由启动结果决定，这里只判能力是否存在）。 */
  hasLanHost: boolean;
}

/** 本机保存的联机会话；只有带房主地址时才能在 APK 里自动重连。 */
export interface ResumableSession {
  code: string;
  wsUrl?: string;
}

export interface ModeEntryInput {
  runtime: ModeRuntimeFacts;
  /** 构建期强制模式（`VITE_GAME_MODE`）；仅浏览器生效。 */
  forcedMode?: string | null;
  savedSession?: ResumableSession | null;
}

export type EntryMode = 'solo' | 'create-room' | 'join-room' | 'resume-session';

export type EntryScreen = 'solo' | 'online';

export interface EntryOption {
  mode: EntryMode;
  label: string;
  description: string;
  /** 当前环境是否可以进入该入口。 */
  available: boolean;
  /** 不可进入时给玩家看的可执行提示；可进入时为 null。 */
  unavailableReason: string | null;
}

export type AppEntryDecision =
  | {
    kind: 'picker';
    runtime: 'apk';
    options: EntryOption[];
    /** 首次进入时高亮的入口。 */
    recommended: EntryMode;
  }
  | {
    kind: 'direct';
    runtime: 'browser';
    screen: EntryScreen;
  };

/** 浏览器里被 `VITE_GAME_MODE` 强制成单机的取值（沿用旧 `App.tsx` 的别名）。 */
const SOLO_MODE_ALIASES = new Set(['solo', 'offline', 'local']);

/** 是否安卓 APK 运行时：Capacitor 原生壳 + android 平台。 */
export const isApkRuntime = (runtime: ModeRuntimeFacts): boolean =>
  runtime.isNativePlatform && runtime.platform === 'android';

const LAN_UNAVAILABLE_REASON =
  '没有检测到局域网能力（可能拒绝了权限或系统不支持）。单人对战不受影响，仍可直接开局。';

const soloOption = (): EntryOption => ({
  mode: 'solo',
  label: '单人对战',
  description: '与电脑玩家对战，配置座位和档位；不需要网络，也不需要局域网权限。',
  available: true,
  unavailableReason: null
});

const resumeOption = (session: Required<Pick<ResumableSession, 'code' | 'wsUrl'>>): EntryOption => ({
  mode: 'resume-session',
  label: '继续牌桌',
  description: `房间 ${session.code} · 回到原座位继续，不需要重新输入房间号。`,
  available: true,
  unavailableReason: null
});

const lanOption = (mode: 'create-room' | 'join-room', hasLanHost: boolean): EntryOption => ({
  mode,
  ...(mode === 'create-room'
    ? {
      label: '创建牌桌',
      description: '用这台设备开桌，朋友连同一 Wi-Fi 或热点，扫码或输入房间号加入。'
    }
    : {
      label: '加入牌桌',
      description: '输入房间号，加入同一网络里由另一台设备创建的牌桌。'
    }),
  available: hasLanHost,
  unavailableReason: hasLanHost ? null : LAN_UNAVAILABLE_REASON
});

/** 可自动恢复的会话：必须带房主地址，否则 APK 里没有可连的目标。 */
export const getResumableSession = (input: ModeEntryInput): (ResumableSession & { wsUrl: string }) | null => {
  const session = input.savedSession;
  if (!session?.wsUrl) return null;
  return { code: session.code, wsUrl: session.wsUrl };
};

/**
 * 决定启动后显示什么。
 *
 * - APK：总是显示入口选择（单人 + 创建牌桌 + 加入牌桌），不读构建期模式；
 * - 浏览器：保持旧行为，`VITE_GAME_MODE` 是 solo 别名就直进单机，否则直进联机。
 */
export const decideAppEntry = (input: ModeEntryInput): AppEntryDecision => {
  if (isApkRuntime(input.runtime)) {
    const resumable = getResumableSession(input);
    const options: EntryOption[] = [
      ...(resumable ? [resumeOption(resumable)] : []),
      soloOption(),
      lanOption('create-room', input.runtime.hasLanHost),
      lanOption('join-room', input.runtime.hasLanHost)
    ];
    return {
      kind: 'picker',
      runtime: 'apk',
      options,
      recommended: resumable ? 'resume-session' : 'solo'
    };
  }

  const forced = (input.forcedMode ?? '').toLowerCase();
  return {
    kind: 'direct',
    runtime: 'browser',
    screen: SOLO_MODE_ALIASES.has(forced) ? 'solo' : 'online'
  };
};

/** 入口决策下是否仍可进入单人（本票的核心保证）。 */
export const canPlaySolo = (decision: AppEntryDecision): boolean => {
  if (decision.kind === 'direct') return decision.screen === 'solo';
  return decision.options.find(option => option.mode === 'solo')?.available === true;
};

/** 把玩家点选的入口翻成要渲染的界面；不可进入时返回 null。 */
export const resolveEntrySelection = (
  decision: AppEntryDecision,
  mode: EntryMode
): { mode: EntryMode; screen: EntryScreen } | null => {
  if (decision.kind === 'direct') {
    if (mode !== 'solo' || decision.screen !== 'solo') return null;
    return { mode, screen: 'solo' };
  }
  const option = decision.options.find(entry => entry.mode === mode);
  if (!option?.available) return null;
  return { mode, screen: mode === 'solo' ? 'solo' : 'online' };
};
