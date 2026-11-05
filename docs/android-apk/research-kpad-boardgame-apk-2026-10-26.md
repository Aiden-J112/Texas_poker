# K Pad 离线桌游 APK：可行性、开源项目与开发建议

调研日期：2026-10-26。目标是在自己的安卓平板上安装和本地游玩，暂不部署公网服务。本次核验官方文档、作者仓库和部分源码；没有构建或安装 APK，没有验证 K Pad 上的性能、规则完整性、电脑对手水平或最终视听效果。

## 判断与建议

可以做。以棋盘、卡牌、按钮、轻动画为主的桌游，适合开发成独立 Android 应用。AI 可以在开发阶段制作插画和音乐，审核后的文件随 APK 打包；规则、存档和电脑对手在本机运行。Godot 和 Unity 都有正式 Android 导出路径，网页工程也可以通过 Capacitor 集成 Android。[Godot Android 导出](https://docs.godotengine.org/en/stable/tutorials/export/exporting_for_android.html)、[Unity Android 构建](https://docs.unity3d.com/6000.3/Documentation/Manual/android-BuildProcess.html)、[Capacitor 工作流](https://capacitorjs.com/docs/basics/workflow)

工程建议是：**新建二维桌游优先 Godot + GDScript；已有网页德州先评估复用和 Capacitor 封装；想先体验开源成品则优先核验 PokerTH，想评估多游戏集合则考察 GameNest。**这些是基于目标和源码的选型判断，不是真机实测排名。

此前电脑版德州扑克工程的位置和技术栈本次未定位到，因此“可复用网页项目”是条件判断，不能声称已经确认迁移成本。

## 先定义本地游玩方式

| 方式 | 不部署公网是否可行 | 实际需要做什么 |
| --- | --- | --- |
| 一个人对电脑 | 可行 | 游戏规则之外，还需要电脑决策策略；强度要单独验收 |
| 多人轮流操作一台平板 | 可行 | 轮换提示、遮挡手牌、查看私密信息的交互；同屏保密有实际限制 |
| 多台设备同一 Wi-Fi / 热点 | 可行 | 局域网房间、同步、断线重连；可由平板承担本机服务 |

联网服务和电脑对手是不同工作。把一个多人网页移到本地，并不会自动获得单人模式。山中小屋这类含隐藏身份、交流和阵营目标的游戏，单人版还需要定义电脑角色如何行动，以及如何保留原玩法的乐趣。

另外要区分“虚拟桌面工具”和“自动执行规则的游戏”：前者可能只提供卡牌拖放和骰子，规则仍由人判断；后者需要逐条实现合法行动、事件结算和胜负条件。演示视频中的在线可玩不能证明已完成后者。

## 引擎与技术路线

| 路线 | 适合本次目标的情形 | 已确认能力与要验证的部分 |
| --- | --- | --- |
| **Godot + GDScript** | 从零做 2D 棋盘、卡牌、轻动画与原创美术 | 官方支持 Android ARM64、APK 导出和命令行构建，MIT 许可。Compatibility 使用 OpenGL，是官方列出的二维项目起点；仍需在 K Pad 验证触控、后台恢复和存档。[导出](https://docs.godotengine.org/en/stable/tutorials/export/exporting_for_android.html)、[渲染器](https://docs.godotengine.org/en/stable/tutorials/rendering/renderers.html)、[许可](https://godotengine.org/license/) |
| **现有网页 / Phaser + Capacitor** | 复用 HTML、JavaScript、TypeScript、React、Canvas 游戏 | 官方 sync 将网页构建资源复制进 Android 工程。Capacitor 不会自动移植 Node 后端，远程规则、CDN、字体、音乐必须本地化；Phaser 是可选引擎。[工作流](https://capacitorjs.com/docs/basics/workflow)、[游戏指南](https://capacitorjs.com/docs/guides/games)、[配置](https://capacitorjs.com/docs/config) |
| **Unity** | 已有 Unity 工程、依赖其插件，或以 3D 棋盘和模型表现为主 | 官方支持 2D 和 Android APK。当前 Personal 的资格为过去 12 个月收入/融资低于 20 万美元；游戏 Runtime Fee 已取消。选择 Unity 应依据工程与资源需求。[2D](https://docs.unity3d.com/Manual/Unity2D.html)、[Personal](https://unity.com/products/unity-personal)、[收费政策公告](https://unity.com/blog/unity-is-canceling-the-runtime-fee) |

新建自制 APK 直接采用 Android 支持路径即可。以此类二维项目为目标，预期主要工作在规则、界面和电脑策略；实际性能、电量和包体只能由原型测量，不能从设备参数推定最终结果。

## 值得优先查看的开源项目

| 项目 | 类型 / 许可 | 与本次目标的关系 | 不能直接推定的能力 |
| --- | --- | --- | --- |
| [GameNest](https://github.com/absswds/GameNest) | 多游戏集合；Apache-2.0 | 作者列出 34 款游戏，含德州和地产棋，具有电脑玩家；Android 工程将 Node.js 与网页资源放在本机，用 WebView 显示，可以作为本地游戏厅或局域网架构参考。[Android 指南](https://github.com/absswds/GameNest/blob/master/android/SETUP.md)、[架构](https://github.com/absswds/GameNest/blob/master/docs/ARCHITECTURE.md) | 每款规则和电脑强度要分别验证。地产棋源码为 28 格、包含自定义租金和事件的简化实现；德州发布说明写明每局只打一手，不能视为完整比赛模式。[地产棋源码](https://github.com/absswds/GameNest/blob/master/games/monopoly.js)、[发布说明](https://github.com/absswds/GameNest/releases/tag/v2.0.0) |
| [PokerTH](https://github.com/pokerth/pokerth) | 德州成品及引擎；AGPLv3 | 官方 README 列出本地最多 9 个电脑对手、Android APK 下载入口、Qt Quick/QML 客户端，并支持桌面平台；适合先核验成品玩法，也可研究规则和主题系统。[官方说明](https://github.com/pokerth/pokerth#readme) | 不是 Godot 模板，修改 C++/Qt 工程和将其规则移植到另一引擎是不同工作；没有在这台 K Pad 试装 |
| [boardgame.io](https://github.com/boardgameio/boardgame.io) | JavaScript 回合制框架；MIT | 提供状态、回合/阶段、日志、电脑策略基础与多人同步；适合网页规则开发和以后扩展联机。[官方说明](https://github.com/boardgameio/boardgame.io#readme) | 不是一套经典桌游成品，Android 外壳、具体规则和电脑质量仍需实现/验证 |
| [Boardzilla](https://github.com/boardzilla/boardzilla-core) | 桌游框架；AGPLv3，另有商业许可 | 可研究棋盘、棋子、动作和回合的组织方式。[官方文档](https://docs.boardzilla.io/)、[许可 FAQ](https://docs.boardzilla.io/faq) | 不能将其网站体验推定成离线 Android 方案；具体应用方式与许可需按实际集成确认 |
| [FreeBoardGames.org](https://github.com/freeboardgames/FreeBoardGames.org) | boardgame.io 游戏平台；AGPLv3 | 可研究多款游戏的规则和界面实现，仓库有 Android 目录。[项目说明](https://github.com/freeboardgames/FreeBoardGames.org#readme) | README 的本地开发会启动网页及后端；存在 Android 目录不证明脱离网站仍完整可玩，需挑选具体游戏审计依赖 |
| [Veneno](https://github.com/BananaHolograma/Veneno) | Godot 4 卡牌游戏示例；MIT | 可借鉴手牌、桌面布局和卡牌交互，作为 Godot 路线的小型代码参考。[作者说明](https://github.com/BananaHolograma/Veneno#readme) | 不是德州，也不是通用桌游规则系统；Android 触控和导出本次未验证 |

项目许可描述的是相应代码许可，不能直接推定第三方图片、音乐、字体和原版桌游内容都具有同样授权。是否有更新、能否构建与能否完成规则正确的一局也要分别看。本次没有运行这些项目的测试。

### 山中小屋的具体发现

找到了 [GrapeSalad/Betrayal-Clone](https://github.com/GrapeSalad/Betrayal-Clone)，作者称其为学生制作的粉丝网页移植，采用 Angular/Firebase；README 的 MVP 范围有限，列有骰子显示与伤害结算相关的已知问题，启动说明要求配置 Firebase。本次在仓库首页未找到明确 LICENSE，不能把公开代码等同于已获可复用许可，也不能把它当作成熟离线 APK 底座。这未必就是用户看到的那个在线版本。[作者 README](https://github.com/GrapeSalad/Betrayal-Clone#readme)

另有 [Betrayal-Companion](https://github.com/wesleyzloza/Betrayal-Companion)，作者定位为实体桌游辅助工具，管理属性、掷骰和查看剧本；这不是完整游戏的证据。

如果要新做类似体验，建议先制作原创主题的小规模探索游戏：有限房间、少量事件、一个完整剧本、明确胜负。完整山中小屋式内容的主要成本包括大量特殊规则、事件组合、阵营切换和私密目标，而非只画出一栋房子。该判断来自规则实现范围的工程分析。

## AI 美术与音乐如何进入游戏

建议流程是：**占位素材验证玩法 → 少量样图确定风格 → 批量生成插画和音乐 → 筛选、修整、循环编辑 → 随 APK 打包 → 平板验收。**

- 适合生成：角色立绘、地产/房间插画、棋盘装饰、卡背、菜单背景、无歌词氛围音乐。
- 文字、规则、金额、牌面数值用 UI 和字体排版，保持可改、可读和可本地化；花色与简单图标可程序绘制。
- 为每类插画固定色板、角度、尺寸和参考图。风格参考能辅助一致性，仍需逐项审核。[Firefly 官方参考图说明](https://helpx.adobe.com/firefly/web/work-with-images/generate-images/reference-images-for-styling.html)
- Godot 支持常见图片与音频格式。长音乐可先评估 Ogg，短音效评估 WAV；无缝循环需要剪辑和试听。[图片导入](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/importing_images.html)、[音频导入](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/importing_audio_samples.html)
- 图像/音乐生成发生在开发阶段，APK 运行时加载普通资源，不需要每回合访问模型。美术生成、电脑对手和规则裁决是三层不同能力。

采用原创主题或明确授权的图文。AI 重画美术不能替代对原版卡牌文字、角色、音乐与标识的核对。美国版权局说明也区分游戏方法与规则文字/图画的表达；这不能视为对某款游戏、某个地区或自用方式的法律结论。[版权局说明](https://www.copyright.gov/register/tx-games.html)

## 实施时怎样拆分

建议用一个游戏走通以下闭环，再提取共享的卡牌、骰子、存档和音频组件。

1. **确定规则版本与游玩方式。**例如德州的桌面人数、盲注、边池与平分底池；地产棋的地图、交易、抵押、拍卖、破产结算；探索类的房间、事件和剧本范围。
2. **实现独立规则层。**玩家动作进入规则层，由程序校验并产生新状态；界面显示状态，电脑也提交同样的合法动作。随机源可固定种子，存档包含状态、随机状态与版本，方便复现问题。
3. **完成触屏原型。**先用占位美术做开局、正常回合、特殊情况、胜负、重新开始和存档恢复。电脑对手先做可解释的基础策略，再根据试玩提升。
4. **制作统一资源。**玩法和屏幕尺寸稳定后生成正式素材，保留资产来源和许可记录。
5. **导出固定签名 APK 并真机验收。**检验首次断网冷启动、完整一局、退出/杀进程恢复、锁屏/后台、中文与触控、音频循环、升级后存档。网页方案还要确认没有 CDN 或远程发牌/结算依赖。

后续如果需要多人联机，可在独立规则层外增加局域网或公网传输；当前范围无需账号、匹配和公网部署。网络化仍需另做隐私视图、权威状态和重连，不能承诺只加一个服务器即完成。

## 首作选择

| 选择 | 推荐理由 | 首版应控制的范围 |
| --- | --- | --- |
| 现有电脑版德州迁移 | 如果源码可复用，最适合验证 APK 打包和 K Pad 触屏体验 | 先审查工程，再选引擎；区分一手牌与可持续比赛，验证边池/平局和电脑策略 |
| 原创主题地产棋 | 最能体现 AI 建筑插画、地图和音乐，适合 Godot 新作 | 一张地图，少量玩家/电脑；交易、拍卖、抵押等逐项明确是否纳入 |
| 原创探索叙事桌游 | 可以向山中小屋式体验发展 | 先一个剧本和有限内容；单人设计、隐藏身份及交流机制另行明确 |

若目标是尽快拥有自己的可安装作品，优先审查现有德州工程；若目标是从头做一款美术风格统一的新游戏，选择 Godot 二维地产棋原型。山中小屋式大体量剧本游戏适合作为后续方向。

## 本地补充资料

- [引擎路线详细核验](research-boardgame-engines-2026-10-26.md)
- [AI 美术与音乐资源流程](research-boardgame-ai-assets-2026-10-26.md)
- [开源项目详细核验](research-boardgame-projects-2026-10-26.md)
