# 引擎 / 工具问题记录

开发《天宫大逃杀》时遇到的、已确认的引擎、SDK、模板、构建问题。这个文件会随发布包一起发出去，不要写密钥和私人路径。

### 2026-12-11 — 删掉模板的 Pack 之后，`project check` 报旧 Pack 的引用缺失

- Scope: build
- Reproduction: 在 game-3d 模板项目里删除 `assets/scene.pack.ts`、`assets/world/`、`assets/player/` 等 Pack，改 `forge.json#roots.engine` 指向新 Pack，然后直接运行 `forgeax project check --json`
- Expected: 只检查磁盘上现有的 Pack
- Actual: `{"ok":false,"error":{"code":"pack-output-reference-missing","detail":{"packageId":"019fb7ce-3400-…","sourceKey":"scene/showcase",…}}}`——报的是已经删除的场景 Pack（来自 `.forgeax/` 里的旧缓存 / 旧的 `dist/`）
- Evidence: 先跑一次 `forgeax project build --json`（成功）之后，再跑 `project check` 就通过了，源码没有任何改动
- Status: workaround — 删 / 换 Pack 之后先 build 再 check

### 2026-12-11 — API 索引里 `Materials.unlit` 的签名和实际不一致

- Scope: Engine（文档）
- Reproduction: 按 `skills/forgeax-engine-authoring/references/api/render.md` 写 `Materials.unlit({ ... })`
- Expected: 文档和类型定义一致
- Actual: 安装包里的类型是 `unlit(rgba: MaterialColorInput4, opts?: UnlitOpts)`——颜色是第一个参数
- Evidence: `@forgeax/engine-render/dist/materials.d.ts`
- Status: workaround — 以 `.d.ts` 为准

### 2026-12-11 — 没有读取“当前镜头视图投影矩阵”的入口，DOM 头顶标签要自己投影

- Scope: Engine
- Reproduction: 引擎 Worker 里想把角色的世界坐标换成屏幕坐标，发给前端用 DOM 画名字和血条
- Expected: 能从镜头实体或渲染器拿到这一帧的 viewProj（引擎已有 `ray.worldToScreen(out, pos, viewProj, w, h)`）
- Actual: 没找到公开的 viewProj 读取接口，也没有 3D 广告牌组件
- Evidence: `assets/game/screen-projection.ts`（用 eye / look / 视角 / 宽高比自己算，带单元测试）
- Status: workaround

### 2026-12-11 — 引擎侧的画面还没有人看过

- Scope: runtime
- Reproduction: 引擎侧代码是在“不许开窗口、不许起预览服务”的并行开发步骤里写的
- Expected: 按 `skills/forgeax-engine-authoring/SKILL.md` 的画面自查清单逐条看截图
- Actual: 只跑了类型检查、无渲染器测试和正式构建；光照强度、泛光阈值、雾浓度、发光体亮度、半透明毒圈墙、模型比例都是按文档估的
- Evidence: —
- Status: open — 需要用 `forgeax_run_current_game` + `tools/headless-shot.mjs` 截图后按清单调一轮

### 2026-12-11 — 无渲染器测试装不了“真正的”插件运行时，只能手搭 ctx

- Scope: Engine（测试支持）
- Reproduction: 想在 vitest 里把根插件按引擎真实流程（inject 解析、`ctx.effect` 的清理顺序、GameHost）装进一个没有渲染器的 World
- Expected: 有一个公开的无界面启动入口，给出和 Worker 里一样的 ctx / GameHost
- Actual: 没找到；测试辅助 `assets/game/__tests__/royale-harness.ts` 直接调 `royale.apply`，ctx、effect()、gameHost、键盘鼠标都是替身
- Evidence: 因此这些只有类型检查、没有运行证明：真实的 effect 清理顺序、inject、指针锁定的实际锁 / 放、按真实画布宽高比投影的头顶标签
- Status: open — 第一次无界面截图 / 真人试玩时要专门看：点画面能锁鼠标并转镜头；结算时鼠标自动放开、按钮能点；头顶标签对得上角色

### 2026-12-11 — 第 2 轮（俯视镜头、成群怪物、战力反馈）的画面同样还没有人看过

- Scope: runtime
- Reproduction: 第 2 轮的引擎侧改动同样是在“不许开窗口、不许起预览服务”的并行开发步骤里写的
- Expected: 用 `forgeax_run_current_game` + `tools/headless-shot.mjs` 截图，再由真人试玩确认手感
- Actual: 只跑了类型检查、无渲染器测试和正式构建。下面这些是按文档和计算估的：俯视镜头的取景（视角 30°、距离 21 米时按投影计算主角约占画面高度的 9%）、树压矮之后还会不会挡人、品质材质的自发光强度和光晕、战力光环 / 光柱 / 刀光的亮度和大小、怪物“爆开”的观感
- Evidence: `docs/engine-plan.md` 里标了“还没看过实际画面”的行
- Status: open — 第一次截图 / 试玩时要专门看：点画面不再锁鼠标；按住左键角色朝指针走、点 HUD 按钮时角色不会跟着走；D 键确实往屏幕右走；头顶标签和飘字对得上角色

### 2026-12-11 — 合并网格的摆设做不了“挡住主角时变透明”

- Scope: Engine
- Reproduction: 固定俯视镜头下，想让挡在镜头和主角之间的树 / 柱子淡出或挖洞
- Expected: 有逐实体的透明度 / 淡出参数，或现成的遮挡淡出能力
- Actual: 没找到逐实体透明度；摆设为了省绘制调用是按块合并的网格，更没法单独淡出一棵树
- Evidence: `assets/game/scenery.ts`
- Status: workaround — 把树和断柱压到 5 米以内、树冠收窄，最多挡住它北边约 3 米的一条地面

### 2026-12-11 — `Instances` 没有逐实例颜色，成群怪物没法用它做“挨打闪白”

- Scope: Engine
- Reproduction: 三百多只怪想用 `Instances`（每档一个实例集合，`setArrayRange` 更新矩阵）
- Expected: 逐实例的颜色 / 自定义数据，以及逐实例的视锥剔除
- Actual: 文档说没有逐实例颜色，包围盒是整个集合的并集，逐实例剔除没有验证
- Evidence: `assets/game/monster-view.ts` 改用“每只怪 1 个普通实体”（共享网格和材质，闪白 = 换材质句柄，靠引擎自带的视锥剔除）
- Status: workaround

### 2026-12-14 — 第 3 轮（8 档品质 / 舔包 / 境界）的画面同样没有截图验证

- Scope: runtime
- Reproduction: 第 3 轮的引擎侧改动仍是在“不许开窗口、不许起预览服务”的并行开发步骤里写的
- Expected: 用 `forgeax_run_current_game` + `tools/headless-shot.mjs` 截图，再由真人试玩确认
- Actual: 只跑了类型检查、无渲染器测试、环境检查和正式构建。下面这些是按计算和文档估的：8 档光柱的高度 / 粗细从固定俯视镜头里是否一眼分得开（最高的约 27 米，镜头高约 18 米，光柱上半截会出画）；天宫档七彩光柱的转速和亮度；行囊的大小和光幕；按 F 提示圈、舔包光圈、眩晕星星在泛光下是否过曝或太淡；蹲下 / 摇晃的姿势幅度；跨大境界的冲击环大小；暴击星芒、闪避残影、吸血十字是否看得清
- Evidence: `docs/engine-plan.md` 第 3 轮新增的几行
- Status: open — 第一次截图 / 试玩时专门看：别的玩家舔包时一眼认得出（这是下手时机的核心信息）；点对比窗口的按钮时角色不会走开；F / 1 / 2 在真实浏览器里收得到（数字键没有被浏览器或输入法截走）

### 2026-12-14 — 不受光材质的颜色不能在运行时改，“循环变色”只能换网格或换材质句柄

- Scope: Engine
- Reproduction: 最高档品质想让光柱 / 光环的颜色随时间连续变化（彩虹）
- Expected: 逐实体的颜色参数（材质实例参数 / 实体 tint），不用为每种颜色建一个材质
- Actual: 没找到逐实体的颜色入口；每多一种颜色就要多一个材质资产，而材质有预算
- Evidence: `assets/game/loot-meshes.ts` 的 `rainbowBeamKit`（七个面七种顶点色，靠旋转“变色”）、`assets/game/rarity-look.ts` 的 `colorRarity`（在已有的品质色材质之间每秒换 4 次句柄）
- Status: workaround

### 2026-12-14 — 没有“贴花”，材质也不能加深度偏移：贴地的色块只能自己沿地形三角面切

- Scope: Engine
- Reproduction: 想在地面上铺一层贴地的色斑 / 小路（比 3 米一格的地形顶点色更清楚的形状）
- Expected: 贴花组件，或者材质上能设深度偏移（polygon offset），让一张平面贴在起伏的地面上不抢深度
- Actual: API 索引和 material / render-pipeline 两个 skill 里都没找到；把色斑做成“每个顶点取地面高度再抬一点”的扇面，三角形跨过地形折线的地方会和地面抢深度，边上出现一串虚线；整片再抬高又会把脚下的软阴影盖住
- Evidence: `assets/game/ground-patch.ts`（用凸多边形去裁地形的每个三角面，裁出来的小片正好落在地形面上，再抬 2～5 厘米）
- Status: workaround

### 2026-12-14 — “鼓出一圈翻面”的描边壳配双面材质会把整个物体盖黑

- Scope: runtime（自己踩的坑，记一笔）
- Reproduction: 七彩的掉落图标想用现成的“白色不受光 × 顶点色”材质 `glow`（`cullMode: 'none'`）；图标网格里带着鼓出去翻了面的墨色描边壳
- Expected: 只看到壳的背面露出来的那一圈边
- Actual: 双面材质不剔除，壳的正面把里面的图标整个盖成黑的（截图里是一个黑色的剪影）
- Evidence: `assets/game/materials.ts` 的 `lootRainbow`（单独建了一个单面的）
- Status: workaround — 如果材质能在实例上覆盖 `cullMode`，就不用为这一点多建一个材质

### 2026-12-14 — 每次重新构建后 `forgeax_run_current_game` 都报 `preview_static_digest_mismatch`

- Scope: tooling
- Reproduction: 预览开着的时候改代码、`forgeax project build`，再调 `forgeax_run_current_game`
- Expected: 工具发现构建变了，自己重启它拥有的那个预览进程（或者返回里直接给出旧进程的 pid 和重启的办法）
- Actual: 每次都报 `preview_ownership_unverified: preview_static_digest_mismatch`，要人工按命令行找到这个项目的 `forgeax project preview` 进程、停掉、再调一次（这一轮重复了 5 次）
- Evidence: 本轮的操作记录
- Status: workaround

### 2026-12-14 — 无界面截图左下角的 “Render FPS” 读数不能当性能对比用

- Scope: tooling
- Reproduction: 同一个构建、同一个位置，`?showcase=1` 在加载后第 6 秒读数约 104，第 12 秒约 70；`?showcase=5`（同一个位置，东西更少）一直是 58～62；把地面装饰整个关掉再测，这几个数都不变
- Expected: 一个稳定的、能比较两次构建的帧时间指标
- Actual: 读数随加载后的时间和页面状态漂移，60 上下像是被刷新率卡住，110 上下像是加载后的平均值；看不出和画面负载的关系
- Evidence: `.shots/r4-final-*-run.txt`
- Status: open — 这一轮只能报告“把装饰关掉做对照，读数没有差别”

### 2026-12-16 — 覆盖同名 glb 重新导入后，`.meta.json` 里留下旧网格的 `sourceOverrides`，引擎自己的资源扫描器会拒收这个文件

- Scope: Engine（glTF 导入器 + 资源包扫描器）
- Reproduction: 一个已经导入过的 glb（网格没有名字，登记文件里它的键是 `mesh`）被同名的新文件覆盖，新文件里网格有了名字（键变成 `mesh:body` 等 6 个）；再跑 `forgeax asset import <文件> --root . --json`
- Expected: 重新导入后登记文件是自洽的：`sourceOverrides` 里只留现在还存在的子资产；或者导入命令发现孤儿键时报错 / 给警告
- Actual: 导入命令返回 `ok: true`，但 `sourceOverrides` 里旧的 `mesh` 键原样留着（`subAssets` 里已经没有它）。之后引擎构建用的扫描器（`scanInventory` → `validateProducerContract`）对这个登记文件报 `pack-malformed-meta` / `unknown-source-key`：严格模式下整个扫描失败，带 `onSourceFailure` 的宽容模式下这个模型的全部资产被丢掉（清单里 0 条）。`asset import`、类型检查、不经过资源包的单元测试都发现不了；每次重新导入孤儿键还会被再带一遍
- Evidence: `assets/models/characters/hero_warrior.glb.meta.json`（战士第 1 版 → 第 2 版时出现）；`tools/models-sync.mjs` 的 `auditMeta`（导入后自动删掉孤儿键，并用 `@forgeax/engine/pack` 的 `validateProducerContract` 复核）；`assets/game/__tests__/model-pipeline.test.ts` 的“导入登记文件能过引擎构建时的检查”
- Status: workaround — 只验证到“扫描器不再拒收”，没有跑过 `forgeax project build`

### 2026-12-16 — 一个材质不能既用在蒙皮的网格上、又用在不蒙皮的网格上（补记：接模型管线时踩到的）

- Scope: Engine（glTF 导入器 / 材质）
- Reproduction: 一个 glb 里，蒙皮的网格（头盔）和挂在骨骼下面的不蒙皮网格（武器）共用同一个材质，导入后实例化
- Expected: 两种网格都能画出来（同一个材质按网格有没有蒙皮各编一个变体）；或者导入时报错 / 给警告
- Actual: 导入不报错；运行时不蒙皮的那个网格画不出来，控制台每帧报 `material-skin-attr-missing`。同样的原因，静态网格也不能借用带骨骼的文件里的材质（包括复制它染出来的颜色）：地上的散件、遗物要用自己文件里的材质另染一套，材质预算因此多出一份
- Evidence: 代码生成的测试小人上一版（武器不蒙皮、和头盔共用 `gear_metal`）：无界面截图里 8 个小人都没有武器，改成“武器 100% 蒙皮到挂点骨骼”后报错消失；`assets/game/model-instance.ts` 建实例时会查这件事并在控制台打一行 `[models] …材质 X 同时用在蒙皮的网格…和不蒙皮的网格…上`；`assets/game/model-loot-kit.ts` 里的注释
- Status: workaround — 写成了对美术的硬性规则（`docs/asset-list.md` 2.4）：带骨骼的文件里所有网格都蒙皮，静态文件用自己的材质
