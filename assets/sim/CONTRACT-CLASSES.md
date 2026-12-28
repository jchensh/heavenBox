# 职业契约：职业、流派、战意与大招

2026-12-25 制作人通过。配合四个文件看：数值在 `config.ts`（`CLASS_SYSTEM` / `CLASSES` / `CLASS_MECHANICS`），状态和事件在 `types.ts`（`ClassState` / `CastState`），
纯判断在 `classes.ts`，消息在 `assets/shared/royale-protocol.ts`。本文件只写“什么时候发生什么”。数字以 `config.ts` 为准，这里不重复。

底线：`Fighter.classId === null` 的人和没有职业系统时一模一样（`class-off.test.ts` 逐项守着）；只有 `createMatch({ classes: 'auto' })` 才发职业。
规则层照旧：只用种子随机数，概率为 0 不掷，状态是纯数据。

## 1. 按键

- 空格 = 本职业的空格（`input.dash`），Q = 本职业的 Q 或大招（`input.whirlwind`）。没有新按键。
- 按 Q 放哪个由 `nextCast(f)` 定：战意满了就是大招（不看 Q 的冷却、也不动它），否则 Q 冷却好了是 Q。
- 眩晕、搜刮、冲刺、前摇中按键无效（和以前一样直接忽略）。规则层不排队；真人的按键由输入层短暂留着：冲刺、前摇、掠风斩里按的空格和冲刺里按的 Q 最多留 0.3 秒，能用了就交上来；对比窗口开着时按的空格和 Q 最多留 0.1 秒，等方向键关窗的那一步一起交，按着方向开的窗、手没松就按空格也能冲走（`assets/game/player-input.ts` 的 `keyWait`）。
- AI 按的是同样两个键，只多几条自己的习惯（都在 `bots.ts` 的 `tryCast`，不约束真人）：会扫到没惹它的首领就先不放；决战场到位以后大招例外，照放；大招放出来以后隔 21 步才起手 Q，让收招动作做完（规则本身允许马上接，真人不受限）。
- AI 换目标、逃跑拐弯有惯性（`think` 和 `steadyFlee`），急事除外；真人站着不动等决战时，它每 5 秒换向踱步。
- AI 正被别的玩家打着时，遗物只看第一件值不值得冒险（翻开先看到的就是它），不值得就等没人打了再来，免得窗口一开一关。

## 2. 前摇（Q 和大招都有）

1. 按下的那一步：定方向并锁死，`f.cls.cast` 写上，发 `cast-start`。Q 的冷却从这一步开始；大招的战意到放出来才清零。
   方向：有普攻目标就朝它的圆心；没有就朝移动方向；也没在动就朝面向。人同时转过去（`yaw`）。
2. 前摇中：不普攻、不能冲刺；移速乘 `windupMoveFactor`（`effectiveSpeed` 已经算上）；移动不改 `yaw`；仍然能被打、被晕、能闪避、能反击。
3. 倒数到 0 的那一步放出来：发 `cast-release`，按【这时的位置】和锁死的方向用 `skillReaches` 判定，每个目标各结算一次。
4. 被晕：立刻取消，发 `cast-cancel`，大招留 `cancelFuryKeep` 的战意，Q 的冷却剩下的乘 `cancelCooldownFactor`。死了：清掉并发 `cast-cancel`。

技能伤害（沿用钢刃回旋的规矩）：能暴击、能吸血、不能被闪避、不晕人、不触发连击和反击；正在冲刺的玩家打不到（记一次“躲开”，见雾影）。
`attack` 事件的 `skill = true`。血契的 Q 放出来时【同时】照发原来的 `whirlwind` 事件；任何职业放 Q / 大招都写 `lastWhirlwindTick`，画面用 `cls.lastSkill` 选动作。真人的自动普攻认“我正在打谁”看 `cls.foeId / foeTick`（最近 5 秒用普攻朝谁出过手；技能打中正在打的人会续上，顺带扫到的路人不算），所以追着人打时放 Q、开赤潮，普攻不会断。

单次伤害封顶照旧：玩家打玩家每一下 ≤ 目标最大生命 × `PVP_HIT_MAX_HP_FRACTION`。持续型大招每一跳的封顶 = 这个数 ÷ 总跳数，所以整个大招加起来也不超过它。

命中玩家后按配置上重创 / 减速（重复中 = 刷新时间，取更狠的减速）。减速和重创只对玩家生效，怪不吃。

## 3. 战意

- `ultUnlocked(f)` 之后才攒。打掉玩家的血、被玩家打掉血、打死怪、打掉首领的血都给（`CLASS_SYSTEM.fury…`）；领主以上攒得快。
- 按【实际打掉的】算（不含溢出、含打在护盾上的）。攒满那一步发一次 `ult-ready`。死了清零。

## 4. 治疗、护盾

- 一切治疗（吸血、击杀玩家 / 怪、脱战回血、血影冲）走同一个函数，中了重创乘 `woundHealFactor`。升阶位、换装备带来的生命变化不算治疗。
- 护盾先于生命扣；凋零风暴无视护盾。脱战 `shieldKeepSeconds` 秒后按 `shieldDecayPerSecond` 掉光。吸血事件的 `lifesteal` 仍然是实际回的【生命】，不含转成护盾的。

## 5. 四个职业

**裁锋**：`HIT_BASIC` / `HIT_COMBO` 打中同一个目标（玩家或怪）计数，数到 `hits - 1` 以后的下一下必暴并清零，发 `class-proc: 'opening'`；换目标、`keepSeconds` 没打中都从头数；被闪避不计数也不清零；顺劈不计数。
压步落地后 `stepSeconds` 内下一次普攻必暴（同样发 `opening`，不动计数）。暴击倍数按流派等级；二级起每次暴击（含技能）减 Q 冷却。

**血契**：血量低于 `debtHpFraction` 时吸血乘 `debtFactor`，封顶 `debtCap`（这里可以超过词条上限）。血影冲每穿过一个活着的敌人（玩家或怪，身体碰到冲刺路径）回一次血，同一个只算一次，最多 `dashHealMax` 个。
流派一级起溢出的【吸血】变成护盾。赤潮：放出来后 `durationSeconds` 内每 `tickSeconds` 对身边一圈各打一下（第一下就在放出来的那一步），期间照常普攻、移动。

**逐风**：靠自己跑动攒风势（挤开之后按这一步实际挪动的距离，顶着怪或人原地跑不攒，冲刺和掠风斩的位移不算，乘 `gainFactor`）；满层后下一次 `HIT_BASIC` 伤害乘 `damageMultiplier`、无视闪避属性和雾步，放完留 `keepLayers` 层，发 `class-proc: 'gust'`。
空格存 2 次：`dashCharges` / `dashRechargeTicks`；`skillCdTicks[0]` 始终等于“还要几步才能用”（有存货就是 0）。
掠风斩：放出来的那一步起，`skimSeconds` 内沿锁死的方向位移 `shape.length`（撞到障碍、水照样停在边上，不免疫伤害，不能普攻）；伤害在放出来那一步按整条路径一次结算；打中至少一个玩家或怪就加 `skimLayers`。
长风：期间移速加成、`HIT_BASIC` 后必定连击、普攻和连击无视闪避属性和雾步。

**雾影**：躲开一次攻击 = 普攻被闪避属性 / 雾步 / 千雾躲掉，或者冲刺中被别人的技能扫到。每次躲开：给自己反隙（刷新时间）、流派一级起减空格冷却。反隙中下一次 `HIT_BASIC` 加伤、无视闪避属性和雾步，发 `class-proc: 'riposte'`。
雾步落地后 `stepSeconds` 内挨的下一次普攻必定落空（怪的也算），发 `class-proc: 'evade'`。
千雾期间所有普攻 / 连击 / 反击 / 怪的攻击都落空，【压过】满层风势、长风和反隙的“无视闪避”；技能和风暴照样打中。每次落空都算躲开。

## 6. 流派、战力、掉落、自动分解

- `f.cls.tier` 由 `refreshFighterStats` 更新；变了发 `style-tier`（排在引起它的 `loot-replace` 后面）。升阶位不改六个属性，所以不会变。
- `dropMonsterLoot`：按打死它的人的职业，主词条的抽取权重乘 `favourWeight`。没有职业照旧。随机数的消耗次数不变。
- 自动分解：`f.autoKeepMain` 且 `hasMainAffix(item, f.classId)` 的不自动分解，照常开窗口。AI 也一样。

## 7. 一步里的先后（在原来的顺序上加）

“挤开”里，有职业的人冲刺停在怪身体里时，每步最多往外挤 `CLASS_PUSH_OUT_STEP` 米，剩下的下一步接着挤（没有职业的人照旧一步到边上）。

冷却倒数（加上 `ClassState` 里所有 …Ticks、护盾衰减、空格充能）→ 缩圈 → AI 出输入 → 搜刮 → 玩家移动（冲刺 / 掠风斩位移、血影冲穿人）→ 怪物行动 → 挤开 → 攒风势
→ 玩家出手（赤潮的跳 → 前摇倒数到 0 就放 → 按了 Q 就开始前摇 → 普攻）→ 风暴 → 脱战回血 → …

## 8. 谁写哪些文件

| 线 | 文件 |
|:--|:--|
| 规则 | `assets/sim/` 里除 `bots.ts` `config.ts` `types.ts` `classes.ts` 以外的全部，新文件 `class-rules.ts`，测试 `class-*.test.ts` |
| AI | `assets/sim/bots.ts` 和它的测试 |
| 画面 | `assets/game/class-*.ts` `actor-view.ts` `model-hero-layer.ts` `clip-map.ts` `impact.ts` `fx*.ts` `glow-lights.ts` `showcase*.ts` |
| 接线 | `assets/game/match-driver.ts` `hud-bridge.ts` `hud-loot.ts` `player-input.ts` `royale.pack.ts` |
| 界面 | `assets/ui/` 全部 |
| 统计 | `tools/` |
| 动作 | `assets/models/` |

契约文件（`config.ts` / `types.ts` / `classes.ts` / `royale-protocol.ts` / 本文件）只由主会话改；发现不够用，写在交回来的报告里。
