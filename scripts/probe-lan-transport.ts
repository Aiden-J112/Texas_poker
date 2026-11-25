/**
 * 局域网传输上下文的实测探针（Issue #49）。
 *
 * 回答只有真实浏览器才能回答的问题，结论写进
 * `docs/android-apk/transport-protection-decision.md` 第 5 节：
 *
 * 1. 玩家用房主给的 `http://<私网IP>:<端口>/` 打开页面时，这算不算「安全上下文」；
 * 2. 该上下文里 `crypto.subtle` 能不能用（决定应用层加密能否落在浏览器加入路径上）；
 * 3. 同一页面上能否建立同源 `ws://` 连接并按房间号加入（确认明文路径可用）；
 * 4. 该页面访问同网段地址时，Chrome 的 Local Network Access 是否拦在同源连接上。
 *
 * 宿主用与 APK 相同形态的最小服务：同一端口既返回 HTML，又处理 `/ws` 升级。
 * 不构建 `dist/`：探针验证的是传输与源（scheme + host + port），不是打包产物。
 *
 * 页面内代码用字符串传入 `page.evaluate`，避免 tsx/esbuild 的 keepNames 注入
 * 在页面上下文里引用不到 `__name` 辅助函数。
 *
 * 用法：
 *   node --import tsx scripts/probe-lan-transport.ts
 * 环境变量：
 *   PROBE_IP       指定探测用的局域网 IPv4；缺省自动挑第一个非回环 IPv4 网卡
 *   PROBE_CHANNEL  Playwright 浏览器通道，缺省 `chrome`（本机安装的 Chrome）
 */

import assert from 'node:assert/strict';
import os from 'node:os';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { chromium, type Page } from 'playwright';
import { createPokerHub } from '../server/pokerHub';

const pickLanIpv4 = (): string | null => {
  const override = process.env.PROBE_IP?.trim();
  if (override) return override;
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue;
      if (address.address.startsWith('169.254.')) continue;
      return address.address;
    }
  }
  return null;
};

const PAGE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>传输探针</title></head>
<body><div id="app">Texas Poker · 局域网传输探针</div></body></html>`;

/** 与 APK 房主同形态：同一端口提供页面与 `/ws`。 */
async function startProbeHost() {
  const hub = createPokerHub({ stageTransitionDelayMs: 5 });
  const server = http.createServer((req, res) => {
    if (req.url === '/ws') {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('该路径仅接受 WebSocket 升级请求。');
      return;
    }
    // 其余路径一律返回页面（SPA 回退语义）。
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(PAGE_HTML);
  });
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', ws => {
    const connection = hub.attachConnection({
      isOpen: () => ws.readyState === ws.OPEN,
      send: data => { if (ws.readyState === ws.OPEN) ws.send(data); },
      close: () => ws.close()
    });
    ws.on('message', data => hub.handleMessage(connection, data.toString()));
    ws.on('close', () => hub.detachConnection(connection));
  });
  await new Promise<void>(resolve => server.listen(0, '0.0.0.0', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    port: address.port,
    close: async () => {
      hub.close();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>(resolve => wss.close(() => resolve()));
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}

const CONTEXT_FACTS = `(() => ({
  origin: window.location.origin,
  protocol: window.location.protocol,
  isSecureContext: window.isSecureContext,
  cryptoSubtle: typeof crypto.subtle,
  cryptoGetRandomValues: typeof crypto.getRandomValues,
  clipboard: typeof navigator.clipboard
}))()`;

type ContextFacts = {
  origin: string;
  protocol: string;
  isSecureContext: boolean;
  cryptoSubtle: string;
  cryptoGetRandomValues: string;
  clipboard: string;
};

const readContextFacts = (page: Page) => page.evaluate(CONTEXT_FACTS) as Promise<ContextFacts>;

/** 从该页面发起同源 WebSocket，完成建房 + 第二连接入座，返回协议结果。 */
const JOIN_SCRIPT = `(async (url) => {
  const open = () => new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => reject(new Error('WebSocket 连接超时')), 5000);
    socket.onopen = () => { clearTimeout(timer); resolve(socket); };
    socket.onerror = () => { clearTimeout(timer); reject(new Error('WebSocket 连接失败')); };
  });
  const waitFor = (socket, type) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等待 ' + type + ' 超时')), 5000);
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      if (message.type === type) { clearTimeout(timer); resolve(message); }
    });
  });

  const host = await open();
  host.send(JSON.stringify({ type: 'create_room', seatCount: 2, botCount: 0 }));
  const created = await waitFor(host, 'room_joined');

  const guest = await open();
  guest.send(JSON.stringify({ type: 'join_room', code: created.code }));
  const joined = await waitFor(guest, 'room_joined');
  const resumed = await (async () => {
    // 掉线后用本机凭据回到原座位：这是「浏览器刷新后重连」的最小协议片段。
    const second = await open();
    second.send(JSON.stringify({ type: 'resume_session', code: created.code, sessionId: joined.sessionId }));
    const message = await waitFor(second, 'session_resumed');
    second.close();
    return { sameSeat: message.playerId === joined.playerId, rotated: message.sessionId !== joined.sessionId };
  })();

  host.close();
  guest.close();
  return {
    code: created.code,
    hostSessionIdLength: String(created.sessionId ?? '').length,
    guestSeatDiffers: joined.playerId !== created.playerId,
    guestSessionIdLength: String(joined.sessionId ?? '').length,
    resume: resumed
  };
})`;

type JoinResult = {
  code: string;
  hostSessionIdLength: number;
  guestSeatDiffers: boolean;
  guestSessionIdLength: number;
  resume: { sameSeat: boolean; rotated: boolean };
};

const joinOverPlainWebSocket = (page: Page, wsUrl: string) =>
  page.evaluate(`${JOIN_SCRIPT}(${JSON.stringify(wsUrl)})`) as Promise<JoinResult>;

/** 读 Chrome 对「local network access」权限的当前判定（不支持时返回 unsupported）。 */
const PERMISSION_SCRIPT = `(async () => {
  if (!navigator.permissions || !navigator.permissions.query) return 'unsupported';
  try {
    const status = await navigator.permissions.query({ name: 'local-network-access' });
    return status.state;
  } catch {
    return 'unsupported';
  }
})()`;

const lanIp = pickLanIpv4();
if (!lanIp) {
  console.log('[跳过] 未找到非回环 IPv4 网卡；请连上 Wi-Fi/热点后重跑。');
  process.exit(0);
}

const host = await startProbeHost();
const pageUrl = `http://${lanIp}:${host.port}/`;
const wsUrl = `ws://${lanIp}:${host.port}/ws`;

const browser = await chromium.launch({
  headless: true,
  channel: process.env.PROBE_CHANNEL || 'chrome',
  // 本机有系统代理；局域网地址必须直连，否则测到的是代理行为而不是局域网行为。
  args: ['--no-proxy-server']
});
try {
  const version = browser.version();
  const lan = await browser.newPage();
  const response = await lan.goto(pageUrl);
  assert.equal(response?.status(), 200, '宿主应返回房主页面');

  const lanFacts = await readContextFacts(lan);
  const lnaPermission = await lan.evaluate(PERMISSION_SCRIPT);
  const join = await joinOverPlainWebSocket(lan, wsUrl);

  // 对照组：回环地址是规范里的「潜在可信源」，用来证明差异来自私网 IP 而非代码。
  const loopback = await browser.newPage();
  await loopback.goto(`http://127.0.0.1:${host.port}/`);
  const loopbackFacts = await readContextFacts(loopback);

  const report = {
    browser: `Chrome ${version}`,
    pageUrl,
    wsUrl,
    lan: { ...lanFacts, lnaPermission, join },
    loopback: loopbackFacts
  };
  console.log(JSON.stringify(report, null, 2));

  // 结论断言：这些是决策文档要引用的硬事实，变了就必须重新评估方案。
  assert.equal(lanFacts.protocol, 'http:', '探针必须跑在明文 http 上');
  assert.equal(lanFacts.isSecureContext, false, '私网 IP 的 http 页面不是安全上下文');
  assert.equal(lanFacts.cryptoSubtle, 'undefined', '非安全上下文没有 crypto.subtle');
  assert.equal(lanFacts.cryptoGetRandomValues, 'function', 'getRandomValues 在非安全上下文可用');
  assert.equal(loopbackFacts.isSecureContext, true, '回环地址是安全上下文（对照组）');
  assert.equal(loopbackFacts.cryptoSubtle, 'object', '回环地址上 crypto.subtle 可用（对照组）');
  assert.ok(join.code, '明文同源 ws 应能建房');
  assert.equal(join.hostSessionIdLength, 32, '入座下发的会话凭据是 128 位十六进制');
  assert.ok(join.guestSeatDiffers, '第二连接应拿到不同座位');
  assert.equal(join.resume.sameSeat, true, '刷新后应能凭本机凭据回到原座位');
  assert.equal(join.resume.rotated, true, '重连后会话凭据应轮换');
  console.log('\n[通过] 明文局域网路径：同源 ws 可加入与重连；该上下文没有 crypto.subtle。');
} finally {
  await browser.close();
  await host.close();
}
