# K Pad 离线桌游 APK：引擎路线调研

核验日期：2026-10-26。范围：官方文档与官方代码/许可页面；没有安装引擎、没有构建 APK、没有在 K Pad 上验证。本文件的选型结论是工程判断，不能当成真机性能结论。

## 结论

- **从零开始做一款以二维棋盘、卡牌、按钮、轻动画为主的 Android 桌游，优先 Godot + GDScript。**理由是引擎自带 2D 和 UI 能力、开放许可、正式 Android 导出与命令行构建路径。先以 Compatibility 渲染器做小原型，在 K Pad 验证后决定是否需要其他渲染器。
- **如果已有的电脑德州扑克实际上是 HTML/JavaScript/TypeScript 网页项目，先审查代码，再优先验证 Capacitor 封装。**它可以复用现有 UI 和规则，未必值得为了 APK 重写成 Godot。Phaser 是可选的 2D 网页引擎，不是封装已有网页项目的必要条件。
- **Unity 可以胜任，也支持直接构建 APK，但目前这个纯本地、偏 2D 的首个项目没有充分理由必须选它。**若已有 Unity 工程/熟练团队，或核心目标是大量 3D 微缩模型、成熟 Asset Store 插件与复杂视觉表现，则选 Unity 更合理。

## Godot：新建本地桌游的首选候选

Godot 的官方功能页介绍了节点/场景组合、GDScript、数据资源与 2D 能力，适合把棋子、卡牌、棋盘、弹窗做成可复用组件。这只证明能力覆盖，具体桌游规则、电脑对手和存档仍需要编写。[官方功能页](https://godotengine.org/features/)

官方 Android 导出指南列出 JDK、Android SDK 和导出模板等准备步骤，并支持签名配置；Android 导出器明确提供 `arm64-v8a` 开关与 APK/AAB 格式。自己的 K Pad 侧载交付采用 APK；若以后上 Google Play，需按当时平台规则配置 AAB 等发布要求。[Android 导出指南](https://docs.godotengine.org/en/stable/tutorials/export/exporting_for_android.html)、[Android 导出选项](https://docs.godotengine.org/en/stable/classes/class_editorexportplatformandroid.html)

官方将 **Compatibility** 列为 2D 游戏、无需高级渲染功能和广泛硬件覆盖的合理起点，使用 OpenGL；**Mobile** 面向较新移动硬件的 3D 与高级渲染，使用 RenderingDevice，并可用 Vulkan 等驱动。不能因为 K Pad 的 GPU 较新就默认需要 Mobile，更不能把二者在该平板上的速度差异当成已知事实。[渲染器选择](https://docs.godotengine.org/en/stable/tutorials/rendering/renderers.html)

Godot 可通过命令行 `--headless --export-release Android ...apk` 导出，适合由编码代理维护脚本并自动构建；仍需正确安装版本匹配的导出模板和 Android 工具链。[命令行导出](https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html)

资源随项目导出，规则/图片/音乐全部打包且不依赖在线服务时，可以设计成离线运行。官方有 JSON 序列化和本地文件存档教程；中断恢复、原子写入、存档版本迁移及手机后台生命周期要由项目实现并测试。[项目导出](https://docs.godotengine.org/en/stable/tutorials/export/exporting_projects.html)、[存档教程](https://docs.godotengine.org/en/stable/tutorials/io/saving_games.html)

引擎采用 MIT 许可，可以制作商业或闭源游戏；分发时需保留相应引擎版权/许可声明。该许可不替其他美术、音乐、字体、插件或被改编桌游的内容授权。[Godot 许可](https://godotengine.org/license/)

建议首个原型使用 GDScript，减少 .NET Android 的额外变量。官方 Android 导出页仍提示 C# Android 支持存在实验性和限制，不能将桌面 .NET 工程不经检查直接视为可发布 Android 工程。[Android 导出指南](https://docs.godotengine.org/en/stable/tutorials/export/exporting_for_android.html)

## Unity：可以做，但依据项目需求选择

Unity 官方提供 2D 开发体系，Android 构建流程可生成 APK 或 AAB，默认是 APK，也支持 Build and Run 安装到连接的设备。Android 应用必须签名，debug 签名可用于开发运行，正式交付宜从第一版开始保管固定签名密钥，方便后续同包名升级。[2D 开发](https://docs.unity3d.com/Manual/Unity2D.html)、[Android 构建与签名](https://docs.unity3d.com/6000.3/Documentation/Manual/android-BuildProcess.html)

截至核验日，Unity Personal 官方页面的使用资格为过去 12 个月收入及融资低于 20 万美元，符合资格时可免费使用。Unity 已在 2024-09-12 的官方公告取消游戏客户 Runtime Fee；不要引用 2023 年旧收费公告来判断今天的成本。正式选择版本和交付前仍应核对当前条款。[Personal 当前说明](https://unity.com/products/unity-personal)、[取消 Runtime Fee 公告](https://unity.com/blog/unity-is-canceling-the-runtime-fee)

工程判断：若已有可复用 Unity 工程、依赖某个可靠 Unity 插件，或游戏以 3D 视觉表现为主，选 Unity 很合理。若从零做平面棋盘/卡牌 APK，Godot 的开放许可与文本化工程工作流更符合本次小规模开发目标。这是选型偏好，不是 Unity 无法离线或无法做小型游戏。

## 网页游戏 + Capacitor：复用现有德州项目的优先验证项

Capacitor 官方有游戏开发指南，并明确介绍 Phaser + Capacitor 组合；Phaser 引擎为 MIT 许可。已有 React/Canvas/普通 DOM 项目也可以集成 Capacitor，不必为了打包而强制引入 Phaser。[Capacitor 游戏指南](https://capacitorjs.com/docs/guides/games)、[Phaser 许可](https://phaser.io/download/license)

Capacitor 的工作流是先构建网页资源，再通过 `npx cap sync` 把构建包复制到 Android/iOS 原生项目。配置中的 `webDir` 指向含 `index.html` 的编译资源目录。这提供了把网页资源随应用交付的路径，而不是每次从远程网站加载。[官方开发工作流](https://capacitorjs.com/docs/basics/workflow)、[配置说明](https://capacitorjs.com/docs/config)

因此，**离线 APK 的前提是游戏逻辑和全部必要资源能在本机运行**：移除 CDN/远程字体依赖，把规则处理放在客户端本地；若原项目依赖 Node/Socket.IO 服务器处理发牌、回合和电脑对手，需要迁移或适配这些逻辑。Capacitor 不会自动把服务器变成离线规则引擎。`server.url` 官方定位为实时重载开发用途，不宜拿它连接开发电脑后宣称离线完成。[配置说明](https://capacitorjs.com/docs/config)

Android 侧使用 WebView，并通过 Android Studio 管理原生项目；触控、音频恢复、返回键、横竖屏、后台恢复、WebView 差异都需要在目标平板上测。[Android 文档](https://capacitorjs.com/docs/android)、[App 生命周期插件](https://capacitorjs.com/docs/apis/app)

正式存档不应只依靠浏览器 `localStorage`。Capacitor 官方提示 WebView 存储可能被回收，提供适合少量数据的 Preferences API，大量或高性能存储可考察 SQLite 插件。首个小型桌游可将结构化存档通过原生持久化接口保存，再做杀进程/重启恢复测试。[官方存储说明](https://capacitorjs.com/docs/guides/storage)

## 首次验证应该交付什么

1. 单个可完整结束的小游戏或一局规则闭环，先用占位素材。
2. 固定随机种子、合法行动校验、胜负判定与存档恢复测试。
3. 签名 APK 安装到 K Pad；断网冷启动、正常操作并结束一局。
4. 检查字号与触控命中、后台切换/锁屏恢复、音量/音乐恢复、升级 APK 后的存档。
5. 通过后再批量生成统一风格美术与音乐，避免为错误的 UI 尺寸反复出图。

这些步骤是建议的验收标准，目前尚未执行。
