# assets/models：美术模型怎么放进游戏

**先说结论**

1. 把模型文件按约定的名字放进这个文件夹，然后在项目根目录跑一条命令：`node tools/models-sync.mjs`。
2. 跑完后，已经接好的位置（战士、四种怪、地上的散件）会自动从“程序生成的占位模型”换成你们的模型，**显示这一步不用改代码**。但**预算不是自动的**：美术模型是加在占位模型之上的（占位的只是藏起来），第一批正式模型到货时程序要先把战士的占位木偶和它的材质退役，否则会超出“节点 ≤ 900、材质 ≤ 60”（算式见 `docs/asset-list.md` 第 7.1 节，本文第 6 节有备注）。
3. 没放文件的位置继续用占位模型，游戏照常能玩。放错了 / 加载失败也只是退回占位模型，不会黑屏。
4. 这条路已经用一个代码生成的测试小人在真实画面里走通了（导入 → 构建 → 加载 → 蒙皮 → 动画 → 染色 → 换装，见最后一节）。**还没验证的是由 Blender / Maya 导出的文件**，所以第一批请先交 `_test/rig_test.glb`（规格见 `docs/asset-list.md` 3.1，摆上屏幕的办法见第 5 节）。

模型本身的规格（面数、骨骼数、贴图、动画时长）见 `docs/asset-list.md`，这里只讲“怎么放、怎么配”。

---

## 1. 三步

**第一步：放文件。** 名字和位置必须和下表一致（程序按名字找）。

| 槽位（程序里的名字） | 文件（相对本文件夹） | 用在哪 | 画面接好了吗 |
|:--|:--|:--|:--|
| `character.hero` | `characters/hero_warrior.glb` | 8 个战士 | 接好了 |
| `monster.thornling` | `monsters/thornling.glb` | 棘妖 | 接好了 |
| `monster.fangwolf` | `monsters/fangwolf.glb` | 荒牙狼 | 接好了 |
| `monster.orc_brute` | `monsters/orc_brute.glb` | 灰疤兽人 | 接好了 |
| `monster.ember_dragon` | `monsters/ember_dragon.glb` | 烬冠古龙 | 接好了 |
| `prop.loot_gear` | `props/loot_gear.glb` | 地上的散件 | 接好了 |
| `prop.relic_pack` | `props/relic_pack.glb` | 遗物 | **还没接**（槽位已登记，画面模块 `bag-view.ts` 还没改） |
| `env.forest_kit` 等 4 个 | `env/forest_kit.glb` `env/plains_kit.glb` `env/ruins_kit.glb` `env/cliff_kit.glb` | 树、石头、废墟、断崖 | **还没接**（`scenery.ts` 还没改） |
| `env.throne_landmark` | `env/throne_landmark.glb` | 龙眠王座 | **还没接**（`landmark.ts` 还没改） |

“还没接”的意思：文件放进来能正常导入和加载，但画面上还是占位模型，需要程序再做一步（按节点名取网格的工具已经有了，见第 6 节）。

**第二步：入库。** 在项目根目录运行：

```bash
node tools/models-sync.mjs
```

它会：

- 给每个新的 / 改过的模型生成（或更新）一个同名的 `xxx.glb.meta.json`。这是模型的“身份证”，**要和模型一起提交，不要删、不要手改**；以后覆盖同名模型再跑一次即可，编号不会变。
- 重新生成 `imported.generated.ts`（自动生成的索引，不要手改）。
- 打印一张表：每个槽位现在用的是美术模型（`model`）还是占位模型（`placeholder`），以及缺什么（`issues`）。

只想检查不想改任何文件：`node tools/models-sync.mjs --check`。全部重新导入一遍：`node tools/models-sync.mjs --all`。

**第三步：构建、看画面。** 模型是在构建时“烘”进游戏包的，所以入库后要重新构建并用无界面截图看一眼（程序同学操作，见根目录 `CLAUDE.md`）。控制台记录里会有一行 `[models] character.hero 已加载：…`；如果是 `[models] … 加载失败，继续用占位模型：…`，后面跟着的就是原因。

---

## 2. 清单 `manifest.ts` 里每一项的意思

平时**不用改**。只有模型和约定不一样时才改（例如导出时脸朝反了、做大了一倍、动画叫了别的名字）。

| 字段 | 意思 | 不写时 |
|:--|:--|:--|
| `file` | 模型文件，相对本文件夹 | 必填 |
| `enabled` | 写 `false` = 临时停用，文件在也不用 | 启用 |
| `scale` | 整体缩放。模型按米做就是 1；做成了厘米填 0.01 | 1 |
| `yawDeg` | 绕竖轴多转多少度。约定是“脸朝 +Z”；朝反了填 180 | 0 |
| `offset` | 整体平移 `[x, y, z]`（米）。原点不在脚底时用它补 | `[0, 0, 0]` |
| `runSpeed` | `run` 动画是按多快的移动速度做的（米 / 秒）。游戏按实际速度调播放速度（0.5～1.8 倍） | 5 |
| `clips` | 动画状态 → 片段名（可以写多个，轮换着播）。见第 3 节 | 用默认名 |
| `tints` | 哪些材质要由程序染色，怎么染。见第 4 节 | 不染色 |
| `gear` | 装备节点的命名规则。见第 4 节 | 没有装备 |
| `maxInstances` | 同时最多摆多少个这种模型（给怪物用）。超过的那几只继续用占位模型 | 64 |
| `castShadow` | 投不投影子 | 投 |

`debug.probeAsHero`：调试开关，默认 `false`。见第 5 节。

---

## 3. 动画：状态和片段名

引擎没有现成的动画状态机，这部分是游戏代码做的（`assets/game/clip-map.ts`）：从规则状态选一个“动画状态”，再按名字找片段，切换时用 0.1 秒交叉过渡。

| 状态 | 默认找的片段名 | 文件里没有时的退路 |
|:--|:--|:--|
| 站 `idle` | `idle` | 不播动画，保持绑定姿势 |
| 跑 `run` | `run` | 用 `idle` |
| 攻击 `attack` | `attack_1` `attack_2`（轮换）；怪物在清单里指定 `attack` / `attack_bite` `attack_tail` | 保持站 / 跑，不出手势（伤害数字和刀光照常） |
| 受击 `hit` | `hit` | 保持当前动作 |
| 倒地 `death` | `death`（播完停在最后一帧，再躺 1 秒消失；怪物 0.6 秒） | 停在 `idle`，由代码把整个模型向后放倒 |
| 突进 `dash` | `skill_dash` | 用 `run` |
| 回旋斩 `whirlwind` | `skill_whirl` | 借用攻击片段；连攻击片段也没有，就由代码把整个模型转两圈 |
| 搜刮 `loot` | `loot_in`（进入，播一遍）→ `loot_loop`（循环） | 用 `idle` |
| 眩晕 `stun` | `stun` | 用 `idle` |

同时满足几个状态时的优先级：倒地 > 眩晕 > 搜刮 > 回旋斩 > 突进 > 攻击 > 受击 > 跑 > 站。

**导出时请注意（测试时实际踩到的）**

- **攻击片段的命中帧要在最开头（第 1～2 帧）**。规则层是“出手那一拍就结算伤害”，画面在同一拍才开始播片段（片段时间 = 距上一次出手过了多久）；命中帧放在第 0.18 秒的话，所有攻击都会比伤害数字慢 0.18 秒。详见 `docs/asset-list.md` 3.2 表后的说明。
- **上半身叠加**：清单里给槽位写了 `overlay`（战士、兽人：`spine`；古龙的受击：`neck`）时，移动中的攻击 / 受击只播那根骨骼及以下，腿继续播 `run`（用的是引擎的动画遮罩，`model-instance.ts`）。骨架里没有那根骨骼就退回整身播，`models-sync` 的输出里会写“缺骨骼 spine”。没写 `overlay` 的槽位（棘妖、狼）一律整身切换。
- **一个材质只能用在一类网格上（全蒙皮或全不蒙皮）**。带骨骼的文件里所有网格都要蒙皮，武器 100% 绑到挂点骨骼，不要做成挂在骨骼下面的不蒙皮网格——否则那个网格画不出来，控制台每帧报 `material-skin-attr-missing`。程序在建模型实例时会查这件事，查到了在控制台打一行 `[models] …材质 X 同时用在蒙皮的网格…和不蒙皮的网格…上`。
- **每个片段都要给全部骨骼打关键帧**（Blender 导出 glTF 时：Animation → 勾选 “Always Sample Animations”，并且不要让导出器删掉“没变化”的通道）。引擎的规矩是“片段里没有关键帧的骨骼保持原样”：如果 `idle` 没给手打关键帧，从 `attack` 切回来手会停在挥出去的位置。程序做了补救（有片段退场时把骨骼摆回绑定姿势），但那样回到的是绑定姿势（T 字 / A 字），不是你们想要的站姿。
- 动画是“原地”的：不要带位移，角色的移动由游戏控制。
- 片段的时间完全由游戏代码给（播放速度、循环都是代码算的），所以片段时长请按 `docs/asset-list.md` 的表做。
- `victory`、`breath`、`roar` 这三个名字程序还没有对应的状态：放在文件里会被加载但永远不会播，请暂缓制作。
- 节点名、骨骼名在一个文件里不要重复（重名时程序只认先遇到的那个）。

---

## 4. 染色和换装

**染色**（`tints`）：程序把模型自带的材质复制一份，把“底色”换成要染的颜色。底色会和贴图相乘，所以贴图要画成中性的浅色（见 `docs/asset-list.md` 第 4 节）。

| `by` | 染成什么 | 用在 |
|:--|:--|:--|
| `team` | 8 种队伍色之一（`palette.ts` 的 `TEAM_COLORS`，0 号是玩家自己的王室金） | `team_cloth` |
| `rarity-metal` | 钢灰掺 26% 的品质色（约 74 : 26；`materials.ts` 的 `GEAR_RARITY_MIX`） | `gear_metal` |
| `rarity-trim` | 纯品质色，并按品质带一点自发光 | `gear_trim` |

材质名对不上（比如叫成了 `TeamCloth`）就不会染色，`models-sync` 的输出里会写“缺材质 team_cloth”。

**换装**（`gear`）：战士的四个部位各有三套造型，节点名是 `weapon_a/b/c`、`helmet_a/b/c`、`armor_a/b/c`、`boots_a/b/c`。

- 品质 0～2 显示甲套（`_a`），3～5 乙套（`_b`），6～7 丙套（`_c`）；没穿的部位一件都不显示。
- 该用的那一套文件里还没有（比如第一批只交了甲套）：自动退到低一套，颜色仍然是那一档的。
- 同一个 `gear_metal` 材质，武器和头盔可以是不同品质的颜色（程序是按节点换材质的）。
- 最高档“烬冠”：每个部位的颜色在几种品质色之间慢慢轮换。
- 武器、头盔、铠甲、靴子都是蒙皮网格，各自是一个独立节点，程序按节点名显示 / 隐藏。

地上的散件（`props/loot_gear.glb`）用同一套节点名和同样的两种材质名。两点要注意：

- **摆法**：程序把它悬在离地 1 米处、向后仰约 30°、慢慢自转并上下浮动，高品质的放大到最多 1.5 倍（`loot-view.ts`）。所以每件要做成**竖直展示的姿势、原点在几何中心**，不是平放在地上。
- **材质是这个文件自己的**：散件不蒙皮，不能借战士文件里已经染好的材质（那些是给蒙皮网格用的），所以程序会给它另外染 16 个。这一项对材质预算的压力很大，是否改成“散件只提供形状、套程序现成的品质钢材质”见 `docs/asset-list.md` 7.2。

---

## 5. 调试开关：不等美术，先验证整条路

`manifest.ts` 里把 `debug.probeAsHero` 改成 `true`，8 个战士就会改用 `debug.probeFile` 指的那个文件，默认是 `_test/pipeline_probe.glb`。这是一个**代码生成**的测试小人（`node tools/make-probe-glb.mjs`）：6 根骨骼（含 `spine` 和两条腿）、4 个带网格的节点（`body`、`team`、`helmet_a`、`weapon_a`，全部蒙皮，武器 100% 绑在挂点骨骼上；头盔和武器各是“一个网格两个材质”）、4 个材质（`body` `team_cloth` `gear_metal` `gear_trim`，都带 8×8 的浅色贴图，镶边还带一张自发光图）、3 个动画（`idle` `run` `attack_1`）。它和正式战士的约定是同构的，方块拼的，很丑，只用来验证流程。

**验证美术交来的 `rig_test.glb`**：把文件放进 `_test/`，跑 `node tools/models-sync.mjs`，然后把 `debug.probeFile` 改成 `'_test/rig_test.glb'`、`debug.probeAsHero` 改成 `true`，重新构建、截图。`models-sync` 打印的表里 `character.hero` 那一行的 `issues` 会列出它和约定不一致的地方（缺哪个材质、缺哪个装备节点、缺 `spine` 骨骼）。截图的控制台记录（`<label>-console.txt`）里如果有 `[models]` 开头的警告或 `material-skin-attr-missing`，就是上面“一个材质只能用在一类网格上”那条没满足。

打开后应该看到：8 个方块小人代替了占位战士，站着轻轻晃、跑起来上下颠、两条腿前后摆，出手时右手挥一下（跑着出手时腿不停）；胸前的方片是各自的队伍色；捡到武器后右手多出一根长条（条身是钢灰掺品质色，护手是纯品质色），戴上头盔后头顶多一块同样两种颜色的方块；倒地时整个向后放倒（它没有 `death` 片段，走的是退路）。

**验证完请改回 `false`。** 这个开关只影响战士槽位。

---

## 6. 给程序的备注

| 文件 | 作用 |
|:--|:--|
| `assets/models/manifest.ts` | 清单（手改） |
| `assets/models/imported.generated.ts` | 已导入索引（`tools/models-sync.mjs` 生成） |
| `assets/game/model-slots.ts` | 槽位的类型和解析（纯函数） |
| `assets/game/clip-map.ts` | 动画状态 → 片段、退路、每帧的时间和权重（纯函数） |
| `assets/game/model-registry.ts` | 加载、状态（`placeholder / loading / ready / failed`）、染色材质、实例化 |
| `assets/game/model-instance.ts` | 一个摆进场景的模型：位置、显隐、节点显隐、换材质、写动画 |
| `assets/game/model-hero-layer.ts` `model-monster-layer.ts` `model-loot-kit.ts` | 战士 / 怪物 / 散件三处怎么用模型；对应的画面模块里各只有几行调用 |

- 加载走引擎的正规路线：`forgeax asset import` 生成 `.meta.json` → 构建时烘成资源包 → 运行时 `assets.load(资产编号, 'scene')` → `assets.instantiate`。
- 引擎默认不认“蒙皮”组件，`environment.ts` 里用 `ensureModelComponents(world)` 登记了（等价于装 `skinningPlugin()`）。动画插件引擎默认就装了。
- 要给还没接的位置接模型（遗物、环境套件、地标）：`registry.template(槽位)` 拿到一份藏着的模板，`template.nodeMesh('节点名')` 取那个节点的网格和材质位，换到自己的实体上（`model-loot-kit.ts` 是现成的例子）；要整个摆出来就 `registry.create(槽位)`。
- 预算：模型占的带网格实体数和材质数（文件自带的 + 染色复制的）在 `registry.meshEntityCount` / `registry.materialCount`，**已经并进根插件的 `meshEntities` / `materials` 统计**（`royale.pack.ts` 的 `budget()`）；场上有模型实例时每隔几秒核一次，超了在控制台打一行 `[budget] 超出预算…`（无界面截图的控制台记录里看得到，只报一次）。
- **还没做、第一批正式模型到货时必须做的**：① 战士槽位 `ready` 之后，把 8 个占位木偶的网格实体（120 个）和 `materials.ts` 里只给它们用的 24 个材质（`gear` `weapon` `identity`）退役——现在占位木偶只是被藏起来。不做的话 P0 到货就是 970 个实体、83 个材质。注意 `identity` / `gear` 还被陈列台（`showcase.ts`）和遗物用到，退役前要先查引用。② 散件（+18 个材质）和遗物（+10）不能借战士的染色材质（蒙皮 / 不蒙皮不能两用），要按 `docs/asset-list.md` 7.2 的决定处理。③ 按 `docs/asset-list.md` 7.2 定下来的方案调整上限或清单。

---

## 7. 现在验证到哪一步

| 环节 | 验证了吗 | 怎么验证的 |
|:--|:--|:--|
| 引擎能导入带骨骼 / 动画 / 贴图的 glb | 是 | 对测试小人真的跑了 `forgeax asset import`：4 网格、4 材质、5 贴图、1 采样器、1 骨架、1 蒙皮、3 动画、1 场景 |
| 清单 / 索引 / 退路 / 动画状态 / 上半身叠加的权重 | 是 | 单元测试 `assets/game/__tests__/model-pipeline.test.ts` |
| 运行时实例化、按名字找节点、动画播放器真的摆动骨骼、动画遮罩（边跑边砍腿不停）、一个网格两个材质时按节点分别换材质、镶边自发光、蒙皮头盔的显隐、散件换回占位图标时不串材质、占位木偶被藏起来、拆除不漏资产 | 是，但加载这一步是替身 | 同一个测试，在真的引擎 World 里跑（没有渲染器）；模型是用引擎的 glTF 解析器从 glb 字节直接读进内存的，没有经过资源包，也不解贴图 |
| 构建时把 glb 烘成资源包、运行时按编号从资源包加载 | 是 | 打开调试开关后构建 + 无界面截图：控制台有 `[models] character.hero 已加载：_test/pipeline_probe.glb（动画 3 个，材质 4 个）`，画面里 8 个战士是测试小人（`.shots/r5-final-model-*.png`） |
| 蒙皮在画面上的变形、贴图 × 染色、两个材质位的头盔 | 是（静态截图） | 同上。只看了静止画面，没有看连续动作。武器那根长条在这个镜头距离下只有两三个像素宽，肉眼确认不了，依据是“改成蒙皮后控制台不再报 `material-skin-attr-missing`” |
| “一个材质不能蒙皮 / 不蒙皮两用” | 是（踩出来的） | 探针上一版的武器是不蒙皮的、和蒙皮头盔共用 `gear_metal`：画面里武器全部消失，控制台每帧报错；改成蒙皮后消失。已写成对美术的硬性规则 |
| 由 Blender / Maya 导出的文件 | **没有** | 等 `rig_test.glb` |
| 法线贴图、ORM 合并图、透明度裁切、双面材质 | **没有** | 测试小人没有用到 |
| 几十只带骨骼的怪同屏的帧率 | **没有** | 所以每档怪有 `maxInstances` 上限 |
| 预算（节点 ≤ 900、材质 ≤ 60）在正式模型进场后 | **没有，而且按算式会超** | 统计和警告已经接好；占位战士的退役还没做（第 6 节） |
| fbx | **没有，不建议用** | 只确认了引擎有 fbx 导入器。已知 `models-sync` 读节点名的字段只有 glb 导入器会写，fbx 会被误报“缺装备节点” |
