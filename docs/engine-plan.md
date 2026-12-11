# 天宫大逃杀：引擎能力对照表（引擎侧）

游戏需要的每个功能 → 用引擎的哪个能力 → 本项目的入口文件 → 限制或缺口。
标“自写”的行都写了原因；引擎问题的细节记在 [`feedback.md`](feedback.md)。
规则（战斗、装备、缩圈、AI）全部在 `assets/sim/`，是不依赖引擎的纯 TypeScript；这张表只讲画面、输入和 HUD 桥接。

| 需要 | 引擎能力（skill / API） | 本项目入口 | 限制 / 缺口 |
|:--|:--|:--|:--|
| 游戏入口、生命周期 | 原生插件 `Plugin.Object` + `ctx.effect`（forgeax-engine-app）；`definePack({ plugins: true })`；`forge.json#roots.engine` | `assets/game/royale.pack.ts` | 根 GUID 由 packageId + `plugin/engine` 派生，改 packageId 要同步 `forge.json`。模板的 `build` 根（建模烘焙）已删除 |
| 固定步长驱动模拟 | `FixedUpdate` 调度（每秒 60 步）、`FixedTime.overstep` | `royale.pack.ts` 的 `royale-sim` 系统 → `match-driver.ts` | 引擎一帧最多补 4 个固定步，卡顿时游戏时间会变慢（单机可接受）。加速 = 一个固定步里连走 N 个模拟步 |
| 两步之间的平滑 | 引擎有 `TransformInterpolation` | `actor-view.ts`（自写插值） | 自写：角色有十来个子部件，全部在画面帧里统一写，自己用 `overstep / delta` 插值更省事，也不用给几百个实体加插值组件 |
| 键盘 / 鼠标 | `INPUT_SNAPSHOT_RESOURCE_KEY`（`downCode` / `justPressedCode` / `mouse.position` / `mouse.button(0)` / `wheelDelta`） | `player-input.ts`、`royale.pack.ts` 的 `royale-input` 系统 | “按一下”的键要自己从画面帧记到固定步（引擎不代劳）。必须用 `*Code` 方法。W/A/S/D 是相对屏幕的固定方向：镜头看向 +Z 时屏幕右边是世界 **-X**（右手系），所以 D = -X；有测试用投影核对过 |
| 指针自由（不锁鼠标） | `gameHost.setPointerLockAllowed(false)`：开局调一次，整场不再变 | `royale.pack.ts` | 第 1 版的“对局中锁、结算时放”的闸门逻辑已删除。真实浏览器里“点画面不再锁鼠标、HUD 按钮随时能点”还没有人验证过，测试里只核对了调用的值 |
| 按住左键朝指针走 | `mouse.position`（画布像素，和 `drawingBufferSize()` 同一套坐标）+ 自己算视线和地面的交点 | `screen-projection.ts` 的 `screenToGround`、`player-input.ts` 的 `MoveGoal` | 自写：引擎没有“当前镜头射线”的读取入口。地面按主角脚下的高度当平面算（地形起伏处会有一点偏差）。松开后走到最后指的那一点再停；被树 / 石头 / 地图边缘挡住、约半秒没有靠近目的地就自动停下；键盘优先。点在 HUD 按钮上会不会也被当成“走过去”，要在真实浏览器里确认 |
| 固定俯视镜头（暗黑 4 式） | `Camera` + `perspective()` + `setTransformLookAt` | `royale-camera.ts` | 自写：引擎没有现成的跟随镜头组件。水平朝向固定看向 +Z（和北朝上的小地图一致），俯角 57°，视角 30°，距离 21 米（滚轮 16～26 米），主角约占画面高度 9%，平滑跟随；镜头位置 = 注视点 + 固定偏移，角度永远不变。模板的 `shared/third-person.ts`（轨道 / 鼠标转镜头）已删除 |
| 高的东西不挡主角 | 无（合并网格没有逐物体透明度；没找到现成的遮挡淡出） | `scenery.ts` | 没做遮挡淡出 / 挖洞。改成把树和断柱压到 5 米以内、树冠收窄：高 h 的东西只挡住它北边约 0.65 × h 米的地面，最多约 3 米的一条。中心地标的光柱是半透明的，不挡 |
| 观战（死后跟凶手 / 冠军） | 无 | `royale-camera.ts` 的 `chooseCameraTarget` | 自写：纯玩法逻辑。观战时镜头角度同样固定 |
| 天空、太阳、阴影、雾 | `DirectionalLight`（级联阴影）、`Atmosphere`、`Skylight`、`Fog`（forgeax-engine-render-pipeline） | `environment.ts` | 沿用模板的晴天配方。`depthBias` 取 0.00002（模板默认值偏大，小物体影子会消失）。阴影只铺 70 米（俯视镜头最远看得到四十来米） |
| 色调映射、泛光、抗锯齿 | `Camera` 字段：`TONEMAP_ACES_FILMIC`、`BLOOM_ENABLED`（阈值 1.6）、`ANTIALIAS_FXAA` | `environment.ts` | 泛光阈值和发光体亮度（`materials.ts` 的 `GLOW`）是按文档估的，**还没看过实际画面** |
| 地形 | 引擎有 `Terrain`（@forgeax/engine/terrain） | `terrain-mesh.ts`（自写网格） | 自写：引擎地形的图层是贴图材质，不支持顶点色分环；而且高度必须和模拟的 `terrainHeight` 一致。用 `createMeshBuilder` 建 5×5 块、3 米一格的顶点色网格；`HeightField.sample` 和三角面完全一致，脚不悬空 |
| 树 / 石头 / 废墟 | 引擎有 `Instances`（实例化） | `scenery.ts`（按 4×4 块合并网格） | 自写合并：`Instances` 没有每个实例的颜色，也没验证过逐实例剔除；合并成 16 个顶点色网格，一块一次绘制。每局重建一次 |
| 中心地标（裂缝、符文、浮环、光柱） | `Materials.unlit` × 顶点色、半透明混合 | `landmark.ts` | 纯装饰，没有碰撞，所以只放在脚下和头顶 |
| 角色和怪物模型 | 引擎有蒙皮动画（`Skin`、动画片段）和建模工具链 | `actor-models.ts`、`monster-models.ts`、`mesh-kit.ts` | 自写：刚体分件低模，不需要美术资源和烘焙。玩家是分件的（每个部件一个小网格，原点在关节上）；怪物把分件拼成**一个**网格（`mergeModel`） |
| 角色动作 | 引擎动画系统 | `actor-view.ts`（玩家，程序动画） | 自写：按模拟给的移动速度 / 出手时间 / 冲刺 / 旋风斩 / 死亡时间直接摆关节角度 |
| 三百多只怪物 | 引擎有 `Instances`（实例化，`setArrayRange` 改单个实例的矩阵） | `monster-view.ts`（每只怪 1 个普通实体） | 没用 `Instances`：它没有逐实例的颜色（挨打闪白要换材质），逐实例剔除也没验证过（会把三百多只全画出来），而普通实体有引擎自带的视锥剔除。做法：每只怪 1 个网格实体（首领多 1 个光环），数量读 `state.monsters`；站着不动的摆好一次不再写，画面外的完全不写（走近补写；“画面外”按当前镜头距离和画面宽高比算，`royale-camera.ts` 的 `visibleGroundRadius`，超宽屏自动变大），死透的隐藏；重开一局时全部先隐藏，进了画面再摆。动作只动整体（位移 / 倾斜 / 压扁拉长），不再单独转手脚。挨打 = 闪白 + 鼓一下；死亡 = 0.24 秒压扁缩没 + 一圈碎片 |
| 换装可见 | `MeshRenderer.materials` 换句柄；`Visibility`；`Transform.scale` | `actor-view.ts`、`actor-models.ts`（`showFrom` / `grow`）、`materials.ts` | 防具每档品质一个共享材质（5 个），武器另有更亮的一套（5 个），品质越高自发光越强。轮廓也变：武器随品质变大（紫武约 1.5 倍），绿甲以上长肩甲，蓝盔以上长盔缨。子部件的 `Visibility` 写 `inherited` / `hidden` |
| “我变强了”的画面反馈 | 半透明不受光材质 × 顶点色；实体池 | `power-aura.ts`、`fx.ts`（`pillar` / `halo` / `slash`）、`actor-view.ts`（鼓一下） | 自写。①战力光环：每个玩家脚下 1 个实体，按战力分 0～3 档（档位线从 sim 的装备表算，不写死），颜色 = 身上装备的平均品质，换档换网格、换色换材质，别人身上的也看得见；②换上更强装备的瞬间：品质色光柱 + 地面光环（跟着人走）+ 整个人放大再弹回；③刀光的大小和颜色跟武器品质走。全部共用掉落光柱那 4 个品质色材质，没有逐角色的灯。亮度是按文档估的，**还没看过实际画面** |
| 掉落物 + 光柱 | 实体池 + `Visibility`；不受光材质 | `loot-view.ts` | 只画离镜头焦点最近的 48 个 |
| 毒圈光墙 | 半透明不受光材质（混合、不写深度、双面）+ 单位圆筒缩放 | `circle-view.ts` | 不受光材质做不了流动纹理（要自定义 surface shader），目前是静态渐变。半径 < 0.6 米时隐藏而不是缩成 0 |
| 特效（命中 / 刀光 / 爆开 / 旋风 / 光柱） | 引擎有 GPU 粒子（@forgeax/engine/vfx） | `fx.ts`（实体池） | 自写：vfx 需要 compute，没有 CPU 兜底；这里是 7 种共 82 个小网格放大再隐藏，不加灯。池子满了就覆盖最早的那个（怪成群死时最多同时 16 个爆开） |
| HUD 通信 | `gameHost.port`（MessagePort，结构化克隆） | `hud-bridge.ts`、`hit-counter.ts`、`shared/royale-protocol.ts` | 状态约每秒 15 次，事件即时发。前端后启动也没关系：状态是整包重发的。拾取播报带换装前后的战力和属性差；自己杀怪发 `monster-kill`（`hits` = 自己打了它几下，画面层从伤害事件里数） |
| 头顶名字 / 血条 / 飘字 | 无 3D 广告牌；引擎有 `ray.worldToScreen` 但没有“当前镜头矩阵”的读取入口 | `screen-projection.ts`、`hud-bridge.ts` 的 `buildLabels` | 自写：用镜头的 eye / look / 视角 / 宽高比自己投影，把屏幕坐标发给 HUD 用 DOM 画。宽高比来自 `gameHost.drawingBufferSize()`，拿不到时按 16:9。标签只发画面里的，最多 24 个：其他玩家 → 自己正在打的怪 → 受伤的怪 → 其余由近到远 |
| 给测试 / 自动试玩读状态 | `gameHost.gameProjection.registerRead` | `royale.pack.ts`（id `royale.match`） | — |
| 无渲染器整机测试 | `new World({ assets })` + `AssetRegistry` + 默认解码器 | `assets/game/__tests__/royale-harness.ts` | 只能证明逻辑和实体 / 材质数量，不能证明画面好看 |
| 物理 | Rapier（@forgeax/engine/physics） | 不用 | 模拟是 2D 平面上的圆形碰撞，自己算；模板的 `physics.pack.json` 已删除 |

预算（`royale.match` 投影里能读到）：336 只怪时网格实体 674 个（上限 900；怪物以外的部分 337 个，不随怪物数量涨），材质 34 个（上限 60），没有逐角色的灯。无渲染器测试里每帧实际更新的怪物只有个位数到几十只（镜头附近的）。
