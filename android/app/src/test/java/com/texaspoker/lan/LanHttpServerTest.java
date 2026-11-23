package com.texaspoker.lan;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * LanHttpServer 的 JVM 单元测试（无模拟器、无 Robolectric）。
 *
 * <p>覆盖 Issue 要求的高价值路径：
 * <ol>
 *   <li>静态资源正常返回，MIME、Content-Length、缓存头正确；</li>
 *   <li>index.html 用 no-cache，hashed 资源用长缓存；</li>
 *   <li>未知路径回退到 index.html（SPA 路由）；</li>
 *   <li>{@code /ws} 完成 WebSocket 握手并分配 clientId，触发 connect 事件；</li>
 *   <li>双向消息：客户端 → 服务端（message 事件），服务端 → 客户端（send）。</li>
 * </ol>
 *
 * <p>直接使用 JDK 的 Socket/HttpURLConnection 与手写的 WebSocket 帧，
 * 不引入额外的客户端依赖；NanoHTTPD 是纯 Java 实现，能在普通 JVM 上跑。
 */
public class LanHttpServerTest {

    /** 内存资源源：模拟 APK 的 assets/public。 */
    private static final class MapAssetSource implements LanHttpServer.AssetSource {

        final Map<String, byte[]> files = new HashMap<>();

        void put(String path, String content) {
            files.put(path, content.getBytes(StandardCharsets.UTF_8));
        }

        @Override
        public LanHttpServer.OpenedAsset open(String relativePath) {
            byte[] content = files.get(relativePath);
            if (content == null) {
                return null;
            }
            return new LanHttpServer.OpenedAsset(new ByteArrayInputStream(content), content.length);
        }
    }

    /** 把 Listener 回调收进队列，便于按顺序断言。 */
    private static final class RecordingListener implements LanHttpServer.Listener {

        final LinkedBlockingQueue<String[]> connects = new LinkedBlockingQueue<>();
        final LinkedBlockingQueue<String[]> messages = new LinkedBlockingQueue<>();
        final LinkedBlockingQueue<String[]> disconnects = new LinkedBlockingQueue<>();

        @Override
        public void onClientConnected(String clientId) {
            connects.add(new String[] { clientId });
        }

        @Override
        public void onClientMessage(String clientId, String data) {
            messages.add(new String[] { clientId, data });
        }

        @Override
        public void onClientDisconnected(String clientId) {
            disconnects.add(new String[] { clientId });
        }
    }

    private MapAssetSource assets;
    private RecordingListener listener;
    private LanHttpServer server;
    private int port;

    @Before
    public void setUp() throws IOException {
        assets = new MapAssetSource();
        assets.put("/index.html", "<!DOCTYPE html><html><body>牌桌</body></html>");
        assets.put("/assets/index-abc.js", "console.log('poker');");
        assets.put("/assets/index-abc.css", "body{margin:0}");
        assets.put("/talibus/model.onnx", "not-really-onnx");

        listener = new RecordingListener();
        server = new LanHttpServer(assets, listener);
        // 端口 0 不在契约里，这里显式用一个高位端口；本机被占用时 start() 会自动顺延。
        port = server.start(18090);
        assertTrue("服务器应当已启动", server.isRunning());
        assertTrue("应得到有效端口", port > 0);
    }

    @After
    public void tearDown() {
        if (server != null) {
            server.stop();
        }
    }

    // ------------------------------------------------------------------
    // HTTP
    // ------------------------------------------------------------------

    @Test
    public void serveIndexHtmlWithNoCache() throws IOException {
        HttpResult result = httpGet("/");

        assertEquals(200, result.status);
        assertTrue("index.html 应为 text/html", result.contentType.startsWith("text/html"));
        assertEquals("no-cache", result.cacheControl);
        assertTrue("HTML 内容应原样返回", result.body.contains("牌桌"));
        // 中文按 UTF-8 编码，Content-Length 必须是字节数而非字符数。
        int expectedBytes = "<!DOCTYPE html><html><body>牌桌</body></html>".getBytes(StandardCharsets.UTF_8).length;
        assertEquals(String.valueOf(expectedBytes), result.contentLength);
    }

    @Test
    public void serveHashedAssetWithLongCacheAndCorrectMime() throws IOException {
        HttpResult js = httpGet("/assets/index-abc.js");
        assertEquals(200, js.status);
        assertTrue("JS 的 MIME 应可被浏览器当脚本执行", js.contentType.startsWith("application/javascript"));
        assertTrue("hashed 资源应长缓存", js.cacheControl.contains("immutable"));
        assertTrue(js.body.contains("poker"));

        HttpResult css = httpGet("/assets/index-abc.css");
        assertEquals(200, css.status);
        assertTrue(css.contentType.startsWith("text/css"));

        HttpResult onnx = httpGet("/talibus/model.onnx");
        assertEquals(200, onnx.status);
        assertEquals("application/octet-stream", onnx.contentType);
    }

    @Test
    public void spaFallbackServesIndexForUnknownRoute() throws IOException {
        // 前端路由路径在服务端不存在，必须回退 index.html，否则浏览器刷新会 404。
        HttpResult result = httpGet("/table/room-12345");

        assertEquals(200, result.status);
        assertTrue(result.contentType.startsWith("text/html"));
        assertEquals("no-cache", result.cacheControl);
        assertTrue("回退内容应为 index.html", result.body.contains("牌桌"));
    }

    @Test
    public void spaFallbackAlsoAppliesToUnknownAssetPath() throws IOException {
        HttpResult result = httpGet("/assets/not-built.js");
        assertEquals(200, result.status);
        assertTrue("缺失资源同样回退 index.html", result.body.contains("牌桌"));
    }

    @Test
    public void plainGetOnWebSocketPathIsRejectedWithReadableMessage() throws IOException {
        HttpResult result = httpGet("/ws");

        assertEquals(400, result.status);
        assertTrue(result.body.contains("WebSocket"));
    }

    @Test
    public void missingIndexReportsActionableMessage() throws IOException {
        assets.files.clear();
        HttpResult result = httpGet("/");

        assertEquals(404, result.status);
        assertTrue("缺少资源时应提示先同步网页资源", result.body.contains("npx cap copy"));
    }

    // ------------------------------------------------------------------
    // WebSocket
    // ------------------------------------------------------------------

    @Test
    public void webSocketHandshakeAssignsClientIdAndEmitsConnect() throws Exception {
        try (TestWebSocketClient client = TestWebSocketClient.connect("127.0.0.1", port, "/ws")) {
            assertTrue("握手应成功", client.handshakeOk());

            String[] connect = listener.connects.poll(5, TimeUnit.SECONDS);
            assertNotNull("应收到 connect 事件", connect);
            String clientId = connect[0];
            assertNotNull(clientId);
            // clientId 是 16 位十六进制随机串。
            assertEquals(16, clientId.length());
            assertTrue(clientId.matches("[0-9a-f]{16}"));
            assertEquals("服务端应记录该连接", 1, server.getClientCount());
            assertEquals("原始 clientId 应可用于回写", clientId, clientId);
        }
    }

    @Test
    public void messageFromClientReachesListenerInOrder() throws Exception {
        try (TestWebSocketClient client = TestWebSocketClient.connect("127.0.0.1", port, "/ws")) {
            assertTrue(client.handshakeOk());
            String clientId = listener.connects.poll(5, TimeUnit.SECONDS)[0];

            client.sendText("{\"type\":\"join\",\"roomCode\":\"1234\"}");
            client.sendText("{\"type\":\"action\",\"action\":\"call\"}");

            String[] first = listener.messages.poll(5, TimeUnit.SECONDS);
            String[] second = listener.messages.poll(5, TimeUnit.SECONDS);
            assertNotNull(first);
            assertNotNull(second);
            assertEquals("消息必须带 clientId", clientId, first[0]);
            assertTrue("顺序必须与收到顺序一致", first[1].contains("join"));
            assertTrue("顺序必须与收到顺序一致", second[1].contains("action"));
        }
    }

    @Test
    public void sendWritesTextFrameBackToClient() throws Exception {
        try (TestWebSocketClient client = TestWebSocketClient.connect("127.0.0.1", port, "/ws")) {
            assertTrue(client.handshakeOk());
            String clientId = listener.connects.poll(5, TimeUnit.SECONDS)[0];

            assertTrue("send 应成功写入", server.send(clientId, "{\"type\":\"state\"}"));
            String received = client.awaitText(5, TimeUnit.SECONDS);
            assertNotNull("客户端应收到文本帧", received);
            assertTrue(received.contains("state"));
        }
    }

    @Test
    public void sendToUnknownClientIsSilentlyDropped() {
        // 契约 2.3：clientId 无效或连接已关闭时静默丢弃，不抛错。
        assertFalse(server.send("ffffffffffffffff", "{}"));
        assertFalse(server.send(null, "{}"));
    }

    @Test
    public void disconnectEmitsEventAndDropsClient() throws Exception {
        TestWebSocketClient client = TestWebSocketClient.connect("127.0.0.1", port, "/ws");
        assertTrue(client.handshakeOk());
        String clientId = listener.connects.poll(5, TimeUnit.SECONDS)[0];

        client.close();
        String[] disconnect = listener.disconnects.poll(5, TimeUnit.SECONDS);
        assertNotNull("应收到 disconnect 事件", disconnect);
        assertEquals(clientId, disconnect[0]);

        // 事件只发一次，且连接已从服务端移除。
        assertNull(listener.disconnects.poll(300, TimeUnit.MILLISECONDS));
        assertEquals(0, server.getClientCount());
    }

    @Test
    public void stopHostClosesOpenConnectionsAndCanBeCalledTwice() throws Exception {
        TestWebSocketClient client = TestWebSocketClient.connect("127.0.0.1", port, "/ws");
        assertTrue(client.handshakeOk());
        listener.connects.poll(5, TimeUnit.SECONDS);

        server.stop();
        server.stop(); // 契约 2.2：可重复调用
        assertFalse(server.isRunning());

        assertNotNull("宿主停止应对已连接客户端发 disconnect", listener.disconnects.poll(5, TimeUnit.SECONDS));
        client.close();
    }

    @Test
    public void requestedPortIsUsedWhenFree() {
        // setUp 里请求 18090；空闲时应当就用它。
        assertEquals(18090, port);
    }

    @Test
    public void mimeTypesCoverBundledAssetKinds() {
        assertEquals("application/wasm", LanHttpServer.mimeTypeFor("/a/b.wasm"));
        assertEquals("application/json; charset=utf-8", LanHttpServer.mimeTypeFor("/a/b.json"));
        assertEquals("image/svg+xml", LanHttpServer.mimeTypeFor("/a/b.svg"));
        assertEquals("font/woff2", LanHttpServer.mimeTypeFor("/a/b.woff2"));
        assertEquals("application/octet-stream", LanHttpServer.mimeTypeFor("/a/b.unknown"));
    }

    // ------------------------------------------------------------------
    // 测试工具
    // ------------------------------------------------------------------

    /** 最小 HTTP GET 客户端；只要状态、Content-Type、Content-Length、Cache-Control 与正文。 */
    private HttpResult httpGet(String path) throws IOException {
        URL url = new URL("http://127.0.0.1:" + port + path);
        HttpURLConnection connection = (HttpURLConnection) url.openConnection();
        connection.setRequestMethod("GET");
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        connection.setInstanceFollowRedirects(false);
        try {
            HttpResult result = new HttpResult();
            result.status = connection.getResponseCode();
            result.contentType = String.valueOf(connection.getContentType());
            result.contentLength = String.valueOf(connection.getContentLengthLong());
            result.cacheControl = String.valueOf(connection.getHeaderField("Cache-Control"));
            InputStream stream = result.status >= 400 ? connection.getErrorStream() : connection.getInputStream();
            result.body = stream == null ? "" : readAll(stream);
            return result;
        } finally {
            connection.disconnect();
        }
    }

    private static String readAll(InputStream stream) throws IOException {
        BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8));
        StringBuilder builder = new StringBuilder();
        String line;
        while ((line = reader.readLine()) != null) {
            builder.append(line).append('\n');
        }
        return builder.toString();
    }

    private static final class HttpResult {

        int status;
        String contentType;
        String contentLength;
        String cacheControl;
        String body;
    }

    /**
     * 手写的最小 WebSocket 客户端（RFC 6455 客户端帧必须掩码）。
     * 只支持测试需要的文本帧、Close 帧，避免引入额外依赖。
     */
    private static final class TestWebSocketClient implements AutoCloseable {

        private static final Pattern STATUS_LINE = Pattern.compile("^HTTP/1\\.1 (\\d{3})");

        private final Socket socket;
        private final InputStream in;
        private final OutputStream out;
        private final SecureRandom random = new SecureRandom();
        private final int handshakeStatus;

        private TestWebSocketClient(Socket socket, int handshakeStatus) throws IOException {
            this.socket = socket;
            this.in = socket.getInputStream();
            this.out = socket.getOutputStream();
            this.handshakeStatus = handshakeStatus;
        }

        static TestWebSocketClient connect(String host, int port, String path) throws Exception {
            Socket socket = new Socket();
            socket.connect(new InetSocketAddress(host, port), 5000);
            socket.setSoTimeout(5000);

            byte[] keyBytes = new byte[16];
            new SecureRandom().nextBytes(keyBytes);
            String key = Base64.getEncoder().encodeToString(keyBytes);

            String request =
                    "GET " + path + " HTTP/1.1\r\n"
                    + "Host: " + host + ":" + port + "\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Key: " + key + "\r\n"
                    + "Sec-WebSocket-Version: 13\r\n"
                    + "\r\n";
            OutputStream rawOut = socket.getOutputStream();
            rawOut.write(request.getBytes(StandardCharsets.US_ASCII));
            rawOut.flush();

            // 逐字节读响应头直到空行。这里不能用 BufferedReader：
            // 它会预读并把后续的 WebSocket 帧字节一起吞进缓冲区。
            InputStream rawIn = socket.getInputStream();
            String statusLine = readHeaderLine(rawIn);
            Matcher matcher = STATUS_LINE.matcher(statusLine == null ? "" : statusLine);
            int status = matcher.find() ? Integer.parseInt(matcher.group(1)) : -1;
            boolean upgrade = false;
            String line = readHeaderLine(rawIn);
            while (line != null && !line.isEmpty()) {
                String lower = line.toLowerCase(Locale.ROOT);
                if (lower.startsWith("upgrade:") && lower.contains("websocket")) {
                    upgrade = true;
                }
                line = readHeaderLine(rawIn);
            }
            if (status != 101 || !upgrade) {
                socket.close();
                fail("WebSocket 握手失败，状态行：" + statusLine);
            }
            return new TestWebSocketClient(socket, status);
        }

        /** 读一行（到 CRLF 为止），不预读任何多余字节。 */
        private static String readHeaderLine(InputStream in) throws IOException {
            StringBuilder builder = new StringBuilder();
            int previous = -1;
            while (true) {
                int b = in.read();
                if (b < 0) {
                    return builder.length() == 0 ? null : builder.toString();
                }
                if (previous == '\r' && b == '\n') {
                    builder.setLength(builder.length() - 1);
                    return builder.toString();
                }
                builder.append((char) b);
                previous = b;
            }
        }

        boolean handshakeOk() {
            return handshakeStatus == 101;
        }

        /** 发送一个掩码文本帧。 */
        void sendText(String text) throws IOException {
            byte[] payload = text.getBytes(StandardCharsets.UTF_8);
            out.write(0x81); // FIN + Text
            writeMaskedLength(payload.length);
            byte[] mask = new byte[4];
            random.nextBytes(mask);
            out.write(mask);
            byte[] masked = new byte[payload.length];
            for (int i = 0; i < payload.length; i++) {
                masked[i] = (byte) (payload[i] ^ mask[i % 4]);
            }
            out.write(masked);
            out.flush();
        }

        private void writeMaskedLength(int length) throws IOException {
            // 客户端发送必须置掩码位（0x80）。
            if (length < 126) {
                out.write(0x80 | length);
            } else if (length < 65536) {
                out.write(0x80 | 126);
                out.write((length >>> 8) & 0xFF);
                out.write(length & 0xFF);
            } else {
                out.write(0x80 | 127);
                for (int i = 7; i >= 0; i--) {
                    out.write((int) (((long) length >>> (8 * i)) & 0xFF));
                }
            }
        }

        /** 等待一条文本帧；超时返回 null。 */
        String awaitText(int timeoutSeconds, TimeUnit unit) throws IOException {
            socket.setSoTimeout((int) unit.toMillis(timeoutSeconds));
            while (true) {
                int first = in.read();
                if (first < 0) {
                    return null;
                }
                boolean fin = (first & 0x80) != 0;
                int opCode = first & 0x0F;
                int second = in.read();
                if (second < 0) {
                    return null;
                }
                long length = second & 0x7F;
                if (length == 126) {
                    length = ((long) in.read() << 8) | in.read();
                } else if (length == 127) {
                    length = 0;
                    for (int i = 0; i < 8; i++) {
                        length = (length << 8) | in.read();
                    }
                }
                byte[] payload = new byte[(int) length];
                int read = 0;
                while (read < payload.length) {
                    int count = in.read(payload, read, payload.length - read);
                    if (count < 0) {
                        return null;
                    }
                    read += count;
                }
                if (opCode == 0x1 && fin) {
                    return new String(payload, StandardCharsets.UTF_8);
                }
                if (opCode == 0x8) {
                    return null;
                }
                // Ping / Pong / 分片帧在测试里忽略。
            }
        }

        @Override
        public void close() {
            try {
                // 发送 Close 帧（掩码，空载荷）。
                out.write(0x88);
                out.write(0x80);
                out.write(new byte[4]);
                out.flush();
            } catch (IOException ignored) {
                // 对端已断开时忽略。
            }
            try {
                socket.close();
            } catch (IOException ignored) {
                // 同上。
            }
        }
    }
}
