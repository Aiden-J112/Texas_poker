import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor 8 配置：只负责把 Vite 产物装进 WebView，并在安卓侧提供 LanHost 原生插件。
 *
 * 约定：
 * - 不配置 `cordova` 与任何 `webAssetDir` 之外的构建钩子，避免 Capacitor 自动触发打包命令
 *   打断现有的 `npm run build`／`npm run server:build` 流程。
 * - `webDir` 固定为 `dist`：正式网页资源由 `vite build --mode online` 产出，
 *   `npx cap copy android` 只会把它复制到 `android/app/src/main/assets/public`。
 * - `server.androidScheme: 'http'` + `allowMixedContent: true`：原型阶段局域网传输为明文，
 *   详见 docs/android-apk/lan-host-bridge-contract.md。
 */
const config: CapacitorConfig = {
  appId: 'com.texaspoker.lan',
  appName: 'Texas Poker LAN',
  webDir: 'dist',
  server: {
    androidScheme: 'http',
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
