/**
 * 模型清单：每个“槽位”用哪个文件、怎么摆、动画叫什么、哪些材质要染色。
 * 这是给人改的文件（字段说明见同目录的 README.md 和 assets/game/model-slots.ts）。
 *
 * 平时不用改：美术按 docs/asset-list.md 的文件名把 glb 放进 assets/models/ 对应的子文件夹，
 * 再在项目根目录跑一次 `node tools/models-sync.mjs`，对应的槽位就会自动从占位模型换成美术模型。
 * 只有模型和约定不一样时才来这里改（比如导出时脸朝反了 → yawDeg: 180；做大了一倍 → scale: 0.5；
 * 动画叫别的名字 → clips 里写上）。
 */
import type { GearRule, ModelManifest } from '../game/model-slots.ts';

/** 三套装备造型：品质 0～2 用甲套（a），3～5 用乙套（b），6～7 用丙套（c）。 */
const GEAR_SETS: GearRule = {
  sets: ['a', 'b', 'c'],
  setFromRarity: [0, 3, 6],
  nodes: { weapon: 'weapon_{set}', helmet: 'helmet_{set}', armor: 'armor_{set}', boots: 'boots_{set}' },
};

export const MODEL_MANIFEST: ModelManifest = {
  version: 1,
  debug: {
    // 调试开关，默认关。改成 true 后 8 个战士会改用下面这个代码生成的测试小人（带骨骼、3 个动画、3 个材质），
    // 用来在真机上验证“导入 → 加载 → 播动画 → 染队伍色 → 显示 / 隐藏装备”整条路。验证完请改回 false。
    probeAsHero: false,
    probeFile: '_test/pipeline_probe.glb',
  },
  slots: {
    // ── 人类战士（8 个战士共用）。run 按 7 米 / 秒设计。
    'character.hero': {
      file: 'characters/hero_warrior.glb',
      runSpeed: 7,
      tints: [
        { material: 'team_cloth', by: 'team' },
        { material: 'gear_metal', by: 'rarity-metal' },
        { material: 'gear_trim', by: 'rarity-trim' },
      ],
      gear: GEAR_SETS,
      // 边跑边砍 / 边跑边挨打：腿继续跑，spine 往上播攻击 / 受击（骨架里必须有一根叫 spine 的骨骼）。
      overlay: { root: 'spine', states: ['attack', 'hit'] },
    },

    // ── 四种怪。maxInstances = 同时最多摆多少个带骨骼的模型，超过的那几只继续用占位模型（帧率保险）。
    'monster.thornling': { file: 'monsters/thornling.glb', runSpeed: 4.5, maxInstances: 40, clips: { attack: ['attack'] } },
    'monster.fangwolf': { file: 'monsters/fangwolf.glb', runSpeed: 6, maxInstances: 24, clips: { attack: ['attack'] } },
    // 棘妖和狼不叠加（扑咬是整身动作）；兽人和战士一样从 spine 往上叠加；古龙只有受击叠加在 neck 往上（咬和甩尾是整身动作）。
    'monster.orc_brute': { file: 'monsters/orc_brute.glb', runSpeed: 4.2, maxInstances: 12, clips: { attack: ['attack'] }, overlay: { root: 'spine', states: ['attack', 'hit'] } },
    'monster.ember_dragon': { file: 'monsters/ember_dragon.glb', runSpeed: 4.8, maxInstances: 1, clips: { attack: ['attack_bite', 'attack_tail'] }, overlay: { root: 'neck', states: ['hit'] } },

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

    // ── 环境套件（每个文件里一个顶层节点 = 一种摆设）。
    'env.forest_kit': { file: 'env/forest_kit.glb' },
    'env.plains_kit': { file: 'env/plains_kit.glb' },
    'env.ruins_kit': { file: 'env/ruins_kit.glb' },
    'env.throne_landmark': { file: 'env/throne_landmark.glb' },
    'env.cliff_kit': { file: 'env/cliff_kit.glb' },
  },
};
