# 第 3 轮契约：8 档品质 / 六个战斗属性 / 手动搜刮 / 余烬与阶位

这份说明配合三个契约文件一起看，三层（sim / game / ui）照着它可以各做各的，不用互相问：

| 文件 | 管什么 |
|:--|:--|
| `assets/sim/config.ts` | 全部数值（品质、主属性表、词条、上限、掉落概率、余烬、阶位、拾取距离、AI 参数、按键） |
| `assets/sim/types.ts` | 模拟状态、输入、事件的结构；每个 sim 模块必须导出的函数（文件末尾的注释块） |
| `assets/shared/royale-protocol.ts` | 引擎 ↔ HUD 的消息：`HudState` / `HudEvent` / `HudCommand` |

约定：时间在 config 里写“秒”，模拟里一律是整数步（1 步 = 1/60 秒）；六个战斗属性是 0～1 的小数；名字带 `Percent` 的是 0～100。
命名和界面都是原创的，不要照搬别的游戏的名字或美术。
2026-12-25 加了职业：本文写的突进、钢刃回旋、属性和战力的算法、掉落的词条、自动分解，说的都是**没有职业的人**（`Fighter.classId === null`，行为一项没变）。有职业的人哪里不一样，见 `CONTRACT-CLASSES.md`。
第 5 轮之后怪物从“三档 + 首领”变成“五档 + 首领”，首领还会换代：凡是受影响的小节都已经按现在的代码改过，三层要跟着改的名字和结构集中列在第 12 节末尾。

## 1. 三层各自负责什么

- **sim**：全部规则。新文件 `items.ts`（掷装备）、`realm.ts`（余烬与阶位）、`looting.ts`（搜刮交互）、`strike.ts`（每一下的结算：暴击 / 闪避 / 吸血 / 眩晕 / 反击）；改 `gear.ts` `loot.ts` `combat.ts` `damage.ts` `monsters.ts` `movement.ts` `bots.ts` `match.ts` `index.ts`。
- **game**：读键盘（F / 1 / 2）并和 HUD 命令一起拼成 0 号玩家的 `FighterInput`；按状态画掉落物、遗物、眩晕、搜刮姿态、升级特效；用 sim 的“纯”函数把对比窗口的数据算好发给 HUD。**不写规则。**
- **ui**：对比窗口、“按 F 拾取”提示、自动分解设置、装备格（完整装备数据）、六个属性、阶位徽章和余烬条、各种播报。**不算数**，只显示引擎发来的结果。

## 2. 一步（stepMatch）的固定顺序

```
冷却倒数（普攻 / 技能 / 冲刺 / 眩晕 stunTicks / 眩晕免疫 stunImmuneTicks，怪物的眩晕也在这里减）
→ 缩圈
→ AI 出输入（computeBotInput，含 interact / lootChoice / autoDismantleBelow）
→ 搜刮 stepLooting（第 3 节）
→ 玩家移动（looting !== null 或 stunTicks > 0 的人不动，冲刺输入也无效）
→ 怪物行动（stunTicks > 0 的怪不动不打）
→ 互相挤开
→ 玩家出手（looting !== null 或 stunTicks > 0 的人：目标清成 none，不普攻，不放钢刃回旋）
→ 凋零风暴掉血 → 脱战回血 → 怪物重生 → 首领换代（只在某一轮缩圈刚缩完的那一步）→ 超时判定
```

原来的“自动拾取”一步整个删掉。
每一步开头还会重建一次“怪物网格”（`monster-grid.ts`）：只是让“找附近的怪”不用把一千多只全扫一遍的加速草稿，不是对局状态、不进存档，
关掉它（`setMonsterGridEnabled(false)`）算出来的结果一位小数都不差（`determinism.test.ts` 有核对）。

## 3. 搜刮规则（looting.ts）

每步按“从第 `tick % 人数` 号开始轮一圈”的顺序处理每个活着的人（和出手一样轮换，同一步两个人抢同一件时不偏向 id 小的）。对每个人依次做：

1. **设置**：`input.autoDismantleBelow !== undefined` → `f.autoDismantleBelow = 截到 0～AUTO_DISMANTLE_MAX 的整数`。
2. **窗口开着**（`f.looting !== null`）：
   1. 人到当前散件 / 遗物的距离 > `LOOT_KEEP_RADIUS` → 关窗（`'out-of-reach'`）。
   2. 移动输入（`moveX !== 0 || moveZ !== 0`）：
      - 没有移动输入 → `moveArmed = true`；
      - 有移动输入且 `moveArmed` → 关窗（`'moved'`），**这一步照常移动**（这一步的冲刺也照常生效）；
      - 有移动输入但还没 `moveArmed`（按 F 时就按着方向 / 鼠标）→ 无视移动，人站着。
   3. 窗口还开着、`input.lootChoice !== 'none'`、`tick >= decideTick` → 结算选择（见下）。眩晕不影响选择。
   4. 这一步结束时窗口还开着的话，`dash` / `whirlwind` 一律忽略（它们自己不会关窗）。
3. **窗口没开**：`input.interact` 且没被晕（`stunTicks === 0`）且不在冲刺中 → “找下一件”（`first = true`）。按 F 的同一步如果有移动输入，窗口照开，`moveArmed = false`，这一步不移动。

**找下一件**（按 F、或处理完一件之后都走这里）：

- 候选 = 人到它的圆心距离 ≤ `LOOT_INTERACT_RADIUS` 的、`alive` 的散件和遗物。
- 顺序：如果刚处理的是一个遗物而且它还有东西 → 继续这个遗物的 `items[0]`（先把一个包搜刮完）；否则取最近的（距离相同：散件优先于遗物，再相同取 id 小的）；遗物取 `items[0]`。
- 这件的品质 `< f.autoDismantleBelow` → 当场分解（`loot-dismantle` 带 `auto: true`，照常给余烬，不等 `decideTick`），然后继续找下一件。
- 否则把窗口定在这一件上：写 `f.looting`（`itemTick = tick`；`decideTick` 真人 = `itemTick + 防误触步数`，AI = `itemTick + [min, max] 秒内随机的步数`，随机数用种子随机数）并发 `loot-open`。
- 一件都没有了：窗口原来开着 → 关窗（`'done'`）；原来就没开（比如 F 按下去全被自动分解了，或者根本够不着东西）→ 什么都不发。

**结算选择**：

- `replace`：把这件从地上 / 包里拿走（散件 `alive = false`；遗物从 `items` 删掉，删空了 `alive = false`）→ 记下换之前的 stats / power → 穿上 → `refreshFighterStats` → 发 `loot-replace` → 如果原来有旧装备：`grantExp(旧装备的分解余烬, 'replace')`（发 `exp-gain`，可能跟着 `realm-up`）。旧装备直接消失，不掉在地上。部位原来是空的 → 没有旧装备，也没有余烬。
- `dismantle`：拿走这件 → 发 `loot-dismantle`（`auto: false`）→ `grantExp(这件的分解余烬, 'dismantle')`。
- 然后 `handled += 1`，**通知其他正在看同一件（`itemUid` 相同）的人**：给他们各发一条 `loot-taken-by-other`，并让他们各自“找下一件”（`first = false`）。自动分解掉的那件同样要通知。
- 最后自己“找下一件”（`first = false`）。

**其他**：

- 窗口开着时挨了玩家或怪物的伤害（被闪避的不算，凋零风暴不算）→ `looting.lastHitTick = tick`，窗口不关。
- 死亡 → `closeLooting(…, 'dead')`，然后才掉遗物。
- 搜刮中的人：能闪避（被动），**不反击**，不吸血（因为不出手），照常脱战回血。
- 遗物放在死者脚下（不散开；只做“挤出障碍物、不出地图”）；包里顺序 = 武器、头盔、铠甲、靴子里他有的那些。

## 4. 战斗属性结算表

所有概率都用种子随机数掷；属性为 0 时不掷（不消耗随机数）。怪物没有这六个属性。
“是不是首领”一律用 `m.tier === BOSS_TIER` 判断（现在是 6），不要写死数字——第 4 档现在是普通怪烬鳞龙裔。

| 这一下是什么 | 暴击 | 吸血 | 能被闪避 | 能打晕 | 能触发连击 | 能触发对方反击 |
|:--|:-:|:-:|:-:|:-:|:-:|:-:|
| 玩家普攻的主目标（打人或打怪） | 是 | 是 | 是（目标是玩家时） | 是 | 是 | 是（目标是玩家时） |
| 普攻顺劈带到的其他怪 | 是 | 是 | — | 是 | 否 | — |
| 连击多打的那一下（`combo: true`） | 是 | 是 | 是 | 是 | 否 | 否 |
| 反击打的那一下（`counter: true`） | 是 | 是 | 否 | 否 | 否 | 否 |
| 钢刃回旋（每个目标各算一次） | 是（`WHIRLWIND_CAN_CRIT`） | 是 | 否 | 否 | 否 | 否 |
| 怪物打玩家 | 否 | — | 是 | — | — | 是 |

所以一次普攻最多变成 3 下：本体、连击、对方的反击；没有“反击的反击”，也没有“连击的连击”。

一次普攻（A 打 T）的结算顺序：

1. T 是玩家 → 掷闪避。闪掉了：发 `attack`（`damage: 0, dodged: true`），不暴击、不晕、不吸血、不触发反击；A 的普攻冷却照样进入，双方 `lastCombatTick` 和 T 的 `lastAttacker*` 照样更新。然后直接跳到第 5 步。
2. 伤害 = `攻击 × 100 ÷ (100 + 防御)` × 浮动（0.9～1.1）× 暴击倍数（掷中才乘），四舍五入，至少 1。
3. 扣血。吸血回的量 = `A.stats.lifesteal × min(伤害, T 挨打前的血量)`，不超过 A 缺的血；事件里的 `lifesteal` 是四舍五入后的整数。
4. T 没死 → 掷眩晕（`T.stunImmuneTicks === 0` 且不是免疫的首领才掷）；晕上：`stunTicks = 眩晕步数`，`stunImmuneTicks = 眩晕步数 + 免疫步数`。
   然后 T 是玩家、活着、没被晕、没在搜刮、没在冲刺 → 掷反击：T 立刻打 A 一下（伤害同第 2 步用 T 的攻击和 A 的防御，乘 `COUNTER_DAMAGE_MULTIPLIER`；不能被闪避、不晕人；不占 T 的普攻冷却，不改 T 的目标）。
5. A 还活着、T 还活着 → 掷连击：再打 T 一下（重新走第 1～4 步的闪避 / 伤害 / 暴击 / 吸血 / 眩晕，伤害乘 `COMBO_DAMAGE_MULTIPLIER`；不触发反击，不再掷连击）。

事件：每一下各发一条 `attack`，带 `AttackFlags`（没有的标记写 `false` / `0`）；`attack` 一定排在它导致的死亡事件之前。
眩晕中：不能移动、普攻、放技能、按 F 开窗；`targetKind = 'none'`；冷却照常倒数。冲刺中的人免疫伤害，自然也不会被晕。

## 5. 属性、战力、评分、阶位

- 最终属性（`computeStats(gear, realmLevel)`）：
  `atk / def / maxHp = round((基础 + 四件 main 之和) × (1 + REALMS[realmLevel].statBonusPercent ÷ 100))`；
  `speed = 基础 + 四件 main.speed 之和`（不吃阶位）；六个属性 = 同种词条之和，超过 `AFFIXES[kind].cap` 取 cap（不吃阶位）。
- 战力（`computePower(stats)`）：见 `POWER_WEIGHTS` 的注释，纯加法、四舍五入。
- 评分（`Item.score`，生成时算好不再变）：`round(atk×2 + def×2 + maxHp÷5 + speed×50 + Σ 词条值×权重)`，全部用这件装备自己的 `main` / `affixes`。
- 掷一件装备（`rollItem`）：主属性 = `GEAR_TABLE` 中心值 × `(1 ± ITEM_MAIN_VARIANCE)`（每项独立；攻防血取整至少 1，移速两位小数）；
  词条 = `RARITY_AFFIX_COUNT[品质]` 条，种类按 `pickWeight` 不放回地抽，数值 = `[rollMin, rollMax)` 均匀随机 × `AFFIX_RARITY_SCALE[品质]`，四舍五入到 0.001，至少 0.001。
- 余烬：只来自分解（主动分解、自动分解、替换时的旧装备），每件 `DISMANTLE_EXP[品质]`。
- 阶位：`realmLevel` = 累计余烬能达到的最高一层（`REALMS[i].expRequired`）。余烬一够当场升，不读条；一次够升几层就连发几条 `realm-up`（从低到高）。
  升级后 `refreshFighterStats`：最大生命涨了多少，当前生命就加多少（升级带一点回血）。
  替换装备则是 `refreshFighterStats(f, 'ratio')`：**保持血量百分比**，残血时换上生命更多的装备不回血（评审后改的：否则挨打时搜刮一顶好头盔等于瞬间回半管血）。
- 玩家打玩家的单次伤害有封顶：不超过目标最大生命的 `PVP_HIT_MAX_HP_FRACTION`（装备差距再大也不会一下秒人；打怪、怪打人、凋零风暴不受限）。
- 死亡：装备进遗物，`gear` 全 `null`；`stats` / `power` / `exp` / `realmLevel` 保留死前的值给结算界面。击杀回血（`KILL_HEAL_PERCENT`）不变。

## 6. 一步之内事件的先后

- 替换：`loot-replace` →（有旧装备）`exp-gain` →（升了）`realm-up`… →（别人在看同一件）他们的 `loot-taken-by-other` + 他们的 `loot-open` / `loot-close` → 自己的 `loot-open(first: false)` 或 `loot-close('done')`。
- 分解：`loot-dismantle` → `exp-gain` → `realm-up`… → 同上。
- `loot-replace` 的 `powerBefore / powerAfter` 只是“换装备”这一下；升阶位的变化在 `realm-up` 里（`loot-replace.powerAfter === 紧跟着的 realm-up.powerBefore`）。
- 死亡：（正在搜刮）`loot-close('dead')` → `fighter-death`（带 `bagId`）→ `bag-drop` →（只剩一人）`match-end`。
- 怪物死亡：`attack` → `monster-death` → `loot-drop`…（首领第 g 代掉 `bossDropCount(g)` 件，5～8 件，不再固定是 5 条）
- 首领换代：`circle-shrink-end` → …这一步其余的事件… → `boss-spawn`（在一步的最后发；`monsterId` 和上一代相同）。
  首领死的那一步 `monster-death` 里不带代数：读 `state.monsters[monsterId].generation`，它要到下一代出现时才加 1。

## 7. 引擎侧（game）要做的

**按键**（代码取自 `LOOT_KEYS`，和技能键一样用“按下那一下”的 latch）：

| 键 | 作用 |
|:--|:--|
| F（`KeyF`） | 拾取：`interact = true` |
| 1（`Digit1`） | 替换：`lootChoice = 'replace'` |
| 2（`Digit2`） | 分解：`lootChoice = 'dismantle'` |

R 仍然是“再来一局”；窗口没有“关闭”键，走开就是关。

**拼 0 号玩家的输入**（每个固定步）：

- `interact` = 键盘 latch **或** 收到 `loot-interact` 命令。按了 F 的那一步同时 `clearMoveGoal`（否则之前点地板留下的目的地会让人接着走）。
- `lootChoice` = 键盘 latch；或 `loot-choice` 命令——但只有 `command.itemUid === state.fighters[0].looting?.itemUid` 才采用，否则丢弃。
- `autoDismantleBelow`：`MatchDriver` 记住玩家的设置（默认 `AUTO_DISMANTLE_DEFAULT`，跨局保留）。只在这三种时候带进输入：收到 `auto-dismantle` 命令后的下一步、每局的第一步、AI 接管（autopilot）关掉后的下一步；其余时候不带（`undefined`）。
- 时间加速（一个固定步走多个模拟步）：`interact` / `lootChoice` / `autoDismantleBelow` 和技能键一样只进第一个模拟步。
- `ui-pointer` 命令：`over = 1` 期间，“按住左键朝指针走”不生效（不设目的地）。新开一局时复位成 0。

**发给 HUD**：

- `HudState.self.looting`：`f.looting !== null` 时用 `currentLootItem` + `previewReplace` + `lootReach` 组装：
  `delta = statsAfter − statsBefore`（攻防血取整，移速两位小数，六个属性三位小数）；`remaining = reach.count − 1`；
  `ready = tick >= decideTick`；`underAttack = lastHitTick >= 0 && tick − lastHitTick <= LOOT_HIT_FLASH_SECONDS 的步数`。
- `HudState.self.lootPrompt`：活着、没开窗口、`lootReach(...).nearest !== null` 时给；`willAutoDismantle = nearest.item.rarity < f.autoDismantleBelow`。
- `self.realmExpInto / realmExpSpan / realmProgress` 用 `realmProgress(f.exp)`；`self.attrs` 直接取 `f.stats` 的六项；`self.gear` 直接给 `f.gear`。
- **窗口要跟手**：0 号玩家这一步出现了 `loot-open / loot-replace / loot-dismantle / loot-taken-by-other / loot-close / realm-up` 中任何一个，就在这个固定步结束时立刻补发一包 `HudState`，不等每秒 15 次的节拍。
- `lootLabels`：自己 12 米内、在画面里的散件和遗物，最多 8 个，近的优先；`inReach` 只标 `lootReach(...).nearest` 那一个。
- 小地图：`loot` 的品质现在是 0～7；新增 `bags`。`monsters` 里的档位是 1～5（普通怪）和 6（`BOSS_TIER`，首领）。
- `HudState.boss`（第 5 轮新增）：`alive / generation / hpFraction / x / z / secondsToReturn`，用 `bossMonster` + `bossRespawnTicks` 组装。
  `secondsToReturn` = 首领死着时离下一代出现还有几秒（向上取整）；`-1` = 活着，或者后面没有会生成首领的缩圈了。
  出现 `boss-spawn` 或首领的 `monster-death` 的那个固定步，结束时同样立刻补发一包 `HudState`（`bossChangeEvent`）。
- `labels`：怪物标签的 `power` 是档位（1～6）；首领的标签多带一个 `generation`（玩家和普通怪不带）。

**模拟事件 → HudEvent**（只转和 0 号玩家有关的）：

| 模拟事件 | HudEvent |
|:--|:--|
| `attack`（自己打的或自己挨的） | `damage`，带 `crit / dodged / combo / counter / stun`；`heal` = 自己打的那一下的 `lifesteal`，否则 0 |
| `loot-replace` | `loot-replace`（`delta` 由 `statsBefore / statsAfter` 相减；`replaced` = 旧装备品质或 -1） |
| `loot-dismantle` | `loot-dismantle` |
| `exp-gain` | 不转（余烬数字已经在上面两条里） |
| `loot-taken-by-other` | `loot-taken`（`byName` = 那个人的名字） |
| `loot-close` | `loot-close` |
| `realm-up` | `realm-up`（`name = REALMS[level].name`） |
| `loot-drop` 且 `killerFighterId === 0` 且品质 ≥ `RARE_DROP_ANNOUNCE_RARITY` | `rare-drop` |
| `loot-open`、`bag-drop` | 不转（看 `HudState`） |
| `boss-spawn`（不管和自己有没有关系，全场播报） | `boss-spawn`（`generation / maxHp / atk`） |
| `monster-death` 且 `tier === BOSS_TIER`（全场播报） | `boss-kill`（`generation / killer / selfInvolved / secondsToReturn`）。这一条由 `bossKillEvent` 额外发：自己打死的首领同时还有一条 `monster-kill`（连杀计数用） |

**画面表现**：

- 掉落光柱 8 种颜色（`RARITY_COLORS`）；烬冠档（`RAINBOW_RARITY`）用 `RAINBOW_COLORS` 循环变色。遗物是另一种模型，光柱颜色 = 包里现存最高品质（要跟着包里内容变）。
- 第 2 轮的“变强了”表现（主角光柱 / 光环）改成由这两种事件触发：`loot-replace` 且 `powerAfter > powerBefore`；`realm-up`（`major` 时更隆重）。不再有自动换装。
- 眩晕（`stunTicks > 0`）和搜刮中（`looting !== null`）各要一个看得出来的状态表现（头顶的星、蹲下 / 读条光圈之类），对其他玩家也要画——这是 PvP 里判断“能不能下手”的信息。
- 暴击、闪避、反击、连击的打击特效可以按 `AttackFlags` 加码（HUD 那边另有飘字）。
- 按档位排的表（模型、身体池、配色）一律用 `monsterTierSlot(tier, 表的格数)` 取下标，不要自己写 `tier - 1`。
- 首领换代：还是同一只怪（同一个 id），画面按 `Monster.generation` 一代比一代大、烧得更旺（`monster-view.ts` 的 `bossScale` / `bossLookLevel`），`boss-spawn` 那一步放出场特效。

## 8. HUD（ui）要做的

- **对比窗口**：只看 `HudState.self.looting`（不为 null 就显示；`item.uid` 变了就当换了一件）。左边身上的（可能是“空”），右边地上的；逐项显示 `delta`（绿涨红跌，0 的不显示）；醒目显示 `powerDelta`；两个按钮：`替换 [1]`（副标题：旧装备分解 +`replaceExp` 余烬，为 0 时不写）和 `分解 [2]`（+`dismantleExp` 余烬）；角上写“还剩 `remaining` 件”；`ready === false` 时按钮置灰；`underAttack` 时边框闪红；遗物标题用 `bagOwner` + `LOOT_BAG_NAME`。
  收到 `loot-taken` 时在窗口上短暂显示“已被 某某 拿走”。窗口上写一句“移动即关闭”。
- 按钮点击发 `loot-choice`（带当前 `item.uid`）；提示条点击发 `loot-interact`。
- 窗口、设置面板、提示条、再来一局按钮是“能点的区域”：指针进出时发 `ui-pointer`。HUD 其余部分仍然不拦鼠标。
- **“按 F 拾取”提示**：`self.lootPrompt` 不为 null 时显示（`willAutoDismantle` 时写成“按 F 自动分解”）。
- **自动分解设置**：一个 0～7 的选择（“关 / 低于翠铜 / 低于霜银 …”），改了发 `auto-dismantle`；显示的当前值以 `self.autoDismantleBelow` 为准。
- **属性面板**：攻防血速 + 六个属性（百分比，一位小数；到 `AFFIXES[kind].cap` 标“已满”）。
- **装备格**：`self.gear` 是完整装备，悬停 / 常显都可以展示主属性、词条、评分。
- **阶位**：徽章显示 `REALMS[realmLevel].name`（颜色 `REALM_MAJOR_COLORS`），下面是余烬条（`realmProgress`、`realmExpInto / realmExpSpan`）。
- **“变强了”横幅**（第 2 轮的）改由 `loot-replace`（仅 `powerAfter > powerBefore`）和 `realm-up` 触发，两者字段同构，可以合并进同一条。`loot-replace` 战力没涨时只播普通提示。
- 飘字：`damage` 的 `dodged` 飘“闪避”，`crit` 放大，`stun` 加“眩晕”，`heal > 0` 飘绿色“+N”。
- `rare-drop`：稀有掉落提示。`loot-dismantle` 播“余烬 +N”，`auto` 的要低调并合并。
- 8 档品质的名字和颜色一律查 `RARITY_NAMES` / `RARITY_COLOR_NAMES` / `RARITY_COLORS`；烬冠档用 `RAINBOW_COLORS` 做渐变。
- **首领**（第 5 轮新增，文字都在 `hud-format.ts`）：第 2 代起名字后面带代数（“烬冠古龙·二代”，`bossName`）；
  `boss-spawn` 播顶部横幅“… 降临！”并进右侧播报（带这一代的生命和攻击）；首领被打死进右侧播报（带是谁打死的、下一代还有多久）；
  首领死着时，缩圈那一行后面接“烬冠古龙·二代 MM:SS 后降临”这样的倒计时（`bossReturnSuffix`，读 `HudState.boss`）。
  怪物标签的样式类名：普通怪 `tier-1` ～ `tier-5`，首领 `boss`。
- 注意：`ui/power-tier.ts` 的威名门槛原来是按“4 档品质”推的，现在 `RARITY_COUNT = 8`、战力还含阶位和词条，需要重定门槛（参考 config 里 `GEAR_TABLE` 注释的各档战力）。

## 9. AI（bots.ts）

- 和真人同一套输入：走到够得着的地方 → 停下 → `interact` → 等到 `decideTick` → `lootChoice`。
- 选择：`previewReplace(f, item).powerAfter > powerBefore` → 替换，否则分解。
- 会搜刮遗物（`brain.goalLootKind = 'bag'`）。
- 最近 `BOT_LOOT_UNDER_ATTACK_SECONDS` 秒内被玩家打过 → 不去搜刮、已经开着的窗口也走开（出移动输入关窗）；除非这件是大提升（战力涨幅 ≥ `BOT_LOOT_BIG_UPGRADE_FRACTION` × 当前战力）。AI 可以直接读地上装备的数据来估算。
- 自动分解门槛：四件都穿上后 = `max(0, 身上最低品质 − BOT_AUTO_DISMANTLE_MARGIN)`，变了就在输入里带上 `autoDismantleBelow`。
- 打哪一档怪（第 5 轮起六档）：战力到了 `BOT_TIER_MIN_POWER[档位 − 1]` 才去；首领每强一代门槛再加 `BOT_BOSS_MIN_POWER_PER_GENERATION`。
  门槛只是粗筛，打不打还要用这只怪现在的血和攻击估算（`botCanKill`），所以更强的一代首领不会被盲目硬上。

## 10. 数值总表（模拟层实测调整后的版本；以 `config.ts` 为准）

> 相对契约第一版，模拟层按测试结果改了这些【可调】数值（名字和结构都没变）：
> - 装备表：高档武器攻击略加，头盔 / 铠甲 / 靴子的生命略减（同装备单挑用时留在 14～26 秒；各档战力基本不变）；
> - 分解余烬压平（原 10 … 300 → 10 … 150），阶位门槛按实测的余烬曲线重排；
> - 内圈和首领的星陨 / 烬冠掉率下调；荒牙狼、灰疤兽人的血各减 10（翠铜 / 霜银武器仍是两刀一只）。
>
> 第 5 轮又动了怪物这一块（装备、词条、阶位的表都没动）：前三档怪的数量先 ×3 再 ×1.5（合计 4.5 倍，掉率和权重不变）、环带重排；
> 新增烬鳞龙裔、烬冠禁卫两档普通怪；首领的档位从 4 变成 6（`BOSS_TIER`），并且会换代。下面的怪物表是现在的数。

| 品质 | 名字 | 颜色 | 词条数 | 词条倍数 | 武器攻击 | 头盔生命 | 铠甲防御 / 生命 | 靴子移速 / 生命 | 分解余烬 | 四件同品质战力（无词条无阶位） |
|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| 0 | 粗铁 | 白 | 0 | — | 20 | 200 | 12 / 100 | 0.30 / 100 | 10 | 459 |
| 1 | 翠铜 | 绿 | 0 | — | 36 | 320 | 19 / 150 | 0.45 / 150 | 14 | 557 |
| 2 | 霜银 | 蓝 | 1 | 0.6 | 56 | 470 | 28 / 220 | 0.60 / 220 | 20 | 680 |
| 3 | 紫晶 | 紫 | 1 | 0.8 | 82 | 660 | 39 / 300 | 0.80 / 300 | 28 | 834 |
| 4 | 辉金 | 金 | 2 | 1.0 | 116 | 900 | 53 / 400 | 1.00 / 400 | 40 | 1028 |
| 5 | 龙血 | 红 | 2 | 1.25 | 158 | 1190 | 70 / 520 | 1.20 / 520 | 58 | 1262 |
| 6 | 星陨 | 青 | 3 | 1.5 | 210 | 1540 | 91 / 670 | 1.45 / 670 | 90 | 1551 |
| 7 | 烬冠 | 彩 | 4 | 1.8 | 275 | 1980 | 116 / 860 | 1.70 / 860 | 150 | 1907 |

光身战力 300。主属性浮动 ±12%。第 3 轮定稿时实测一局里冠军的战力大约 1700～2300（一身辉金 / 龙血 + 领主初阶前后，含词条）；
第 5 轮之后（怪多了、首领换代）100 局全 AI 实测冠军战力中位约 2530，通常一身龙血 / 星陨、领主·高阶（数字抄自 `config.ts` 里 `MONSTER_TIERS` 的注释）。

| 属性 | 单条词条基础范围 | 个人上限 | 战力权重（每 100%） | 备注 |
|:--|:-:|:-:|:-:|:--|
| 暴击 crit | 3%～6% | 50% | 600 | 暴击伤害 ×1.8 |
| 连击 combo | 3%～6% | 40% | 600 | 多打的一下伤害 ×1 |
| 闪避 dodge | 2.5%～5% | 35% | 600 | 只躲普攻（含怪物） |
| 眩晕 stun | 2%～4% | 25% | 700 | 晕 0.6 秒，之后 3 秒免疫；首领免疫 |
| 吸血 lifesteal | 1.5%～3% | 20% | 1200 | 按实际打掉的血算 |
| 反击 counter | 3%～6% | 40% | 500 | 反击伤害 ×1 |

（实际词条值 = 基础范围 × 上表的词条倍数；例如辉金暴击 3%～6%，烬冠暴击 5.4%～10.8%。）

| 怪物（档位） | 只数 / 每窝 | 环带（占地图半径） | 血 | 每下攻击 | 掉落概率 | 件数 | 粗铁 | 翠铜 | 霜银 | 紫晶 | 辉金 | 龙血 | 星陨 | 烬冠 |
|:--|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| 棘妖（1） | 729 / 5～7 | 0.68～0.97 | 60 | 10 | 24% | 1 | 70% | 27% | 3% | | | | | |
| 荒牙狼（2） | 527 / 4～5 | 0.44～0.68 | 150 | 30 | 28% | 1 | 10% | 42% | 36% | 11% | 1% | | | |
| 灰疤兽人（3） | 252 / 3～4 | 0.26～0.44 | 220 | 85 | 36% | 1 | | 4% | 18% | 40% | 29.25% | 8.3% | 0.4% | 0.05% |
| 烬鳞龙裔（4，新） | 60 / 2～3 | 0.15～0.26 | 360 | 125 | 45% | 1 | | | 5% | 25% | 44.3% | 25% | 0.6% | 0.1% |
| 烬冠禁卫（5，新） | 24 / 2～3 | 0.07～0.15 | 650 | 165 | 55% | 1 | | | | 8% | 37.2% | 53% | 1.5% | 0.3% |
| 烬冠古龙（6 = `BOSS_TIER`，首领第 1 代） | 1 | 正中心 | 4200 | 180 | 100% | 5 | | | | | 42% | 50% | 6.5% | 1.5% |

全图一共 1593 只（上限 `MONSTER_TOTAL_BUDGET = 1600`，测试会查）。出生点在 0.9，还在棘妖那一环里。窝与窝的中心至少隔 16 米、离出生点至少 24 米。
小怪整窝死光后按 `respawnSeconds`（40 / 60 / 90 / 110 / 130 秒）在原地重生，条件见 `MONSTER_RESPAWN_*`；首领不按窝重生，走下面的换代。

**首领换代**（`BOSS_GENERATION`；纯函数 `bossGenerationStats / bossDropCount / bossDropRarityWeights / bossRespawnTicks` 在 `monsters.ts`）：

- 首领被打死后，等**下一次缩圈缩完**的那一步，同一只怪（同一个 id，仍是 `state.monsters` 的最后一只）作为下一代满血出现在地图中心，
  `Monster.generation` 加 1，发 `boss-spawn`。一轮缩圈最多来一只；首领这一步才死的赶不上这一轮；首领活着时这一轮不欠账。
- 后面没有缩圈了、或者最后一圈已经缩到 0 → 不再有下一代。缩圈 7 轮、最后一轮缩到 0，所以一局最多到第 7 代。
- 每一代：生命 ×1.5、攻击 ×1.3（取整；移速、体型、出手间隔不变，仍然免疫眩晕）；掉落多 1 件，最多 8 件；
  每件的品质权重整体往高一档挪 20%，最多挪 4 次（第 5 代起掉落不再变好，只是更能打）。

| 代 | 血 | 每下攻击 | 件数 | 每件 辉金 / 龙血 / 星陨 / 烬冠 |
|:-:|:-:|:-:|:-:|:-:|
| 1 | 4200 | 180 | 5 | 42% / 50% / 6.5% / 1.5% |
| 2 | 6300 | 234 | 6 | 33.6% / 48.4% / 15.2% / 2.8% |
| 3 | 9450 | 304 | 7 | 26.9% / 45.4% / 21.8% / 5.8% |
| 4 | 14175 | 395 | 8 | 21.5% / 41.7% / 26.6% / 10.2% |
| 5 | 21263 | 514 | 8 | 17.2% / 37.7% / 29.6% / 15.5% |
| 6 | 31894 | 668 | 8 | 同第 5 代 |
| 7 | 47841 | 869 | 8 | 同第 5 代 |

（第 3 轮评审后把最高两档压过一轮，当时 40 局全 AI 实测每局全图掉 0.7 件星陨 + 0.1 件烬冠。第 5 轮之后这个数不成立了：
100 局全 AI 实测每局全图掉约 4.2 件星陨 + 1.0 件烬冠，首领每局被打死约 3 只、多数局打到第 3 代、没有打到第 5 代的；
100 个冠军里约 92 个带星陨以上、约一半带烬冠。最高两档在普通怪身上仍是每件不到 2% 的惊喜，成批地出只靠首领的后几代。
数字抄自 `config.ts` 里 `MONSTER_TIERS` 的注释，那里同一组数有两处写得略有出入，以重新跑 `progression.test.ts` / `balance.test.ts` 打印的表为准。）

| 阶位层 | 名字 | 累计余烬 | 攻防血加成 | 全 AI 对局里升到这一层的中位时间（第 3 轮定稿时，怪物还是 336 只） |
|:-:|:--|:-:|:-:|:-:|
| 0 | 扈从·初阶 | 0 | 0% | — |
| 1 | 扈从·中阶 | 25 | +4% | 约 1 分 10 秒 |
| 2 | 扈从·高阶 | 80 | +8% | 约 2 分 15 秒 |
| 3 | 骑士·初阶 | 160 | +18% | 约 3 分 15 秒 |
| 4 | 骑士·中阶 | 260 | +22% | 约 4 分 |
| 5 | 骑士·高阶 | 400 | +26% | 约 4 分 25 秒 |
| 6 | 领主·初阶 | 850 | +36% | 约 6 分 30 秒（只有两成的人到得了） |
| 7 | 领主·中阶 | 1300 | +40% | 约 8 分 40 秒（不到一成；冠军约一半到这一层） |
| 8 | 领主·高阶 | 1750 | +44% | 10 分钟以后（1% 以下；40 个冠军里 2 个） |

门槛和加成第 5 轮没有动，但最后一列的时间已经过时：怪物变多以后余烬来得快得多。现在 100 局全 AI 实测的中位时间是
扈从·中阶 42 秒、骑士·初阶 109 秒、领主·初阶 272 秒、领主·高阶 410 秒；全部人里 42% 进领主、31% 打到领主·高阶，100 个冠军里 95 个以上是领主·高阶。
也就是阶位表在一局的后半段就到顶，要不要调高门槛或加层还待产品决定（见 `config.ts` 里 `REALMS` 的注释）。

其他：拾取距离 3 米；窗口保持距离 4.5 米；真人防误触 0.2 秒；AI 每件思考 0.6～1.0 秒；挨打闪红 0.5 秒；自动分解默认关（0），最大 7；
AI 去打各档怪的战力门槛（`BOT_TIER_MIN_POWER`，棘妖 → 首领第 1 代）0 / 430 / 800 / 1050 / 1400 / 1150，首领每强一代再加 250。

### 模拟层补充的约定（契约没写明、实现时定下来的）

- **普攻打怪的顺序**：主目标 → 顺劈带到的怪（各掷暴击 / 眩晕 / 吸血，不掷连击）→ 主目标还活着才掷连击。
- **掷随机数的顺序**（同一下里）：闪避 → 暴击 → 伤害浮动 → 眩晕 → 对方的反击；连击在这些之后由出手方掷。
- **被闪避的那一下**：事件里 `combo` 也写 `false`（契约：“其余标记全为 false / 0”），所以 HUD 没法区分“本体被闪”还是“连击被闪”。
- **怪物打人被闪避**：`lastCombatTick` 照样更新（算被打），不触发反击。
- **反击怪物**：怪打中我以后可以反击它（能暴击、能吸血，不会把怪打晕）。
- **`loot-close('done')`** 也用于“窗口指向的来源不存在了”这种保险分支（正常流程不会走到）。
- **AI 额外的搜刮习惯**（`bots.ts` 内部参数，不是规则）：能变强的装备 45 米内都去搜刮，用不上的只搜刮 16 米内顺路的；
  身边 9 米内还有盯着它的怪时先打怪；真人 25 米内的掉落留给真人；残血还在挨打、或者人在凋零风暴里时也会走开关窗（大提升除外）。
- **AI 搜刮时挨打**（评审后改的，`BOT_LOOT_FINISH_ITEM_HP_FRACTION`）：正看着一件时才挨了第一下、血还在一半以上 → 把眼前这件想完选完（站着挨打）再走；
  血不到一半、或者这件是挨打以后才翻到的 → 立刻走开。
- **AI 偷袭搜刮的人**（`BOT_AMBUSH_LOOTER`）：过了开局发育期，看到别人开着窗口，战力不低于对方的 75%、估计互砍不吃亏就上去打（平时要明显占优才打）。
- **玩家打玩家单次伤害封顶**（`PVP_HIT_MAX_HP_FRACTION = 0.4`）：不超过目标最大生命的 40%，暴击后再封顶，吸血按封顶后的伤害算；`attack` 事件里的 `damage` 是封顶后的数。
- **替换装备保持血量百分比**（`refreshFighterStats(f, 'ratio')`）；升阶位仍然是“最大生命涨多少、当前生命加多少”。
- **额外导出**（`sim/index.ts`）：`powerAfterReplace(f, item)`（不新建对象的“换上以后的战力”）、`copyStats`、`refreshFighterStats`；
  `strike.ts` 里的 `STUN_TICKS` / `STUN_IMMUNE_TICKS`。
  第 5 轮新增：类型 `MonsterTier`；`bossMonster`、`bossRespawnTicks`、`bossGenerationStats`、`bossDropCount`、`bossDropRarityWeights`、`respawnBossAfterShrink`。
- **新一代首领出现在哪**（第 5 轮）：老家（地图中心）；老家已经在安全区外就改在安全区的圆心（现在的圈固定向地图中心缩，实际上总是老家）。
  不看附近有没有人——新首领是全场播报的大事；站在中心的人下一步照常被挤开。
- **窝怎么摆**（第 5 轮，`spawnMonsters`）：离出生点不足 24 米的位置永远不要；窝间距先按 16 米找，环带实在挤不下才放宽，
  但绝不低于 10 米（`CAMP_SPACING_FLOOR`），连 10 米都保证不了就直接报错，不悄悄叠在一起。
- **AI 估算“打不打得过”时把隔壁的窝也算进去**（第 5 轮，`botCanKill`）：除了同一窝的同伴，还算已经盯上自己的别窝的怪、
  和站过去打时会被引来的待机怪（怪密了以后两窝常常只隔十几米）。
- **AI 逃跑的方向**（第 5 轮，`pickFleeDirection`）：在“背离威胁”的方向左右各偏最多 75 度里挑代价最小的一条，
  代价 = 沿途会惊动的待机怪（越里面的怪越贵）+ 往更里面跑的米数。只是被怪追时一米也不往里跑——
  否则会一路跑一路惹上更强的怪，死在自己打不了的环带里（加了两档新怪以后实测出现过）。

## 11. 验收目标（给 sim 的测试当靶子）

- 同样的种子 + 同样的输入（含 `interact / lootChoice / autoDismantleBelow`）→ 完全相同的结果；`MatchState` 仍可 `JSON.stringify` 再读回来接着跑。
- 没有任何自动拾取：从掉落物上走过去，装备、余烬、战力都不变。
- 当档打怪仍是一两刀；同档装备的两个人 PvP，满血不会被一套（普攻 + 连击 + 钢刃回旋暴击）带走。
- 眩晕不能连控：任何人被晕的时间占比 ≤ 0.6 ÷ 3.6。
- 节奏（第 3 轮定稿时）：积极打怪搜刮的玩家约 1 分钟升一层，约 7～8 分钟才进领主；冠军通常一身辉金 / 龙血，偶尔一件星陨或烬冠。
  怪物数量 ×3（掉率不动）之后实测变成约 40～50 秒升一层、约 5 分钟进领主、冠军几乎都到领主·高阶；装备仍是一身辉金 / 龙血为主。
  再 ×1.5、加两档新怪、首领换代之后（第 5 轮，100 局全 AI）：阶位节奏基本没再变（领主·初阶中位 272 秒），
  冠军的装备涨了一截，通常一身龙血 / 星陨、约一半带烬冠。详见 `config.ts` 里 REALMS 和 MONSTER_TIERS 的注释。
- 怪物（第 5 轮加的靶子，对应 `monsters.test.ts` / `boss.test.ts` / `pve-tuning.test.ts`）：各档只数之和不超过 `MONSTER_TOTAL_BUDGET`；
  窝间距和离出生点的距离守住上面的下限；首领只在缩圈缩完的那一步换代、一轮最多一只、最后一圈之后不再有；
  每一代的血、攻击、掉落件数和品质都不比上一代差；每一档怪都是“穿着上一环掉的装备”才打得舒服。
- 两个人搜刮同一件：先选的人拿到，另一个人收到 `loot-taken-by-other` 并跳到下一件。

## 12. 改名和删除清单

- 删除：`config.LOOT_PICKUP_RADIUS`；事件 `loot-pickup`；`loot.stepLootPickup`、`loot.dropFighterGear`；HudEvent `loot`。
- 结构变了：`Fighter.gear`（品质数字 → `Item | null`）；`Item`（多了 `uid / main / affixes / score`）；`Stats`（多了六项）；`FighterInput`（多了 `interact / lootChoice / autoDismantleBelow?`）；`attack` 事件（多了 `AttackFlags`）；`loot-drop`（多了 `killerFighterId`）；`fighter-death`（多了 `bagId`）；`MonsterTierConfig.dropRarityWeights`（4 个数 → 8 个数）；`computeStats`（多了 `realmLevel` 参数）；`isUpgrade`（参数改成 `(f, item)`）。
- 含义变了：`RARITY_NAMES` 从“白绿蓝紫”变成 8 个正式名字（要一个字的颜色名用 `RARITY_COLOR_NAMES`）；`POWER_WEIGHTS` 多了六个属性的权重。
- `EquippedRarity` 保留，只给 HUD 显示用。

**第 5 轮之后又变了的**（三层里凡是把“首领 = 第 4 档”“怪物一共 4 档”写死的地方都要跟着改）：

- 结构变了：`Monster.tier`（`1 | 2 | 3 | 4` → `MonsterTier`，1～6）；`Monster` 多了 `generation`；`MONSTER_TIERS` 从 4 项变成 6 项（下标仍是档位 − 1）；
  `BOT_TIER_MIN_POWER` 从 4 个数变成 6 个数；`HudState` 多了 `boss`；`HudLabel` 多了可选的 `generation`。
- 含义变了：档位 4 从“首领”变成普通怪烬鳞龙裔，首领是 `BOSS_TIER`（6）；`MONSTER_TOTAL_BUDGET` 340 → 1600；
  `HudLabel.power`（怪物）、小地图 `monsters`、HudEvent `monster-kill.tier` 里的档位范围都是 1～6；首领的 `respawnSeconds` 仍是 0，意思从“不重生”变成“不按窝重生，走换代”。
- 新增：`BOSS_TIER`、`NORMAL_MONSTER_TIER_COUNT`、`monsterTierSlot`、`BOSS_GENERATION`、`BOT_BOSS_MIN_POWER_PER_GENERATION`；
  模拟事件 `boss-spawn`；HudEvent `boss-kill`、`boss-spawn`；文件 `sim/monster-grid.ts`。
- 没有删除任何已导出的名字。
