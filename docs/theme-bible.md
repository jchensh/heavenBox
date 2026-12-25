# 烬冠之争：题材设定与改名对照表（第 5 轮）

**一句话**：整个游戏从东方仙侠题材换成**原创的西方史诗奇幻**题材。只换名字和外观，**规则、数值、按键一个都不动**。
这份表是“最终版”：其他人照着表逐条替换即可，不需要再发明名字。表里没列的词（攻击、防御、暴击、战力、替换、分解……）一律不改。
（“规则、数值不动”说的是改名这件事本身。改名之后规则又加了内容：怪物多了两档、首领会换代，对应的新名字补在第 5、7、11 节里；数值见 `assets/sim/config.ts`。）

**原创声明**：下面所有名字（游戏名、地名、怪物名、人名、品质名）都是为本项目新起的，只参考“西方奇幻”这个大品类，不使用任何现有游戏的名字、角色、阵营、标志或界面布局。
（没有做过商标 / 重名检索，正式对外发布前请法务或运营查一遍游戏名「烬冠之争」。）

**不改的东西**：项目 ID 和文件夹名仍然是 `tiangong-royale`；`package.json` 的包名、`forge.json` 的 `id` 和 GUID、所有导出的常量名（如 `REALM_MAJOR_NAMES`、`BOT_NAMES`、`LOOT_BAG_NAME`）、文件名都不动。只改**字符串的内容**和注释。

---

## 1. 世界观（三句话）

远古巨龙「埃兹戈拉」盘踞在大陆中央的破碎王座上沉睡，它呼出的**凋零风暴**正从世界边缘一圈一圈向王座收拢，风暴里的一切都会枯萎。
传说谁能在风暴合拢之前站到最后，谁就能戴上龙爪下那顶**烬冠**、成为新的领主。
八名战士从四方的隘口进入这片土地：穿过苍翠古林、荒风原野和残垣废堡，猎杀魔物、搜刮倒下者的遗物、把用不上的装备熔成**余烬**来提升自己的阶位，最后在龙眠王座前决出唯一的胜者。

---

## 2. 游戏名

| 位置 | 旧 | 新 | 所在文件 |
|:--|:--|:--|:--|
| 游戏显示名 | 天宫大逃杀 | **烬冠之争** | `forge.json`（`name`）、`README.md`（标题和正文）、`CLAUDE.md`（第一段）、`assets/ui/hud.ui.css`（文件头注释）、`assets/game/royale.pack.ts`（两句报错文字和注释）、`scripts/playthrough.mjs`（注释）、`assets/sim/config.ts`（文件头注释） |
| 英文名（只用于文档） | Tiangong Royale | **Embercrown Royale** | `README.md` 标题 |
| 胜利标题 `WIN_TITLE` | 大吉大利，天宫称王！ | **烬冠加冕，王座归你！** | `assets/ui/hud-format.ts` |
| 项目 ID / 文件夹 / 包名 | tiangong-royale | **不改** | — |

---

## 3. 成长体系：境界 → 阶位，修为 → 余烬

规则完全不变：3 个大阶 × 3 个小阶 = 9 层，靠分解装备得到的点数升级。

### 3.1 用词

| 旧 | 新 | 说明 | 所在文件 |
|:--|:--|:--|:--|
| 境界 | **阶位** | “我的阶位”“阶位晋升” | `README.md`、`assets/ui/hud.ui.html`（结算栏 `<dt>境界</dt>`）、`assets/ui/realm-format.ts`、`assets/ui/upgrade-banner.ts`、注释若干 |
| 修为（`EXP_NAME`） | **余烬** | 分解装备得到的点数。“余烬 +26”“余烬 30/100”“余烬已满” | `assets/sim/config.ts`（`EXP_NAME`）、`assets/ui/hud.ui.html`（“修为 0/0”、设置说明“直接分解成修为”）、`README.md`；界面其余地方是从 `EXP_NAME` 拼出来的，会自动跟着变 |
| 境界提升 X | **阶位晋升 X** | 小阶升级横幅 | `assets/ui/realm-format.ts`（`realmUpTitle`） |
| 突破！X | **晋封！X** | 跨大阶的隆重横幅（如“晋封！骑士”） | `assets/ui/realm-format.ts`（`realmUpTitle`）、`README.md` |
| 分解 / 替换 / 自动分解 | **不改** | 分解 = 把装备熔成余烬，词本身保留 | — |

### 3.2 三个大阶（`REALM_MAJOR_NAMES`）和三个小阶（`REALM_STAGE_NAMES`）

| 下标 | 旧 | 新 | 代表色建议（`REALM_MAJOR_COLORS`，可选） |
|:-:|:--|:--|:--|
| 大阶 0 | 凡境 | **扈从** | `#b8c0c8` 钢灰（旧 `#cfd8dc`） |
| 大阶 1 | 灵境 | **骑士** | `#5aa9e6` 骑士蓝（旧 `#57d6ff`） |
| 大阶 2 | 天境 | **领主** | `#f0c75e` 王冠金（旧 `#ffd76a`） |
| 小阶 0 | 初期 | **初阶** | — |
| 小阶 1 | 中期 | **中阶** | — |
| 小阶 2 | 圆满 | **高阶** | — |

### 3.3 九层完整名字（`REALMS[i].name`，下标 = `Fighter.realmLevel`）

| 层 | 旧 | 新 |
|:-:|:--|:--|
| 0 | 凡境·初期 | **扈从·初阶** |
| 1 | 凡境·中期 | **扈从·中阶** |
| 2 | 凡境·圆满 | **扈从·高阶** |
| 3 | 灵境·初期 | **骑士·初阶** |
| 4 | 灵境·中期 | **骑士·中阶** |
| 5 | 灵境·圆满 | **骑士·高阶** |
| 6 | 天境·初期 | **领主·初阶** |
| 7 | 天境·中期 | **领主·中阶** |
| 8 | 天境·圆满 | **领主·高阶** |

所在文件：`assets/sim/config.ts`（`REALM_MAJOR_NAMES`、`REALM_STAGE_NAMES`、`REALMS`、相关注释）、`assets/ui/hud.ui.html`（默认文字“凡境·初期”出现 2 处）、`assets/sim/types.ts` 和 `assets/shared/royale-protocol.ts`（只有注释）、`assets/game/power-aura.ts`（注释）、`README.md`（“境界”一节）。
测试里写死旧名字的：`assets/ui/__tests__/`（`realm-format`、`upgrade-banner`、`hud-growth`、`hud-view`、`hud-ui-source`、`fixtures.ts`）、`assets/game/__tests__/`（`loot-bridge`、`power-feedback`）、`assets/sim/__tests__/`（`progression`、`pve-tuning`、`realm`、`active-human`、`attributes`，多数只在测试标题和打印里）。

---

## 4. 品质（8 档，颜色不变）

`RARITY_COLORS`、`RAINBOW_COLORS`、`RARITY_COLOR_NAMES`（白 / 绿 / 蓝 / 紫 / 金 / 红 / 青 / 彩）**都不改**，只改 `RARITY_NAMES`。

| 下标 | 颜色 | 旧 | 新 | 含义（给美术参考） |
|:-:|:-:|:--|:--|:--|
| 0 | 白 | 凡铁 | **粗铁** | 民兵用的粗打铁器 |
| 1 | 绿 | 青铜 | **翠铜** | 长了铜绿的老铜甲 |
| 2 | 蓝 | 玄银 | **霜银** | 泛冷光的北地白银 |
| 3 | 紫 | 紫电 | **紫晶** | 镶紫水晶的法师工坊制品 |
| 4 | 金 | 鎏金 | **辉金** | 王室卫队的鎏金甲 |
| 5 | 红 | 赤霄 | **龙血** | 用龙血淬过的暗红钢 |
| 6 | 青 | 星辉 | **星陨** | 陨铁打造，带青色星光 |
| 7 | 彩 | 天宫 | **烬冠** | 传说级，和游戏名呼应，循环变色 |

所在文件：`assets/sim/config.ts`（`RARITY_NAMES` 和大量注释）、`README.md`（“品质”一节和多处举例）、`assets/ui/power-tier.ts`（注释）、`assets/ui/rarity-style.ts` / `minimap.ts` / `loot-prompt.ts` / `loot-panel.ts` / `hud-format.ts` / `item-format.ts` / `upgrade-banner.ts` / `auto-dismantle-setting.ts` / `settings-view.ts` / `gear-slots-view.ts` / `hud-store.ts` / `hud.ui.css`（都只是注释或例子，界面上显示的名字是从 `RARITY_NAMES` 读的）、`assets/game/` 下 `loot-meshes.ts`、`loot-view.ts`、`materials.ts`、`rarity-look.ts`、`actor-parts.ts`、`actor-view.ts`、`hero-model.ts`、`fx.ts`、`power-aura.ts`、`status-view.ts`、`showcase.ts`、`hud-bridge.ts`（注释）。
测试里写死旧名字的：`assets/ui/__tests__/`（`rarity-style`、`hud-loot`、`loot-prompt`、`loot-panel`、`auto-dismantle-setting`、`upgrade-banner`、`hud-format`、`hud-store`、`hud-view`、`hud-growth`、`power-tier`、`fixtures.ts`）、`assets/game/__tests__/`（`actor-view`、`loot-views`、`loot-bridge`、`power-feedback`）、`assets/sim/__tests__/`（多数只在标题和打印里）。

---

## 5. 怪物（5 档普通怪 + 首领）

改名时是“三档小怪 + 首领”共 4 档；之后规则层在兽人和古龙之间加了两档普通怪（档位 4、5，没有旧名字），首领的档位顺延成 6（代码里叫 `BOSS_TIER`）。

| 档 | 位置 | 旧（`MONSTER_TIERS[i].name`） | 新 | 身份 | 外形要点 |
|:-:|:--|:--|:--|:--|:--|
| 1 | 外环，成群的弱怪 | 史莱姆 | **棘妖** | 古林里被风暴催生的荆棘小妖，一窝五到七只 | 及腰高（约 0.9 米），枯枝身体、尖刺背、头顶一朵暗红花，琥珀色的眼 |
| 2 | 中环，成群的野兽 | 荒原狼 | **荒牙狼** | 原野上结群捕猎的巨狼，一窝四五只 | 肩高约 1 米，冷灰蓝的毛、霜色的眼、露在外面的长牙 |
| 3 | 内环的外沿，壮汉型 | 石像魔 | **灰疤兽人** | 占据废堡的兽人蛮兵，一窝三四只 | 约 2.6 米高，橄榄绿皮肤、红色战纹、破铁甲、双手大棒 |
| 4 | 内环深处，王座外围的第一圈守卫 | —（新增） | **烬鳞龙裔** | 守在王座外围的龙人矛卫，一窝两三只 | 直立的龙人，比兽人高一点、站得直、腰细；橙红的鳞（全场唯一的橙红色）、沙色腹甲、反关节的后腿、身后一条粗尾、一排烧亮的背鳍；右手竖一杆长矛，左臂一面小圆盾 |
| 5 | 紧贴王座的最里一圈，普通怪里最强 | —（新增） | **烬冠禁卫** | 王座前的重甲巨人卫士，一窝两三只 | 普通怪里个头最大；黑钢板甲镶旧金边，带刺的大肩甲，头盔上一圈金色冠刺，眼缝和胸口的炉心是余烬色；左手一面两米多高的塔盾，右手一杆长戟，背后一幅暗红披风（全场唯一的黑金配色） |
| 6（首领） | 中心 | 天宫守卫 | **烬冠古龙** | 守着烬冠的远古巨龙，全名「灰烬之主·埃兹戈拉」 | 绯红鳞片、骨金色的腹甲和角、喉咙和翼膜下透出橙色火光；趴踞姿态，脚下占地半径约 2.2 米 |

- **首领会换代**：古龙每次被击败后，等下一轮风暴收拢完，会在王座上再来一只更强的。界面上第 1 代就叫“烬冠古龙”，之后叫“烬冠古龙·二代”“烬冠古龙·三代”……（`assets/ui/hud-format.ts` 的 `bossName`）；
  出现时的播报是“烬冠古龙·二代 降临！”，倒计时是“… 后降临”。画面上一代比一代大一点、烧得更红更亮。世界观里怎么解释“又来一只”还没有定稿（第 1 节没写），需要的话请补一句设定。
- 画面层调色板里的全称（`assets/game/palette.ts` 的 `MONSTERS[i].name`，只在代码里用）：棘妖·枯枝 / 荒牙狼·霜瞳 / 灰疤兽人·蛮兵 / 烬鳞龙裔·矛卫 / 烬冠禁卫·黑钢 / 烬冠古龙·埃兹戈拉。
- 现在的模型：六种怪都是美术模型（2026-12-22 全齐）。上表是设定，实际的样子和尺寸以模型为准（`docs/asset-list.md` 3.3）；代码拼的占位造型还留着，模型不够用或加载不出来时才出现。
- “首领”“精英”“怪物”这些通用词**不改**。头顶标签里的“精英”现在指灰疤兽人、烬鳞龙裔、烬冠禁卫三档。
- 所在文件：`assets/sim/config.ts`（`MONSTER_TIERS` 的六个 `name` 和注释）、`assets/game/palette.ts`（`MONSTERS[i].name`）、`assets/game/monster-slime.ts` / `monster-wolf.ts` / `monster-golem.ts` / `monster-dragonkin.ts` / `monster-guard.ts` / `monster-boss.ts` / `monster-models.ts` / `monster-view.ts` / `actor-parts.ts` / `materials.ts`（注释和占位模型，文件名不改）、`README.md`。
- 测试里写死旧名字的：`assets/ui/__tests__/`（`hud-format`、`labels`、`label-priority`）、`assets/game/__tests__/`（`monster-view`、`toon-chars`）、`assets/sim/__tests__/`（标题和打印）。

---

## 6. 7 个电脑对手（`BOT_NAMES`）

八个人的身体是同一个人类战士模型，靠职业的装束和布的颜色区分（颜色见 `docs/art-direction.md` 2.4）。名字是新起的普通人名。
（现在接进游戏的战士模型是第 4 版：染这个颜色的是腰间的裙片，和职业标志件上的布——裁锋的短披肩、血契的破披风、逐风的领巾飘带、雾影的兜帽斗篷。没有职业的人是裙片和左臂的盾。）

| 下标 | 旧 | 新 | 罩袍色 |
|:-:|:--|:--|:--|
| — | 玩家 | **玩家**（不改） | 王室金 |
| 0 | 青龙 | **布兰德** | 绯红 |
| 1 | 白虎 | **赛琳** | 钴蓝 |
| 2 | 朱雀 | **托尔格** | 森绿 |
| 3 | 玄武 | **艾薇拉** | 赭橙 |
| 4 | 麒麟 | **卡斯托** | 紫罗兰 |
| 5 | 饕餮 | **奥德里** | 青碧 |
| 6 | 貔貅 | **梅拉** | 桑紫红 |

所在文件：`assets/sim/config.ts`（`BOT_NAMES`、`LOOT_BAG_NAME` 的注释）、`README.md`、`assets/shared/royale-protocol.ts` / `assets/ui/loot-labels-view.ts` / `assets/ui/loot-prompt.ts`（注释里的例子）。
测试里写死旧名字的：`assets/ui/__tests__/`（`fixtures.ts`、`hud-format`、`hud-loot`、`hud-store`、`hud-view`、`loot-panel`、`loot-prompt`）。

---

## 7. 地图：四个环带和中心地标

| 下标 | 旧（`GROUND[i].name`） | 新 | 景观 | 这里的怪 |
|:-:|:--|:--|:--|:--|
| 0 | 外圈·青草甸 | **外环·苍翠古林** | 高大的古橡树、蕨丛、苔石、林间土路 | 棘妖 |
| 1 | 中圈·暖沙原 | **中环·荒风原野** | 起伏的金色草场、孤立的桦树、风化的立石 | 荒牙狼 |
| 2 | 内圈·靛灵石 | **内环·残垣废堡** | 灰色石板地、断墙、倒塌的塔楼和拱门、蓝灰的霜松、褪色的旗帜 | 从外到内：灰疤兽人、烬鳞龙裔、烬冠禁卫 |
| 3 | 中心·白玉台 | **中心·龙眠王座** | 被龙焰烧焦的石庭，地缝里有余烬的橙光 | 烬冠古龙（最里一圈的烬冠禁卫有一部分站在王座石庭的边上） |

地面还是这四种（没有给新两档怪单独做地貌）。分界跟着怪物环带走（占地图半径的比例，`terrain-mesh.ts`）：古林 0.68 以外、原野 0.44～0.68、废堡 0.44 以内，王座是正中心半径 30 米的石庭。
怪物的环带是五条：棘妖 0.68～0.97、荒牙狼 0.44～0.68、灰疤兽人 0.26～0.44、烬鳞龙裔 0.15～0.26、烬冠禁卫 0.07～0.15——后三条都落在废堡的地面上。

| 其他地点 | 旧 | 新 | 说明 |
|:--|:--|:--|:--|
| 中心地标 | 天宫（白玉 + 朱红柱 + 琉璃瓦的建筑） | **龙眠王座** | 一圈断裂的巨型石拱围着一座破碎的石王座，王座后是龙的宝藏堆和四座符文方尖碑 |
| 地图外沿 | 悬崖 + 云海 | **世界断崖 + 雾海** | 崖下是灰白的雾，不是卡通白云 |
| 缩圈 | 毒圈 | **凋零风暴**（短称“风暴”） | 灰紫色的雾墙，墙外的地面整片压暗（不发光，第 5 轮返修后） |

所在文件：`assets/game/palette.ts`（`GROUND[i].name`，**本轮已改**）、`assets/game/terrain-mesh.ts` / `ground-decor.ts` / `ground-patch.ts` / `scenery.ts` / `landmark.ts` / `cloud-sea.ts` / `environment.ts` / `circle-view.ts` / `showcase.ts` / `loot-meshes.ts` / `materials.ts`（注释和占位模型）、`assets/ui/minimap.ts`（注释）、`assets/shared/showcase-message.ts`（注释）、`README.md`、`CLAUDE.md`（showcase 说明）。

### 7.1 “毒圈”相关的界面文字（逐条）

| 旧 | 新 | 所在文件 |
|:--|:--|:--|
| 你在毒圈外！ | **你在风暴里！** | `assets/ui/hud.ui.html`（警告条默认文字） |
| 你在毒圈外！每秒 -N% 生命 | **你在风暴里！每秒 -N% 生命** | `assets/ui/hud-format.ts` 第 70 行 |
| X 被毒圈吞没 | **X 被凋零风暴吞没** | `assets/ui/hud-format.ts` 第 178 行 |
| 你被毒圈吞没 | **你被凋零风暴吞没** | `assets/ui/hud-format.ts` 第 228 行 |
| 圈外伤害 | **风暴伤害** | `assets/ui/hud.ui.html` |
| 第 N/7 圈  MM:SS 后缩圈 | **第 N/7 轮  MM:SS 后风暴收拢** | `assets/ui/hud.ui.html`（默认文字）、`assets/ui/hud-format.ts` 第 60 行 |
| 第 N/7 圈  正在缩圈 MM:SS | **第 N/7 轮  风暴收拢中 MM:SS** | `assets/ui/hud-format.ts` 第 56 行 |
| 第 N 圈开始缩小！ / 第 N 圈已缩完 | **第 N 轮风暴开始收拢！ / 第 N 轮风暴已停下** | `assets/ui/hud-format.ts` 第 74 行 |
| 决战！安全区已消失 | **决战！风暴已合拢** | `assets/ui/hud-format.ts` 第 58 行 |
| `CIRCLE_KILLER_NAME = '毒圈'` | **`'凋零风暴'`** | `assets/sim/damage.ts` 第 26 行 |

> **注意（必须两边一起改）**：`assets/ui/hud-format.ts` 第 228 行用 `info.killedBy === '毒圈'` 判断“是不是被圈杀的”，这个字符串来自规则层的 `assets/sim/damage.ts`（不在 `config.ts` 里）。改名时这两处必须同时改成 `'凋零风暴'`，否则结算画面会显示“你被 凋零风暴 击败”。`assets/sim/types.ts` 第 200 行的注释也跟着改。

### 7.2 截图调试入口（`?showcase=N`）的叫法

| N | 旧 | 新 |
|:-:|:--|:--|
| 1 | 草地 | 古林 |
| 2 | 沙原 | 原野 |
| 3 | 灵石 | 废堡 |
| 4 | 白玉台 | 王座 |
| 5～9 | 特效台 / 毒圈边 / 地图边 / 废墟旁 / 树林里 | 特效台 / **风暴边** / 地图边 / 废墟旁 / 树林里 |
| 10～16 | （后来加的） | 树后面 / 废墟全景 / 王座地标 / 原野 / 怪物动作 / 古龙动作 / 职业 |

所在文件：`assets/shared/showcase-message.ts`、`assets/game/showcase.ts`、`README.md`、`CLAUDE.md`（都只是注释 / 说明文字）。

---

## 8. 技能

第 5 轮改名时只有两个技能，见下面第一张表。2026-12-25 加了职业以后，空格和 Q 按职业不同，这两个名字分别归了逐风的空格和血契的 Q；全部名字见第二张表。

| 旧（`name`） | 新 | 界面上的短称 | 所在文件 |
|:--|:--|:--|:--|
| 闪避冲刺（`SKILL_DASH`） | **迅捷突进** | 突进 | `assets/sim/config.ts`、`assets/ui/hud.ui.html`（技能栏“闪避冲刺”、操作说明“冲刺”）、`README.md`、`assets/ui/__tests__/hud-ui-source.test.ts` |
| 旋风斩（`SKILL_WHIRLWIND`） | **钢刃回旋** | 回旋斩 | `assets/sim/config.ts`、`assets/ui/hud.ui.html`（技能栏、操作说明）、`assets/ui/hud.ui.css`（注释）、`README.md`、`assets/game/fx.ts` / `fx-meshes.ts` / `actor-view.ts`（注释）、`assets/sim/` 多处注释、`assets/ui/__tests__/hud-ui-source.test.ts` |

**职业、流派和技能的名字**（唯一来源是 `assets/sim/config.ts` 的 `CLASSES`；都是暂名，没有做过重名检索）：

| 职业 | 流派 | 机制 | 空格 | Q | 大招 |
|:--|:--|:--|:--|:--|:--|
| 裁锋 | 暴击流 | 破绽 | 压步 | 裁决斩 | 终裁 |
| 血契 | 吸血流 | 血债 | 血影冲 | 钢刃回旋 | 赤潮 |
| 逐风 | 速度流 | 风势 | 迅捷突进 | 掠风斩 | 长风 |
| 雾影 | 闪避流 | 反隙 | 雾步 | 雾刃 | 千雾 |

攒大招的那一条叫**战意**，治疗减半的状态叫**重创**。

第 5 轮只改名字，按键、冷却、效果都不变。六个词条名（暴击 / 连击 / 闪避 / 眩晕 / 吸血 / 反击）和四个部位名（武器 / 头盔 / 铠甲 / 靴子）**不改**。

---

## 9. 战力段位 → 威名（`POWER_TIER_NAMES`）

| 下标 | 旧 | 新 |
|:-:|:--|:--|
| 0 | 凡人 | **新兵** |
| 1 | 勇士 | **老兵** |
| 2 | 精英 | **勇将** |
| 3 | 传说 | **英豪** |
| 4 | 天神 | **传奇** |

| 用词 | 旧 | 新 | 所在文件 |
|:--|:--|:--|:--|
| 这套称号叫什么 | 段位 | **威名** | `README.md`、`assets/ui/power-tier.ts`、`assets/ui/power-view.ts`、`assets/ui/hud-view.ts`、`assets/ui/hud.ui.css`（注释） |
| 到顶提示 | 已达最高段位 | **已达最高威名** | `assets/ui/power-tier.ts` 第 84 行 |
| 升段提示 | 战力晋升「X」！ | **威名晋升「X」！** | `assets/ui/power-tier.ts` 第 88 行 |
| “战力”“战力排名”“战力 +N ↑” | — | **不改** | — |

所在文件：`assets/ui/power-tier.ts`（`POWER_TIER_NAMES` 和注释）、`assets/ui/hud.ui.html`（默认文字“凡人”）、`assets/ui/power-view.ts`、`README.md`。
测试：`assets/ui/__tests__/`（`power-tier`、`hud-growth`、`hud-ui-source`）。
注意：怪物头顶标签里的“精英”（`labels-view.ts`、`label-priority.ts`）是另一个概念，**不改**。

---

## 10. 掉落与拾取：行囊 → 遗物，舔包 → 搜刮

| 旧 | 新 | 所在文件 |
|:--|:--|:--|
| 行囊（`LOOT_BAG_NAME`） | **遗物** | `assets/sim/config.ts`；界面上“布兰德的遗物”是拼出来的，自动跟着变 |
| 舔包（动作） | **搜刮** | `README.md`、`assets/ui/hud.ui.html`（操作说明 2 处） |
| 舔包（N 件） | **搜刮遗物（N 件）** | `assets/ui/loot-prompt.ts` 第 37 行 |
| 舔包中（`LOOTING_TEXT`） | **搜刮中** | `assets/ui/labels-view.ts` 第 61 行 |
| 站在掉落物旁按 F 舔包（不会自动捡） | **站在掉落物旁按 F 搜刮（不会自动捡）** | `assets/ui/hud.ui.html` |
| 舔包时不能动也不还手，小心被偷袭 | **搜刮时不能动也不还手，小心被偷袭** | `assets/ui/hud.ui.html` |
| 拾取 / 替换 / 分解 / 地上的装备 / 已被 X 拿走 | **不改** | — |

- 遗物的外形：倒下的战士留下的**行军背囊 + 斜插的剑和盾**（见 `docs/asset-list.md`），不再是布包袱。
- 代码里大量注释用了“舔包”“行囊”（`assets/sim/` 的 `looting.ts`、`bots.ts`、`types.ts`、`CONTRACT-R3.md` 等，`assets/game/` 的 `bag-view.ts`、`hud-loot.ts` 等）。注释可以分批改，不影响运行；**显示给玩家的只有上表这几处**。
- 测试：`assets/ui/__tests__/`（`loot-prompt`、`hud-loot`、`loot-panel`、`hud-ui-source`、`rarity-style`）、`assets/game/__tests__/`（`loot-bridge`、`loot-views`）。

---

## 11. 英文代号（做模型时起文件名用）

| 中文 | 英文代号 |
|:--|:--|
| 人类战士（8 人共用） | `hero_warrior` |
| 棘妖 / 荒牙狼 / 灰疤兽人 | `thornling` / `fangwolf` / `orc_brute` |
| 烬鳞龙裔 / 烬冠禁卫 / 烬冠古龙 | `ember_dragonkin` / `ember_guard` / `ember_dragon` |
| 遗物 | `relic_pack` |
| 苍翠古林 / 荒风原野 / 残垣废堡 / 龙眠王座 | `forest` / `plains` / `ruins` / `throne` |
| 凋零风暴 | `wither_storm` |
| 粗铁 … 烬冠（品质 0～7） | `r0` … `r7`（文件名里不写品质名，只写编号） |

---

## 12. 谁改哪一部分（照表执行的分工）

| 负责人 | 要改的 | 注意 |
|:--|:--|:--|
| 规则层（唯一能改 `assets/sim/config.ts` 的人） | 第 3、4、5、6、8、10 节里 `config.ts` 的字符串；`assets/sim/damage.ts` 的 `CIRCLE_KILLER_NAME`；`assets/sim/__tests__` 里写死的旧名字 | 只改字符串和注释，不改数值、不改导出名 |
| 界面层 | `assets/ui/*.ts`、`hud.ui.html`、`hud.ui.css` 里的显示文字（第 2、3、7.1、8、9、10 节）；`assets/ui/__tests__` 里写死的旧名字 | `hud-format.ts` 第 228 行要和规则层的 `CIRCLE_KILLER_NAME` 同步 |
| 画面层 | `assets/game/` 的注释和占位模型的外形；`palette.ts` 的名字本轮已改 | 文件名（`monster-slime.ts` 等）不改 |
| 文档 | `README.md`、`CLAUDE.md`、`forge.json` 的 `name` | `CLAUDE.md` 和 `README.md` 会随发布包发出，不写个人信息 |

改完后用下面的命令确认没有漏网的旧词（应该只剩文件名和 `docs/feedback.md` 这类历史记录）：

```bash
grep -rnE "天宫|凡境|灵境|天境|修为|境界|行囊|舔包|史莱姆|荒原狼|石像魔|青龙|白虎|朱雀|玄武|麒麟|饕餮|貔貅|凡铁|玄银|紫电|鎏金|赤霄|星辉|闪避冲刺|旋风斩|毒圈|白玉台|灵石|云海" assets README.md forge.json
```
