package com.texaspoker.lan;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * LanHost：安卓房主的局域网传输插件。
 *
 * <p>契约见 docs/android-apk/lan-host-bridge-contract.md。插件只做四件事：
 * 起 HTTP/WebSocket 监听、把收到的文本转成 {@code message} 事件、把 JS 的文本写回连接、
 * 用 NSD 公告／搜索房间。牌局规则全部在 WebView 的 JS 里。
 *
 * <p>方法：{@code startHost}、{@code stopHost}、{@code send}、{@code publishRoom}、
 * {@code unpublishRoom}、{@code discoverRooms}。
 * 事件：{@code connect}、{@code disconnect}、{@code message}、{@code appState}。
 */
@CapacitorPlugin(
        name = "LanHost",
        permissions = {
            // Android 13+ 才存在；低版本系统上该别名会被视为已授予。
            @Permission(
                    alias = "nearbyWifi",
                    strings = { Manifest.permission.NEARBY_WIFI_DEVICES })
        })
public class LanHostPlugin extends Plugin {

    // 失败码：与契约第 3 节完全一致，JS 侧按 code 分支给出可执行提示。
    private static final String CODE_LAN_PERMISSION_DENIED = "LAN_PERMISSION_DENIED";
    private static final String CODE_PORT_UNAVAILABLE = "PORT_UNAVAILABLE";
    private static final String CODE_NSD_UNAVAILABLE = "NSD_UNAVAILABLE";

    /** 权限回调方法名，由 Capacitor 反射按名字查找。 */
    private static final String PERMISSION_CALLBACK = "lanPermissionCallback";

    /** 默认首选端口；契约未规定，JS 侧可显式传入。 */
    private static final int DEFAULT_PORT = 8090;

    private LanHttpServer httpServer;
    private LanDiscovery discovery;
    private volatile boolean activityStarted = true;

    /**
     * 专用执行线程：startHost / stopHost 会做 socket 绑定与关闭，不能占用 WebView 主线程，
     * 也不能占用 Capacitor 的插件线程（否则并发调用会互相等待）。
     */
    private final ExecutorService hostExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "LanHost-executor");
        t.setDaemon(true);
        return t;
    });

    @Override
    public void load() {
        httpServer = new LanHttpServer(new AppAssetSource(getContext()), new LanHttpServer.Listener() {
            @Override
            public void onClientConnected(String clientId) {
                JSObject payload = new JSObject();
                payload.put("clientId", clientId);
                notifyListeners("connect", payload);
            }

            @Override
            public void onClientMessage(String clientId, String data) {
                JSObject payload = new JSObject();
                payload.put("clientId", clientId);
                payload.put("data", data);
                notifyListeners("message", payload);
            }

            @Override
            public void onClientDisconnected(String clientId) {
                JSObject payload = new JSObject();
                payload.put("clientId", clientId);
                notifyListeners("disconnect", payload);
            }
        });
        discovery = new LanDiscovery(getContext());
    }

    @Override
    protected void handleOnStart() {
        activityStarted = true;
        super.handleOnStart();
        notifyAppState(true);
    }

    /**
     * 退到后台：只通知 JS「房主失去前台」，宽限计时与牌局暂停都由 Hub 决定。
     *
     * <p>这里<b>不</b>停止监听：一旦停止，客人的连接立刻断开、房间号也从 NSD 消失，
     * 120 秒宽限就无从谈起（见 ADR 0005）。
     */
    @Override
    protected void handleOnStop() {
        activityStarted = false;
        super.handleOnStop();
        notifyAppState(false);
    }

    @Override
    protected void handleOnDestroy() {
        hostExecutor.execute(() -> {
            httpServer.stop();
            discovery.destroy();
        });
        hostExecutor.shutdown();
        super.handleOnDestroy();
    }

    // ------------------------------------------------------------------
    // 2.1 startHost({ port?: number }) -> { port, urls }
    // ------------------------------------------------------------------

    @PluginMethod
    public void startHost(PluginCall call) {
        if (!hasLanPermission()) {
            // 走 Capacitor 的权限流程；用户拒绝后由回调统一按 LAN_PERMISSION_DENIED 拒绝。
            requestPermissionForAlias("nearbyWifi", call, PERMISSION_CALLBACK);
            return;
        }
        doStartHost(call);
    }

    /** 权限结果回调：授予则继续开房间，拒绝按契约给 LAN_PERMISSION_DENIED。 */
    @PermissionCallback
    private void lanPermissionCallback(PluginCall call) {
        String method = call.getMethodName();
        if (!hasLanPermission()) {
            call.reject("没有局域网／附近设备权限，无法开启局域网牌桌。请在系统设置中允许“附近的设备”。",
                    CODE_LAN_PERMISSION_DENIED);
            return;
        }
        if ("startHost".equals(method)) {
            doStartHost(call);
        } else if ("discoverRooms".equals(method)) {
            doDiscoverRooms(call);
        } else {
            // 其它方法（publishRoom 等）不需要权限，直接按原名重放一次即可。
            call.reject("权限授予后无法继续当前操作。", CODE_LAN_PERMISSION_DENIED);
        }
    }

    private void doStartHost(PluginCall call) {
        Integer requested = call.getInt("port");
        final int preferredPort = requested == null ? DEFAULT_PORT : requested;
        try {
            hostExecutor.execute(() -> {
                if (!activityStarted) {
                    call.reject("请回到应用前台后重新建房。", CODE_PORT_UNAVAILABLE);
                    return;
                }
                try {
                    int actualPort = httpServer.start(preferredPort);
                    List<String> urls = httpServer.buildUrls(actualPort);
                    JSObject result = new JSObject();
                    result.put("port", actualPort);
                    result.put("urls", toJsArray(urls));
                    call.resolve(result);
                } catch (IOException e) {
                    call.reject("端口 " + preferredPort + " 起连续 20 个端口都被占用，无法开启局域网牌桌。",
                            CODE_PORT_UNAVAILABLE);
                } catch (SecurityException e) {
                    call.reject("没有局域网权限，无法监听端口。", CODE_LAN_PERMISSION_DENIED);
                } catch (RuntimeException e) {
                    call.reject("开启局域网牌桌失败：" + e.getMessage(), CODE_PORT_UNAVAILABLE);
                }
            });
        } catch (RejectedExecutionException e) {
            call.reject("插件已释放，无法开启局域网牌桌。", CODE_PORT_UNAVAILABLE);
        }
    }

    // ------------------------------------------------------------------
    // 2.2 stopHost() -> void
    // ------------------------------------------------------------------

    @PluginMethod
    public void stopHost(PluginCall call) {
        try {
            hostExecutor.execute(() -> {
                stopEverything();
                call.resolve();
            });
        } catch (RejectedExecutionException e) {
            // 线程池已关闭时插件已释放，直接按成功返回，符合契约「可重复调用」。
            call.resolve();
        }
    }

    // ------------------------------------------------------------------
    // 2.3 send({ clientId, data }) -> void
    // ------------------------------------------------------------------

    @PluginMethod
    public void send(PluginCall call) {
        String clientId = call.getString("clientId");
        String data = call.getString("data");
        if (clientId == null || clientId.isEmpty() || data == null) {
            // 契约要求：无效 clientId 静默丢弃，不抛错，避免牌局被网络异常打断。
            call.resolve();
            return;
        }
        // 写帧是内存操作 + 一次 socket 写，主线程完成不会造成可感知阻塞。
        httpServer.send(clientId, data);
        call.resolve();
    }

    @PluginMethod
    public void closeClient(PluginCall call) {
        String clientId = call.getString("clientId");
        if (clientId != null) httpServer.closeClient(clientId);
        call.resolve();
    }

    // ------------------------------------------------------------------
    // 2.5 publishRoom({ port, roomCode, name }) -> void
    // ------------------------------------------------------------------

    @PluginMethod
    public void publishRoom(PluginCall call) {
        Integer port = call.getInt("port");
        String roomCode = call.getString("roomCode");
        String name = call.getString("name", "");

        if (roomCode == null || roomCode.trim().isEmpty()) {
            call.reject("房间号为空，无法发布房间。", CODE_NSD_UNAVAILABLE);
            return;
        }
        try {
            hostExecutor.execute(() -> {
                int activePort = httpServer.getPort();
                if (!activityStarted || activePort <= 0 || (port != null && port != activePort)) {
                    call.reject("局域网牌桌尚未启动，无法发布房间。", CODE_PORT_UNAVAILABLE);
                    return;
                }
                discovery.publish(activePort, roomCode, name, new LanDiscovery.PublishCallback() {
                    @Override
                    public void onPublished() {
                        call.resolve();
                    }

                    @Override
                    public void onError(String code, String message) {
                        call.reject(message, code);
                    }
                });
            });
        } catch (RejectedExecutionException e) {
            call.reject("插件已释放，无法发布房间。", CODE_NSD_UNAVAILABLE);
        }
    }


    // ------------------------------------------------------------------
    // 2.6 unpublishRoom() -> void
    // ------------------------------------------------------------------

    @PluginMethod
    public void unpublishRoom(PluginCall call) {
        // 契约：未注册时静默返回。
        discovery.unpublish();
        call.resolve();
    }

    // ------------------------------------------------------------------
    // 2.7 discoverRooms({ timeoutMs? }) -> { services: Service[] }
    // ------------------------------------------------------------------

    @PluginMethod
    public void discoverRooms(PluginCall call) {
        if (!hasLanPermission()) {
            requestPermissionForAlias("nearbyWifi", call, PERMISSION_CALLBACK);
            return;
        }
        doDiscoverRooms(call);
    }

    private void doDiscoverRooms(PluginCall call) {
        Integer requested = call.getInt("timeoutMs");
        int timeoutMs = requested == null ? LanDiscovery.DEFAULT_TIMEOUT_MS : requested;

        // 解析与超时都在 LanDiscovery 的后台线程上完成，这里只负责把结果搬成 JS 结构。
        discovery.discover(timeoutMs, new LanDiscovery.DiscoverCallback() {
            @Override
            public void onDiscovered(List<LanDiscovery.Service> services) {
                JSArray array = new JSArray();
                for (LanDiscovery.Service service : services) {
                    JSObject item = new JSObject();
                    item.put("roomCode", service.roomCode);
                    item.put("host", service.host);
                    item.put("port", service.port);
                    item.put("name", service.name);
                    array.put(item);
                }
                JSObject result = new JSObject();
                result.put("services", array);
                call.resolve(result);
            }

            @Override
            public void onError(String code, String message) {
                call.reject(message, code);
            }
        });
    }

    // ------------------------------------------------------------------
    // 内部工具
    // ------------------------------------------------------------------

    /**
     * 把前台/后台信号投递给 JS。
     *
     * <p>载荷是 {@code { foreground: boolean }}，与牌局内容无关；
     * 原生仍然不解析任何牌局消息（ADR 0005）。
     */
    private void notifyAppState(boolean foreground) {
        JSObject payload = new JSObject();
        payload.put("foreground", foreground);
        notifyListeners("appState", payload);
    }

    /** 停止监听、断开全部连接、撤销 NSD 注册；可重复调用。 */
    private void stopEverything() {
        try {
            discovery.stopDiscovery();
        } catch (RuntimeException ignored) {
            // 停止发现失败不影响停止监听。
        }
        try {
            discovery.unpublish();
        } catch (RuntimeException ignored) {
            // 撤销注册失败按契约静默处理。
        }
        try {
            httpServer.stop();
        } catch (RuntimeException ignored) {
            // 停止监听失败同上。
        }
    }

    /**
     * 局域网权限判断。
     *
     * <p>API 33+ 需要 NEARBY_WIFI_DEVICES；更低版本上设备发现走 INTERNET 权限，
     * 这里始终返回 true（INTERNET 是普通权限，安装即授予）。
     */
    private boolean hasLanPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true;
        }
        return getPermissionState("nearbyWifi") == com.getcapacitor.PermissionState.GRANTED
                || getContext().checkSelfPermission(Manifest.permission.NEARBY_WIFI_DEVICES)
                        == PackageManager.PERMISSION_GRANTED;
    }

    private static JSArray toJsArray(List<String> values) {
        JSArray array = new JSArray();
        for (String value : values) {
            array.put(value);
        }
        return array;
    }
}
