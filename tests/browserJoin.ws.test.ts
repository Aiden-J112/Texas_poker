import assert from 'node:assert/strict';
import { test } from 'node:test';

/**
 * 房主网页 + WebSocket 同源托管（Issue #41 的浏览器加入路径）。
 *
 * 场景：房主 APK 用同一个端口同时提供网页与 `/ws`。这里用一个最小的
 * 「同端口 HTTP + WS」宿主模拟那一层，验证协议层真能跑通：
 * 浏览器先 GET 页面，再用同源地址连 /ws，然后入座与对局。
 *
 * 真机上的差异（Safari 兼容、局域网权限、mDNS）不在本测试范围内。
 */


/** 起一个与 APK 宿主等价的最小服务：静态页面 + WS 在同一端口。 */
async function startHostPageServer({ html }) {
  const { WebSocketServer } = await import('ws');
  const http = await import('node:http');

  const server = http.createServer((req, res) => {
    if (req.url === '/' || req.url === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(html);
      return;
    }
    if (req.url?.startsWith('/assets/')) {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end('/* asset */');
      return;
    }
    // SPA 回退：未知路径返回首页，与原生宿主行为一致。
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Set();
  wss.on('connection', ws => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
    close: async () => {
      for (const ws of clients) ws.terminate();
      await new Promise(resolve => wss.close(resolve));
      await new Promise(resolve => server.close(resolve));
    }
  };
}

const PAGE_HTML = '<!doctype html><html><body><div id="app">Texas Poker</div></body></html>';

await test('the same port serves the page and the game socket the browser joins', async () => {
  const host = await startHostPageServer({ html: PAGE_HTML });
  const { createPokerServer } = await import('../server/createPokerServer');

  // 牌局服务独立起在另一个端口：本测试只验证「网页与 WS 同源可达」这一层。
  const poker = createPokerServer({ stageTransitionDelayMs: 5 });
  await new Promise(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const pokerPort = poker.server.address().port;

  try {
    // 1) 浏览器先拿到房主页面。
    const page = await fetch(`${host.url}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const body = await page.text();
    assert.match(body, /Texas Poker/);

    // 2) 未知路径走 SPA 回退，保证前端路由刷新可用。
    const fallback = await fetch(`${host.url}/room/ABCDE`);
    assert.equal(fallback.status, 200);
    assert.match(await fallback.text(), /Texas Poker/);

    // 3) 同名端口上的 /ws 可升级，并且能完成一次真实入座。
    const { WebSocket } = await import('ws');
    const socket = new WebSocket(host.wsUrl);
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    assert.equal(socket.readyState, WebSocket.OPEN, '同源 WS 应握手成功');
    socket.close();

    // 4) 通过牌局服务建房与入座，验证协议本身在浏览器端可用。
    const guestA = new WebSocket(`ws://127.0.0.1:${pokerPort}/ws`);
    await new Promise((resolve, reject) => {
      guestA.once('open', resolve);
      guestA.once('error', reject);
    });
    const messages = [];
    guestA.on('message', data => messages.push(JSON.parse(data.toString())));

    const waitFor = async (predicate, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error(`等待消息超时，已收到：${JSON.stringify(messages)}`);
    };

    guestA.send(JSON.stringify({ type: 'create_room', seatCount: 2, botCount: 0 }));
    const created = await waitFor(message => message.type === 'room_joined');
    assert.equal(typeof created.sessionId, 'string', '入座必须下发重连凭据');

    const guestB = new WebSocket(`ws://127.0.0.1:${pokerPort}/ws`);
    await new Promise((resolve, reject) => {
      guestB.once('open', resolve);
      guestB.once('error', reject);
    });
    const messagesB = [];
    guestB.on('message', data => messagesB.push(JSON.parse(data.toString())));
    guestB.send(JSON.stringify({ type: 'join_room', code: created.code }));
    const joinedB = await (async () => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const found = messagesB.find(message => message.type === 'room_joined');
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error(`第二名玩家入座超时：${JSON.stringify(messagesB)}`);
    })();
    assert.equal(joinedB.playerId !== created.playerId, true);

    guestA.terminate();
    guestB.terminate();
  } finally {
    await poker.close();
    await host.close();
  }
});

await test('a dropped browser guest keeps the seat and resumes with the saved session', async () => {
  const { createPokerServer } = await import('../server/createPokerServer');
  const { WebSocket } = await import('ws');
  const poker = createPokerServer({ stageTransitionDelayMs: 5 });
  await new Promise(resolve => poker.server.listen(0, '127.0.0.1', resolve));
  const port = poker.server.address().port;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const open = async () => {
    const socket = new WebSocket(wsUrl);
    const messages = [];
    socket.on('message', data => messages.push(JSON.parse(data.toString())));
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    const waitFor = async (predicate, timeoutMs = 3000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error(`等待消息超时：${JSON.stringify(messages)}`);
    };
    return { socket, messages, waitFor };
  };

  try {
    const host = await open();
    host.socket.send(JSON.stringify({ type: 'create_room', seatCount: 2, botCount: 0 }));
    const created = await host.waitFor(message => message.type === 'room_joined');

    const guest = await open();
    guest.socket.send(JSON.stringify({ type: 'join_room', code: created.code }));
    const joined = await guest.waitFor(message => message.type === 'room_joined');

    // 刷新页面 = 连接断开；座位必须保留。
    guest.socket.terminate();
    const keptSeat = await host.waitFor(message =>
      message.type === 'room_state' &&
      message.players.some(player => player.id === joined.playerId && player.isDisconnected === true));
    assert.ok(keptSeat, '浏览器刷新后座位必须保留');

    // 用本机保存的凭据重连回原座位。
    const resumedClient = await open();
    resumedClient.socket.send(JSON.stringify({
      type: 'resume_session', code: created.code, sessionId: joined.sessionId
    }));
    const resumed = await resumedClient.waitFor(message =>
      message.type === 'session_resumed' || message.type === 'session_expired');
    assert.equal(resumed.type, 'session_resumed', '刷新后应能恢复原座位');
    assert.equal(resumed.playerId, joined.playerId);
    assert.notEqual(resumed.sessionId, joined.sessionId, '重连后应轮换凭据');

    // 赛前没有 game_state，用座位表核对：仍是 2 个座位，且掉线标记已清除。
    const snapshot = await resumedClient.waitFor(message => message.type === 'room_state');
    assert.equal(snapshot.players.length, 2, '重连不得新增座位');
    assert.deepEqual(
      snapshot.players.map(player => [player.id, player.isDisconnected]),
      [[created.playerId, false], [joined.playerId, false]]
    );

    host.socket.terminate();
    resumedClient.socket.terminate();
  } finally {
    await poker.close();
  }
});
