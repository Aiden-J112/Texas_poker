# 安卓离线桌游：开源项目候选

核验日期：2026-10-26。资料限项目官方仓库、官方文档与发布页。本次没有下载、构建、安装或实玩 APK；下列“支持”表示项目资料或可见源码具备相应路径，不代表已在 K Pad 验证。维护日期只表示本次页面可见记录，可能受缓存影响。

## 最有价值的判断

- 想先在安卓体验已有离线桌游：优先验证 **GameNest**；想玩成熟德州，对比 **PokerTH**。
- 想开发我们自己的网页桌游：**boardgame.io** 是规则与状态管理候选，需另做界面、内容和 Android 封装。
- 想做自己的 Godot 游戏：这些 JavaScript / Python / Qt 项目主要作为规则、数据结构、机器人接口与验收用例参考，不宜为复用少量代码混入多套运行时。
- 成熟可玩成品、桌游开发框架、AI 训练工具是三类不同东西。开源仓库存在，不等于成品可离线安装，也不等于所含商业桌游内容获得授权。

## 可玩成品与 Android 参考

### 1. GameNest — 最匹配本地桌游合集目标

- 项目目录包含规则 `games/`、机器人 `bots/`、网页界面和 Android 宿主；目录列出德州扑克、大富翁等 34 款游戏。项目标注 **Apache-2.0**，已打开 LICENSE 核对。[仓库](https://github.com/absswds/GameNest)、[LICENSE](https://github.com/absswds/GameNest/blob/master/LICENSE)
- Android 使用 **nodejs-mobile 在设备内运行 Node.js 服务，再用 WebView 显示 localhost 页面**；同一 Wi-Fi / 热点的其他设备可用浏览器加入，说明它不依赖公网服务器。构建需 Android Studio、NDK、对应 ABI 的 `libnode.so`，并把网页和 Node 依赖打包进 assets。[Android 指南](https://github.com/absswds/GameNest/blob/master/android/SETUP.md)
- 这条启动路径也能从 `MainActivity.kt` 看见：解包 assets、JNI 启动 Node、轮询 localhost 就绪后加载页面，超时有提示。[Android 入口源码](https://github.com/absswds/GameNest/blob/master/android/app/src/main/java/com/gamenest/app/MainActivity.kt)
- 已打开 `games/texas.js` 与 `games/monopoly.js`，确认并非只有游戏名称。Monopoly 为 28 格简化地图，不能当作商业原版规则完整实现。[德州源码](https://github.com/absswds/GameNest/blob/master/games/texas.js)、[大富翁源码](https://github.com/absswds/GameNest/blob/master/games/monopoly.js)
- 发布页本次可见 v2.0.0（10 月 3 日）及 APK 发布记录；旧版本列有 arm64 debug APK。没有验证下载内容、签名、K Pad 兼容性、规则完整性或 bot 水平，debug 包也不是生产发布质量证明。[Releases](https://github.com/absswds/GameNest/releases)

判断：最适合快速做一轮“安装—断网—本地开局—机器人对局”的验证；也可参考合集架构。若要精致画面和完整规则，仍需专项重做。

### 2. PokerTH — 成熟德州成品、机器人与 Android 路线

- 当前 stable README 标注 **AGPLv3**，C++ / Qt；支持 2–10 人、电脑对手、局域网和互联网。Android APK 通过项目自有 F-Droid 仓库提供，当前客户端为 Qt Quick / QML，仓库有 Android 构建脚本。[官方仓库与 README](https://github.com/pokerth/pokerth)
- 发布页可见 **2026-10-06 v2.1.10**，属于本次有明确近期发布信号的候选。[Releases](https://github.com/pokerth/pokerth/releases)
- 单机机器人路径比从 AI 研究库开始更贴近“马上可玩”；但复用其代码需要遵守 AGPL，重做为 Godot 外壳不是直接复制即可完成。

判断：值得作为德州体验基准；当前资料比“只有桌面端”的旧印象更新。K Pad 实机表现仍未验证。

### 3. DroidFish — 原生 Android 棋类的完整范例

- 官方 Android 项目，仓库标注 **GPL-3.0**。内置 Stockfish 和可降低强度的 CuckooChess，可对战电脑，也可两个人在同一设备下棋；有棋谱与局面编辑。[官方仓库](https://github.com/peterosterlund2/droidfish)、[README](https://github.com/peterosterlund2/droidfish/blob/master/README.md)
- 适合研究触屏棋盘、不同棋力、同屏对战、棋谱和自动保存。此处未核验最新目标 SDK、Android 16 安装限制或所有素材许可证，也没有测量棋力 / 功耗。

判断：是“离线 Android 棋类确实有成熟实现”的实用对照，不是通用桌游引擎。

## 规则与状态框架

### 4. boardgame.io — 网页回合制首选候选

- JavaScript 回合制框架，**MIT**；提供游戏状态、阶段、回合、多人同步、日志和 bot 接口，界面可使用原生 JS / React 等方式。它处理规则状态，不提供一套现成的大富翁或山中小屋内容。[仓库与 README](https://github.com/boardgameio/boardgame.io)
- 本次 commit 页面可见 **2026-08-10** ESLint 迁移等维护记录；这表示仍有维护迹象，不能用来保证未来支持。[提交记录](https://github.com/boardgameio/boardgame.io/commits/main/)
- 没有发现官方可直接拿来安装的通用 Android APK。采用它时，仍需实现离线客户端配置、持久化、隐藏信息边界、触屏界面和 APK 宿主；框架自带 bot 也不等于高水平德州 AI。

判断：适合复用已有网页扑克的技术栈；纯 Godot 游戏无需为了用它引入 JavaScript 运行时。

### 5. Boardzilla — 桌游对象与动作建模参考

- `boardzilla-core` 负责玩家管理、规则组织、游戏 / 玩家状态持久化和动画；官方核心仓库为 **AGPL-3.0**。[仓库](https://github.com/boardzilla/boardzilla-core)、[LICENSE](https://github.com/boardzilla/boardzilla-core/blob/main/LICENSE)、[文档](https://docs.boardzilla.io/)
- 本次默认分支提交页最上方可见 **2025-04-28** 文档修正。没有核验出官方离线 Android 成品路径，也没有证据把它视为自带强 AI 的系统。[提交记录](https://github.com/boardzilla/boardzilla-core/commits/main/)

判断：值得学习桌游规则组织方式；当前目标下优先级低于 Godot 或 boardgame.io，选择前应做最小离线打包实验。

### 6. FreeBoardGames.org — 游戏实现样本库

- **AGPL-3.0** 网页平台，基于 boardgame.io 发布多个桌游实现；官方 README 的本地启动会同时运行 Web 服务和后端，不能把“本地运行开发服务器”理解为“已经能在平板断网安装”。[仓库](https://github.com/freeboardgames/FreeBoardGames.org)、[README](https://github.com/freeboardgames/FreeBoardGames.org/blob/master/README.md)
- 本次 master 提交页最上方可见 **2024-02-05** 依赖更新；因此更适合作为历史实现样本，不能未经构建就假定依赖仍兼容。[提交记录](https://github.com/freeboardgames/FreeBoardGames.org/commits/master/)

判断：按单款游戏查看规则、交互和测试有价值；整体平台迁移到 APK 的成本可能高于做一个专用客户端。

## 德州规则和 AI 研究

### 7. RLCard — 训练 / 评测工具，不是游戏成品

- **MIT** Python 强化学习工具，包含限注、无限注德州等牌类环境与算法接口；README 明确无限注德州使用了抽象后的动作空间。[仓库](https://github.com/datamllab/rlcard)、[README](https://github.com/datamllab/rlcard/blob/master/README.md)
- 可用来离线研究策略、评测机器人，再决定是否把策略迁移到游戏中。Python 环境和抽象动作不能直接替代完整产品规则、Android UI 或推理集成；当前未跑训练、导出模型或验证设备推理。

判断：当基础游戏完成、确实需要更强电脑对手时再考虑，首版可先写透明可调的启发式 bot。

### 8. PyPokerEngine — 易读的扑克引擎 / 回调参考

- **MIT** Python 扑克 AI 开发库，示例以合法动作、底牌和回合状态回调，让开发者实现自己的策略；另有浏览器 GUI 项目。[仓库](https://github.com/ishikota/PyPokerEngine)、[README](https://github.com/ishikota/PyPokerEngine/blob/master/README.md)
- README 仍写 Python 2.7 / 3.5 支持，属于明显的历史文档信号。未核验当前 Python 版本兼容性、所有边池 / 下注边界和 Android 支持，不能推荐直接把整套 Python 运行时塞入首版 APK。

判断：适合学习接口与规则测试；不作为首选成品底座。

## 大富翁与山中小屋的额外线索

- **MonopDroid** 确实是 Android 大富翁类客户端，但依赖 `monopd` 服务；README 还列有建筑不显示、重连状态不完整等问题，因此没有纳入首选离线底座。[官方仓库与问题清单](https://github.com/nmbook/monopdroid)
- **Betrayal-Clone** 是作者明确标注的学生 fan-made 网页项目，Angular CLI 1.0.0、Firebase，需自行提供 Firebase 配置；README 列有掷骰显示与伤害结算错误。本次没有核验出可作为完整授权底座的许可证与原游戏内容授权。[项目 README](https://github.com/GrapeSalad/Betrayal-Clone)
- 另有 **tygentry/betrayal-at-house-on-the-hill**，官方 README 是 Ubuntu 下用 `g++` 编译的 C++ 实现；不是现成网页 / Android 离线包。[官方仓库](https://github.com/tygentry/betrayal-at-house-on-the-hill)
- 本次找到的是参考性原型，未找到经本次验证“规则完整、成熟、明确内容授权、可离线 Android 安装”的山中小屋开源成品。这不等于全网不存在，用户看到的具体在线版仍需有链接才能对应确认。

## 对我们的实现建议

1. 先验证 GameNest / PokerTH，了解现有可玩体验和本地 bot 的实际水平。
2. 若沿用已有网页德州，先检查其规则是否运行在客户端、是否依赖后端 / CDN / 远程素材；纯本地网页可用 Android WebView / Capacitor 封装，含 Node 服务则需本机运行时或移植。
3. 新做一款画面统一的桌游，可采用 Godot，保持规则、状态、存档、bot 和表现层分离，先完成一局，再换 AI 生成的美术与音乐。
4. 山中小屋类从一个原创小剧本开始，验证探索、抽卡、检定、剧情触发和胜负；不要把内容量、例外规则和隐藏身份 bot 的工作量误当作普通换皮。

以上最后一节为工程建议与推断，尚未通过项目构建或设备测试。
