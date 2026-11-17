import type { GameStateSnapshot } from '../../types/gameTypes';
import type { GameStage, PublicHandAction } from '../../types/gameTypes';
import { opponentMemoryStreet, type OpponentMemory } from '../learning/opponentMemory';

/**
 * 对手记忆的记录入口：单机适配器与联机服务端共用同一套口径。
 *
 * 只有「本次成功执行、且真正写入公开行动日志」的行动才产生观察：
 * 重复提交、被引擎拒绝的行动和搜索内部的模拟分支都不会走到这里。
 * 调用方必须先确认该动作已通过引擎，并把手牌序号按各自的计数口径传入
 * （单机用同桌手数，联机用房间内手数）。
 */
export interface RecordPublicActionArgs {
  /** 本次成功执行前的局面快照。 */
  snapshot: GameStateSnapshot;
  /** 执行后的公开行动日志；调用方需在执行成功后重新读取。 */
  publicActions: readonly PublicHandAction[] | undefined;
  /** 执行前引擎给出的合法动作。 */
  validActions: readonly string[];
  playerId: number;
  /** 记忆新旧加权用的手牌序号。 */
  hand: number;
  street?: GameStage;
}

/**
 * 记录一次真实公开行动，返回是否写入了记忆。
 *
 * 用「执行后动作数 === 执行前动作数 + 1」确认这条行动确实新增了一条日志，
 * 因此重复提交与失败行动在这里被静默丢弃。
 */
export function recordPublicAction(
  memory: OpponentMemory,
  args: RecordPublicActionArgs
): boolean {
  const street = opponentMemoryStreet(args.street ?? args.snapshot.state);
  const player = args.snapshot.players.find(candidate => candidate.id === args.playerId);
  if (!street || !player) return false;

  const actionsBefore = args.snapshot.publicHand?.actions.length ?? 0;
  const publicActions = args.publicActions ?? [];
  if (publicActions.length !== actionsBefore + 1) return false;
  const executed = publicActions[publicActions.length - 1];

  return memory.record({
    playerId: args.playerId,
    hand: args.hand,
    street: args.street ?? args.snapshot.state,
    action: executed.action,
    amountToCall: Math.max(0, args.snapshot.currentBet - player.chipsInPot),
    potBeforeAction: args.snapshot.pot,
    amount: executed.amount,
    validActions: [...args.validActions]
  });
}
