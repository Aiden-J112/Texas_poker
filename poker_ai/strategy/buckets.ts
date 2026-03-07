// buckets.ts
// 更接近人类思维的牌力分类

export type HandCategory =
  | 'nuts'
  | 'strongMade'
  | 'mediumMade'
  | 'draw'
  | 'weak'
  | 'air';

export function getHandCategory(
  equity: number,
  hasDraw: boolean
): HandCategory {

  if (equity > 0.85) return 'nuts';

  if (equity > 0.7) return 'strongMade';

  if (equity > 0.5) return 'mediumMade';

  if (hasDraw && equity > 0.25) return 'draw';

  if (equity > 0.25) return 'weak';

  return 'air';
}
