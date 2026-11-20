import assert from 'node:assert/strict';

// 一次性探针：故意失败，用于验证 CI 会变红。
// 验证完成后此文件与本分支会被删除，不进入 main。
assert.equal(1, 2, 'CI 探针：这个断言故意失败，用于确认工作流会拦截');
console.log('不应到达这里');
