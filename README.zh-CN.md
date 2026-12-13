# 光幻 Phosphene：Mac 本地离线 AI 视频、图像与写歌创作工作室

**光幻（Phosphene）是一款免费、MIT 开源的 macOS 原生 AI 创作工作室，无需云端、无需 API Key、无需注册账号、无需 NVIDIA 显卡，直接在你自己的 Apple Silicon Mac 上离线生成音画同步视频、高清图像、人声歌曲与配音。** 基于 Apple MLX 原生运行 LTX-2.5、MiniMax H3（海螺 Hailuo H3）、Ideogram 4.6 Dev、[ACE Music](https://acemusic.ai) V1 Flash、FLUX 3 Klein、Ming-Image 0.2 Design 与 Qwen3-TTS。

**当前版本：v5.2.11。** 原生 Mac 应用（`.dmg`）或 Pinokio 一键安装 · 支持 M1 至 M6 · 16 GB 统一内存起 · MIT 开源协议 · 作者 Mr Bizarro

<p align="center">
  <a href="https://phosphene.video/zh/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=home&amp;utm_content=hero"><img src="assets/readme/app_video.webp" alt="光幻 Phosphene Mac 应用界面：视频标签页选中 LTX-2.5，包含提示词输入框、播放器以及完全在 Mac 本地生成的音画同步 AI 视频作品库" width="100%"></a>
</p>

<p align="center">
  <a href="https://phosphene.video/zh/download/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=download&amp;utm_content=hero"><b>免费下载 Mac 版</b></a> ·
  <a href="https://phosphene.video/zh/features/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=website&amp;utm_content=hero-features">查看全部功能</a> ·
  <a href="https://phosphene.video/zh/mac-requirements/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=website&amp;utm_content=hero-requirements">我的 Mac 能跑吗？</a> ·
  <a href="https://phosphene.video/zh/benchmarks/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=benchmarks&amp;utm_content=hero-benchmarks">4,708 台 Mac 实测跑分</a> ·
  <a href="https://phosphene.video/zh/docs/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=docs&amp;utm_content=hero">中文文档</a>
</p>

<p align="center">
  <a href="README.md">English</a> ·
  <b>简体中文（光幻 Phosphene）</b> ·
  <a href="https://phosphene.video/zh-hant/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=i18n&amp;utm_content=lang-bar">繁體中文</a> ·
  <a href="https://phosphene.video/ja/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=i18n&amp;utm_content=lang-bar">日本語（フォスフェン）</a> ·
  <a href="README.ko.md">한국어（포스핀 Phosphene）</a>
</p>

## 核心亮点一览

- **一站式离线创作：** 文生视频与图生视频（原生音画同步）、视频重制 Remake（保留动作与声音替换画面主体）、口型同步（Lip-sync）、一镜到底长镜头、多镜头分镜成片、带本地自动字幕的时间线剪辑器、精准文字排版与图像编辑（含原生透明通道 RGBA PNG）、带中文/英文人声的完整歌曲创作、文本转语音（TTS）以及本地角色 LoRA 训练。
- **内置开源与本地模型矩阵：** LTX-2.5（Lightricks）、MiniMax H3 / 海螺 Hailuo H3、MiniMax-H3-Image、P-H3-Image、Ideogram 4.6 Dev、Ming-Image 0.2 Design（MIT 协议，原生透明 RGBA PNG）、FLUX.2 [klein]、FLUX 3 Klein、Qwen-Image-Edit、[ACE Music](https://acemusic.ai) V1 Flash、YuE2、Qwen3-TTS、Gemma。
- **运行平台：** Apple Silicon Mac（M1 至 M6 系列芯片，16 GB 统一内存起）。不支持 Intel Mac 或 Windows。
- **安装方式：** 经过 Apple 公证（Notarized）的原生 macOS `.dmg` 应用，或通过 Pinokio 一键安装（自动复用已有模型目录，支持将模型放在外接移动固态硬盘）。
- **费用模式：** 免费且 MIT 开源，无积分限制、无强制水印、无按次计费。可选的 Pro 订阅用于支持项目研发（提供渲染加速预设与 iPhone Remote 远程控制）。
- **100% 本地隐私：** 所有推理均在你的 Mac 本地 GPU / 统一内存中完成，提示词、参考照片、音频与视频绝不上传云端。

## 你能用光幻 Phosphene 创作什么

### 1. 音画同步视频：LTX-2.5（Apple MLX 原生加速）

基于 Lightricks LTX-2.5 的 Apple MLX 原生移植引擎，输入一段提示词或一张图片即可在单次推理中同时生成画面与环境音效。
支持模式：**文生视频（Text）**、**图生视频（Image）**、**首尾帧控制（Start & end frame）**、**多关键帧（Keyframes，3–8 帧）**、**视频续写（Extend）**、**口型同步（Lip-sync）** 以及 **Remix 重混**（包括复制参考视频运镜与动作的 **Motion Control**、融合 2–8 张参考图的 **Ingredients**、黑白影像上色 **Colorize**，以及画质放大修复 **Upscale & Face Fix**）。
LTX-2.5 在 **16 GB** 内存的 Mac 上即可流畅运行中低分辨率（自 5.0.20 起峰值内存仅约 **5.7 GB**，挂载 LoRA 时约 **6.7 GB**），在 **48 GB 及以上** Mac 上支持全尺寸与原生 1080p 渲染。

<p align="center">
  <img src="assets/readme/gold_tear.webp" alt="石雕之眼流下熔金泪水，在 Mac 上使用光幻 Phosphene 的 LTX-2.5 图生视频制作" width="49%">
  <img src="assets/readme/drowned_ballroom.webp" alt="潜水员提灯探索水下宴会厅，在 Mac 上使用光幻 Phosphene 的 LTX-2.5 文生视频制作" width="49%">
</p>
<p align="center"><sub>“石眼金泪”（图生视频）与“沉没的宴会厅”（文生视频），LTX-2.5 生成。本页展示的所有片段均在单台 Mac 上由光幻 Phosphene 本地渲染。</sub></p>

### 2. 自然人物对白与口型同步：海螺 MiniMax H3（Hailuo H3）

MiniMax H3（海螺 Hailuo H3）是光幻 Phosphene 内置的第二套视频引擎，专为有人物开口说话、表演与对白的场景打造：单次生成即可输出人物语音、环境声与精准匹配的唇形。
支持文生视频、图生视频、首尾帧、关键帧、最长 15 秒续写、口型同步，以及为无声视频自动配音配乐的 **Add sound**。
自 5.0.7 起支持 **16 GB** 统一内存运行（Draft、Standard、High、声音净化及 10 秒以内片段均可运行于 16 GB；原生 1344×768 与 15 秒片段需更高内存；36 GB 及以上支持常驻内存模式）。应用内提供 Smallest（约 23–30 GB）、Compact（约 39 GB）与 Full（约 75 GB）三种体积按需下载。注：海螺 H3 模型上游许可证支持中国大陆、港澳台、新加坡、日本等地区（不包含欧盟、英国、韩国与美国）。

<p align="center">
  <img src="assets/readme/mirror_blinks.webp" alt="剧院镜前女子的倒影延迟眨眼，在 Mac 上使用 MiniMax H3 本地生成" width="49%">
  <img src="assets/readme/low_tide_sleeper.webp" alt="退潮黑沙滩上的巨石沉睡者，在 Mac 上使用 MiniMax H3 本地生成" width="49%">
</p>
<p align="center"><sub>“慢半拍的镜中影”与“退潮沉睡者”，MiniMax H3 图生视频</sub></p>

### 3. AI 写歌、中文人声演唱与配音：[ACE Music](https://acemusic.ai) V1 Flash、YuE2 与 Qwen3-TTS

- **Music Studio（AI 音乐工作室）现已免费内置双引擎：**
  - **[ACE Music](https://acemusic.ai) V1 Flash（TimeDomain, Inc.）：** 自 5.2.9 起全新原生移植至 4-bit Apple MLX！在 M4 Max（64 GB）上生成一首 90 秒带完整人声与编曲伴奏的歌曲仅需约 **37 秒**（其中**普通话抒情男声曲实测仅需 36.5 秒**，歌词咬字准确度达 **0.98**，峰值统一内存占用仅 **5.6 GB**；应用内标准模式约 1 分钟，最佳模式最长支持 3 分钟曲目），比 YuE2（约 91 秒 / 12.2 GB）**快约 2.4 倍且内存占用减半**。
    - *获取与硬件说明：* 光幻 Phosphene 作为本地运行平台不托管 ACE 权重；首次在应用内阅读并同意 TimeDomain 许可协议后，客户端会从官方源直接拉取约 10.7 GB 模型文件。支持 **18 GB 及以上**统一内存的 Apple Silicon Mac（注：18 GB 档位目前基于限制在 18 GB 内存预算下的 M4 Max 实测通过，尚未在原生 18 GB 物理机型上验证）。年总营收低于 50 万美元（含关联方）的创作者与团队可商用所生成的歌曲（不可用于搭建独立音乐 API/服务、不可用于训练其他 AI 模型、不可模仿具名歌手）。欢迎试听 4 组中英文同词同风格无损对齐盲测样本：[《Mac 本地 AI 写歌实测：ACE Music V1 Flash 对比 YuE2》](https://phosphene.video/zh/blog/ace-music-vs-yue2-on-a-mac/?utm_source=github&utm_medium=readme-zh&amp;utm_campaign=blog&amp;utm_content=ace-vs-yue2)。
  - **YuE2：** 支持 **16 GB 及以上**所有 Apple Silicon Mac（约 11 GB 磁盘空间），并独有**歌曲翻唱（Cover）**、**风格 LoRA 挂载**与**导出曲谱（Sheet Music）**功能。
- **Speech（文本转语音）：** 基于 Qwen3-TTS（约 6 GB，16 GB 内存可跑），内置 9 种预设声线并支持用自然语言描述语气情感，或使用你拥有合法授权的声音样本。
- **Lip-sync（口型同步演唱）：** 将 Music Studio 写好的中文歌曲或配音直接交给 LTX-2.5 或海螺 MiniMax H3，让照片中的原创角色开口演唱或念白。

<p align="center">
  <img src="assets/readme/neon_mile.webp" alt="夜间驾车唱歌的男子，由 Music Studio 生成歌曲并经 MiniMax H3 口型同步" width="49%">
  <img src="assets/readme/bust_sings.webp" alt="开口歌唱的大理石雕像，在 Mac 上由 LTX-2.5 完成口型同步" width="49%">
</p>

### 4. 高清图像、精准文字排版与多图编辑：Ideogram 4.6 Dev、MiniMax-H3-Image、FLUX 3 Klein 与 Ming-Image

在“图像（Images）”标签页用自然语言生图、改图，并可一键将生成的画面直接送入视频引擎制作动态镜头：

- **Ideogram 4.6 Dev：** 专为海报级精准文字排版、平面设计与写实摄影打造的本地 MLX 引擎（**自 5.2.11 起 16 GB 统一内存即可离线运行**，含最多 4 张参考图与本地 Magic Prompt；Ultra 超清档为 24 GB 起）。在 M4 Max 64 GB 上单张生图仅需约 **1 分 20 秒**，完整支持 **Face Lock（角色面部锁定）**、**Reference Edit（多参考图编辑）**、**Canvas（画布扩图/局部重绘）** 与本地 Magic Prompt（详见 [《在 Mac 上离线运行 Ideogram 4.6 Dev 完整指南》](https://phosphene.video/zh/blog/ideogram-4-6-on-a-mac/?utm_source=github&utm_medium=readme-zh&amp;utm_campaign=blog&amp;utm_content=ideogram-46)）。
- **Ming-Image 0.2 Design（MIT 开源协议）：** 支持直接输出带原生透明背景（RGBA PNG）的贴纸、UI 图标、插画与设计素材（24 GB 内存起）。
- **MiniMax-H3-Image 与 P-H3-Image：** 支持 400 万至 1600 万像素超清大图生成，支持拖入最多 6 张图片用一句话完成合成与局部修改。
- **FLUX.2 [klein]（16 GB 起）与 FLUX 3 Klein（自 5.2.11 起 16 GB 支持最高 768×768 单参考图，24 GB 起支持全尺寸及最多 10 张参考图）：** Black Forest Labs 高速文生图与参考图生图。
- **Reference Edit（Qwen-Image-Edit）：** 轻松更换背景、服装或融合最多三张参考图像。

<p align="center">
  <img src="assets/readme/h3_image_combine.webp" alt="在 Mac 上用 MiniMax-H3-Image 将街景照片与人物照片自然合成为同一张街头摄影作品" width="100%">
</p>

### 5. 成片制作：一镜到底（One Shot）、AI 分镜（Storyboard）与时间线剪辑器（Editor）

- **One Shot（一镜到底）：** 生成 30 秒至 2 分钟不切镜的连续长镜头。
- **Storyboard（AI 分镜）：** 一句话描述短片构思，本地模型自动拆解分镜脚本；可先用低分辨率极速预演所有机位，只挑选满意的镜头渲染高清终稿；拖入一首歌即可自动卡点剪辑成 MV。
- **Editor（时间线剪辑器）：** 内置真实多轨时间线（支持裁剪、分割、J-Cut / L-Cut、配乐、环境音、本地自动字幕与转场），可一键导出成片，或将时间线工程无损导出至 **DaVinci Resolve（达芬奇）**、**Premiere Pro** 或 **After Effects**。
- **竖屏重构（Make it vertical）：** 一键将横屏片段转换为 9:16、4:5 或 1:1 构图。

<p align="center">
  <img src="assets/readme/app_editor.webp" alt="光幻 Phosphene 内置多轨时间线剪辑器：在同一时间线上编排画面、音效、配乐与环境底噪" width="100%">
</p>

### 6. 本地角色 LoRA 训练

只需准备 15–50 张原创角色或获授权照片，即可在 Mac 本地训练专属角色 LoRA（由本地 Gemma 自动生成训练标注），并在任意 LTX-2.5 镜头中保持角色跨镜头一致。24 GB 内存即可训练，48 GB 及以上支持 High 高阶配方。

## Mac 硬件与统一内存要求

任何搭载 Apple Silicon（M1 至 M6 系列：MacBook Air、MacBook Pro、iMac、Mac mini、Mac Studio、Mac Pro）的 Mac 均可运行。光幻 Phosphene 会自动识别你的芯片与统一内存容量，只展示当前机器能稳定运行的档位：

| 统一内存容量 | 可本地运行的工作流 |
| --- | --- |
| **16 GB** | **LTX-2.5 `1024×576` 标准/均衡 5 秒音画同步视频**（5.2.11 新增，峰值仅 ~5.7 GB；Pro 加速同样保持 `1024×576`）、**Ideogram 4.6 Dev**（5.2.11 新增：含最多 4 张参考图与本地 Magic Prompt）、**FLUX 3 Klein**（5.2.11 新增：最高 `768×768` + 单参考图）、Ming-Image 0.2 Design（`1 MP` 透明 PNG）、MiniMax H3（Draft / Standard / High / 10 秒内）、FLUX.2 [klein]、YuE2 写歌（5.2.10 修复 16–32 GB 低内存中断）、Qwen3-TTS 配音 |
| **18 GB** | 额外解锁 **[ACE Music](https://acemusic.ai) V1 Flash** 极速 AI 写歌（峰值 ~5.6 GB）与 **海螺 Hailuo H3 Fast（111 秒）/ Ultra-fast（67 秒）5 秒极速草稿**（5.2.8 新增，原需 36 GB） |
| **24 GB** | 额外解锁 **LTX-2.5 完整 `1280×704` 标准 5 秒视频**（5.2.11 新增，原需 48 GB）、**FLUX 3 Klein 全尺寸 + 最多 10 张参考图**（原需 32 GB）、Ideogram 4.6 Ultra、**Ming-Image `4 MP`**、海螺 H3 Remake、Qwen-Image-Edit、本地角色 LoRA 训练、Pro 版 MiniMax-H3-Image Ultra（`6144×4096`）*(注：5.2.8–5.2.11 新增的 16/18/24 GB 档位基于限制在对应内存预算下的 M4 Max 实测)* |
| **32 GB** | 额外解锁 P-H3-Image、MiniMax-H3-Image 多图编辑预览、5.1 免费版高速海螺 H3 Remake |
| **36 GB** | 额外解锁 MiniMax H3 常驻内存模式、5.1 免费版海螺 H3 极速草稿（`1:21` / `1:58`）与 Flex Turbo |
| **48 – 64 GB** | 额外解锁 LTX-2.5 全尺寸与原生 1080p 高清渲染、多关键帧与长续写、完整角色训练、Pro 版 H3 Speed Fast（`48 GB+`）与 `High · 720p`（`64 GB+`） |
| **96 GB 及以上** | 解锁更大尺寸的关键帧与续写上限；120 GB 及以上无任何尺寸限制 |

**磁盘空间与外接移动硬盘：** 安装客户端本身不强制预下全部模型（仅需约 18 GB 可用空间），各模型按需下载。**原生支持将庞大模型库存放在外接雷电/USB 移动固态硬盘（SSD）上**，在首次向导或“设置（Settings）”中指定文件夹即可。前往 [Mac 硬件兼容性与耗时查询页](https://phosphene.video/zh/mac-requirements/?utm_source=github&utm_medium=readme-zh&utm_campaign=website&utm_content=requirements) 查看你手头芯片与内存组合的实测成绩。

## 安装指南

**方式一：原生 Mac 应用（推荐）**
直接前往 [免费下载光幻 Phosphene Mac 版（`.dmg`）](https://phosphene.video/zh/download/?utm_source=github&utm_medium=readme-zh&utm_campaign=install&utm_content=mac-app)，拖入“应用程序”打开，按需勾选想要的模型即可。内置自动更新，并能自动识别复用 Pinokio 已下载的模型文件。

**方式二：Pinokio 一键安装**
1. 安装免费的本地 AI 启动器 [Pinokio](https://pinokio.computer)。
2. 打开 **Discover → Download from URL**，粘贴 `https://github.com/mrbizarro/phosphene`。
3. 点击 **Install**，完成后点击 **Start** 即可打开工作室。

详细磁盘规划、排错与更新说明请参阅 [中文安装文档](https://phosphene.video/zh/docs/install/?utm_source=github&utm_medium=readme-zh&utm_campaign=docs&utm_content=install) 或手动安装说明 [`docs/MANUAL_INSTALL.md`](docs/MANUAL_INSTALL.md)。

## AI 智能体（MCP Server）、命令行与本地 HTTP API

光幻 Phosphene 的所有生成能力均通过本地 `127.0.0.1` HTTP API（[`docs/API.md`](docs/API.md)）开放，并内置零外部依赖的标准 stdio **MCP Server**（已在 [Glama MCP 目录](https://glama.ai/mcp/servers/mrbizarro/phosphene) 获得开源许可、工具定义与维护质量 **AAA 最高评级**），可直接接入 **Claude Code**、**Codex**、**Cursor**、**Google Antigravity** 或任意 MCP 客户端：

```bash
python3 agents/phosphene_cli.py mcp-config   # 输出当前安装路径对应的精确 MCP 配置
claude mcp add phosphene -- python3 /path/to/phosphene/agents/phosphene_mcp.py
npx skills add mrbizarro/phosphene-skills    # 可选：为 Claude Code / Codex / Cursor 安装智能体技能
```

智能体可通过工具自动排队生成视频、图像、配音与音乐、等待渲染完成并取回本地媒体文件。完整配置请参阅 [智能体与 MCP 工具中文文档](https://phosphene.video/zh/docs/agent-tools/?utm_source=github&utm_medium=readme-zh&utm_campaign=docs&utm_content=agent-tools)。

## 真实 Mac 实测速度基准（4,708 台 Apple Silicon Mac）

以下数据来自 **4,708 台真实 Apple Silicon Mac、共计 165,498 次同类有效渲染**的中位数（`p50`，匿名可选退出统计，已剔除首次模型冷加载样本；完整 CC-BY-4.0 开放数据集已发布于 [Hugging Face](https://huggingface.co/datasets/Mrbizarro/apple-silicon-mlx-video-benchmarks)）：

| Apple Silicon 芯片 | 相对速度指数（对比 M4 Max） | LTX-2.5 5秒 576p 标准模式 | 海螺 Hailuo H3 5秒 Standard Fast |
| --- | ---: | ---: | ---: |
| **M5 Ultra** | **4.33×** | **50 秒** | **1 分 00 秒** |
| **M5 Max** | **2.45×** | **1 分 20 秒** | **1 分 55 秒** |
| **M3 Ultra** | **1.67×** | **1 分 55 秒** | **4 分 00 秒** |
| **M5 Pro** | **1.45×** | **2 分 30 秒** | **3 分 15 秒** |
| **M4 Max** | **1.00×** | **3 分 20 秒** | **5 分 40 秒** |
| **M6** | **0.76×** | **4 分 35 秒** | **5 分 50 秒** |
| **M4 Pro** | **0.57×** | **6 分 00 秒** | **10 分 50 秒** |
| **M1 Max** | **0.51×** | **5 分 40 秒** | **12 分 40 秒** |

此外，在 **M4 Max（64 GB）** 上：**[ACE Music](https://acemusic.ai) V1 Flash** 生成一首 90 秒普通话抒情歌曲仅需 **36.5 秒**（峰值内存 **5.6 GB**）；**Ideogram 4.6 Dev** 生成一张精准排版海报/摄影图约 **1 分 20 秒**。
想要查看每一代 M1–M6 芯片与不同内存档位的完整对比，请访问 [Apple Silicon 本地 AI 实测跑分榜](https://phosphene.video/zh/benchmarks/?utm_source=github&utm_medium=readme-zh&utm_campaign=benchmarks&utm_content=speed-section) 或阅读 [《2026 本地 AI 视频与创作 Mac 选购指南》](https://phosphene.video/zh/blog/best-mac-for-local-ai-video/?utm_source=github&utm_medium=readme-zh&utm_campaign=benchmarks&utm_content=mac-guide)。

## 免费版与 Pro 版

光幻 Phosphene 基于 MIT 协议开源并永久免费。**目前超过 90% 的核心功能以及每一次新模型移植（包括 LTX-2.5、海螺 H3、Ideogram 4.6 Dev、ACE Music V1 Flash 等）均对所有用户免费开放。**

可选的 **Phosphene Pro** 是维持项目持续移植新模型与在真实 Mac 机群上测试的资金来源，为订阅者优先解锁高阶推理加速预设（例如 LTX-2.5 提速约 25%、海螺 H3 High 提速与 `High · 720p`、竖屏重构 AI 画面智能填充）以及 **Phosphene Remote（iPhone 远程控制客户端）** 与优先技术支持。详见 [方案对比与实测提速数据](https://phosphene.video/zh/pricing/?utm_source=github&utm_medium=readme-zh&utm_campaign=pricing&utm_content=pro-section#plans)。

## 常见问题（FAQ）

**光幻 Phosphene 真的完全免费、可断网离线使用吗？**
是的。没有任何订阅门槛、无积分消耗、无水印。首次下载所需模型权重后，完全断开互联网即可正常渲染视频、图像、音乐与配音。

**M1 或 16 GB 内存的 MacBook Air / Mac mini 能跑吗？**
能。自 5.2.11 起，16 GB 统一内存即可运行 LTX-2.5 `1024×576` 音画同步视频、Ideogram 4.6 Dev（含最多 4 张参考图与 Magic Prompt）、FLUX 3 Klein（`768×768` 单参考图）、Ming-Image `1 MP` 透明 PNG、海螺 H3（10 秒内）、YuE2 写歌与 Qwen3-TTS 配音；18 GB 起可运行 ACE Music V1 Flash 与海螺 H3 极速草稿；24 GB 起即可解锁完整 `1280×704` 标准 LTX-2.5 视频、全尺寸 10 参考图 FLUX 3 与角色 LoRA 训练。

**它和同名的 iOS 云相册应用或 macOS 壁纸小工具是同一个软件吗？**
不是。**光幻 Phosphene**（官网 `phosphene.video`，开源仓库 `github.com/mrbizarro/Phosphene`）是基于 Apple MLX 在 Apple Silicon Mac 上离线运行 AI 视频、图像、配音与音乐模型的原生桌面创作工作室，与任何同名手机滤镜相册或壁纸工具无关。

## 隐私与安全

没有任何提示词、图片、音频、视频或文件名会离开你的 Mac。工作室仅监听本地回环地址 `127.0.0.1`（切勿将其暴露至公网）。仅在检查版本更新或你主动从 Hugging Face / CivitAI / 官方模型源下载模型权重时才会发起网络连接。匿名硬件与渲染耗时统计可在“设置”中一键关闭（字段透明公开于 [`docs/ANALYTICS.md`](docs/ANALYTICS.md)）。请参阅 [使用规范](https://phosphene.video/zh/acceptable-use/?utm_source=github&utm_medium=readme-zh&utm_campaign=acceptable-use&utm_content=privacy-section) 与 [隐私政策](https://phosphene.video/zh/privacy/?utm_source=github&utm_medium=readme-zh&utm_campaign=privacy&utm_content=privacy-section)。

## 致谢与开源许可

- Lightricks（LTX-Video 2.x）与 @dgrauet（`ltx-2-mlx`）。
- MiniMax（海螺 Hailuo H3 与 MiniMax-H3-Image）与 Apple ML Research（MLX 框架）。
- LightX2V（`lightx2v v1.3`）、TaoLive（`TaoMate-H3`）与 @kijai。
- Pika Labs（Mellis, Inc.，Pika H3 Flex）与 Pruna AI（P-H3-Image）。
- Ideogram AI（Ideogram 4.6 Dev）、蚂蚁集团 / inclusionAI（Ming-Image 0.2 Design，MIT）与 Black Forest Labs（FLUX 3 Klein / FLUX.2 [klein]）及 @filipstrand（`mflux`）。
- 通义千问 Qwen 团队（Qwen-Image-Edit 与 Qwen3-TTS）及 `mlx-audio`。
- [ACE Music](https://acemusic.ai) V1 Flash（TimeDomain, Inc.）。
- Multimodal Art Projection（YuE2）及 @vanch007（MLX 移植）。
- `mlx-community`（Gemma on MLX）与 @cocktailpeanut（Pinokio）。

光幻 Phosphene 客户端自身代码采用 **MIT 开源协议**。各 AI 模型权重不包含在本代码仓库内，并遵循各自的上游模型许可证（在首次下载或运行受限模型前，应用内会清晰展示对应许可条款；将生成内容用于商业用途前请核对各模型许可，详见 [`LICENSES`](LICENSES) 目录）。

<p align="center"><sub><a href="https://phosphene.video/zh/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=home&amp;utm_content=footer">phosphene.video/zh</a> · <a href="https://phosphene.video/zh/download/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=download&amp;utm_content=footer">免费下载 Mac 版</a> · <a href="https://phosphene.video/zh/docs/?utm_source=github&amp;utm_medium=readme-zh&amp;utm_campaign=docs&amp;utm_content=footer">中文文档</a></sub></p>
