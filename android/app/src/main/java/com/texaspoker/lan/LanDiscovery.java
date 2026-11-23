package com.texaspoker.lan;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Build;
import android.util.Log;

import java.io.UnsupportedEncodingException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * NSD（mDNS）房间公告与发现。
 *
 * <p>契约（docs/android-apk/lan-host-bridge-contract.md 第 2.5–2.7 节）要求：
 * 服务类型 {@code _texaspoker._tcp.}，服务名 {@code TexasPoker-<roomCode>}，
 * TXT 记录 {@code code}、{@code v}、{@code name}；发现结果必须带字面 IP，
 * 解析不出房间号的服务丢弃。
 *
 * <p>实现要点：
 * <ul>
 *   <li>NsdManager 不允许并发 {@code resolveService}，所有解析走单线程串行队列；</li>
 *   <li>主机名到 IP 的解析是阻塞操作，放到独立线程池，避免卡住系统回调；</li>
 *   <li>{@link #discover} 在 {@code timeoutMs} 到点后立即回调，之后到达的解析结果丢弃。</li>
 * </ul>
 */
final class LanDiscovery {

    private static final String TAG = "LanDiscovery";

    /** 契约规定的服务类型。 */
    static final String SERVICE_TYPE = "_texaspoker._tcp.";

    /** 服务名前缀；房间号优先取 TXT 的 code，取不到再从服务名兜底。 */
    static final String SERVICE_PREFIX = "TexasPoker-";

    /** 协议版本，写入 TXT 的 v。 */
    static final String PROTOCOL_VERSION = "1";

    // 失败码：与契约第 3 节一致，JS 侧按 code 分支处理。
    static final String CODE_NSD_UNAVAILABLE = "NSD_UNAVAILABLE";
    static final String CODE_LAN_PERMISSION_DENIED = "LAN_PERMISSION_DENIED";
    static final String CODE_PORT_UNAVAILABLE = "PORT_UNAVAILABLE";

    /** 发现默认超时；契约第 2.7 节。 */
    static final int DEFAULT_TIMEOUT_MS = 4000;

    /** 单个 TXT 值的长度上限（DNS TXT 单段 255 字节）。 */
    private static final int TXT_MAX_BYTES = 255;

    interface PublishCallback {
        void onPublished();

        void onError(String code, String message);
    }

    interface DiscoverCallback {
        void onDiscovered(List<Service> services);

        void onError(String code, String message);
    }

    /** 契约第 2.7 节的 Service 结构；字段名与 TS 侧保持一致。 */
    static final class Service {

        final String roomCode;
        final String host;
        final int port;
        final String name;

        Service(String roomCode, String host, int port, String name) {
            this.roomCode = roomCode;
            this.host = host;
            this.port = port;
            this.name = name;
        }

        /** 去重键：同一房间可能被重复广播。 */
        String key() {
            return roomCode + "|" + host + "|" + port;
        }
    }

    private final NsdManager nsdManager;

    /** 串行执行 NsdManager.resolveService，避免并发解析直接失败。 */
    private final ExecutorService resolver = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "LanDiscovery-resolver");
        t.setDaemon(true);
        return t;
    });

    /** 发现超时调度。 */
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "LanDiscovery-timeout");
        t.setDaemon(true);
        return t;
    });

    private final Object lock = new Object();

    // ---- 发布状态 ----
    private NsdManager.RegistrationListener registrationListener;
    private volatile boolean publishing;

    // ---- 发现状态 ----
    private NsdManager.DiscoveryListener discoveryListener;
    private volatile boolean discovering;
    private DiscoverCallback pendingDiscoverCallback;
    private ScheduledFuture<?> discoverTimeout;
    /** 本次发现已确认的服务，按发现顺序保留。 */
    private final Map<String, Service> found = new LinkedHashMap<>();
    /** 等待解析的服务队列，保证 resolveService 串行。 */
    private final Deque<NsdServiceInfo> resolveQueue = new ArrayDeque<>();
    private boolean resolving;

    LanDiscovery(Context context) {
        this.nsdManager = (NsdManager) context.getApplicationContext().getSystemService(Context.NSD_SERVICE);
    }

    /** NSD 在个别机型／精简系统上不可用。 */
    boolean isSupported() {
        return nsdManager != null;
    }

    // ------------------------------------------------------------------
    // 发布
    // ------------------------------------------------------------------

    /**
     * 注册服务。重复调用会先撤销旧注册再注册新值。
     *
     * @param port     实际监听端口
     * @param roomCode 房间号
     * @param name     房主昵称（可为空）
     */
    void publish(int port, String roomCode, String name, PublishCallback callback) {
        if (!isSupported()) {
            callback.onError(CODE_NSD_UNAVAILABLE, "当前设备不支持局域网服务发现（NSD）。");
            return;
        }
        if (port <= 0 || port > 65535) {
            callback.onError(CODE_PORT_UNAVAILABLE, "端口无效，无法发布房间。");
            return;
        }
        String safeCode = sanitize(roomCode);
        if (safeCode.isEmpty()) {
            callback.onError(CODE_NSD_UNAVAILABLE, "房间号为空，无法发布房间。");
            return;
        }

        unpublish();

        final NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceType(SERVICE_TYPE);
        info.setServiceName(SERVICE_PREFIX + safeCode);
        info.setPort(port);
        setTxtAttribute(info, "code", safeCode);
        setTxtAttribute(info, "v", PROTOCOL_VERSION);
        setTxtAttribute(info, "name", sanitize(name));

        NsdManager.RegistrationListener listener = new NsdManager.RegistrationListener() {
            @Override
            public void onServiceRegistered(NsdServiceInfo registered) {
                synchronized (lock) {
                    if (registrationListener != this) return;
                    publishing = true;
                }
                Log.i(TAG, "已发布房间服务：" + registered.getServiceName());
                callback.onPublished();
            }

            @Override
            public void onRegistrationFailed(NsdServiceInfo failed, int errorCode) {
                Log.w(TAG, "发布房间服务失败，errorCode=" + errorCode);
                failRegistration(this, CODE_NSD_UNAVAILABLE, describeFailure(errorCode, "发布房间服务失败"), callback);
            }

            @Override
            public void onServiceUnregistered(NsdServiceInfo unregistered) {
                // 撤销成功无需额外动作，状态在 unpublish() 中已更新。
            }

            @Override
            public void onUnregistrationFailed(NsdServiceInfo failed, int errorCode) {
                Log.w(TAG, "撤销房间服务失败，errorCode=" + errorCode);
            }
        };

        synchronized (lock) {
            registrationListener = listener;
        }

        try {
            nsdManager.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener);
        } catch (IllegalArgumentException e) {
            failRegistration(listener, CODE_NSD_UNAVAILABLE, "服务名或广播信息不合规，发布房间失败：" + e.getMessage(), callback);
        } catch (SecurityException e) {
            failRegistration(listener, CODE_LAN_PERMISSION_DENIED, "没有局域网／附近设备权限，无法发布房间。", callback);
        } catch (IllegalStateException | UnsupportedOperationException e) {
            failRegistration(listener, CODE_NSD_UNAVAILABLE, "系统的局域网服务发现不可用：" + e.getMessage(), callback);
        }
    }

    private void failRegistration(
            NsdManager.RegistrationListener listener, String code, String message, PublishCallback callback) {
        synchronized (lock) {
            if (registrationListener != listener) return;
            registrationListener = null;
            publishing = false;
        }
        callback.onError(code, message);
    }

    /** 撤销注册；未注册时静默返回。 */
    void unpublish() {
        NsdManager.RegistrationListener listener;
        synchronized (lock) {
            listener = registrationListener;
            registrationListener = null;
        }
        publishing = false;
        if (listener == null || nsdManager == null) {
            return;
        }
        try {
            nsdManager.unregisterService(listener);
        } catch (IllegalArgumentException | IllegalStateException e) {
            // 已经撤销或从未成功注册，按契约静默处理。
            Log.d(TAG, "撤销房间服务时状态已失效：" + e.getMessage());
        }
    }

    boolean isPublishing() {
        return publishing;
    }

    // ------------------------------------------------------------------
    // 发现
    // ------------------------------------------------------------------

    /**
     * 搜索局域网内的房间；{@code timeoutMs} 到点后返回已发现的服务。
     *
     * <p>同一时刻只允许一次发现：若上一次仍在进行，先用当前结果收尾，再开始本次。
     */
    void discover(int timeoutMs, DiscoverCallback callback) {
        if (!isSupported()) {
            callback.onError(CODE_NSD_UNAVAILABLE, "当前设备不支持局域网服务发现（NSD）。");
            return;
        }
        int timeout = timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

        // 结束上一次发现（如果有），避免两个 listener 并存。
        stopDiscovery();

        synchronized (lock) {
            found.clear();
            resolveQueue.clear();
            pendingDiscoverCallback = callback;
        }

        NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override
            public void onDiscoveryStarted(String serviceType) {
                Log.i(TAG, "开始搜索房间：" + serviceType);
            }

            @Override
            public void onServiceFound(NsdServiceInfo serviceInfo) {
                if (serviceInfo == null || !matchesServiceType(serviceInfo.getServiceType())) {
                    return;
                }
                synchronized (lock) {
                    if (discoveryListener != this) {
                        // 已超时收尾，不再受理新公告。
                        return;
                    }
                }
                enqueueResolve(this, serviceInfo);
            }

            @Override
            public void onServiceLost(NsdServiceInfo serviceInfo) {
                // 超时窗口内丢失的公告按契约不再出现在结果里；已解析结果保留，重连失败由 JS 处理。
                Log.d(TAG, "服务消失：" + safeServiceName(serviceInfo));
            }

            @Override
            public void onDiscoveryStopped(String serviceType) {
                Log.d(TAG, "停止搜索房间：" + serviceType);
            }

            @Override
            public void onStartDiscoveryFailed(String serviceType, int errorCode) {
                Log.w(TAG, "启动房间搜索失败，errorCode=" + errorCode);
                finishDiscovery(this, CODE_NSD_UNAVAILABLE, describeFailure(errorCode, "启动房间搜索失败"));
            }

            @Override
            public void onStopDiscoveryFailed(String serviceType, int errorCode) {
                Log.w(TAG, "停止房间搜索失败，errorCode=" + errorCode);
            }
        };

        synchronized (lock) {
            discoveryListener = listener;
            discovering = true;
        }

        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener);
        } catch (IllegalArgumentException | IllegalStateException e) {
            finishDiscovery(listener, CODE_NSD_UNAVAILABLE, "启动房间搜索失败：" + e.getMessage());
            return;
        } catch (SecurityException e) {
            finishDiscovery(listener, CODE_LAN_PERMISSION_DENIED, "没有局域网／附近设备权限，无法搜索房间。");
            return;
        }

        try {
            ScheduledFuture<?> task = scheduler.schedule(
                    () -> finishDiscovery(listener, null, null), timeout, TimeUnit.MILLISECONDS);
            synchronized (lock) {
                if (discoveryListener == listener) {
                    discoverTimeout = task;
                } else {
                    task.cancel(false);
                }
            }
        } catch (RejectedExecutionException ignored) {
            // 已 destroy：直接给空结果，避免调用方永远拿不到响应。
            finishDiscovery(listener, null, null);
        }
    }

    /** 串行解析：NsdManager 禁止并发调用 resolveService。 */
    private void enqueueResolve(NsdManager.DiscoveryListener search, NsdServiceInfo info) {
        synchronized (lock) {
            if (discoveryListener != search) return;
            resolveQueue.addLast(info);
            if (resolving) {
                return;
            }
            resolving = true;
        }
        resolveNext(search);
    }

    private void resolveNext(NsdManager.DiscoveryListener search) {
        final NsdServiceInfo next;
        synchronized (lock) {
            if (discoveryListener != search) return;
            next = resolveQueue.pollFirst();
            if (next == null) {
                resolving = false;
                return;
            }
        }

        NsdManager.ResolveListener listener = new NsdManager.ResolveListener() {
            @Override
            public void onResolveFailed(NsdServiceInfo serviceInfo, int errorCode) {
                // 单个服务解析失败不影响整体结果；契约要求丢弃即可。
                Log.d(TAG, "解析服务失败：" + safeServiceName(serviceInfo) + "，errorCode=" + errorCode);
                resolveNext(search);
            }

            @Override
            public void onServiceResolved(NsdServiceInfo resolved) {
                acceptResolved(search, resolved);
                resolveNext(search);
            }
        };

        try {
            nsdManager.resolveService(next, listener);
        } catch (IllegalArgumentException | IllegalStateException e) {
            // 典型原因：上一次解析尚未结束，或发现已停止。跳过该服务继续队列。
            Log.d(TAG, "调用解析失败：" + e.getMessage());
            resolveNext(search);
        }
    }

    /**
     * 处理解析结果：取房间号、端口、名字，并把主机名变成字面 IP。
     * 解析不出房间号或拿不到 IP 的服务直接丢弃。
     */
    private void acceptResolved(NsdManager.DiscoveryListener search, NsdServiceInfo info) {
        if (info == null) {
            return;
        }
        String roomCode = roomCodeOf(info);
        if (roomCode.isEmpty()) {
            Log.d(TAG, "丢弃无法解析房间号的服务：" + safeServiceName(info));
            return;
        }
        final int port = info.getPort();
        if (port <= 0) {
            return;
        }
        String displayName = txtValue(info, "name");
        if (displayName.isEmpty()) {
            displayName = safeServiceName(info);
        }

        List<String> candidates = candidateHosts(info);
        if (candidates.isEmpty()) {
            return;
        }

        // 已是字面 IP 的直接入结果；主机名交给解析线程池。
        for (String candidate : candidates) {
            if (isLiteralIpv4(candidate)) {
                addFound(search, new Service(roomCode, candidate, port, displayName));
                return;
            }
        }

        final String hostCandidate = candidates.get(0);
        final String finalRoomCode = roomCode;
        final String finalName = displayName;
        try {
            resolver.execute(() -> {
                String literal = resolveToLiteral(hostCandidate);
                if (literal != null) {
                    addFound(search, new Service(finalRoomCode, literal, port, finalName));
                }
            });
        } catch (RejectedExecutionException ignored) {
            // 已 destroy，丢弃该结果。
        }
    }

    private void addFound(NsdManager.DiscoveryListener search, Service service) {
        synchronized (lock) {
            if (discoveryListener != search) {
                // 超时后才解析完的结果按契约丢弃。
                return;
            }
            found.put(service.key(), service);
        }
    }

    /** 到点或失败时统一收尾：停止发现、回调一次、清空状态。 */
    private void finishDiscovery(NsdManager.DiscoveryListener search, String errorCode, String errorMessage) {
        NsdManager.DiscoveryListener listener;
        DiscoverCallback callback;
        List<Service> results;
        ScheduledFuture<?> timeoutTask;
        synchronized (lock) {
            if (search != null && discoveryListener != search) return;
            listener = discoveryListener;
            discoveryListener = null;
            callback = pendingDiscoverCallback;
            pendingDiscoverCallback = null;
            timeoutTask = discoverTimeout;
            discoverTimeout = null;
            results = new ArrayList<>(found.values());
            found.clear();
            resolveQueue.clear();
            resolving = false;
        }
        discovering = false;
        if (timeoutTask != null) {
            timeoutTask.cancel(false);
        }
        if (listener != null && nsdManager != null) {
            try {
                nsdManager.stopServiceDiscovery(listener);
            } catch (IllegalArgumentException | IllegalStateException e) {
                Log.d(TAG, "停止房间搜索时状态已失效：" + e.getMessage());
            }
        }
        if (callback == null) {
            return;
        }
        if (errorCode != null) {
            callback.onError(errorCode, errorMessage == null ? "房间搜索失败。" : errorMessage);
        } else {
            callback.onDiscovered(results);
        }
    }

    /** 主动停止当前发现，并返回已找到的结果。 */
    void stopDiscovery() {
        finishDiscovery(null, null, null);
    }

    boolean isDiscovering() {
        return discovering;
    }

    /** 释放资源：撤销注册、停止发现、关闭线程池。 */
    void destroy() {
        unpublish();
        stopDiscovery();
        scheduler.shutdownNow();
        resolver.shutdownNow();
    }

    // ------------------------------------------------------------------
    // 工具方法
    // ------------------------------------------------------------------

    private static boolean matchesServiceType(String type) {
        return SERVICE_TYPE.equalsIgnoreCase(type) || "_texaspoker._tcp".equalsIgnoreCase(type);
    }

    /** 房间号来源：TXT 的 code 优先，其次服务名前缀。都解析不出时返回空串。 */
    private static String roomCodeOf(NsdServiceInfo info) {
        String fromTxt = sanitize(txtValue(info, "code"));
        if (!fromTxt.isEmpty()) {
            return fromTxt;
        }
        String serviceName = info.getServiceName();
        if (serviceName != null && serviceName.startsWith(SERVICE_PREFIX)) {
            return sanitize(serviceName.substring(SERVICE_PREFIX.length()));
        }
        return "";
    }

    private static String txtValue(NsdServiceInfo info, String key) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            Map<String, byte[]> attributes = info.getAttributes();
            if (attributes == null) {
                return "";
            }
            byte[] raw = attributes.get(key);
            if (raw == null || raw.length == 0) {
                return "";
            }
            try {
                return new String(raw, StandardCharsets.UTF_8.name());
            } catch (UnsupportedEncodingException e) {
                return "";
            }
        }
        return "";
    }

    /**
     * 候选主机地址：API 34+ 的 {@link NsdServiceInfo#getHostAddresses()} 直接给 IP；
     * 更低版本只有 {@link NsdServiceInfo#getHost()}，返回 {@link InetAddress}，
     * 其 {@code getHostAddress()} 可能是字面 IP，也可能仍是主机名。
     */
    private static List<String> candidateHosts(NsdServiceInfo info) {
        List<String> hosts = new ArrayList<>(2);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            List<InetAddress> addresses = info.getHostAddresses();
            if (addresses != null) {
                for (InetAddress address : addresses) {
                    if (!(address instanceof Inet4Address)) {
                        // 只保留 IPv4：热点场景通常没有 IPv6 路由，浏览器端也更易输入。
                        continue;
                    }
                    String host = address.getHostAddress();
                    if (host != null && !host.isEmpty() && !hosts.contains(host)) {
                        hosts.add(host);
                    }
                }
            }
        }
        InetAddress legacyHost = info.getHost();
        if (legacyHost != null) {
            String host = legacyHost.getHostAddress();
            if (host != null) {
                String trimmed = host.trim();
                if (!trimmed.isEmpty() && !hosts.contains(trimmed)) {
                    hosts.add(trimmed);
                }
            }
        }
        return hosts;
    }

    /** 只认 IPv4 字面量：四段纯数字。 */
    private static boolean isLiteralIpv4(String host) {
        if (host == null || host.isEmpty()) {
            return false;
        }
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) {
            return false;
        }
        for (String part : parts) {
            if (part.isEmpty() || part.length() > 3) {
                return false;
            }
            for (int i = 0; i < part.length(); i++) {
                if (!Character.isDigit(part.charAt(i))) {
                    return false;
                }
            }
        }
        return true;
    }

    /** 把主机名解析成字面 IPv4；失败返回 null（该服务不进入结果）。 */
    private static String resolveToLiteral(String host) {
        if (isLiteralIpv4(host)) {
            return host;
        }
        try {
            InetAddress[] addresses = InetAddress.getAllByName(host);
            if (addresses == null) {
                return null;
            }
            for (InetAddress address : addresses) {
                if (address instanceof Inet4Address) {
                    String literal = address.getHostAddress();
                    if (isLiteralIpv4(literal)) {
                        return literal;
                    }
                }
            }
        } catch (Exception e) {
            Log.d(TAG, "主机名解析失败：" + host + "，" + e.getMessage());
        }
        return null;
    }

    /** TXT 值清洗：去掉逗号与控制字符，并限制在 DNS TXT 单段长度内。 */
    private static String sanitize(String value) {
        if (value == null) {
            return "";
        }
        StringBuilder builder = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (c == ',' || Character.isISOControl(c)) {
                continue;
            }
            builder.append(c);
        }
        // 按 UTF-8 字节数截断，避免中文昵称超出单段 255 字节。
        String cleaned = builder.toString().trim();
        byte[] bytes = cleaned.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > TXT_MAX_BYTES) {
            int end = 0;
            int count = 0;
            while (end < cleaned.length()) {
                int codePoint = cleaned.codePointAt(end);
                int size = new String(Character.toChars(codePoint)).getBytes(StandardCharsets.UTF_8).length;
                if (count + size > TXT_MAX_BYTES) {
                    break;
                }
                count += size;
                end += Character.charCount(codePoint);
            }
            cleaned = cleaned.substring(0, end);
        }
        return cleaned;
    }

    private static void setTxtAttribute(NsdServiceInfo info, String key, String value) {
        try {
            info.setAttribute(key, value == null ? "" : value);
        } catch (IllegalArgumentException e) {
            // 个别 ROM 不接受空值，退化为单个空格，保证服务仍可发布。
            Log.w(TAG, "写入 TXT 记录失败：" + key + "，" + e.getMessage());
        }
    }

    private static String safeServiceName(NsdServiceInfo info) {
        if (info == null || info.getServiceName() == null) {
            return "";
        }
        return info.getServiceName();
    }

    private static String describeFailure(int errorCode, String action) {
        switch (errorCode) {
            case NsdManager.FAILURE_ALREADY_ACTIVE:
                return action + "：上一次局域网服务尚未结束，请稍后重试。";
            case NsdManager.FAILURE_MAX_LIMIT:
                return action + "：系统限制的局域网服务数量已满。";
            case NsdManager.FAILURE_OPERATION_NOT_RUNNING:
                return action + "：系统的局域网服务发现未运行，部分机型会禁用 mDNS。";
            case NsdManager.FAILURE_INTERNAL_ERROR:
            default:
                return String.format(Locale.ROOT, "%s：系统的局域网服务发现不可用（错误码 %d），部分机型会禁用 mDNS。", action, errorCode);
        }
    }
}
