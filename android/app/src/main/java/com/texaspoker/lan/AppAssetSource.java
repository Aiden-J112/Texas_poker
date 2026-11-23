package com.texaspoker.lan;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;

import java.io.IOException;
import java.io.InputStream;

/**
 * 从 APK 的 {@code assets/public} 读取网页资源。
 *
 * <p>把资源读取抽成接口，是为了让 {@link LanHttpServer} 不直接依赖 Android 的
 * {@link AssetManager}：JVM 单元测试可以注入内存里的假实现，
 * 无需 Robolectric 或模拟器就能验证路由、MIME、缓存头和 SPA 回退。
 */
final class AppAssetSource implements LanHttpServer.AssetSource {

    /** 网页资源在 assets 下的根目录，由 {@code npx cap copy} 写入。 */
    private static final String ASSET_ROOT = "public";

    private final Context appContext;

    AppAssetSource(Context context) {
        this.appContext = context.getApplicationContext();
    }

    @Override
    public LanHttpServer.OpenedAsset open(String relativePath) {
        if (relativePath == null || relativePath.isEmpty()) {
            return null;
        }
        String assetPath = ASSET_ROOT + relativePath;
        AssetManager assets = appContext.getAssets();
        try {
            if (isDirectory(assets, assetPath)) {
                return null;
            }
            long length = assetLength(assets, assetPath);
            if (length < 0) {
                return null;
            }
            InputStream stream = assets.open(assetPath, AssetManager.ACCESS_STREAMING);
            return new LanHttpServer.OpenedAsset(stream, length);
        } catch (IOException e) {
            return null;
        }
    }

    private static boolean isDirectory(AssetManager assets, String assetPath) {
        int slash = assetPath.lastIndexOf('/');
        if (slash <= 0 || slash == assetPath.length() - 1) {
            return false;
        }
        String parent = assetPath.substring(0, slash);
        String name = assetPath.substring(slash + 1);
        try {
            String[] children = assets.list(parent);
            if (children == null) {
                return false;
            }
            for (String child : children) {
                if (child.equals(name)) {
                    // 目录也能被 list 出名字，用「能否再列出子项」区分文件与目录。
                    String[] grandChildren = assets.list(assetPath);
                    return grandChildren != null && grandChildren.length > 0;
                }
            }
        } catch (IOException ignored) {
            // 列不出来就当它不存在。
        }
        return false;
    }

    /**
     * 取资源长度。压缩存储的资源拿不到 {@code getDeclaredLength()} 时，
     * 退回 {@code available()} 估计值——只用于 HTTP 的 Content-Length。
     */
    private static long assetLength(AssetManager assets, String assetPath) {
        InputStream probe = null;
        try {
            AssetFileDescriptor afd = assets.openFd(assetPath);
            if (afd != null) {
                try {
                    long declared = afd.getDeclaredLength();
                    if (declared > 0) {
                        return declared;
                    }
                } finally {
                    afd.close();
                }
            }
        } catch (IOException ignored) {
            // 压缩资源没有 fd，走下面的 available() 估算。
        }
        try {
            probe = assets.open(assetPath);
            return probe.available();
        } catch (IOException e) {
            return -1;
        } finally {
            if (probe != null) {
                try {
                    probe.close();
                } catch (IOException ignored) {
                    // 关闭失败无副作用。
                }
            }
        }
    }
}
