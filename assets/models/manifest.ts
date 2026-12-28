/**
 * 模型清单：每个“槽位”用哪个文件、怎么摆、动画叫什么、哪些材质要染色。
 * 这是给人改的文件（字段说明见同目录的 README.md 和 assets/game/model-slots.ts）。
 *
 * 平时不用改：美术按 docs/asset-list.md 的文件名把 glb 放进 assets/models/ 对应的子文件夹，
 * 再在项目根目录跑一次 `node tools/models-sync.mjs`，对应的槽位就会自动从占位模型换成美术模型。
 * 只有模型和约定不一样时才来这里改（比如导出时脸朝反了 → yawDeg: 180；做大了一倍 → scale: 0.5；
 * 动画叫别的名字 → clips 里写上）。
 */
import type { ClassDressRule, GearRule, ModelManifest, TintRule } from '../game/model-slots.ts';

/** 三套装备造型：品质 0～2 用甲套（a），3～5 用乙套（b），6～7 用丙套（c）。 */
const GEAR_SETS: GearRule = {
  sets: ['a', 'b', 'c'],
  setFromRarity: [0, 3, 6],
  nodes: { weapon: 'weapon_{set}', helmet: 'helmet_{set}', armor: 'armor_{set}', boots: 'boots_{set}' },
};

/** 战士按约定要染色的三种材质（队伍布 / 装备金属 / 装备镶边）。 */
const HERO_TINTS: readonly TintRule[] = [
  { material: 'team_cloth', by: 'team' },
  { material: 'gear_metal', by: 'rarity-metal' },
  { material: 'gear_trim', by: 'rarity-trim' },
];

/**
 * 四个职业的装束（战士文件里的 sign_ / weapon_ / helmet_ / armor_ 四种节点，每个职业一套；靴子共用 boots_a）。
 * 换回没有这些节点的文件（第 3 版）也能用：退回甲套和代码拼的背饰。四个职业的设计都不带左臂的盾；以后哪个要留着，就把它写进 keepShield。
 */
const CLASS_DRESS: ClassDressRule = {
  ids: ['cleaver', 'bloodpact', 'gale', 'mist'],
  sign: 'sign_{class}',
  // 雾影的斗篷是整个人最大的一块布，用自己的贴图（512，画着领口细褶和下摆压线）；别人的标志件用公共的 team_cloth。
  cloth: { mist: 'team_cloth_mist' },
  gear: { weapon: 'weapon_{class}', helmet: 'helmet_{class}', armor: 'armor_{class}' },
  always: ['weapon'],
  tints: [
    { material: 'gear_metal_{class}', by: 'rarity-metal' },
    { material: 'gear_trim_{class}', by: 'rarity-trim' },
  ],
  shield: 'shield',
  keepShield: [],
};

export const MODEL_MANIFEST: ModelManifest = {
  version: 1,
  debug: {
    // 调试开关，默认关。打开后 8 个战士会改用下面这个代码生成的测试小人（tools/make-probe-glb.mjs 生成：带骨骼、3 个动画、4 个材质，其中 3 个要染色），
    // 用来在真机上验证“导入 → 加载 → 播动画 → 染队伍色 → 显示 / 隐藏装备”整条路。
    // 测试小人平时不入库（和下面的环境试验套件一样）：只有这个开关打开时，probeFile 才算“清单点了名”、入库工具才会导入它。
    // 关着的时候磁盘上只有 _test/pipeline_probe.glb 这个文件本身，没有它的 .meta.json，索引（imported.generated.ts）和游戏包里也没有它。
    // 打开（要按顺序做）：① 改成 probeAsHero: true；② 跑 node tools/models-sync.mjs（这时才把测试小人入库）；③ 重新构建。
    //   只做 ① 不做 ②：战士槽位指向一个没入库的文件，8 个战士都退回占位木偶（入库工具的槽位表里会写“文件还没放进来（或还没跑 models-sync）”）。
    // 关掉（看完一定要做）：① 改回 probeAsHero: false；② 删掉 assets/models/_test/pipeline_probe.glb.meta.json（glb 本身留着）；③ 再跑一次 node tools/models-sync.mjs。
    // 关掉的第 ② 步不能省：入库工具把“旁边有 .meta.json”当成“以前导入过”，留着它测试小人就一直在索引和游戏包里；
    // 入了库的模型每次构建都会被烘进游戏包，测试小人会让构建多花约 18 秒（2026-12-22 实测，主要是多编一种蒙皮材质的着色器），
    // 而预览工具“构建 + 起预览”一共只给 150 秒（有测试守着“关着的时候磁盘上没有那个 .meta.json、索引里没有它”，见 model-pipeline.test.ts）。
    // 测试不受开关影响：它们用的是存下来的一份“测试小人已入库”的索引（assets/game/__tests__/pipeline-probe-fixture.ts），字节从 glb 现读。
    probeAsHero: false,
    // 开关打开时用哪个文件。写在这里不等于入库（见上）。
    probeFile: '_test/pipeline_probe.glb',
    // 调试开关打开时，战士槽位里只有这一项要换：测试小人的 run 是按约定的 7 米 / 秒做的，而正式文件现在这一版的 run 是慢跑（见下面 runSpeed 的说明）。
    // 其余各项（米、脸朝 +Z、小写的 spine、三种染色材质）正式文件第 2 版和测试小人已经一样，不用换。等正式文件的 run 重做成 7 米 / 秒，这一行就可以删。
    probeSlot: { runSpeed: 7 },
    // 环境套件的调试开关，默认空 = 关。用来在正式套件到货之前看“场景摆设读美术模型”。
    // 2026-12-22 起古林、原野、废堡、王座四套正式套件都到了，平时用不着它了；留着是因为它故意带着几种不规范，查“模型不合规格时游戏怎么退回占位”还要用。
    // 试验套件是 tools/make-env-probe-glb.mjs 用代码生成的方块假套件（故意带着几种不规范），做了古林、原野、废堡、王座四个（断崖这一块推迟了，没有）。
    // 打开（要按顺序做）：① 把槽位写进来，例如 envProbe: ['env.ruins_kit']；② 跑 node tools/models-sync.mjs（这时才把试验套件入库）；③ 重新构建。
    // 关掉（看完一定要做）：① 改回 envProbe: []；② 删掉 assets/models/_test/env_probe_*.glb.meta.json；③ 再跑一次 node tools/models-sync.mjs。
    // 关掉的第 ② 步不能省：入了库的模型每次构建都会被烘进游戏包，一个试验套件会让构建多花约 30 秒（实测），
    // 而预览工具“构建 + 起预览”一共只给 150 秒，超了预览就起不来（有测试守着“关着的时候磁盘上没有那些 .meta.json”）。
    // 所以一次只开一两个槽位。
    //（2026-12-22 第一次上屏时，为了腾时间还把当时常驻入库的 _test/pipeline_probe.glb.meta.json 临时挪到项目外面、截完图再放回来；
    //   现在测试小人平时就不入库了（见上面 probeAsHero 的说明），这一步不需要了。）
    envProbe: [],
    envProbeFiles: {
      'env.forest_kit': '_test/env_probe_forest.glb',
      'env.plains_kit': '_test/env_probe_plains.glb',
      'env.ruins_kit': '_test/env_probe_ruins.glb',
      'env.throne_landmark': '_test/env_probe_throne.glb',
    },
  },
  slots: {
    // ── 人类战士（8 个战士共用）。
    // 现在用的是 hero_warrior 第 5 版（2026-12-28，就是 _test/hero_warrior_v5.glb 原样拷过来的）：第 4 版后面接了逐风飘带的 6 根骨骼（ribbon_l1～3 / ribbon_r1～3）和它们的动作，雾影的斗篷换成带细褶的布，别的没动。
    // 怎么做出来的见 README.md 第 8 节。
    // 这一版是按约定做的：米、身高 1.80、脸朝 +Z、原点在两脚中间的地面上、骨骼小写——所以不用写 scale / yawDeg / offset。
    // 文件里有：身体（body）、裙片（team，染队伍色）、左臂的盾（shield，没有职业的人才带）、四个职业各 4 件（sign_ / weapon_ / helmet_ / armor_<职业>，见上面的 CLASS_DRESS）、甲套装备 4 件（weapon_a 短剑 / helmet_a 头盔 / armor_a 铠甲 / boots_a 靴子，
    // 穿了才显示，金属和镶边按品质染色）、4 根挂点骨骼、10 段动作（idle / run / attack_1 / skill_whirl / hit / death，和职业用的 skill_dash / skill_cleave / skill_sweep / skill_cast）。
    // 还缺的：
    //  - 乙套、丙套装备（*_b / *_c 共 8 个节点）：入库工具会列 8 条“缺装备节点”，只是提示——品质 3 以上的装备先显示甲套的造型、染上自己那一档的颜色
    //   （规则见 model-slots.ts 的 gearNodeFor：该用的那一套没有就往低一套退）。乙套、丙套做进文件以后自动生效，这里不用改。
    //  - 反手斩、搜刮、眩晕的动作：走退路（搜刮 / 眩晕播 idle）。
    // runSpeed 为什么不是约定的 7：run 这段动作还是慢跑的步幅（美术没有重做腿的动作）。按原速播，鞋底真正踩在地上的那一块往后蹬的平均速度
    // 量出来是 4.3 米 / 秒（两个完整循环、两只脚、整个着地段；着地段里速度不匀，从刚落地的 5 米 / 秒掉到快离地的 1 米 / 秒），所以写 4.3。
    // 战士基础移速 7 米 / 秒 → 腿按 1.63 倍播，脚和地面对得上；穿上加移速的装备（最快约 8.7 米 / 秒）腿被上限 1.8 倍卡住，脚比地面慢一成左右。
    // （2026-12-16 之前这里写的是 3.7，是只量了着地段中间十来帧得到的；按 3.7，基础移速时腿会被加速到 1.8 倍，脚反而比地面快一成。）
    // 写 7 的话腿按原速播，脚比地面慢四成。
    // 等美术把 run 重做成 7 米 / 秒的步幅，把这里改回 7（同时删掉上面 debug.probeSlot 里的那一行）。核对办法见 assets/game/__tests__/hero-warrior.test.ts。
    'character.hero': {
      file: 'characters/hero_warrior.glb',
      runSpeed: 4.3,
      tints: HERO_TINTS,
      gear: GEAR_SETS,
      classes: CLASS_DRESS,
      // 边跑边砍 / 边跑边挨打：腿继续跑，spine 往上（躯干、头、两臂和挂在上面的剑 / 盾 / 头盔）播攻击 / 受击。
      overlay: { root: 'spine', states: ['attack', 'hit'] },
    },

    // ── 六种怪（五档普通怪 + 首领），2026-12-22 起全部到货。maxInstances = 同时最多摆多少个带骨骼的模型，超过的那几只（离镜头最远的）继续用占位模型（帧率保险）。
    // 这几个数怎么定的（2026-12-22）：6 局全 AI 对局里以每个活着的人为镜头焦点，数画面范围里这一档有几只——镜头拉到最远（48 米）时，
    // 有它的画面里 99% 不超过：棘妖 21、狼 22、兽人 19、龙裔 9、禁卫 10。兽人、龙裔、禁卫原来填的 12 / 8 / 8 是到货前估的：
    // 兽人区里平时玩的距离有 4% 的画面、拉到最远有 13% 的画面会混着几个占位兽人，新旧两种样子站在一起很扎眼，所以改成 20 / 10 / 10。
    // 每多 1 个上限，“带网格的实体”最坏情况就多 1 个：再加之前先看 assets/game/env-rules.ts 那条等式还剩多少。
    // 狼、兽人、龙裔、禁卫都是第 1 版（_test/ 里的 *_v1.glb 原样拷过来的）：真实尺寸、脸朝 +Z、原点在脚中间的地面上，所以不用写 scale / yawDeg / offset；
    // runSpeed 就是规则里的移动速度，跑步动画是按它做的，脚不打滑；眩晕各有自己的动作（棘妖和古龙没有，用 idle）。
    // 量到的尺寸、脚滑多少、命中姿势第几帧到，钉在 assets/game/__tests__/new-monsters.test.ts。
    // labelHeight = 头顶血条离脚底多高（米）：狼（站着高 1.23 米）和兽人（2.39 米）比占位造型矮大半米，照占位的 1.9 / 3.2 米挂，血条飘在半空，
    // 所以改成头顶上面不到 40 厘米；棘妖、龙裔、禁卫的模型和占位造型差不多高，不用写。
    'monster.thornling': { file: 'monsters/thornling.glb', runSpeed: 4.5, maxInstances: 40, clips: { attack: ['attack'] } },
    'monster.fangwolf': { file: 'monsters/fangwolf.glb', runSpeed: 6, maxInstances: 24, labelHeight: 1.6, clips: { attack: ['attack'] } },
    // 棘妖和狼不叠加（扑咬是整身动作）；兽人、龙裔、禁卫和战士一样从 spine 往上叠加：边跑边打时腿继续跑，武器跟着上半身走。
    // 叠加的开始和结束都有过渡（clip-map.ts 的两份权重），武器不会一帧跳出去，守在 overlay-blend.test.ts。
    'monster.orc_brute': { file: 'monsters/orc_brute.glb', runSpeed: 4.2, maxInstances: 20, labelHeight: 2.75, clips: { attack: ['attack'] }, overlay: { root: 'spine', states: ['attack', 'hit'] } },
    'monster.ember_dragonkin': { file: 'monsters/ember_dragonkin.glb', runSpeed: 5.2, maxInstances: 10, clips: { attack: ['attack'] }, overlay: { root: 'spine', states: ['attack', 'hit'] } },
    'monster.ember_guard': { file: 'monsters/ember_guard.glb', runSpeed: 5, maxInstances: 10, clips: { attack: ['attack'] }, overlay: { root: 'spine', states: ['attack', 'hit'] } },
    // 烬冠古龙（首领）：现在用的是 ember_dragon 第 3 版（2026-12-23，就是 _test/ember_dragon_v3.glb 原样拷过来的；制作人嫌第 2 版“翅膀都不会动”）。
    // 新的：一对能张开、能扇的大翼（翼展约 16.7 米），能张开的嘴，9 段动作。身体、四条腿和跑步的步子沿用第 2 版，所以还是真实尺寸、脸朝 +Z、原点在四脚中间。
    // 攻击三段轮着来：咬 → 喷火 → 人立拍地。规则里出手那一步就结算伤害、没有前摇，所以每一段的结尾就是下一段的蓄力
    //（咬完抬头吸气，喷完人立起来，拍完缩起脖子；第一次出手用列表里的第 2 段，所以开场是咬），下一次出手正好落在蓄力之后；蓄力完没等到下一次出手，就用最后半秒收回站姿。三段都是 2.3 秒、出手间隔 1.8 秒：
    // 平时会被下一次出手接走，这是故意的。
    // 叠加：upper 是脖子和两只翅膀的共同上级。边跑边打 / 怒吼 / 挨打时，四条腿和躯干继续跑。
    // 首领换代时“一代比一代大、烧得更旺、头顶标签更高”不在这里配，见 assets/game/monster-view.ts（bossScale / bossLookLevel）和 model-monster-layer.ts（BOSS_HEAT_*）。
    'monster.ember_dragon': {
      file: 'monsters/ember_dragon.glb', runSpeed: 4.8, maxInstances: 1, labelHeight: 5.2,
      clips: { attack: ['attack_slam', 'attack_bite', 'attack_breath'] }, overlay: { root: 'upper', states: ['attack', 'hit', 'roar'] },
    },

    // ── 遗物和地上的散件。
    'prop.relic_pack': { file: 'props/relic_pack.glb', tints: [{ material: 'team_cloth', by: 'team' }] },
    'prop.loot_gear': {
      file: 'props/loot_gear.glb',
      tints: [
        { material: 'gear_metal', by: 'rarity-metal' },
        { material: 'gear_trim', by: 'rarity-trim' },
      ],
      gear: GEAR_SETS,
      // 注意：散件是不蒙皮的静态网格，不能借战士文件里的材质（那些是蒙皮用的），所以它有自己的两个材质和各 8 个染色。
      castShadow: false,
    },

    // ── 环境套件（每个文件里一个顶层节点 = 一种摆设）。哪个节点顶替哪种障碍 / 废墟的哪一段 / 地标的哪个构件 / 哪种小件、怎么对齐，在 assets/game/env-rules.ts。
    // 这里能写的只有 scale / yawDeg（整个文件做大了 / 转了时用，会乘到每一处摆放上）；offset 不起作用（节点在文件里摆在哪本来就不看），
    // castShadow 也不起作用（影子按摆设的种类定，写在 env-rules.ts 的节点登记上）。
    // 四套现在用的都是第 1 版（2026-12-22 接入，_test/ 里的 *_v1.glb 原样拷过来的）。顶层节点都不带位移、原点在底部、按米建模，所以不用写 scale / yawDeg。
    //  - 古林：文件里 11 个节点，用了 9 个（橡树 3、苔石 2、灌木 1、蕨 2、蘑菇 1），倒木和界碑先关着；
    //  - 原野：3 个节点全用（桦树 2、石冢 1）；立石、高草、栅栏、车轮推迟了，这一版文件里也没有；
    //  - 废堡：12 个节点全用（霜松 2、碎石 2、废墟部件 8）；
    //  - 王座：4 个节点全用（王座、宝藏堆、残拱、方尖碑）；地面裂纹推迟了，这一版文件里也没有；
    //  - 断崖：整套推迟，还没有文件，槽位一直是占位。
    // 逐个节点量到的尺寸和摆放倍数钉在 assets/game/__tests__/ 的 forest-kit / plains-kit / ruins-kit / throne-kit.test.ts，四套一起的两条预算钉在 all-kits-session.test.ts。
    // 再加套件或把贴图做大之前，先看 assets/build/engine-settings.ts：全部模型的贴图有一个“一次最多搬多少”的上限。
    'env.forest_kit': { file: 'env/forest_kit.glb' },
    'env.plains_kit': { file: 'env/plains_kit.glb' },
    'env.ruins_kit': { file: 'env/ruins_kit.glb' },
    'env.throne_landmark': { file: 'env/throne_landmark.glb' },
    'env.cliff_kit': { file: 'env/cliff_kit.glb' },
  },
};
