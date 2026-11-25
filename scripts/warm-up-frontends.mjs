/**
 * 浏览器回归的冷启动预热。
 *
 * 为什么需要：`scripts/run-*.ts` 用 `vite.createServer()` 现起前端，入口模块与
 * 依赖树是**按需编译**的。第一个场景的 `page.goto` 会等这一整串编译完成，
 * 在本机上经常超过 Playwright 的默认导航超时（60 s），于是「第一个视口稳定超时、
 * 后面几个都通过」——看起来像布局缺陷，其实只是冷启动。
 *
 * 只 `fetch` HTML 没用：那不会触发入口 JS 的编译。必须用真实浏览器把整页加载一遍，
 * 并等到 React 挂载出内容，后面视口才是真正热的。
 */

/** 冷启动可能很慢（首次编译整棵依赖树），给足时间而不是让首个场景失败。 */
const WARMUP_TIMEOUT_MS = 180_000;

/**
 * 逐个地址开一次真实浏览器页面，等到 `#root` 有内容后关闭。
 *
 * 与场景使用同一个浏览器通道，避免「预热用 Chromium、场景用 Chrome」导致
 * 预热的编译结果没被复用。
 */
export const warmUpFrontends = async (urls, { channel = process.env.BROWSER_CHANNEL || 'chrome' } = {}) => {
  const targets = urls.filter(url => Boolean(url));
  if (targets.length === 0) return;

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true, channel });
  try {
    for (const url of targets) {
      const page = await browser.newPage();
      page.setDefaultNavigationTimeout(WARMUP_TIMEOUT_MS);
      await page.goto(url, { waitUntil: 'load' });
      // 入口模块执行完才会挂载 root；等到有子元素才算真的编译并运行过了。
      await page.waitForFunction(
        () => (document.getElementById('root')?.childElementCount ?? 0) > 0,
        undefined,
        { timeout: WARMUP_TIMEOUT_MS }
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
};
