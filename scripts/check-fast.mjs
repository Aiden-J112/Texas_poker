import { fastSteps, runSteps } from './check-steps.mjs';

// 快线：测试 + 类型检查 + 前后端构建。CI 与本地 `npm run check:fast` 共用同一份步骤定义。
runSteps(fastSteps);
console.log('\n快线检查全部通过');
