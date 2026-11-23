package com.texaspoker.lan;

import fi.iki.elonen.NanoHTTPD;
import fi.iki.elonen.NanoHTTPD.IHTTPSession;
import fi.iki.elonen.NanoHTTPD.Response;
import fi.iki.elonen.NanoWSD;
import fi.iki.elonen.NanoWSD.WebSocket;
import fi.iki.elonen.NanoWSD.WebSocketFrame;
import fi.iki.elonen.NanoWSD.WebSocketFrame.CloseCode;

import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * 局域网宿主：同一个端口同时提供 APK 内网页资源（HTTP）与牌局传输通道（WebSocket）。
 *
 * <p>职责边界（见 docs/android-apk/lan-host-bridge-contract.md）：本类只做传输，
 * 不解析任何牌局消息；HTTP 的 {@code /ws} 升级由 NanoWSD 处理，其余路径都走
 * {@code serveHttp} 从 {@link AssetSource} 取文件。
 *
 * <p>本类刻意不 import 任何 {@code android.*}：资源读取通过 {@link AssetSource} 注入，
 * 因此可以在普通 JVM 单元测试里跑真实的 HTTP/WebSocket 往返（见 LanHttpServerTest）。
 *
 * <p>线程模型：NanoHTTPD 为每条连接单独起一个后台线程（{@link NanoHTTPD.DefaultAsyncRunner}），
 * 本类不在主线程做任何 IO；事件经 {@link Listener} 回调，由插件层再切到合适的线程投递给 JS。
 */
public final class LanHttpServer {

    /** 宿主生命周期回调；实现方负责线程安全地投递到 JS。 */
    public interface Listener {
        /** WebSocket 握手完成。 */
        void onClientConnected(String clientId);

        /** 收到一条完整文本帧。 */
        void onClientMessage(String clientId, String data);

        /** 连接关闭（对端关闭、读写出错或宿主停止）。 */
        void onClientDisconnected(String clientId);
    }

    /** 网页资源来源；APK 内实现见 AppAssetSource，测试里可注入内存实现。 */
    public interface AssetSource {

        /**
         * 打开一个资源。
         *
         * @param relativePath 以 {@code /} 开头的资源相对路径，例如 {@code /assets/index.js}
         * @return 资源句柄；不存在时返回 {@code null}
         */
        OpenedAsset open(String relativePath);
    }

    /** 已打开的资源：内容流 + 长度（长度用于 Content-Length）。 */
    public static final class OpenedAsset {

        public final InputStream stream;
        public final long length;

        public OpenedAsset(InputStream stream, long length) {
            this.stream = stream;
            this.length = length;
        }
    }

    /** 端口占用时顺延的最大尝试次数（含首选端口本身）。 */
    private static final int PORT_ATTEMPTS = 20;

    /** 候选端口上限，避免越界到系统保留端口段。 */
    private static final int MAX_PORT = 65535;

    /** 首选端口的默认值；契约未规定，取一个高位端口减少冲突。 */
    private static final int DEFAULT_PORT = 8090;

    /** WebSocket 路径；与契约文档第 2.1 节的 {@code GET /ws} 一致。 */
    private static final String WS_PATH = "/ws";

    /** SPA 回退页。 */
    private static final String INDEX_PATH = "/index.html";

    // 客户端每 5 秒发送一条心跳。断网没有 Close 帧时由 socket 读超时触发断开。
    private static final int SOCKET_READ_TIMEOUT_MS = 20_000;

    /** 生成 clientId 用；避免用 Random 造成短时间内的可预测性。 */
    private static final SecureRandom RANDOM = new SecureRandom();

    /** 限制路径穿越：解析后的资源名只允许安全字符。 */
    private static final Pattern SAFE_PATH = Pattern.compile("^[A-Za-z0-9._~%/-]+$");

    private final AssetSource assets;
    private final Listener listener;

    /** clientId → 连接。key 为 16 位十六进制随机串。 */
    private final Map<String, LanWebSocket> clients = new ConcurrentHashMap<>();

    private volatile WsHttpd server;
    private volatile int port = -1;

    public LanHttpServer(AssetSource assets, Listener listener) {
        this.assets = assets;
        this.listener = listener;
    }

    /**
     * 启动监听：先用首选端口，被占用则顺延，最多 {@value #PORT_ATTEMPTS} 个候选。
     *
     * @param preferredPort 首选端口；传 0 或非法值时用默认 8090
     * @return 实际监听的端口
     * @throws IOException 全部候选端口都不可用
     */
    public synchronized int start(int preferredPort) throws IOException {
        if (isRunning()) {
            return port;
        }

        int basePort = preferredPort > 0 && preferredPort <= MAX_PORT ? preferredPort : DEFAULT_PORT;
        IOException lastError = null;
        for (int attempt = 0; attempt < PORT_ATTEMPTS; attempt++) {
            int candidate = basePort + attempt;
            if (candidate > MAX_PORT) {
                break;
            }
            WsHttpd candidateServer = new WsHttpd(candidate);
            try {
                // 第二个参数 false：监听线程不是守护线程，stop() 时才能可靠 join 收尾。
                candidateServer.start(SOCKET_READ_TIMEOUT_MS, false);
                this.server = candidateServer;
                this.port = candidateServer.getListeningPort();
                return this.port;
            } catch (IOException | RuntimeException e) {
                lastError = e instanceof IOException
                        ? (IOException) e
                        : new IOException("端口 " + candidate + " 启动失败", e);
                // 失败时把已分配的 socket 收干净，避免影响下一个候选端口。
                try {
                    candidateServer.stop();
                } catch (RuntimeException ignored) {
                    // 清理异常不覆盖真正的启动错误。
                }
            }
        }
        throw lastError != null ? lastError : new IOException("没有可用端口");
    }

    /** 停止监听并关闭全部连接；可重复调用。 */
    public synchronized void stop() {
        WsHttpd current = this.server;
        this.server = null;
        this.port = -1;

        // 先逐个发 Close 帧，让浏览器端收到正常关闭而不是超时；再统一断开 socket。
        for (LanWebSocket socket : new ArrayList<>(clients.values())) {
            socket.closeQuietly(CloseCode.GoingAway, "服务已停止");
        }
        clients.clear();

        if (current != null) {
            try {
                current.stop();
            } catch (RuntimeException ignored) {
                // stop() 内部会吞掉大多数异常，这里只保证不把异常抛回调用方。
            }
        }
    }

    public boolean isRunning() {
        WsHttpd current = this.server;
        return current != null && current.isAlive();
    }

    public int getPort() {
        return port;
    }

    /**
     * 向指定客户端写一条文本帧。
     *
     * <p>契约要求：clientId 无效或连接已关闭时静默丢弃，不抛错。
     *
     * @return 是否真的写入了
     */
    public boolean send(String clientId, String data) {
        if (clientId == null || data == null) {
            return false;
        }
        LanWebSocket socket = clients.get(clientId);
        if (socket == null) {
            return false;
        }
        return socket.sendText(data);
    }

    public int getClientCount() {
        return clients.size();
    }

    void closeClient(String clientId) {
        LanWebSocket socket = clients.remove(clientId);
        if (socket != null) {
            socket.closeQuietly(CloseCode.GoingAway, "连接已关闭");
        }
    }

    /**
     * 枚举可用的局域网地址。
     *
     * <p>排序遵循契约「私网优先、Wi-Fi 优先」：site-local 私网地址在前，
     * 其余（含公网 IPv4）在后；同一优先级内网卡名像 Wi-Fi 的在前。
     * 没有任何可用网卡时返回空数组（契约允许 startHost 成功但 urls 为空）。
     */
    public List<String> buildUrls(int httpPort) {
        List<LanAddress> addresses = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nif = interfaces.nextElement();
                if (nif == null || nif.isLoopback() || !nif.isUp()) {
                    continue;
                }
                String nifName = nif.getName() == null ? "" : nif.getName().toLowerCase(Locale.ROOT);
                boolean wifi = nifName.startsWith("wlan") || nifName.contains("wifi") || nifName.contains("wi-fi");

                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs != null && addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (!(addr instanceof Inet4Address) || addr.isLoopbackAddress() || addr.isLinkLocalAddress()) {
                        continue;
                    }
                    String host = addr.getHostAddress();
                    if (host == null || host.indexOf(':') >= 0) {
                        continue;
                    }
                    addresses.add(new LanAddress(host, addr.isSiteLocalAddress(), wifi));
                }
            }
        } catch (SocketException ignored) {
            // 读不到网卡时按「无可用网卡」处理，交给上层提示先连 Wi-Fi 或开热点。
        }

        Collections.sort(addresses);

        Set<String> urls = new LinkedHashSet<>();
        for (LanAddress address : addresses) {
            urls.add("http://" + address.host + ":" + httpPort);
        }
        return new ArrayList<>(urls);
    }

    /** 网卡地址的排序键：私网优先，其次 Wi-Fi，最后按字符串稳定排序。 */
    private static final class LanAddress implements Comparable<LanAddress> {

        final String host;
        final boolean siteLocal;
        final boolean wifi;

        LanAddress(String host, boolean siteLocal, boolean wifi) {
            this.host = host;
            this.siteLocal = siteLocal;
            this.wifi = wifi;
        }

        @Override
        public int compareTo(LanAddress other) {
            if (this.siteLocal != other.siteLocal) {
                return this.siteLocal ? -1 : 1;
            }
            if (this.wifi != other.wifi) {
                return this.wifi ? -1 : 1;
            }
            return this.host.compareTo(other.host);
        }
    }

    // ------------------------------------------------------------------
    // HTTP 部分
    // ------------------------------------------------------------------

    /** 实际的服务器实现；NanoWSD 负责 {@code /ws} 升级，其余请求走静态资源逻辑。 */
    private final class WsHttpd extends NanoWSD {

        WsHttpd(int listenPort) {
            super(listenPort);
        }

        @Override
        protected WebSocket openWebSocket(IHTTPSession handshake) {
            LanWebSocket socket = new LanWebSocket(handshake, LanHttpServer.this);
            clients.put(socket.clientId, socket);
            return socket;
        }

        @Override
        protected Response serveHttp(IHTTPSession session) {
            return serveAsset(session);
        }
    }

    /**
     * 静态资源响应：
     * <ul>
     *   <li>命中资源就返回文件，MIME 按扩展名推断；</li>
     *   <li>{@code index.html} 带 {@code Cache-Control: no-cache}，其余带长缓存；</li>
     *   <li>未命中（含 SPA 前端路由）回退到 {@code index.html}。</li>
     * </ul>
     */
    private Response serveAsset(IHTTPSession session) {
        NanoHTTPD.Method method = session.getMethod();
        if (method != NanoHTTPD.Method.GET && method != NanoHTTPD.Method.HEAD) {
            return textResponse(Response.Status.METHOD_NOT_ALLOWED, "当前版本只支持 GET 请求。");
        }

        String requestedPath = normalizeUri(session.getUri());
        if (WS_PATH.equals(requestedPath)) {
            // 访问 /ws 却没带 Upgrade 头：多半是用浏览器直接打开了它，给出可读说明。
            return textResponse(Response.Status.BAD_REQUEST, "该路径仅接受 WebSocket 升级请求。");
        }

        AssetEntry entry = openAsset(requestedPath);
        if (entry == null) {
            // SPA 回退：任何未知路径都返回 index.html，交给前端路由处理。
            entry = openAsset(INDEX_PATH);
        }
        if (entry == null) {
            return textResponse(
                    Response.Status.NOT_FOUND,
                    "APK 内未找到网页资源，请先执行 npx cap copy android 再重新打包。");
        }

        Response response = NanoHTTPD.newFixedLengthResponse(
                Response.Status.OK, entry.mime, entry.stream, entry.length);
        response.addHeader(
                "Cache-Control",
                entry.immutable ? "public, max-age=31536000, immutable" : "no-cache");
        // 局域网原型：浏览器端与 APK 同源或跨端口访问，放开来源便于调试。
        response.addHeader("Access-Control-Allow-Origin", "*");
        // 压缩交给构建产物自身处理（.onnx/.wasm 压缩无意义），这里保持透明。
        response.setGzipEncoding(false);
        return response;
    }

    /** 取资源；越界路径与非法字符一律当作未命中，交给 SPA 回退。 */
    private AssetEntry openAsset(String path) {
        String relative = path == null ? INDEX_PATH : path;
        if (relative.isEmpty() || "/".equals(relative)) {
            relative = INDEX_PATH;
        }
        if (!SAFE_PATH.matcher(relative).matches() || relative.contains("..")) {
            return null;
        }
        OpenedAsset asset = assets.open(relative);
        if (asset == null) {
            return null;
        }
        return new AssetEntry(
                asset.stream,
                asset.length,
                mimeTypeFor(relative),
                !INDEX_PATH.equalsIgnoreCase(relative));
    }

    private static Response textResponse(Response.IStatus status, String body) {
        Response response = NanoHTTPD.newFixedLengthResponse(status, "text/plain; charset=utf-8", body);
        response.addHeader("Cache-Control", "no-store");
        response.setGzipEncoding(false);
        return response;
    }

    private static String normalizeUri(String uri) {
        if (uri == null || uri.isEmpty()) {
            return INDEX_PATH;
        }
        String path = uri;
        int query = path.indexOf('?');
        if (query >= 0) {
            path = path.substring(0, query);
        }
        int fragment = path.indexOf('#');
        if (fragment >= 0) {
            path = path.substring(0, fragment);
        }
        return path.isEmpty() ? INDEX_PATH : path;
    }

    /** 常见 Web 资源的 MIME；未知扩展名按二进制流返回，浏览器仍能下载。 */
    static String mimeTypeFor(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) {
            return "text/html; charset=utf-8";
        }
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
            return "application/javascript; charset=utf-8";
        }
        if (lower.endsWith(".css")) {
            return "text/css; charset=utf-8";
        }
        if (lower.endsWith(".json")) {
            return "application/json; charset=utf-8";
        }
        if (lower.endsWith(".svg")) {
            return "image/svg+xml";
        }
        if (lower.endsWith(".png")) {
            return "image/png";
        }
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
            return "image/jpeg";
        }
        if (lower.endsWith(".webp")) {
            return "image/webp";
        }
        if (lower.endsWith(".gif")) {
            return "image/gif";
        }
        if (lower.endsWith(".ico")) {
            return "image/x-icon";
        }
        if (lower.endsWith(".wasm")) {
            return "application/wasm";
        }
        if (lower.endsWith(".onnx")) {
            return "application/octet-stream";
        }
        if (lower.endsWith(".mp3")) {
            return "audio/mpeg";
        }
        if (lower.endsWith(".ogg")) {
            return "audio/ogg";
        }
        if (lower.endsWith(".wav")) {
            return "audio/wav";
        }
        if (lower.endsWith(".mp4")) {
            return "video/mp4";
        }
        if (lower.endsWith(".woff2")) {
            return "font/woff2";
        }
        if (lower.endsWith(".woff")) {
            return "font/woff";
        }
        if (lower.endsWith(".ttf")) {
            return "font/ttf";
        }
        if (lower.endsWith(".otf")) {
            return "font/otf";
        }
        if (lower.endsWith(".txt") || lower.endsWith(".md")) {
            return "text/plain; charset=utf-8";
        }
        return "application/octet-stream";
    }

    /** 资源句柄；长度用于 Content-Length，避免向浏览器发 chunked。 */
    private static final class AssetEntry {

        final InputStream stream;
        final long length;
        final String mime;
        final boolean immutable;

        AssetEntry(InputStream stream, long length, String mime, boolean immutable) {
            this.stream = stream;
            this.length = length;
            this.mime = mime;
            this.immutable = immutable;
        }
    }

    // ------------------------------------------------------------------
    // WebSocket 部分
    // ------------------------------------------------------------------

    /**
     * 单个客户端连接。
     *
     * <p>NanoWSD 的 {@code onMessage/onClose} 都在该连接自己的读线程上回调，
     * 因此事件天然按收到顺序投递；{@code send} 由 {@code sendFrame} 的同步写
     * 保证不会与读线程交错写坏帧。
     */
    private static final class LanWebSocket extends WebSocket {

        final String clientId;
        private final LanHttpServer owner;
        private volatile boolean closedNotified;

        LanWebSocket(IHTTPSession handshake, LanHttpServer owner) {
            super(handshake);
            this.owner = owner;
            this.clientId = newClientId();
        }

        private static String newClientId() {
            byte[] bytes = new byte[8];
            RANDOM.nextBytes(bytes);
            StringBuilder builder = new StringBuilder(16);
            for (byte b : bytes) {
                builder.append(String.format(Locale.ROOT, "%02x", b));
            }
            return builder.toString();
        }

        @Override
        protected void onOpen() {
            owner.listener.onClientConnected(clientId);
        }

        @Override
        protected void onClose(CloseCode code, String reason, boolean initiatedByRemote) {
            // NanoWSD 的 doClose 可能被调用多次（正常关闭 + finally 兜底），事件只发一次。
            if (closedNotified) {
                return;
            }
            closedNotified = true;
            owner.clients.remove(clientId);
            owner.listener.onClientDisconnected(clientId);
        }

        @Override
        protected void onMessage(WebSocketFrame message) {
            if (message == null) {
                return;
            }
            String text;
            try {
                text = message.getTextPayload();
            } catch (RuntimeException e) {
                // 非 UTF-8 载荷：丢弃该帧，不打断其它客户端。
                return;
            }
            if (text == null) {
                return;
            }
            owner.listener.onClientMessage(clientId, text);
        }

        @Override
        protected void onPong(WebSocketFrame pong) {
            // 原型不需要心跳统计；Ping 已由 NanoWSD 自动回 Pong。
        }

        @Override
        protected void onException(IOException exception) {
            // 读线程异常意味着连接已不可用，onClose 会紧接着回调，这里不重复上报。
        }

        /** 写文本帧；连接已关闭或写失败时返回 false，由调用方静默丢弃。 */
        boolean sendText(String text) {
            try {
                if (!isOpen()) {
                    return false;
                }
                send(text);
                return true;
            } catch (IOException e) {
                return false;
            } catch (RuntimeException e) {
                // 并发关闭时 NanoWSD 可能抛出 NPE（out 已被置空），等同写失败。
                return false;
            }
        }

        void closeQuietly(CloseCode code, String reason) {
            try {
                close(code, reason, false);
            } catch (IOException | RuntimeException ignored) {
                // 关闭失败不影响 stop() 的后续清理。
            }
        }
    }
}
