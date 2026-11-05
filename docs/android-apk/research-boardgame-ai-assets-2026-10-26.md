# 离线 Android 桌游：AI 美术与音乐资源制作路线

调研日期：2026-10-26。范围：在开发电脑制作资源，再随 APK 交付，在 K Pad 本地使用。本次只核验文档与方案，没有生成、下载付费资源，没有构建 APK 或进行平板试听、视觉验收。

## 结论

可采用“开发阶段使用生成式 AI，游戏运行阶段加载普通资源文件”的方式。AI 生成背景、人物立绘、房间插画、卡背、氛围音乐等，再由开发者筛选、修整、制作循环和压缩；规则、卡牌数据、回合推进、随机数和胜负结算由程序负责。这是建议的产品架构，离线能力仍须通过真实 APK 的断网测试确认。

这条路线不要求在 K Pad 上运行图像或音乐生成模型，也不要求每局游戏调用云端 API。桌游里的“电脑对手 AI”属于另一层工作：需要合法动作生成与决策策略，不能因为美术由 AI 生成就视为已经具备电脑玩家。

## 美术怎样制作

1. 先确定一个小游戏的资源清单、色板、线条、俯视角度、光照方向和尺寸规范。先生成少量样图，用户选定方向后再扩展。
2. 用同一组原创或已有授权的参考图生成一批插画，再人工检查角色、房间与建筑的一致性。Adobe Firefly 官方支持 Style Reference，官方 API 文档说明它可帮助多资产保持统一外观；这是辅助能力，不能据此保证自动生成整套完全一致的美术。[Firefly Style Reference](https://helpx.adobe.com/firefly/web/work-with-images/generate-images/reference-images-for-styling.html)、[API 概念说明](https://developer.adobe.com/firefly-services/docs/firefly-api/guides/concepts/style-image-reference/)
3. 将插画与功能 UI 分开。牌名、中文规则、价格、筹码、格子编号等用引擎字体和控件排版，作为可修改、可本地化的数据；不要把关键数值和规则只画进一张图。简单花色、按钮边框与计数图标优先程序绘制或矢量制作。这是工程建议，并非图像模型绝对不能生成文字。
4. 对通过审核的图片裁切、去底、导出适当尺寸，导入引擎。Godot 官方支持 PNG、WebP、SVG 等；SVG 通常在导入时栅格化，复杂 SVG 有渲染限制，因此关键 UI 仍须实际检查。[Godot 图片导入](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/importing_images.html)

Godot 的 Label 支持文字对齐、自动换行等功能；长规则说明可用 RichTextLabel，适合将正文与插图分离。[Label 文档](https://docs.godotengine.org/en/stable/classes/class_label.html)

## 音乐怎样制作

- 首版建议只准备少量无歌词背景音乐与短音效：菜单一段、普通游戏一段、紧张或胜负一段。这里是范围建议，并非固定数量要求。
- 音乐先生成候选，再实际试听、裁切、调整响度、编辑循环接点。生成一首完整歌曲不能直接等同于获得无缝游戏循环。筹码、骰子、发牌、点击等短音效可采用合成或有明确授权的素材，不必全部由大模型生成。
- 对 Godot 项目，可将长音乐优先评估 Ogg Vorbis，短促高频音效评估 WAV；官方文档列出 WAV、Ogg Vorbis、MP3 的体积与 CPU 取舍，并提供循环设置。实际循环是否有爆音、切歌是否突兀，仍须试听。[Godot 音频导入](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/importing_audio_samples.html)

### 音乐服务条款不能照搬旧经验

截至调研日，Suno 官方条款于 2026-09-03 生效：商业使用受合法下载渠道与订阅等级限制；其官方更新说明将付费方案下载与商业使用相连，免费试用下载仅供个人用途。旧 FAQ 仍有“生成时是否订阅”的表述，不宜据此单独判断当前授权。若选用 Suno，应保存实际使用时的订阅、下载记录和对应条款，再决定是否能随 APK 分发。[现行条款](https://suno.com/terms)、[官方条款更新说明](https://suno.com/blog/suno-updates-tos)

现行 Suno Voice Model 条款只允许创建自己的声音模型。首版使用无歌词背景音乐可减少不必要的配音工作；若以后加入真人配音、上传人声或使用其他平台，另按该素材与服务的实际许可处理。[Suno 条款：Voice Model](https://suno.com/terms)

## 随 APK 交付与验收

建议流程：小规模原型 → 统一美术样张与音乐试听 → 资源清单与授权记录 → 资源打包 → K Pad 安装 → 飞行模式完整一局 → 后台切换、存档恢复和音量测试。

验收至少区分三件事：资源格式可导入；平板上画面与声音实际正常；用户认可整体观感。官方支持的格式不等于已经完成后两项。本次没有证据可承诺最终包体大小、帧率、电量、音质或全部生成资产的一致性。

建议维护简单资源清单：资产 ID、用途、生成/获取工具、原始文件、参考资料权利、许可、最终导出路径、是否经过用户审核。无需先做复杂资产管理平台。
