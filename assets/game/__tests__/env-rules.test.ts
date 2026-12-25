/**
 * 环境套件规则表（env-rules.ts）的自洽性：节点名都是规格里有的、每种障碍在每个环带都有候选、实体的账对得上、
 * 这个文件能被 Node 直接读（入库工具要用）。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MESH_ENTITY_BUDGET } from '../royale.pack.ts';
import {
  DECOR_MAX_HEIGHT, DECOR_RULES, ENTITIES_RESERVED_AFTER_ENV, ENTITIES_WORST_BEFORE_ENV, ENV_ENTITY_CAP, ENV_NODES, ENV_SLOTS, envNodeDef, envNodeEnabled, envRuleNodes,
  isEnvSlot, LANDMARK_MAX_HEIGHT, LANDMARK_MIN_SHRINK, LANDMARK_PLACEMENTS, PROP_MAX_HEIGHT, ROCK_RULES, RUIN_ALL_SECTIONS, RUIN_FLOOR, RUIN_RECIPES, RUIN_SECTIONS,
  RUIN_SMALL_RADIUS, ruinSectionBit, TREE_RULES,
} from '../env-rules.ts';
import { ARCH_COUNT, LANDMARK_PARTS, landmarkSpots, OBELISK_COUNT, THRONE_MAX_HEIGHT } from '../landmark-layout.ts';
import { MODEL_SLOT_IDS } from '../model-slots.ts';
import { SCENERY_MAX_HEIGHT } from '../scenery.ts';

/** docs/asset-list.md 第 3.5 节表里每个套件的节点名（一共 40 个）。规格改了节点名，这里和规则表要一起改。 */
const SPEC_NODES: Readonly<Record<string, readonly string[]>> = {
  'env.forest_kit': ['oak_a', 'oak_b', 'oak_c', 'fern_a', 'fern_b', 'bush_a', 'mossrock_a', 'mossrock_b', 'log_a', 'mushrooms_a', 'waystone_a'],
  'env.plains_kit': ['birch_a', 'birch_b', 'tallgrass_a', 'tallgrass_b', 'menhir_a', 'menhir_b', 'cairn_a', 'fence_a', 'cartwheel_a'],
  'env.ruins_kit': ['wall_straight_a', 'wall_corner_a', 'arch_a', 'tower_base_a', 'pillar_whole_a', 'pillar_broken_a', 'banner_a', 'brazier_a', 'frostpine_a', 'frostpine_b', 'rubble_a', 'rubble_b'],
  'env.throne_landmark': ['arch_ring_segment', 'throne', 'hoard', 'obelisk', 'floor_cracks'],
  'env.cliff_kit': ['cliff_segment_a', 'cliff_segment_b', 'cliff_rock_a'],
};

describe('环境套件的规则表', () => {
  it('五个槽位就是清单里那五个 env.*；规格里一共 40 个节点', () => {
    expect([...ENV_SLOTS]).toEqual(MODEL_SLOT_IDS.filter((id) => id.startsWith('env.')));
    expect(Object.keys(SPEC_NODES)).toEqual([...ENV_SLOTS]);
    expect(Object.values(SPEC_NODES).flat()).toHaveLength(40);
    expect(isEnvSlot('env.forest_kit')).toBe(true);
    expect(isEnvSlot('character.hero')).toBe(false);
  });

  it('登记的每个节点都在规格的名单里，没有重复；占地是正数或 bounds；限高不超过 5 米（只有地标的构件可以到 10 米）', () => {
    const seen = new Set<string>();
    for (const def of ENV_NODES) {
      expect(SPEC_NODES[def.slot], `${def.slot} ${def.node}`).toContain(def.node);
      expect(seen.has(`${def.slot}|${def.node}`)).toBe(false);
      seen.add(`${def.slot}|${def.node}`);
      if (def.footprint !== 'bounds') expect(def.footprint).toBeGreaterThan(0);
      // 规格：“摆设高度不超过 5 米（地标除外）”。地标全场一处、在首领场地以外，限高和占位王座是同一个数。
      expect(def.maxHeight ?? PROP_MAX_HEIGHT).toBeLessThanOrEqual(def.slot === 'env.throne_landmark' ? LANDMARK_MAX_HEIGHT : PROP_MAX_HEIGHT);
      expect(def.sink ?? 0).toBeGreaterThanOrEqual(0);
      expect(envNodeDef(def.slot, def.node)).toBe(def);
    }
    // 限高和占位模型是同一个数。
    expect(PROP_MAX_HEIGHT).toBe(SCENERY_MAX_HEIGHT);
    expect(LANDMARK_MAX_HEIGHT).toBe(THRONE_MAX_HEIGHT);
    // 小件（不挡路、没有碰撞）：限高 1 米、不投影子。
    for (const rule of DECOR_RULES) {
      const def = envNodeDef(rule.slot, rule.node)!;
      expect(def.maxHeight, rule.node).toBeLessThanOrEqual(DECOR_MAX_HEIGHT);
      expect(def.castShadow, rule.node).toBe(false);
    }
    expect(envNodeDef('env.forest_kit', 'no_such_node')).toBeNull();
    expect(envNodeEnabled('env.forest_kit', 'no_such_node')).toBe(false);
  });

  it('树和石头在三个环带各有候选，规则引用的节点都登记过；树手填占地、石头按包围盒量', () => {
    for (const [table, kind] of [[TREE_RULES, 'tree'], [ROCK_RULES, 'rock']] as const) {
      expect(table).toHaveLength(3);
      table.forEach((rules, ring) => {
        const live = rules.filter((rule) => envNodeEnabled(rule.slot, rule.node));
        expect(live.length, `${kind} 第 ${ring} 环`).toBeGreaterThan(0);
        for (const rule of rules) {
          const def = envNodeDef(rule.slot, rule.node);
          expect(def, `${rule.slot} ${rule.node}`).not.toBeNull();
          // 环带和套件一一对应：外环古林、中环原野、内环废堡。
          expect(rule.slot).toBe(ENV_SLOTS[ring]);
          expect(typeof def!.footprint === 'number').toBe(kind === 'tree');
          expect(def!.castShadow).toBe(true);
          expect(rule.minFill).toBeLessThanOrEqual(rule.fill);
          // 不鼓出碰撞圆。
          expect(rule.fill).toBeLessThanOrEqual(1);
        }
        // 不限半径的候选至少有一个：任何大小的障碍都选得到款。
        expect(live.some((rule) => rule.rMin === undefined && rule.rMax === undefined)).toBe(true);
      });
    }
    expect(TREE_RULES.map((rules) => rules.map((r) => r.node))).toEqual([['oak_a', 'oak_b', 'oak_c'], ['birch_a', 'birch_b'], ['frostpine_a', 'frostpine_b']]);
  });

  it('首版的取舍：中环石头只用石冢，立石的规则留着但节点是关的；沿路小件、高草、王座裂纹也是关的（规则都留着）；断崖整个没有', () => {
    expect(ROCK_RULES[1]!.filter((rule) => envNodeEnabled(rule.slot, rule.node)).map((rule) => rule.node)).toEqual(['cairn_a']);
    expect(ROCK_RULES[1]!.map((rule) => rule.node)).toEqual(['cairn_a', 'menhir_a', 'menhir_b']);
    const off = ENV_NODES.filter((def) => def.enabled === false).map((def) => def.node).sort();
    expect(off).toEqual(['cartwheel_a', 'fence_a', 'floor_cracks', 'log_a', 'menhir_a', 'menhir_b', 'tallgrass_a', 'tallgrass_b', 'waystone_a']);
    // 废墟配方 2 种、地标 4 类构件、小件 10 条规则（其中 6 条的节点关着：高草 2、沿路 4）。
    expect([RUIN_RECIPES.length, LANDMARK_PLACEMENTS.length, DECOR_RULES.length]).toEqual([2, 4, 10]);
    expect(DECOR_RULES.filter((rule) => !envNodeEnabled(rule.slot, rule.node)).map((rule) => rule.node)).toEqual(['tallgrass_a', 'tallgrass_b', 'log_a', 'waystone_a', 'fence_a', 'cartwheel_a']);
    expect(DECOR_RULES.filter((rule) => rule.replaces === 'path-side').every((rule) => !envNodeEnabled(rule.slot, rule.node))).toBe(true);
    // 断崖一圈本期不做：规则表里没有任何断崖的节点。
    expect(ENV_NODES.filter((def) => def.slot === 'env.cliff_kit')).toEqual([]);
  });

  it('每个套件“现在该有哪些节点”（入库工具按它报缺节点）：只有开着的、有规则在用的', () => {
    // 古林：橡树 3、苔石 2，加上小件 4（灌木、两种蕨、蘑菇）。
    expect(envRuleNodes('env.forest_kit')).toEqual(['oak_a', 'oak_b', 'oak_c', 'mossrock_a', 'mossrock_b', 'bush_a', 'fern_a', 'fern_b', 'mushrooms_a']);
    expect(envRuleNodes('env.plains_kit')).toEqual(['birch_a', 'birch_b', 'cairn_a']);
    // 废堡：霜松 2、碎石堆 2，加上废墟配方的 8 种部件——规格里这个套件的 12 个节点全用上了。
    expect(envRuleNodes('env.ruins_kit')).toEqual(['frostpine_a', 'frostpine_b', 'rubble_a', 'rubble_b', 'wall_straight_a', 'wall_corner_a', 'arch_a', 'pillar_broken_a', 'pillar_whole_a', 'banner_a', 'tower_base_a', 'brazier_a']);
    expect([...envRuleNodes('env.ruins_kit')].sort()).toEqual([...SPEC_NODES['env.ruins_kit']!].sort());
    expect(envRuleNodes('env.throne_landmark')).toEqual(['throne', 'hoard', 'arch_ring_segment', 'obelisk']);
    expect(envRuleNodes('env.cliff_kit')).toEqual([]);
    // 现在一共会用到 28 种节点（= 环境这条线最多新增 28 个实体）。
    expect(ENV_SLOTS.reduce((n, slot) => n + envRuleNodes(slot).length, 0)).toBe(28);
  });

  it('废墟配方：每种配方的各组把六个段落正好分完（不重不漏）；部件都是废堡套件里登记过的节点；位置在碰撞圆以内', () => {
    expect([...RUIN_SECTIONS]).toEqual(['wall', 'corner', 'arch', 'pillar', 'rubble', 'banner']);
    expect(RUIN_SECTIONS.map(ruinSectionBit)).toEqual([1, 2, 4, 8, 16, 32]);
    expect(RUIN_ALL_SECTIONS).toBe(63);
    expect(RUIN_RECIPES.map((recipe) => recipe.id)).toEqual(['remnant', 'tower']);
    for (const recipe of RUIN_RECIPES) {
      expect(recipe.weight).toBeGreaterThan(0);
      const covered = recipe.groups.flatMap((group) => group.replaces);
      expect([...covered].sort(), recipe.id).toEqual([...RUIN_SECTIONS].sort());
      for (const group of recipe.groups) {
        expect(group.parts.length).toBeGreaterThan(0);
        for (const part of group.parts) {
          const def = envNodeDef('env.ruins_kit', part.node);
          expect(def, part.node).not.toBeNull();
          // 废墟的部件都按包围盒量（按包围盒中心摆到配方给的位置上）。
          expect(def!.footprint).toBe('bounds');
          expect(Math.hypot(part.at[0], part.at[1]), part.node).toBeLessThan(0.7);
          // 大小只能写一种：按规格大小的倍数，或按占地对齐。
          expect(part.scale !== undefined && part.fill !== undefined).toBe(false);
        }
        // 每一组至少有一件开着的部件（不然这一组永远用不上）。
        expect(group.parts.some((part) => envNodeEnabled('env.ruins_kit', part.node))).toBe(true);
      }
    }
    // 地基高 0.28 米：部件立在它上面；小废墟（半径不到 1.6）不套配方，规则层生成的废墟都比它大。
    expect([RUIN_FLOOR, RUIN_SMALL_RADIUS]).toEqual([0.28, 1.6]);
  });

  it('地标：王座 1、宝藏堆 1、断拱 6、方尖碑 4，正好对上占位地标的 12 个构件；每一类的位置表够用', () => {
    expect(LANDMARK_PLACEMENTS.map((p) => [p.node, p.replaces, p.count])).toEqual([['throne', 'throne', 1], ['hoard', 'hoard', 1], ['arch_ring_segment', 'arch', ARCH_COUNT], ['obelisk', 'obelisk', OBELISK_COUNT]]);
    const parts = LANDMARK_PLACEMENTS.flatMap((p) => landmarkSpots(p.replaces).slice(0, p.count).map((spot) => spot.part));
    expect(parts).toEqual([...LANDMARK_PARTS]);
    expect(parts).toHaveLength(12);
    for (const p of LANDMARK_PLACEMENTS) expect(envNodeDef('env.throne_landmark', p.node)?.castShadow).toBe(true);
    expect(LANDMARK_MIN_SHRINK).toBe(0.55);
  });

  it('实体的账：一种节点至多一个实体，全部节点（连关着的）不超过上限；最坏 782 + 上限 + 后面还要到货的 28 ≤ 900', () => {
    expect(ENV_NODES.length).toBeLessThanOrEqual(ENV_ENTITY_CAP);
    // 规格一共 40 个节点：就算以后全部登记进来也在上限以内。
    expect(Object.values(SPEC_NODES).flat().length).toBeLessThanOrEqual(ENV_ENTITY_CAP);
    // 782 这个数（2026-12-25 战士第 4 版以前是 774）不是在这里量的：hero-session.test.ts 用等式把它和整机实测绑在一起（开局算出来正好是它，整局、展台的峰值也是它）。
    // 这一行只是让“有人改了常量”在这个文件里也看得见。
    expect(ENTITIES_WORST_BEFORE_ENV).toBe(782);
    // 靴子的乙、丙套 8 人 × 2 + 散件 12（武器、头盔、铠甲的乙丙套不留了：人人有职业，穿的是自己职业的那一套）。
    expect(ENTITIES_RESERVED_AFTER_ENV).toBe(8 * 2 + 12);
    expect(ENTITIES_WORST_BEFORE_ENV + ENV_ENTITY_CAP + ENTITIES_RESERVED_AFTER_ENV).toBeLessThanOrEqual(MESH_ENTITY_BUDGET);
    expect(MESH_ENTITY_BUDGET).toBe(900);
  });

  it('规则表能被 Node 直接读（不经过打包工具）：入库工具就是这样读它的', () => {
    // 文件里不能有 Node 擦不掉的写法，也不能引入引擎。
    const source = readFileSync('assets/game/env-rules.ts', 'utf8');
    expect(source).not.toMatch(/^\s*(export\s+)?(const\s+)?enum\s/m);
    expect(source).not.toMatch(/^\s*(export\s+)?namespace\s/m);
    expect(source).not.toMatch(/^import\s/m);
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', "const m = await import('./assets/game/env-rules.ts'); console.log(JSON.stringify(m.envRuleNodes('env.forest_kit')));"], { encoding: 'utf8', windowsHide: true });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim().split(/\r?\n/).pop()!)).toEqual(envRuleNodes('env.forest_kit'));
  });
});
