# 更新日志

每个版本一条：**版本号 — 日期 — 变更要点**。日期以 git 提交或当日工作为准，
版本号沿用历史编号。只记读者关心的结论，实现细节见提交历史。

## v7.1.0 — 2026-12-28 — 新增 /home-v4 开场视觉首页 · 强制 Noto 字体图集

- 调整 `on-this-day.csv` 完整性测试：移除写死的 ≥300 条数量下限（事件按人工策展增删），保留非空、日期/年份/词条 ID 与排序校验。

- 新增 DEV 专属 `/home-v4` 路由与 `HomeV4View`：参考 V4 开场页视觉（海报 + ASCII 背景 + 标题字标 + REFORGED 刀锋，
  带微视差），完整承接现有首页功能（登录、语言切换、历史上的今天、统计、冰山/3D/古籍入口、
  次级导航、关于/链接弹窗、制作中彩蛋）。
- 首页与 V4 顶栏的 `首页 V4` 入口、ASCII 背景模式均为 DEV 专属；生产构建不注册 `/home-v4`、
  不产出 ASCII 背景切换与预渲染页面。
- `/home-v4` 版面重做：采用「左文右形」非对称构图（疏密 / 大小长短 / 虚对实 + 直曲），
  大留白留给 ASCII 图形；字标缩小、固态白色主入口胶囊对幽灵文字链，底部发丝线收束
  历史上的今天与图形切换点。
- 新增 **SVG → ASCII 字符粒子聚合背景**：按字符格 2×4 分区直接采样 SVG 的 alpha 轮廓并确定性
  匹配开场页同款 31 个几何块字符（平涂内部为实心块、边缘按象限/抖动块匹配，无随机花字），
  一个字符块就是一个粒子（32×64 紧密图集 + 过扫无缝）；鼠标斥力 + 弹簧直接作用于字符粒子；
  图案运动（冰山上下浮动 / 兔子圆章慢速旋转 / 冰鱼持续向左循环游动）作为整体刚体变换每帧
  统一生效，整幅 ASCII 一起移动不乱闪；3 张 SVG 图形每 30s 自动轮换；V4 背景新增 ASCII
  模式（默认启用），原纯黑 / SVG 冰山 / 液态 / 3D 背景切换全部保留。
- `/home-v4` 的「进入冰山图」主入口指向 `/v4`（不再指向 V3 主图）；主标题移除鼠标视差，
  REFORGED 作为 logo 右下角副标排在字标下方右侧。
- 新增 ASCII 参数调节台（DEV 页面右下角「ASCII 调节」）：构图 / 字号 / 过扫 / 密度 / 字形变化 /
  透明度 / 色彩 / 采样 / 鼠标力学 / 图案运动全部可调，实时生效并持久化 localStorage，可复制 JSON 或重置。
- 各图案独立运动：冰山峰微弱上下浮动、兔子圆章慢速旋转、冰鱼群持续向左循环游动（离屏后从右侧重新入场，可在调节台调跨度倍率与 px/s 速度）。

## v7.0.1 — 2026-12-28 — V4 移动端抽屉回归 · WebGL 文本渲染修复 · 加载页/滚动锁修复

### V4 移动端与筛选面板

- 合并 zip 版 V4 交互：`BaseModal` / `V4EntryDialog` / `V4Settings` / `V4Shortcuts`
  恢复移动端底部抽屉（`mobileSheet`、抓手、下拉关闭手势与过渡动画）；
  `V4EntryDialog` 恢复移动端「更多互动」菜单与精简单行底栏；恢复全局共享控件样式。
- 修复移动端筛选面板缺少入场动画：桌面卡片与底部抽屉各自提供淡入/上滑动效；
  移除 `V4CommandBar` 中包在 `Teleport` 根节点外的无效 `<transition>`（消除 Vue 警告）。
- 恢复 `/v4` 预渲染路由与 `v4Html()`。

### WebGL2 文本渲染

- 消除 Shader 未定义行为：修复 `GLYPH_FS`、`PING_FS` 两处反向 `smoothstep`；
  `exp(-pow(x, 2.0))` 改为乘法避免 `pow` 负底数未定义；采样器显式 `precision highp sampler2D`。
- 抗锯齿改为 `fwidth(d)` 导数自适应；统一 `glyphScale` 与 `pxScale`，修复小字号投影尺度不一致。
- 新增渲染调试参数：`?glDpr=0.75..3` 强制逻辑 DPR、`?glScale=1` 固定渲染比例、
  `?glGovernor=0` 关闭动态分辨率、`?glDebug=fill|stroke|shadow|combined` 分通道输出、
  `?glFont=fallback|missing|<本机字体名>` / `?glFontWeight=300..900` 覆盖字形图集字体与字重，
  含 `yahei-light` / `pingfang-light` / `misans-light` 等细体预设，用于模拟缺字/细字体设备。
- 描边与投影只落在字形外侧（`d > 0` 门控），并将描边宽度钳制在 SDF 外侧可表达范围内，
  修复细笔画/低 sharpness 下黑色描边透进文字内部及大 stroke 触边产生方块的问题。
- SDF 字形图集改为主线程 document canvas 烘焙，先 `document.fonts.load` 等自托管 `Noto Sans SC`
  就绪再开始（原 Worker `OffscreenCanvas` 读不到 `@font-face`，会静默回退到设备系统字体）；
  `ATLAS_VERSION` 升级至 v4.4 使旧图集缓存失效。

### 修复

- **从词条详情跳 Handbook 后无法滚动**：`IndexV4View` 停用时关闭词条详情弹窗，
  释放 KeepAlive 保留的 overlay 滚动锁。
- **返回首页时先闪首页再闪加载页**：`AppShell` 页面就绪时即使遮罩当前隐藏，也会取消
  `beforeEach` 排下的延迟显示定时器。
- 首页移除右上角 PWA「安装应用」按钮（设置面板内安装入口保留）。

### 反馈审核工作台

- 类型筛选新增「站点反馈」（`item_id = '__site__'`），左侧列表站点行类型角标显示「站点」，
  无需再靠关键词搜索网站级反馈。

## v7.0.0 — 2026-12-27 — 16 分类体系 · V4 海报 ASCII 开场 · 数据同步至 1531 条

### 分类体系重构（上游 API 同步）

- 15 分类扩展为 **16 分类**：原「都市传说・超自然事件・超常经历」拆分为
  **都市传说**（可脱离具体时空复述的故事母题，如猫脸老太太）与
  **超自然事件・超常目击**（有具体时地/人物/目击记录的异象，如黄延秋）。
- 保留并提纯「神秘内容・物件・现象」；其余分类同步改名：
  `历史疑案・假说`→`历史疑案・考据`、`边缘科学・伪科学`→`伪科学・另类科学`、
  `阴谋论・边缘理论`→`阴谋论・另类叙事`。
- 上游配色全面更新为色轮均匀铺开的 16 色（都市传说 `#FFFFFF`、
  超自然事件・超常目击 `#E879F9`、神秘内容 `#BDBDBD` 等）。
- 本地 `categorySlug.ts` 同步新分类并保留旧 slug 兼容映射；色盲几何形状
  `CAT_SHAPE_COUNT` 15→16，补第 16 个形状（对角 X，`cm-15`），
  V3/V4 CSS 与 V4 图标图集同步。
- 标签 `警世・寓言`→`警示・道德寓言`，手册同步。

### V4 开场与体验

- **V4 开场动画改为海报 + ASCII 块字符渲染**：移除 3D 雕塑，采用
  `v4-intro-poster.webp` 海报、`V4AsciiBackdrop` / `asciiEffect.ts` WebGL2
  块字符管线、天空遮罩与旋转印章；支持任意时刻点击/滚轮无缝退场、
  深链与筛选参数自动跳过、每次访问记忆（sessionStorage）与「始终播放」开关。
- 搜索命令栏：匹配词高亮、循环方向键、prewarm 预热、Ctrl+F/⌘F 提示、
  55ms 防抖；V4 背景随滚动深度呈现远景/云层/晨光视差。
- V3 与 V4 顶栏/页脚互加 `/v4` 入口；首页新增 V4 快捷入口与暗曜石玻璃视觉升级。
- V4 演出定位 / 声呐锁定：`itemCenters` 叠加词条随机错落偏移 `dx/dy`，
  与着色器实际绘制位置一致；漂浮开关变化时刷新缓存。
- V4 滚动跟手：scroll 事件同步更新画布位移（去掉 rAF 一帧滞后），
  并保留亚像素精度（去掉 `Math.round`），Edge 上不再黏滞。

### 公告与加载页

- 公告条改为**全站 fixed 浮层**，不占文档流；`--bulletin-offset` 仅用于
  sticky 命令栏/顶部控件避让，消除首页黑条。
- 首帧加载页改为纯黑底 + 站点图标 + 细进度条 + 状态文字；
  `AppShell` 支持 `maybeReleaseShield(force)` 与 `vue-ready` 派发，
  避免慢加载遮罩滞留。

### 功能与反馈

- 反馈登录分流：站点反馈（`__site__`）纯匿名（每日 3 条 + 60 秒冷却）；
  词条纠错需登录并绑定 `user_id`，SQL 触发器与 RLS 策略同步。
- 匿名反馈与认证改进合并：站点级匿名反馈、认证 epoch 防过期会话复活、
  `TOKEN_REFRESHED` 不重复同步收藏。
- 移除专题页（`/features` 路由、维护页视图、占位数据与相关 i18n 键）。
- 手册页新增滚动进度条、返回顶部与 reduced-motion 适配；
  液态着色器 CPU 端预计算 OKLab/LCh 色板、去冗余三角函数；
  首页粒子引擎优化与 `NAV_HOT_ZONE` 96→168。

### 数据

- 多轮 API 同步至 **1531 条**（1508 → 1516 → 1518 → 1530 → 1531），
  16 分类 / 73 标签，ID 锚点保持不变（F30）。
- 删除 `related.csv` 中指向已下线词条的孤儿关联；同步 `categories.csv` 旧分类名。
- 每轮重建 `entities.csv`、字体子集（`corpus.sha256` 更新）与
  `handbook-examples.json`（89 术语）。

### 本地修复保留

- V3 搜索输入框本地即时 `inputText` 修复（按住删除键不再回滚）；
  `entityExtract.ts` / `entities.csv` 四维实体抽取增强；
  `entryView.ts` / `keys.ts` / `entryView.test.ts` / `engine.ts` 触屏防误触修复。

## v6.3.0 — 2026-12-13 — API 同步至 1508 条 · SEO 收录修复 · 首页结构化正文

- API 同步至 **1508 条**（+3 / -3），15 分类 / 71 标签；ID 锚点保持不变（F30）。
- 首页结构化正文与 SEO 收录修复；移除首页 Dataset 结构化数据标记。

## v6.2.3 — 2026-12-08 — 词条弹窗卡顿修复

- **开/关词条弹窗卡顿**：Chrome performance 录制里，`UpdateLayoutTree` 的调用栈精确指向
  `V3EntryDialog.vue` 的 `onBodyScroll`——它在 scroll 回调里同步读
  `scrollTop + clientHeight >= scrollHeight`，触发强制同步布局，单次 92–95ms、
  波及 8100+ 个 DOM 节点（开和关各一次）。改为 `requestAnimationFrame` 合并：
  一帧内多次 scroll / resize 只读一次，且读取发生在布局稳定后。
  实测（CDP 计数器中位数）：关闭 `layoutMs` 0.4ms、`TaskDuration` 50.7ms；
  打开 `layoutMs` 1.5ms。

## v6.2.2 — 2026-12-08 — 标点修复 · CSP / manifest 修复 · 副表更新

### 修复

- **外文撇号不再被当成引号**：`《Explication de l'arithmétique binaire》`、
  `d'Artagnan`、`The Spider’s Web` 原样保留；判据是 `'` / `’` 两侧都是字母时视为撇号。
  此前 ASCII `'` 被无条件当引号开关，弯撇号 `’` 走 closers 分支，都会把外文专名改坏。
- **CSP 两处配置错误**：
  - `script-src` 里把 Cloudflare beacon 写成带路径的 `https://static.cloudflareinsights.com/beacon.min.js`
    —— CSP 的 source 表达式不接受路径，改为按源放行；
  - 为不执行的 `application/ld+json` 写了 sha256 哈希，且构建期替换 `__SITE_ORIGIN__`
    后必然失配（纯误导），移除；
  - `connect-src` 放行站点域名，让开发环境跨域取 `version.json` 的数据更新提示可用。
- **manifest 语法错误**：dev 下 PWA 插件不生成 manifest，SPA fallback 把 HTML 当 JSON
  返回，浏览器报 `Manifest: Line 1, column 1, Syntax error`。在 `public/` 放静态
  manifest 供 dev 用，生产构建由 PWA 插件覆盖；加测试守住两份一致。
- `public/_headers` 的 `__SITE_ORIGIN__` 改在 `closeBundle` 阶段替换（此前以为
  `generateBundle` 能覆盖，但 public 文件是 writeBundle 才复制的，占位符一直没替换）。

### 数据

- 副表两批更新：12 条词条正文 / 标题 / 标签、13 条署名、7 条参考链接；
  字体子集随语料变化重跑。

## v6.2.1 — 2026-12-08 — 暂时关闭 3D 冰山与专题

- **`/3d` 与 `/features` 改为维护页**：路由保留（老书签不 404），页面显示「暂停开放」+
  说明 + 返回冰山图的入口。原 `Iceberg3DView` 与整个 3D 引擎、`FeaturesView` /
  `FeatureDetailView` 一行未动，恢复时只需把路由的 `component` 换回去。
- **关闭期间完全不加载 3D 代码**：维护页是独立视图（chunk 0.36KB gzip），
  不再拉 three.js（约 126KB gzip）与 WebGL 场景。
- **首页移除两个入口**（3D 冰山 / 专题的文字按钮）。
- **SEO**：两页 `noindex, follow`；预渲染静态壳改为维护文案（不再对外宣传已下线功能）；
  sitemap 移除 `/3d/`（专题本就不收录）。
- 新增 `components/layout/MaintenanceNotice.vue` 共用维护页组件，三语文案
  （`maintenanceBadge` / `maintenance3d` / `maintenanceFeatures` / `maintenanceBackHome`）。

## v6.2.0 — 2026-12-08 — 3D 冰山重做（去掉潜航）· API 1503 条

### 新增

- **词条落位改为构建期三维力导向**：复用语义图（同分类 / 同地名 / 同时间 / 同名词 /
  同标签 / 手工关联）跑一次 `d3-force-3d`，把「关联」翻译成空间上的靠近，
  深度由层级决定，产出 `data/berg-graph.json`（1488 节点 / 5066 条边，404KB）。
  运行时只读坐标、零仿真 —— 力导向库只是 devDependency，不进任何浏览器 chunk。
- **关联丝线**：聚焦一个词条后，它的关联词条被点亮、丝线连上，其余淡出（邻域高亮）；
  面板里列出这些关联词条，点一下就在场景里飞过去。
- **搜索**：顶栏搜索框复用全站搜索实现（精确层 + 拼音 / 覆盖模糊层），命中节点点亮、
  其余压暗，联想下拉可直接跳转。
- 深度标尺：左侧刻度带显示注视点所在层级与深度。

### 改进

- **视觉语言与全站统一**：冰山是冷色暗玻璃（容器），词条是按分类着色的光点（内容），
  「当前 / 锁定」用站点橙；界面层的颜色 / 字号 / 圆角 / 缓动全部走站点令牌，
  不再维护第二套 `--berg-*` 设计体系。
- **详情面板复用站点组件**：`EntryBody` / `EntryActions` / `useEntryInteractions`，
  收藏 / 评论 / 点赞 / 复制 / 纠错 / 上一条下一条与主图一致。
- 后处理链全部复用 three 自带 Pass（`EffectComposer` + `UnrealBloomPass` + `OutputPass`），
  不再自写色调映射着色器；相机运镜沿用弹簧分镜。
- 冰体改为解析形体（椭圆 + 方位瓣 + 龙骨轮廓 + 峰体高度场），节点落位与网格共用同一真源。
- `/3d` 页面 chunk 18.2KB gzip。

### 移除

- **潜航模式**（`?mode=dive` / `/dive`）：连同声呐、触控板、深度 / 航速 / 方位仪表一起删除；
  `/dive` 与 `?mode=dive` 回到 `/3d`。相关模块（`diveMode` / `diveLayout` / `sonar` / `env`）、
  5 个旧 HUD 组件与 23 个 i18n 死 key 一并清理。
- 移除 `@tweenjs/tween.js`（已无使用方）。

### 数据（2026-12-07 API 同步）

- 从 API 更新至 **1503 条**（本轮 +9，累计 1488 → 1503）；分类 15 / 标签 71。ID 保持不变（F30 锚点生效）。
- 分类「神秘内容・物件・现象」更名为「奇特内容・物件・现象」：术语表、分类聚合页、
  古籍卷名映射、拼音首字母表同步更新；对外 slug 仍是 `mystic-object`，老链接不失效。
- 标签两处**改名**（非新增）：`校园怪谈` → `校园`（同 emoji 🏫）、`日式ACG` → `ACG`；
  术语表标题与释义就地改名，拼音首字母表同步（`校园`=X、`ACG`=A），不留旧名条目。
- 真新增 1 个标签：`人体特异功能`（🥄），补齐短版 + 完整释义。
- 重建 `handbook-examples.json` 的计数与代表词条（86 个术语，逐条与主数据核对一致）；
  顺带修掉「未确认生物」短版与正文首句重复的问题。
- 新增一次性同步脚本 `scripts/sync_handbook_after_api.mjs`（幂等；内含「改名 vs 新增」的判别说明）。

### 修复

- **中文后的英文句点不再误改文件名 / 版本 / 域名**：`漢字.mp4`、`汉字.exe`、`版本1.2`、
  `官网example.com` 的点号保留半角；真正的中文句读（`他说.然后` → `他说。然后`）照旧归一。
  （繁体「漢」同样受保护。）
- **反馈审核「应用」接口在 Windows 上不再返回空 500**：原先写死调用 `python3`，
  而 Windows 的 `python3` 常是 WindowsApps 占位符（退出码 9009、无输出），
  现在按 `python3 → python → py` 依次探测可用解释器。

### 工程

- 新增探针：`scripts/berg-shot.mjs`（WebGL 截图，含 `--eval-file` 把页面内状态带出来）、
  `scripts/berg-ascii.mjs`（把截图转成 ASCII 灰度图 + 像素统计，供无图像输入时看构图）。

## v6.1.1 — 2026-12-04 — 手册与历史上的今天标点规范化

- 这两份数据不走 `normalizeData` 的 `replaceQuotes` 管线（那是 `iceberg.json` 专用），
  因此弯引号一直没被统一。按站点默认风格（corner）就地规范：
  - **`on-this-day.csv`**：5 行修正 —— 弯引号 `“”‘’` → 直角引号 `「」『』`。
  - **`handbook.md`**：12 行修正 —— 弯引号统一为直角引号；正中一句
    `超出自然法则和科学解释范围的现象或事件;` 的半角分号 → 全角。
- 明确**不动**的标点（避免误伤）：数字小数点（`0.12` / `9.0级` / `1.5米`）、
  拉丁缩写点（`J.K.罗琳` / `D.B. Cooper`）、文件扩展名（`Sonic.exe`）、
  `Wow!` 与 `Wow!信号`（原文感叹语气）、Markdown 链接语法与协议名
  （`[显示文字](地址)` / `javascript:` / `data:`）、HTML 注释块（写作约定示例）。
- 结构零变化：CSV 行数 218、列数 6、逗号结构逐行比对无差异；
  Markdown 标题层级与行尾硬换行（`\`）保留。

## v6.1.0 — 2026-12-04 — SEO 运行时统一层 · 背景游离丝线 · 减弱动效开关

### SEO

- 新增 `src/lib/seo.ts`：把 title / description / canonical / og / twitter / robots
  的组装与写入收敛为单一入口（`resolveRouteSeo` + `applySeoMeta`），路由 `afterEach`
  只调这一处；描述统一折叠空白并裁到 150 字。
- 预渲染同步升级：每页输出互不相同的 og:title / og:description / twitter 卡片，
  首页与 /category 页补 JSON-LD（CollectionPage + ItemList + Breadcrumb）；
  构建期额外写出 `dist/rss.xml`（频道 + 15 个分类聚合更新）。
- 词条详情打开时同步更新页面 title / description / canonical，关闭后复原。
- `index.html` 移除写死的 og/twitter 标题描述（改由运行时与预渲染按页注入），
  新增 `og:image:alt`、`twitter:image:alt`、RSS `alternate` 链接。
- 构建收尾给已预渲染静态正文的 HTML 移除加载遮罩（`prerender-unshield`），
  首帧即可见正文。
- `_headers` 为 `/assets/*` 与 `/fonts/*` 加一年 immutable 缓存。

### 词条星图

- 恢复少量**背景游离丝线**（`primary: false`）：只连 42–460 距离区间内的中近距高亲和边，
  每节点最多 2 条、总数上限为节点数的 14%（最多 135 条），并沿用成对回绕与裁剪，
  不会横穿全屏；星图细节层次更丰富而不过量。
- 详情面板与链接区滚动容器独立，切词条时复位到顶部；键盘可在关联星标间移动高亮。

### 减弱动效

- 新增**站点级减弱动效开关**（设置项 `reducedMotion`，持久化），与系统
  `prefers-reduced-motion` 取并集：开启后 `html[data-motion="reduce"]`
  全局生效，3D 自动旋转、相机飞行与 CSS 动画一并收敛。
- `data-motion` 属性收敛为**单一所有者**：只由 `lib/motion.ts` 写入，并在 `main.ts`
  侧效应导入以保证任何路由挂载前即生效。此前 V3 视图另有一处重复写入且仅在进入
  主图时才生效 —— `/legacy`、`/stars` 等页面拿不到站点开关，离开主图后属性还会残留。
- V3 滚动跳转改读统一的 `prefersReducedMotion()`（原读裸 atom，忽略系统偏好）。

## v6.0.0 — 2026-11-28 — 主图换代 V3 · 词条星图无限卷轴 · 语义实体四维 · 数据与字形同步

### 主图换代

- **`/` 现在是 V3 主图**（第三代实现）；旧版主图整体迁往 `/legacy`
  （`/v2` 重定向到 `/legacy`，`/v3` 重定向到 `/`，`/minimal` 同步指向 `/legacy`）。
- V3 核心架构：词条墙**不经过 Vue**——命令式渲染器一次 `DocumentFragment` 拼装、
  零 diff；筛选走 `Uint8Array` 状态差分，只对真正翻转的元素写 DOM；
  分类色/错落全部走样式表类名，零内联样式；整墙事件全部委托（1 click + 1 pointerover + 1 keydown）；
  描边用 `paint-order: stroke fill` 一次绘制；进场用 `animation-timeline: view()`
  滚动驱动（`@supports` 包裹带回落）；详情用原生 `<dialog>`；筛选管线改谓词数组。
- 功能覆盖旧版全部能力（搜索 / 筛选 / 排序 / 已读 / NEW / 收藏 / 深链 / 探索轨迹 /
  引号风格 / 深浅阅读表面 / 键盘操作），另新增快捷键全表、收藏/已读可视化统计、
  深入模式、悬停卡缓隐。
- 预渲染为 `/legacy` 生成静态壳，sitemap 主条目指向 `/`；
  「历史上的今天」返回链接统一回 `/legacy`，主图与 legacy 两条路由都走弹窗打开词条。

### 词条星图（`/stars`）

- 星图从 DEV 专属转为正式沉浸式路由（旧路径 `/words` 重定向），Home 主卡区
  星图顶替 3D 冰山位置，3D 降为文字入口；预渲染与 sitemap 补 `/stars`。
- **无限卷轴为单遍环形回绕**：世界以星群真实包围盒 ×1.015 为周期，
  每个元素只取离视口中心最近的一个副本——每帧绘制量从 9 遍降到 1 遍，
  同时修掉「只有中间那片能点」「他片同名点跟着亮」「一次只显示一片的文字」三个问题。
- 连线两端**成对回绕**（先定 A 的副本，B 相对 A 取最短），修掉回绕分界处
  连线横穿全屏的错位；只保留星座内部骨架连线，跨星座背景线移除。
- 缩放下限动态取「一屏恰好一个周期」，防止视野大于周期时露出空带。
- 布局：星座中心抖动网格铺满全域；游离星按语义亲和度聚类并按座限载，
  密度均匀度显著提升。

### 语义实体系统（词条星图的关联引擎）

- 新增四维实体抽取 `entityExtract.ts` + `entities.csv` 副表：**地名 / 时间 / 核心名词 / 发布平台**，
  供星图建图与关联评分使用；`EdgeReasonKind` 相应扩展。
- **平台单列维度**（天涯 / 贴吧 / 微博 / 知乎 / B站…），权重约为普通名词的 1.1 倍；
  17 个具体贴吧名白名单（2012吧 / 都市传说吧 / 灵异吧 等）连同「吧友 / 吧主」泛指归并到贴吧。
- **领域同义词归并**（`NOUN_ALIAS`，225 条，沿别名链归一到底）：
  年号→朝代（洪武/永乐/嘉靖/万历→明代，康熙/乾隆→清代，细分期与父朝代共现）、
  鬼魂族→幽灵、尸族→尸体、`QQ空间→QQ`、`航班/机场→航空`、`通灵游戏/笔仙/碟仙→通灵`、
  `梗/迷因/meme→模因`、精神疾病群→精神障碍、剧种→戏剧、船名→船舶、启事类→张贴物，
  以及 `华南虎→虎`、`胶片→照片`、`短片→电影`、`人体实验→实验`、`港漫→漫画` 等归并。
- 新增关键词：新闻、艺术、灭绝、实验、戏剧、船舶、张贴物、模因、月亮（月球/明月归并）；
  移除：论坛（平台表）、深海。
- 通用中文同义词库评估结论：不引入——通用词库在一词多义与领域术语上误合并率高，
  合并决策由领域词典人工兜底，词库只作候选发现。

### 数据与资产

- **API 数据更新**：1483 → **1488 词条**（15 分类 / 70 标签），`meta.json` / `id-index.json` 同步。
- **字体子集重建**：Noto Sans/Serif SC 7 个字重 + 古籍四款（朱雀仿宋 / 仲春仿宋 /
  汇迹正楷 / 花园明朝）按新语料重新子集化，`fonts.css` / `fonts-guji.css` 同步重写；
  四份字体许可协议文件随字体分发（SIL OFL 1.1 ×3 + Hanazono 自由授权），
  `subset_fonts.py --check` 门禁通过。

### 工程

- **CF Pages 构建修复**：根目录撤销 npm workspaces（workspace 化会让根 lock 漏掉
  Linux 平台的 rollup 原生可选依赖，CI clean-install 后 vite 启动报
  `Cannot find module @rollup/rollup-linux-x64-gnu`）。根 `package.json` 恢复为
  纯脚本 shim（`npm --prefix iceberg-vue ci && …`），依赖解析完全由
  `iceberg-vue/package-lock.json` 单一来源负责——该 lock 含全部平台的 rollup
  原生包条目，本地 Windows 与 CI Linux 均验证通过。
- **全库清理「模仿 / 借鉴」类注释**：溯源表述全部改写为独立陈述，功能与行为零改动。
- **`.gitignore` 收紧**：`.tmp-*` 统一覆盖临时文件与目录，交付物快照 zip（含编号副本）不入库。
- 636 个单测全绿。
