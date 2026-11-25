/**
 * 竖屏进入牌桌时的横屏建议。
 *
 * 只在「触屏 + 窄竖屏」且已进入牌桌阶段时显示，见 poker-layout.css 的
 * `(pointer: coarse) and (aspect-ratio < 4/5)` 媒体查询。桌面浏览器即使
 * 把窗口拉成竖屏也不显示，因此现有的 375×667 桌面回归不受影响。
 *
 * 提示是操作区里的一行，不覆盖牌桌和按钮：它随操作区一起排版，竖屏矮视口
 * 下也只会把牌桌压矮，不会挡住 Fold / Call 一类的关键按钮。
 */
export const ROTATE_HINT_TEXT = '建议横屏游玩：旋转设备可获得完整牌桌视野';

export const RotateHint: React.FC = () => (
  <p className="poker-rotate-hint" role="note">{ROTATE_HINT_TEXT}</p>
);
