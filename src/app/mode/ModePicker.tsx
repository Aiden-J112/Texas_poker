import type { FC } from 'react';
import type { AppEntryDecision, EntryMode } from './appModeEntry';

type PickerDecision = Extract<AppEntryDecision, { kind: 'picker' }>;

/**
 * APK 启动后的模式入口（#43）。
 *
 * 只在 APK 运行时出现；浏览器仍直接进单机或联机大厅。
 * 这里只渲染 `decideAppEntry` 的结论，不自行判断环境——
 * 判定逻辑在 `appModeEntry.ts`，由 `tests/appModeEntry.test.ts` 覆盖。
 */
export const ModePicker: FC<{ decision: PickerDecision; onSelect: (mode: EntryMode) => void }> = ({
  decision,
  onSelect
}) => (
  <div className="poker-mode-entry" data-testid="mode-entry">
    <div className="poker-mode-entry-panel">
      <div className="poker-mode-entry-header">
        <h1 className="poker-mode-entry-title">德州扑克</h1>
        <p className="poker-mode-entry-subtitle">选择玩法</p>
      </div>

      {decision.options.map(option => {
        const reasonId = `mode-entry-reason-${option.mode}`;
        return (
          <button
            key={option.mode}
            type="button"
            data-testid={`mode-entry-${option.mode}`}
            data-recommended={option.mode === decision.recommended}
            aria-describedby={option.available ? undefined : reasonId}
            disabled={!option.available}
            onClick={() => onSelect(option.mode)}
            className="poker-mode-entry-option"
          >
            <span className="poker-mode-entry-option-label">{option.label}</span>
            <span className="poker-mode-entry-option-description">{option.description}</span>
            {!option.available && (
              <span id={reasonId} className="poker-mode-entry-option-reason">{option.unavailableReason}</span>
            )}
          </button>
        );
      })}
    </div>
  </div>
);
