package com.texaspoker.lan;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

/**
 * 应用入口：在 WebView 桥接初始化后注册 LanHost 原生插件。
 *
 * <p>必须在 {@code super.onCreate} 之前注册，否则桥接建立时
 * {@code capacitor.plugins.json} 与运行时注册表已固化，插件的 JS 代理会拿不到方法。
 */
public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(LanHostPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
