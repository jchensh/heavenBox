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
- Update 2026-12-22: 树换成用 `Instances` 画的美术模型以后，用自定义材质做成了：每帧把要保护的人的位置写进材质，着色器把人到镜头这一段的枝叶按网点抽稀（`assets/materials/tree-fade.wgsl`、`assets/game/tree-fade.ts`）。代码拼的占位树仍然没有。引擎还是没有现成的遮挡淡出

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

### 2026-12-22 — 半透明绘制的先后：默认按世界 Z 排，Z 相同时按材质句柄的大小排

- Scope: Engine（渲染：半透明排序）
- Reproduction: 3D 俯视游戏里，两件半透明的东西叠在同一个位置（脚下的软阴影圆片和光环、品质光和风暴雾墙），没有配置过半透明排序；把原来 8 个品质色材质并成 1 个时，想直接复用另一个参数完全相同的现成材质
- Expected: 3D 场景默认按到镜头的距离从远到近排；或者文档在显眼处说明默认不是按距离、而且材质句柄会参与排序
- Actual: 默认模式是 `TRANSPARENT_SORT_MODE_LAYER_Z`（排序值 = 世界坐标的 Z，不看镜头）；分层模式下的排序键是（layer, value, materialHandle）。所以世界 Z 完全相等的两件半透明物体谁先画，由材质句柄的大小决定，而句柄是按创建的先后发号的。结果：材质“建的先后”成了画面的一部分——换用另一个材质（哪怕参数一模一样）或者调换创建顺序，叠放的先后就可能变
- Evidence: `@forgeax/engine-render/dist/systems/transparent-sort-config.d.ts`（四种模式；没有配置时返回 mode 0）、`transparent-dispatch.d.ts`（“ordered by (layer, value, materialHandle) for layer modes and by value for DISTANCE”）；本项目没有调用过 `TransparentSort.configure`。`assets/game/materials.ts` 文件头“建的先后”那一段；`assets/game/__tests__/loot-views.test.ts` 钉着 `glowSoft < glowAdd < blobShadow < beam < wall`
- Status: workaround — 新材质 `beam` 建在原来那 8 个材质的位置上，顺序用测试钉住。没有试过把模式改成 `distance`（固定俯视镜头下会不会更合适、会不会引出别的先后变化，未验证）。真机上只做了约 0.27 秒一张的连拍，没看到叠放跳变，逐帧没法核对

### 2026-12-22 — “蒙皮 + 顶点色”的标准材质变体不在启动时预热的那几个里，第一次画到才建

- Scope: Engine（着色器 / 管线预热）
- Reproduction: glb 导入的蒙皮网格本来没有顶点色；运行时读出网格数据，用 `withVertexColors` 做一份带顶点色的副本（`assets.createOwned`），挂回原来的蒙皮材质
- Expected: 能画出来；最好能提前声明“我会用到这个组合”，或者能查到某个变体是不是已经准备好
- Actual: 能画出来，颜色对（底色 × 贴图 × 顶点色），控制台没有报错。按引擎 README，启动时只预热 7 个常用的不受光 / 输出管线，标准 PBR / 蒙皮的其它变体是“第一次请求管线时才创建”——也就是这个组合是在第一次画到染色网格的那一帧现建的
- Evidence: `@forgeax/engine-render/README.md`（“Renderer startup prewarms seven common unlit/output pipeline specs”“unused Standard PBR/skin variants are created when their first pipeline is requested”）；`.shots/round6-after/*-console.txt`（`[models] 顶点色染色：网格 36 份，退回 0 处`，没有报错）；`assets/game/__tests__/mesh-tint.test.ts`（压缩过的蒙皮网格也能做副本）
- Status: open — 画面正确已确认；**第一次画到这种网格的那一帧有没有卡顿没有量过**（未验证）。顺带两条用法上的事实：`withVertexColors` 是整个替换顶点色，原网格已有顶点色时要自己先乘好（`assets/game/mesh-tint.ts`）；`assets.load` 带 `usage: 'render'` 加载的网格读不出顶点数据（`asset-cpu-data-unavailable`，引擎文档写明的行为），要做这种副本的模型加载时不能加

### 2026-12-22 — `Instances` 组件在 ECS 这一层不校验矩阵数组，要到渲染时才报错

- Scope: Engine（ECS / 渲染）
- Reproduction: `world.spawn({ component: Instances, data: { transforms: new Float32Array(17).fill(NaN) } })`（长度不是 16 的倍数、全是 NaN）
- Expected: 写入时就返回错误，或者有一个公开的校验函数可以先调
- Actual: `spawn` 返回成功。按引擎 README，要到渲染那个实体时才报 `instance-transforms-stride-mismatch` / `instance-transforms-invalid`（那个实体不画）；全 0 的矩阵是“有限的数”，连这个报错都没有。不带渲染器的测试里完全发现不了，画面上就是整种摆设消失
- Evidence: `assets/game/__tests__/env-kit.test.ts`（“引擎的 ECS 确实不拦”那几行）；`@forgeax/engine-render/README.md`（“Invalid stride reports …; non-finite values report … before rendering that entity”“All-zero matrices are finite …”）；`assets/game/env-fit.ts` 的 `checkInstanceTransforms`
- Status: workaround — 写之前自己核（长度、无效数、三条轴不是零长、最后一行 0 0 0 1），总管和后端各核一遍。渲染器那一头的报错本项目没有在真机上触发过（未验证）。另：`Instances` 的逐实例剔除仍然没有结论（见 2026-12-11 那条）——这一轮用它画了场景摆设，但代码生成的试验套件每个网格只有几十个三角形，开和关量不出差别。2026-12-22 补：古林正式套件第 1 版（整个文件 8328 个三角形，9 种摆设、一局约一千三四百处）已经用 `Instances` 画上了屏，控制台没有 `instance-transforms-*` 报错；逐实例剔除仍然没量（手上只有无界面截图的帧率读数，不能当对比用）

### 2026-12-22 — 网格没有贴图坐标时，切线是引擎按法线平面补的固定方向，不报错

- Scope: Engine（网格构建 / glTF 导入）
- Reproduction: 一个不带贴图坐标（或贴图坐标全挤在一点）的网格，配带法线贴图的材质
- Expected: 导入 / 构建时给一个警告（“这个网格没法正确使用法线贴图”）
- Actual: 按引擎文档，网格构建器对“没有 UV 基”的顶点取法线平面里的一个固定方向（`w = 1`），glTF 导入对塌缩的贴图坐标也是补一个“确定性的法线平面基”，都不报错（文档原话的意思：这只是把缺失的朝向定下来，不代表美术的意图）。所以切线一定存在，只是方向没有意义，法线贴图会按一个任意的方向起伏
- Evidence: `@forgeax/engine-geometry/README.md`（“vertices without a UV basis take a normal-plane frame with `w = 1`”）、`@forgeax/engine-gltf/README.md` 的“Undefined authored tangent frames”一节
- Status: workaround — 写成了对美术的要求（`docs/asset-list.md` 3.5：每个网格都带法线和贴图坐标），代码生成的试验套件每个图元都带（`assets/game/__tests__/env-probe-files.test.ts`）。没有做过“不带贴图坐标 + 法线贴图”的画面对照（未验证）；带法线贴图的不蒙皮材质实例化后没有报错，光照细节对不对也没有专门比对

### 2026-12-22 — 预览工具“构建 + 起预览”一共只给 150 秒，而入库一个带新材质种类的小模型就让构建多约 30 秒

- Scope: tooling / build
- Reproduction: 在默认构建约 130 秒的项目里，再入库一个几十 KB 的静态 glb（带“法线贴图的不蒙皮材质”和“裁切 + 双面材质”两种以前没有的材质种类），然后调 `forgeax_run_current_game`
- Expected: 上限可以配置，或者构建和起预览分开计时；新增的材质种类只在第一次构建时慢、之后走缓存
- Actual（实现时实测，这次整理文档没有重测）: 整个构建从约 130 秒涨到约 165 秒，预览工具两次报 `engine_build_timeout`，预览起不来。按当时的剖析，约 65 秒是压缩资源包的固定开销，其余主要是着色器编译；这一个小文件多约 30 秒，代码生成的测试小人约 18 秒
- Evidence: `assets/models/manifest.ts` 里 `debug.envProbe` 旁边的注释；`assets/game/__tests__/env-probe-files.test.ts`（守着“开关关着时试验套件没有入库”）
- Status: workaround — 环境试验套件改成“开关打开才入库”，上屏时临时把用不到的测试小人的登记文件挪到项目外、截完放回。2026-12-22 更新：测试小人也改成了“开关打开才入库”，不用再临时挪文件；但第一个正式环境套件接进来以后默认构建已经到 135～144 秒，见下一条

### 2026-12-22 — 接进第一个正式环境套件后，默认构建 135～144 秒，离预览工具 150 秒的上限只剩几秒到十几秒

- Scope: tooling / build
- Reproduction: 项目里入库的模型是战士（约 6.2 MB）、棘妖（约 1.1 MB）、古龙（约 9.0 MB）三个带骨骼的 glb；再入库一个静态的环境套件 glb（约 12.6 MB：11 个节点、2 个材质——一个不透明、一个“裁切 + 双面”，都带法线贴图，不蒙皮——3 张 2048 的 PNG），然后 `forgeax project build --json`，再调 `forgeax_run_current_game`
- Expected: 构建时间大致随新增资产的大小涨；预览工具的上限可以配置，或者构建和起预览分开计时；没改过的资产第二次构建走缓存
- Actual（实现和修复阶段各跑一遍量的，没有波动范围；这次整理文档没有重测）: 不带这个套件、也不带测试小人时构建 90.8 秒（一次）；带上这个套件后是 140.3 / 144.4 / 135.2 秒（三次），引擎自己报的打包阶段 71～80 秒、其中资源烘焙约 73 秒（前两次的读数）。预览工具“构建 + 起预览”这次起来了，其中一次实测约 140 秒。中间隔着别的改动，没有做“只加这一个文件”的对照实验，所以“这个套件让构建多约 50 秒”只是两头相减（推算）；连续几次构建时间没有明显变短，看不出没改过的资产走了缓存（没专门验证）
- Evidence: 实现和修复两轮的操作记录；`assets/models/env/forest_kit.glb` 和它的 `.meta.json`；`assets/models/manifest.ts` 里 `debug.probeAsHero` / `debug.envProbe` 旁边的注释（每个调试件让构建多多少秒）
- Status: open — 预览现在还起得来，但项目里还排着三个环境套件没有接（文件 13.0～17.4 MB，比已接的这个略大），再接一个大概率超过 150 秒、预览起不来（推算，没试）。时间具体花在哪没有重新剖析（上一条当时的剖析：约 65 秒是压缩资源包的固定开销，其余主要是着色器编译）。项目这边能做的省法（调试用的模型平时不入库）已经用完，需要引擎 / 插件方给一个办法：放宽或开放这个上限，或者让烘焙走增量缓存
- Update 2026-12-22（同一天晚些时候，剖析过了）: 时间花在两处。① `forge.json` 没有 `roots.build` 时引擎完全不缓存 GLB 的导入结果，每次重新编译模型材质的着色器（约 65 秒）；加一个空的构建插件（`assets/build/build-cache.pack.ts`）缓存就生效了。② 成品包写死用 zstd 19 压缩，单线程、没有缓存（约 58～69 秒）；改成 9 之后包大 8.5%～10.7%，解压后 2347 个文件逐字节相同。两样都做了以后：空缓存 99 秒，有缓存 32 秒。Status 改为 workaround（第 ② 处是本机补丁 `tools/engine-build-patch.mjs`）。建议引擎：没有构建插件时也启用导入缓存；压缩档位做成可配置，或者压缩结果走缓存
- Update 2026-12-22（三个套件接入之后）: 原野、废堡、王座三个套件都接上了，有缓存时构建 64～73 秒（三次），够用；**空缓存时 254 秒（一次），超过预览工具的 150 秒**。空缓存出现在新机器、新工作目录、清过 `.forgeax/ddc`、改过 `.wgsl`、重装引擎或动过构建插件的设置以后，这时先在命令行跑一次 `npx --no-install forgeax project build --json` 把缓存填上，再调预览工具。量的时候机器上可能还有别的任务在跑，没有另找空闲时段重测
- Update 2026-12-22（六种怪到齐之后）: 又入库四个带骨骼的 glb（合计约 16.4 MB）。有缓存时构建 66 秒和 73 秒，空缓存 192 秒（一次），结论不变：空缓存要先在命令行构建。另外，改引擎启动设置（`assets/build/engine-settings.ts`）也会让缓存变空

### 2026-12-22 — 无界面截图脚本每次都等不到“加载完成”的信号：页面上的加载提示文字在游戏跑起来以后还留在 DOM 里

- Scope: tooling（本项目的 `tools/headless-shot.mjs` + Host 页面）
- Reproduction: `node tools/headless-shot.mjs <目录> --url <预览地址> --ready-timeout 15`
- Expected: 游戏画面出来、HUD 挂上以后脚本就判定“加载完成”，按 `--times` 计时截图
- Actual: 这两轮共 23 次运行，每次都是等满 15 秒才开始计时，所以“第 6 秒”的图实际是页面打开后约 22 秒。运行记录里脚本最后读到的页面文字仍然以 Host 的加载提示开头（“Preparing shaders and pipelines 23 / 25 …”“Still loading. You can keep waiting or reload.”“Unable to start the game.” 以及一段内联脚本的源码），而同一时刻的截图是正常的游戏画面——这些提示只是藏起来了，没有从 DOM 里拿掉。读脚本看到的原因（没有改代码验证）：它把页面文字拼起来后只留前 600 个字，再在里面找 HUD 的“存活”二字；前 600 个字被上面这些加载提示占满了，永远找不到
- Evidence: `.shots/round10-forest/*-run.txt`、`.shots/round11-forest-final/*-run.txt` 里每份都有一行“15 秒内没等到"加载完成"的信号”；`tools/headless-shot.mjs` 的 `probePage`
- Status: workaround — 截图时加 `--ready-timeout 15`（少等一会儿），截完打开 PNG 确认是游戏画面。脚本没改（这一轮只改文档）；要修的话是脚本这一头的事（别截断文字，或换一个判断办法）。Host 那一头：如果能给页面一个明确的“已经可玩”的标记（属性或事件），这类脚本就不用猜文字了

### 2026-12-22 — 几个大模型的贴图攒到同一帧搬给画图线程，超过 256 MiB 时引擎直接停机

- Scope: Engine
- Reproduction: 四个环境套件（每个带 3 张左右 2048 贴图）加上两个怪物模型在开局几秒内陆续加载完；画图线程这时正忙着编材质，那几帧引擎只推进游戏、不画
- Expected: 一次搬不完就分几帧搬，或者只跳过这一帧并给警告
- Actual: 攒着的贴图在下一次能画的时候一次搬完，这次合计 268 MiB，超过默认上限 256 MiB，引擎停机，控制台报 `render-publication-invalid … above renderPublicationTransferBudgetBytes`，画面不再更新。让套件一帧接一个也躲不开（不画的那几帧照样攒在一起）
- Evidence: 接入时的控制台记录；`assets/build/engine-settings.ts` 的说明；`assets/build/__tests__/engine-settings.test.ts` 拿真实文件算这笔账
- Status: workaround — 通过构建设置把上限调到 512 MiB，六种怪到齐后调到 640 MiB，四个职业的装束和技能特效到货后调到 768 MiB（全部贴图加起来 459 MiB，其余的东西约 185 MiB）。建议引擎：超限时自动分帧搬，而不是停机；或者在构建时就按贴图总量给出警告

### 2026-12-22 — 写骨骼的系统没写明排在 `AnimationPlayback` 之前，每次换动作会闪一帧初始姿势，引擎不提醒

- Scope: runtime（自己踩的坑，记一笔；文档可以写明）
- Reproduction: 一个片段退场时，游戏代码把全身骨骼摆回初始姿势，再指望引擎同一帧把还在播的片段写上去（因为片段里没有关键帧的骨骼，引擎会让它停在上一个动作的姿势）。做这件事的系统只写了 `before: [PropagateTransforms]`，没提 `AnimationPlayback`
- Expected: 引擎文档在讲片段播放的地方写明“要改骨骼初始姿势的系统排在 `AnimationPlayback` 之前”，或者先后没定时给个警告
- Actual: 引擎先写、游戏后摆，画出来的是双臂张开的初始姿势，战士和怪每换一次动作都闪一帧。类型检查、控制台和当时的动作测试（测试自己按对的顺序一步步调）都发现不了，是独立看图时逐帧截图看出来的。引擎文档只写了反方向的一条：做 IK / 重定向的系统要排在它之后
- Evidence: `assets/game/royale.pack.ts` 的 `royale-view`（`before: [AnimationPlayback, PropagateTransforms]`）；`assets/game/__tests__/model-session.test.ts` 整机走一整轮动作展台，一帧初始姿势都不许有；`@forgeax/engine-animation/README.md`（“Game IK/retarget systems declare `after: [AnimationPlayback]`”）
- Status: fixed（项目这一头）

### 2026-12-22 — 动画遮罩没有自己的过渡：叠加一开始 / 一结束就换遮罩，武器会一帧跳出去一两米

- Scope: Engine（动画：`AnimationPlayer.masks`）
- Reproduction: 边跑边打时，跑步只管下半身、攻击只管上半身（两个遮罩）；打到一半停下来，当帧把遮罩撤掉，两个片段这时都还有权重
- Expected: 能给每个片段分别写“上半身多少、下半身多少”，或者遮罩能带一个过渡时间
- Actual: 引擎里一个片段只有一个权重，遮罩是给每根骨骼再乘一个数，乘完按骨骼归一化。遮罩一撤，上半身当帧变成两个动作的平均：兽人的棒子一帧跳 1.42 米，禁卫的戟 1.95 米（被打死那一下 3.39 米）
- Evidence: `@forgeax/engine-animation/README.md`（“A mask multiplies slot weight before the existing per-channel normalization”）；`assets/game/clip-map.ts` 的 `lower` / `upper`、`assets/game/model-instance.ts` 的 `maskFor`；`assets/game/__tests__/overlay-blend.test.ts`（第二组钉着引擎的混合规则，换引擎版本时先看它）
- Status: workaround — 游戏代码给上半身和下半身各记一份权重、各自淡入淡出，过渡的那几帧现做一个遮罩、用完就还

### 2026-12-23 — 引擎自带的水要占十来个材质，材质预算紧的项目用不上

- Scope: Engine（water）
- Reproduction: 按 forgeax-engine-water 的说明给一张 600 米的地图做三条河、七片湖和水塘
- Expected: 有一个轻量档：一个材质、一张网格，只要深浅、流动和岸边白沫
- Actual（读文档得出，没有接进来实测）: 自带的那一套有 17 种材质（河、湖、河口过渡、远景、水下……），说明要求把用到的分支在第一帧前全部预载，河加湖至少十来个，而本项目材质上限 60 已经排满，只腾得出 1 个
- Evidence: `docs/engine-plan.md` 的水面一行；`assets/materials/water.wgsl`、`assets/game/water-view.ts`
- Status: workaround — 自写一个表面着色器，水深、流向、离岸远近烘在顶点里

### 2026-12-23 — 半透明物体按实体原点排先后，铺满全图的大网格没有办法指定“最先画”

- Scope: Engine（render）
- Reproduction: 一张盖住全图的半透明水面，上面还要叠影子、脚下的光圈、风暴的压暗
- Expected: 材质或 `MeshRenderer` 上能给一个排序偏移 / 画的先后
- Actual: 在 API 索引和 render-pipeline / material 两个 skill 里没找到；水面原点在地图正中时，镜头南边的影子和光圈会先画、再被水盖掉
- Evidence: `assets/game/water-view.ts` 的 `WATER_ORIGIN_Z`
- Status: workaround — 实体原点挪到地图北边两公里外，网格顶点反着挪回来，画面位置不变，排序时永远最远、最先画

### 2026-12-28 — 前端不知道引擎的加载画面什么时候撤掉

- Scope: Engine（前端 Host）
- Reproduction: 前端插件挂上以后立刻播一段开场动画或视频
- Expected: `GameHost` 有“加载画面已撤掉 / 第一帧已经露出来”的事件或状态
- Actual: 没找到；界面比加载画面早就绪十秒左右，动画在加载画面底下就播完了，玩家看不到开头
- Evidence: `assets/ui/loading-curtain.ts`（盯着 `#forgeax-loading` 的 `aria-hidden`，这是引擎页面的内部元素，升级引擎后可能要改）；`assets/ui/__tests__/class-pv.test.ts`
- Status: workaround — 找不到那个元素时当作已经撤了，只是会演早，不会不演

### 2026-12-28 — 界面资源里的视频发出来是“未知文件”类型

- Scope: Engine（构建 / 预览）
- Reproduction: 在 `*.ui.html.meta.json` 的 `importSettings.resources` 里登记一段 `.webm`，运行时用界面实例的 `resourceUrl()` 取地址
- Expected: 服务器按 `video/webm` 发
- Actual: 正式构建把它存成 `….webm.bin`，预览服务器按 `application/octet-stream` 发（分段请求是支持的）
- Evidence: `assets/ui/class-pv-source.ts`（整段取下来，自己标成 `video/webm` 再放，不靠浏览器猜类型）
- Status: workaround

### 2026-12-31 — 规则不在 World 里的游戏，用不上引擎的联机同步

- Scope: Engine（联机模块）
- Reproduction: 规则是引擎之外的纯数据（本项目的 `assets/sim`：一份普通对象的对局状态，每步一个函数往前走），要做“服务器当裁判、每个人只收到自己该看到的那一份”的局域网对战，裁判想放在一个不带引擎的 Node 进程里
- Expected: 能把“一份普通数据 + 每个观看者的可见规则”交给引擎的 NetSession 去比差异、发补丁；或者文档写明这种用法该怎么接
- Actual: 引擎的差异同步（AuthorityCoordinator / defineReplication）只同步 World 里的实体和组件，裁判那一头要跑一个引擎 World；“按人可见”（ReplicationVisibility）也只到“整个实体看得见 / 看不见”，做不到按字段给粗略值（比如血量只给百分比、位置只给 0.1 米）。NetSession 能传任意字节（application 消息：sendToAuthority / sendToSession）并管重连、确认、重发，浏览器和 Node 两头也都有 WebSocket，但它不替普通数据比差异、不替你按人遮字段。能力目录里这一块只有名字和形态两列，API 索引里没有联机的条目；上面这些是读引擎包里 engine-net、engine-net-websocket 两份说明得出的
- Evidence: `assets/net/`（自己写的消息、可见规则、差异补丁、房间、录像，约 400 条测试）、`tools/play-ws.mjs`（自己写的服务器端 WebSocket）、`docs/lan-versus.md`
- Status: workaround — 自己写了一层，没有用引擎的联机模块。这是读文档和目录得出的结论，没有真的拿引擎的联机模块试过
