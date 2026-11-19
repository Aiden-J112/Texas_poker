import { fastSteps, browserSteps, runSteps } from './check-steps.mjs';

// 完整检查：快线 + 浏览器回归。浏览器回归需要可用的 Chrome/Chromium。
runSteps([...fastSteps, ...browserSteps]);
console.log('\n全部自动检查通过');
