import { useCallback, useEffect, useMemo, useState } from "react";
import { IntegratedPokerGame } from "@/app/components/poker/IntegratedPokerGame";
import { SoloPokerGame } from "@/app/components/poker/SoloPokerGame";
import {
  decideAppEntry,
  getResumableSession,
  resolveEntrySelection,
  type AppEntryDecision,
  type EntryMode
} from "@/app/mode/appModeEntry";
import { ModePicker } from "@/app/mode/ModePicker";
import { backToPicker, createModeSession, enterMode, type ModeSessionState } from "@/app/mode/modeSession";
import { prepareChipSound } from "@/app/components/poker/chipSound";
import { createModeEntryInput } from "@/app/mode/runtimeFacts";

/**
 * 应用入口（#43）。
 *
 * - APK：先选「单人对战 / 创建牌桌 / 加入牌桌」，全部在运行时判定，不看构建期模式；
 * - 浏览器：保持原行为——`VITE_GAME_MODE=solo` 直进单机，其余直进联机大厅，
 *   不出现 APK 专属入口。
 *
 * 单机与联机是互斥的两个界面：同一时刻只挂载一个，另一个卸载时
 * `SimpleGameAdapter.dispose()`／传输层清理随之执行；每次进入玩法都换 `key`，
 * 从单机回入口再建房不会带入单机牌桌，反之亦然。
 */
export default function App() {
  useEffect(prepareChipSound, []);
  const [entryInput, setEntryInput] = useState(createModeEntryInput);
  const decision = useMemo(() => decideAppEntry(entryInput), [entryInput]);
  const [session, setSession] = useState<ModeSessionState>(() => createModeSession(decision));

  const handleSelect = useCallback((mode: EntryMode) => {
    if (!resolveEntrySelection(decision, mode)) return;
    const resumeTarget = mode === 'resume-session' ? getResumableSession(entryInput)?.wsUrl ?? null : null;
    setSession(current => enterMode(current, mode, { resumeTarget }));
  }, [decision, entryInput]);

  const handleExitToEntry = useCallback(() => {
    setSession(current => backToPicker(current));
    // 回入口时重读会话与插件状态：刚打完的联机桌应在下次进入时显示为可继续。
    setEntryInput(() => createModeEntryInput());
  }, []);

  const isApk = decision.kind === 'picker';
  const screen = isApk ? session.screen : decision.screen;

  if (screen === 'picker') {
    return (
      <div className="min-h-screen bg-slate-950 text-white">
        <ModePicker decision={decision as Extract<AppEntryDecision, { kind: 'picker' }>} onSelect={handleSelect} />
      </div>
    );
  }

  const gameplay = screen === 'solo'
    ? <SoloPokerGame key={`solo-${session.session}`} />
    : <IntegratedPokerGame key={`online-${session.session}`} entryIntent={session.onlineIntent} initialConnectionTarget={session.resumeTarget} />;

  // 浏览器路径保持改动前的 DOM 与布局：同一层容器，不额外插入栏位。
  if (!isApk) {
    return <div className="min-h-screen bg-slate-950 text-white">{gameplay}</div>;
  }

  return (
    <div className="poker-mode-shell" data-mode={screen}>
      {/* APK 专属：玩法界面内随时能回入口；浏览器沿用各界面原有的「返回大厅」。 */}
      <div className="poker-mode-shell-bar">
        <span className="poker-mode-shell-title">{screen === 'solo' ? '单人对战' : '局域网联机'}</span>
        <button type="button" onClick={handleExitToEntry} className="poker-mode-shell-exit">
          返回入口
        </button>
      </div>
      <div className="poker-mode-shell-body">{gameplay}</div>
    </div>
  );
}
