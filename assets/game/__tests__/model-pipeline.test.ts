/**
 * 模型入库管线的测试。用的是一个真的模型文件：assets/models/_test/pipeline_probe.glb
 *（tools/make-probe-glb.mjs 用代码生成：6 根骨骼、4 个网格（都是蒙皮的；武器和头盔各带 gear_metal + gear_trim 两个材质位）、4 个材质、5 张贴图、3 个动画），它已经用引擎的
 * `forgeax asset import` 真的导入过（旁边的 .meta.json 和 assets/models/imported.generated.ts 就是导入的产物）。
 *
 * 分四层：
 *  1. 清单 / 索引（纯数据）：默认全部是占位模型；调试开关打开后战士槽位指向测试模型；缺什么会列出来；
 *  2. 动画状态（纯函数）：九种状态各找哪个片段、缺片段时怎么退、交叉淡入淡出；
 *  3. 索引和真实文件对得上：用引擎自己的 glTF 解析器读这个 glb，节点 / 动画 / 材质的名字和索引里的一致；
 *  4. 运行时（真的引擎 World，没有渲染器）：模型实例化出来、动画播放器真的把骨骼摆动了、队伍色和品质色真的换了材质、
 *     装备节点按品质显示 / 隐藏、占位木偶被藏起来、拆除后不漏资产；怪物池子有上限；散件借网格。
 *
 * 这里证明不了的（要靠真机构建 + 无界面截图）：构建时把 glb 烘成资源包、运行时按资产编号从资源包加载、
 * 蒙皮在显卡上的实际变形、贴图和染色相乘后的样子、帧率。第 4 层用的是 glb-memory-source.ts 的内存加载器。
 */
import { animationPlugin, AnimationPlayer } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { parseGlb } from '@forgeax/engine/gltf';
import { validateProducerContract } from '@forgeax/engine/pack';
import { MeshFilter, MeshRenderer, renderComponentsPlugin, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { BOSS_TIER, MONSTER_TIERS, monsterTierSlot } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import type { MatchState } from '../../sim/types.ts';
import { ActorView } from '../actor-view.ts';
import { ANIM_STATES, BLEND_SECONDS, buildClipTable, ClipDriver, missingStates, oneShotSeconds, pickAnimState, type AnimFacts } from '../clip-map.ts';
import { LootView } from '../loot-view.ts';
import { createMaterials } from '../materials.ts';
import { HERO_DEATH_LINGER } from '../model-hero-layer.ts';
import { acquireModelRegistry, ModelRegistry, tintColor } from '../model-registry.ts';
import { gearNodeFor, manifestFiles, MODEL_SLOT_IDS, MODEL_TRIAL_DIR, MONSTER_TIER_SLOTS, planModelSync, resolveSlot, slotReport, staleSourceOverrideKeys, type GearRule, type ModelManifest, type ModelSyncCandidate } from '../model-slots.ts';
import { MonsterView } from '../monster-view.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { newItem, placeLoot } from './loot-fixtures.ts';

const PROBE = '_test/pipeline_probe.glb';
const PROBE_PATH = `assets/models/${PROBE}`;
const DT = 1 / 60;
const probeBytes = (): Uint8Array => new Uint8Array(readFileSync(PROBE_PATH));

/**
 * 已经交了正式模型的槽位（顺序和 MODEL_SLOT_IDS 一样）。每交一个新模型（放进 assets/models/ 并入库）就在这里加一项。
 * character.hero 是 2026-12-16 接进来的 hero_warrior 第 2 版（身体 + 队伍布 + 甲套装备 4 件 + 6 段动作，专门的测试在 hero-warrior.test.ts）。
 * monster.ember_dragon 是同一天接进来的 ember_dragon 第 2 版（首领，5 段动作，专门的测试在 ember-dragon.test.ts）。
 */
const DELIVERED_SLOTS: readonly string[] = ['character.hero', 'monster.thornling', 'monster.ember_dragon'];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

describe('清单和索引', () => {
  it('默认：调试开关是关的，只有已经交了模型的槽位用美术模型（现在是战士、棘妖和首领古龙），其余都是占位模型', () => {
    expect(MODEL_MANIFEST.debug.probeAsHero).toBe(false);
    const rows = slotReport(MODEL_MANIFEST, IMPORTED_MODELS);
    expect(rows.map((r) => r.id)).toEqual([...MODEL_SLOT_IDS]);
    expect(rows.filter((r) => r.use === 'model').map((r) => r.id)).toEqual([...DELIVERED_SLOTS]);
    expect(rows.filter((r) => r.use !== 'model').every((r) => r.use === 'placeholder')).toBe(true);
  });

  it('棘妖：模型已导入，5 段动作的名字和清单对得上，没有缺项', () => {
    const slot = resolveSlot('monster.thornling', MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect(slot.file).toBe('monsters/thornling.glb');
    expect(Object.keys(slot.clips).sort()).toEqual(['attack', 'death', 'hit', 'idle', 'run']);
    expect(slot.issues).toEqual([]);
    expect(slot.runSpeed).toBe(4.5);
    expect(slot.maxInstances).toBe(40);
  });

  it('怪物档位 → 槽位：五档普通怪 + 首领各有自己的槽位（下标 = 档位 - 1），首领在最后；两档新怪的槽位现在是空的', () => {
    expect(MONSTER_TIER_SLOTS).toEqual(['monster.thornling', 'monster.fangwolf', 'monster.orc_brute', 'monster.ember_dragonkin', 'monster.ember_guard', 'monster.ember_dragon']);
    expect(MONSTER_TIER_SLOTS).toHaveLength(MONSTER_TIERS.length);
    expect(new Set(MONSTER_TIER_SLOTS).size).toBe(BOSS_TIER);
    for (let tier = 1; tier <= BOSS_TIER; tier += 1) expect(monsterTierSlot(tier, MONSTER_TIER_SLOTS.length)).toBe(tier - 1);
    expect(MONSTER_TIER_SLOTS[BOSS_TIER - 1]).toBe('monster.ember_dragon');
    // 棘妖的模型照旧在第 1 档；新两档没有文件，用占位造型（不会被画成别的怪）。
    expect(resolveSlot(MONSTER_TIER_SLOTS[0]!, MODEL_MANIFEST, IMPORTED_MODELS)?.maxInstances).toBe(40);
    expect(resolveSlot('monster.ember_dragonkin', MODEL_MANIFEST, IMPORTED_MODELS)).toBeNull();
    expect(resolveSlot('monster.ember_guard', MODEL_MANIFEST, IMPORTED_MODELS)).toBeNull();
  });

  it('清单里的文件名：docs/asset-list.md 第 2.1 节的 12 个正式文件，加上两档新怪（烬鳞龙裔 / 烬冠禁卫，美术还没立项，文件名先占着）', () => {
    expect(MODEL_SLOT_IDS.map((id) => MODEL_MANIFEST.slots[id].file).sort()).toEqual([
      'characters/hero_warrior.glb',
      'env/cliff_kit.glb', 'env/forest_kit.glb', 'env/plains_kit.glb', 'env/ruins_kit.glb', 'env/throne_landmark.glb',
      'monsters/ember_dragon.glb', 'monsters/ember_dragonkin.glb', 'monsters/ember_guard.glb', 'monsters/fangwolf.glb', 'monsters/orc_brute.glb', 'monsters/thornling.glb',
      'props/loot_gear.glb', 'props/relic_pack.glb',
    ]);
  });

  it('调试开关打开：战士槽位改用测试模型，并列出它比正式模型少的东西', () => {
    const manifest: ModelManifest = { ...MODEL_MANIFEST, debug: { ...MODEL_MANIFEST.debug, probeAsHero: true } };
    const hero = resolveSlot('character.hero', manifest, IMPORTED_MODELS)!;
    expect(hero.file).toBe(PROBE);
    expect(hero.scene).toMatch(/^[0-9a-f-]{36}$/);
    expect(Object.keys(hero.clips).sort()).toEqual(['attack_1', 'idle', 'run']);
    expect(hero.runSpeed).toBe(7);
    // 测试模型只有甲套的武器和头盔：能用，但要说清楚缺什么。三种要染色的材质和上半身叠加用的 spine 骨骼都在。
    expect(hero.issues.filter((i) => i.startsWith('缺材质'))).toEqual([]);
    expect(hero.issues.filter((i) => i.startsWith('缺骨骼'))).toEqual([]);
    expect(hero.issues).toContain('缺装备节点 armor_a');
    expect(hero.issues).toContain('缺装备节点 helmet_b');
    expect(hero.issues).not.toContain('缺装备节点 weapon_a');
    expect(hero.issues).not.toContain('缺装备节点 helmet_a');
    expect(hero.overlay).toEqual({ root: 'spine', states: ['attack', 'hit'] });
    // 正式文件（hero_warrior 第 2 版）已经按约定做了：米、小写的 spine、三种染色材质——这几项测试小人和正式文件用的是清单里同一份写法。
    expect(hero.scale).toBe(1);
    expect(hero.tints.map((t) => t.by)).toEqual(['team', 'rarity-metal', 'rarity-trim']);
    const real = resolveSlot('character.hero', MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect([real.file, real.scale, real.overlay?.root]).toEqual(['characters/hero_warrior.glb', 1, 'spine']);
    expect(real.tints).toEqual(hero.tints);
    expect(real.gear).toEqual(hero.gear);
    // 只剩一处迁就：正式文件的 run 还是慢跑的步幅（runSpeed 4.3，怎么量的见 hero-warrior.test.ts“跑步的步幅”），不能套到按 7 米 / 秒做的测试小人身上——
    // 调试开关打开时换成 debug.probeSlot 里的约定值（上面量到的 7）。关掉开关看到的才是清单里给正式文件写的那一份。
    expect(MODEL_MANIFEST.debug.probeSlot).toEqual({ runSpeed: 7 });
    expect(real.runSpeed).toBe(4.3);
    // 清单里写了 overlay 但骨架里没有那根骨骼：列出来（上半身叠加不生效，按整身播）。
    const noSpine = resolveSlot('character.hero', { ...manifest, debug: { ...manifest.debug, probeSlot: { ...manifest.debug.probeSlot, overlay: { root: 'chest', states: ['attack'] } } } }, IMPORTED_MODELS)!;
    expect(noSpine.issues).toContain('缺骨骼 chest（上半身叠加不生效，攻击 / 受击按整身播）');
    // 其他槽位不受影响：棘妖还是用它自己的文件，没交模型的狼还是没有模型。
    expect(resolveSlot('monster.thornling', manifest, IMPORTED_MODELS)?.file).toBe('monsters/thornling.glb');
    expect(resolveSlot('monster.fangwolf', manifest, IMPORTED_MODELS)).toBeNull();
  });

  it('文件放进来并导入之后槽位自动切到美术模型；enabled = false 可以停用', () => {
    const imported = { ...IMPORTED_MODELS, 'monsters/thornling.glb': IMPORTED_MODELS[PROBE]! };
    expect(resolveSlot('monster.thornling', MODEL_MANIFEST, imported)?.maxInstances).toBe(40);
    const off: ModelManifest = { ...MODEL_MANIFEST, slots: { ...MODEL_MANIFEST.slots, 'monster.thornling': { ...MODEL_MANIFEST.slots['monster.thornling'], enabled: false } } };
    expect(resolveSlot('monster.thornling', off, imported)).toBeNull();
    expect(slotReport(off, imported).find((r) => r.id === 'monster.thornling')?.reason).toContain('enabled');
  });

  it('装备：品质 0～2 用甲套、3～5 乙套、6～7 丙套；该用的那一套还没交就退到低一套；没穿不显示', () => {
    const rule: GearRule = MODEL_MANIFEST.slots['character.hero'].gear!;
    const all = () => true;
    expect([0, 2, 3, 5, 6, 7].map((r) => gearNodeFor(rule, 'weapon', r, all))).toEqual(['weapon_a', 'weapon_a', 'weapon_b', 'weapon_b', 'weapon_c', 'weapon_c']);
    expect(gearNodeFor(rule, 'helmet', 4, all)).toBe('helmet_b');
    expect(gearNodeFor(rule, 'armor', -1, all)).toBeNull();
    const onlyA = (name: string) => name.endsWith('_a');
    expect(gearNodeFor(rule, 'boots', 7, onlyA)).toBe('boots_a');
    expect(gearNodeFor(rule, 'boots', 7, () => false)).toBeNull();
  });
});

describe('动画状态', () => {
  const calm: AnimFacts = { deadFor: -1, stunned: false, looting: false, whirlAge: 9, attackAge: 9, hitAge: 9, dashing: false, moveSpeed: 0 };
  const full = buildClipTable(
    ['idle', 'run', 'attack_1', 'attack_2', 'skill_dash', 'skill_whirl', 'hit', 'stun', 'loot_in', 'loot_loop', 'death'].map((name) => ({
      name,
      duration: { idle: 2, run: 0.6, attack_1: 0.5, attack_2: 0.5, skill_dash: 0.25, skill_whirl: 0.6, hit: 0.3, stun: 1, loot_in: 0.3, loot_loop: 1.2, death: 1.2 }[name]!,
    })),
  );
  const probe = buildClipTable([{ name: 'idle', duration: 1 }, { name: 'run', duration: 0.6 }, { name: 'attack_1', duration: 0.5 }]);
  const nameOf = (table: typeof full, i: number) => (i < 0 ? null : table.clips[i]!.name);

  it('正式战士的 11 个片段覆盖全部九种状态；测试模型缺 6 种', () => {
    expect(missingStates(full)).toEqual([]);
    expect(missingStates(probe)).toEqual(['hit', 'death', 'dash', 'whirlwind', 'loot', 'stun']);
    expect(ANIM_STATES.length).toBe(9);
  });

  it('优先级：倒地 > 眩晕 > 搜刮 > 回旋斩 > 突进 > 攻击 > 受击 > 跑 > 站', () => {
    const everything: AnimFacts = { deadFor: 0.1, stunned: true, looting: true, whirlAge: 0.1, attackAge: 0.1, hitAge: 0.1, dashing: true, moveSpeed: 6 };
    const order: [Partial<AnimFacts>, string][] = [
      [{}, 'death'], [{ deadFor: -1 }, 'stun'], [{ stunned: false }, 'loot'], [{ looting: false }, 'whirlwind'], [{ whirlAge: 9 }, 'dash'],
      [{ dashing: false }, 'attack'], [{ attackAge: 9 }, 'hit'], [{ hitAge: 9 }, 'run'], [{ moveSpeed: 0 }, 'idle'],
    ];
    let facts = everything;
    for (const [change, expected] of order) {
      facts = { ...facts, ...change };
      expect(pickAnimState(facts, full).state).toBe(expected);
    }
    // 攻击动作按片段的时长算：0.5 秒的片段播完就回到站 / 跑。
    expect(pickAnimState({ ...calm, attackAge: 0.49 }, full).state).toBe('attack');
    expect(pickAnimState({ ...calm, attackAge: 0.51 }, full).state).toBe('idle');
    // 没有 hit 片段时不进 hit（不打断跑步循环）。
    expect(pickAnimState({ ...calm, hitAge: 0.05, moveSpeed: 6 }, probe).state).toBe('run');
    expect(oneShotSeconds(probe, 'death')).toBe(0.7);
    expect(oneShotSeconds(full, 'death')).toBe(1.2);
  });

  it('两个攻击片段轮换；一次性动作停在最后一帧；循环动作按时长回绕；跑步按速度倍数加快', () => {
    const driver = new ClipDriver(full);
    expect(nameOf(full, driver.step({ state: 'attack', age: 0.1, base: 'idle' }, DT, 1, 0).clip)).toBe('attack_1');
    expect(nameOf(full, driver.step({ state: 'attack', age: 0.1, base: 'idle' }, DT, 1, 1).clip)).toBe('attack_2');
    const death = driver.step({ state: 'death', age: 5, base: 'idle' }, DT).clip;
    expect(nameOf(full, death)).toBe('death');
    expect(driver.times[death]).toBeCloseTo(1.2, 2);
    expect(driver.times[death]).toBeLessThan(1.2);
    const slow = new ClipDriver(full), fast = new ClipDriver(full);
    let runIndex = -1;
    for (let i = 0; i < 30; i += 1) {
      runIndex = slow.step({ state: 'run', age: -1, base: 'run' }, DT, 1).clip;
      fast.step({ state: 'run', age: -1, base: 'run' }, DT, 1.5);
    }
    expect(slow.times[runIndex]).toBeCloseTo(0.5, 5);
    expect(fast.times[runIndex]).toBeCloseTo(0.75 - 0.6, 5);
  });

  it('搜刮：先播 loot_in，再循环 loot_loop', () => {
    const driver = new ClipDriver(full);
    expect(nameOf(full, driver.step({ state: 'loot', age: -1, base: 'idle' }, DT).clip)).toBe('loot_in');
    let clip = -1;
    for (let i = 0; i < 30; i += 1) clip = driver.step({ state: 'loot', age: -1, base: 'idle' }, DT).clip;
    expect(nameOf(full, clip)).toBe('loot_loop');
    expect(driver.times[clip]).toBeCloseTo(0.5 - 0.3, 5);
  });

  it('状态切换是交叉淡入淡出：权重之和恒为 1，约 0.1 秒换完；第一帧直接到位', () => {
    const driver = new ClipDriver(full);
    const idle = driver.step({ state: 'idle', age: -1, base: 'idle' }, DT).clip;
    expect(driver.weights[idle]).toBe(1);
    const run = driver.step({ state: 'run', age: -1, base: 'run' }, DT).clip;
    expect(driver.weights[run]).toBeGreaterThan(0);
    expect(driver.weights[run]).toBeLessThan(1);
    expect(driver.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    for (let i = 0; i < Math.ceil(BLEND_SECONDS / DT) + 1; i += 1) driver.step({ state: 'run', age: -1, base: 'run' }, DT);
    expect(driver.weights[run]).toBe(1);
    expect(driver.weights[idle]).toBe(0);
  });

  it('上半身叠加：边跑边砍时 run 和 attack 同时满权重（各管半身）；站着砍、或没给 overlay 时仍是整身切换', () => {
    const run = full.byState.run[0]!, attack = full.byState.attack[0]!, hit = full.byState.hit[0]!;
    const moving = { ...calm, moveSpeed: 7 };
    const driver = new ClipDriver(full);
    for (let i = 0; i < 20; i += 1) driver.step(pickAnimState(moving, full), DT);
    expect(driver.overlayClip).toBe(-1);
    // 跑着出手：两个片段各占一半权重（归一化以后），遮罩决定谁管哪些骨骼；run 的时间继续往前走。
    const before = driver.times[run]!;
    let result = driver.step(pickAnimState({ ...moving, attackAge: 0.02 }, full), DT, 1, 0, ['attack', 'hit']);
    for (let i = 1; i < 8; i += 1) result = driver.step(pickAnimState({ ...moving, attackAge: 0.02 + i * DT }, full), DT, 1, 0, ['attack', 'hit']);
    expect(result).toMatchObject({ clip: attack, under: run });
    expect([driver.overlayClip, driver.underClip]).toEqual([attack, run]);
    expect(driver.weights[attack]).toBeCloseTo(0.5, 5);
    expect(driver.weights[run]).toBeCloseTo(0.5, 5);
    expect(driver.times[run]).not.toBe(before);
    expect(driver.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    // 跑着挨打同理。
    const hurt = new ClipDriver(full);
    hurt.step(pickAnimState(moving, full), DT);
    expect(hurt.step(pickAnimState({ ...moving, hitAge: 0.05 }, full), DT, 1, 0, ['attack', 'hit'])).toMatchObject({ clip: hit, under: run });
    // 攻击结束：回到 run，叠加解除。
    for (let i = 0; i < 10; i += 1) driver.step(pickAnimState(moving, full), DT, 1, 0, ['attack', 'hit']);
    expect([driver.overlayClip, driver.underClip]).toEqual([-1, -1]);
    expect(driver.weights[run]).toBeCloseTo(1, 5);
    // 站着出手：整身播攻击。没给 overlay（棘妖、狼）：跑着出手也是整身切换。回旋斩不在 overlay 里：整身。
    expect(new ClipDriver(full).step(pickAnimState({ ...calm, attackAge: 0.02 }, full), DT, 1, 0, ['attack', 'hit'])).toMatchObject({ clip: attack, under: -1 });
    expect(new ClipDriver(full).step(pickAnimState({ ...moving, attackAge: 0.02 }, full), DT)).toMatchObject({ clip: attack, under: -1 });
    expect(new ClipDriver(full).step(pickAnimState({ ...moving, whirlAge: 0.02 }, full), DT, 1, 0, ['attack', 'hit']).under).toBe(-1);
    // 测试模型没有 hit 片段：受击走退路（保持跑），不算叠加。
    expect(new ClipDriver(probe).step(pickAnimState({ ...moving, hitAge: 0.05 }, probe), DT, 1, 0, ['attack', 'hit']).under).toBe(-1);
  });

  it('缺片段时的退路：回旋斩借攻击片段；突进用跑；眩晕 / 搜刮用站；倒地停在站姿并要求代码放倒', () => {
    const driver = new ClipDriver(probe);
    const step = (state: (typeof ANIM_STATES)[number], base: 'idle' | 'run' = 'idle') => driver.step({ state, age: 0.1, base }, DT);
    expect(nameOf(probe, step('whirlwind').clip)).toBe('attack_1');
    expect(step('whirlwind').codeSpin).toBe(false);
    expect(nameOf(probe, step('dash', 'run').clip)).toBe('run');
    expect(nameOf(probe, step('stun').clip)).toBe('idle');
    expect(nameOf(probe, step('loot').clip)).toBe('idle');
    expect(nameOf(probe, step('hit', 'run').clip)).toBe('run');
    const death = step('death');
    expect(nameOf(probe, death.clip)).toBe('idle');
    expect(death.codeTilt).toBe(true);
    // 连攻击片段都没有：回旋斩保持站 / 跑，由代码转圈；一个片段都没有：什么都不播。
    const bare = new ClipDriver(buildClipTable([{ name: 'idle', duration: 1 }]));
    const whirl = bare.step({ state: 'whirlwind', age: 0.1, base: 'run' }, DT);
    expect(whirl.codeSpin).toBe(true);
    expect(whirl.clip).toBe(0);
    expect(new ClipDriver(buildClipTable([])).step({ state: 'run', age: -1, base: 'run' }, DT).clip).toBe(-1);
  });

  it('清单里可以给某个槽位改片段名：古龙现在只登记了“咬”（甩尾还没做）；登记两个就轮换着播', () => {
    const clips = [{ name: 'idle', duration: 3 }, { name: 'attack_bite', duration: 1 }, { name: 'attack_tail', duration: 1.2 }];
    // 现在的清单：攻击只有 attack_bite。就算文件里有 attack_tail，没登记也不会播。
    expect(MODEL_MANIFEST.slots['monster.ember_dragon'].clips).toEqual({ attack: ['attack_bite'] });
    const now = buildClipTable(clips, MODEL_MANIFEST.slots['monster.ember_dragon'].clips);
    expect(now.byState.attack.map((i) => now.clips[i]!.name)).toEqual(['attack_bite']);
    expect(oneShotSeconds(now, 'attack')).toBe(1);
    // 甩尾做好以后把清单改成两个：咬和甩尾轮换，时长按长的那个算。
    const both = buildClipTable(clips, { attack: ['attack_bite', 'attack_tail'] });
    expect(both.byState.attack.map((i) => both.clips[i]!.name)).toEqual(['attack_bite', 'attack_tail']);
    expect(oneShotSeconds(both, 'attack')).toBe(1.2);
  });
});

describe('入库工具的规则：试验区 _test/ 里的文件默认不入库', () => {
  /** 2026-12-16 这一天 assets/models/ 里的样子：4 个导入过的，加上试验区里 13 个没导入过的原件 / 中间稿 / 待审件。 */
  const RAW_TRIAL = [
    '_test/ember_dragon_v1.glb', '_test/ember_dragon_v2.glb', '_test/gear_armor_a_v1.glb', '_test/gear_boots_a_single_v1.glb',
    '_test/gear_helmet_a_v1.glb', '_test/gear_weapon_a_v1.glb', '_test/hero_warrior_body_v1.glb', '_test/hero_warrior_gear_a_placement_draft.glb',
    '_test/hero_warrior_v2.glb', '_test/team_cape_v1.glb', '_test/team_shield_l_v1.glb', '_test/thornling_pilot.glb', '_test/thornling_v2.glb',
  ];
  const DONE = ['_test/pipeline_probe.glb', 'characters/hero_warrior.glb', 'monsters/ember_dragon.glb', 'monsters/thornling.glb'];
  const today = (): ModelSyncCandidate[] => [
    ...RAW_TRIAL.map((file) => ({ file, hasMeta: false, newerThanMeta: false })),
    ...DONE.map((file) => ({ file, hasMeta: true, newerThanMeta: false })),
  ];

  it('清单里点了名的文件：各槽位的文件 + 调试用的测试小人；试验区里只有测试小人被点名', () => {
    const files = manifestFiles(MODEL_MANIFEST);
    expect(files).toContain('monsters/ember_dragon.glb');
    expect(files).toContain('characters/hero_warrior.glb');
    expect(files.filter((f) => f.startsWith(MODEL_TRIAL_DIR))).toEqual([PROBE]);
    expect(files).toHaveLength(MODEL_SLOT_IDS.length + 1);
  });

  it('什么都没变时：一个都不导入，试验区里 13 个原件全部跳过', () => {
    const plan = planModelSync(today(), MODEL_MANIFEST);
    expect(plan.toImport).toEqual([]);
    expect(RAW_TRIAL).toHaveLength(13);
    expect(plan.skippedTrial).toEqual([...RAW_TRIAL].sort());
  });

  it('美术交来狼的模型（放进 monsters/）：只导入狼，试验区里的原件一个都不碰', () => {
    const plan = planModelSync([...today(), { file: 'monsters/fangwolf.glb', hasMeta: false, newerThanMeta: false }], MODEL_MANIFEST);
    expect(plan.toImport).toEqual(['monsters/fangwolf.glb']);
    expect(plan.skippedTrial).toHaveLength(RAW_TRIAL.length);
  });

  it('覆盖了已经入库的文件（模型比 .meta.json 新）：重新导入它；--all = 导入过的和正式文件夹里的全部重来，试验件照样跳过', () => {
    const files = today().map((c) => (c.file === 'monsters/ember_dragon.glb' ? { ...c, newerThanMeta: true } : c));
    expect(planModelSync(files, MODEL_MANIFEST).toImport).toEqual(['monsters/ember_dragon.glb']);
    const all = planModelSync(today(), MODEL_MANIFEST, { all: true });
    expect(all.toImport).toEqual([...DONE].sort());
    expect(all.skippedTrial).toHaveLength(RAW_TRIAL.length);
  });

  it('试验件要入库得点名：写在命令后面，或者写进清单（debug.probeFile）；导入过一次以后就跟着正常更新', () => {
    const rig: ModelSyncCandidate = { file: '_test/rig_test.glb', hasMeta: false, newerThanMeta: false };
    // 没点名：跳过。
    expect(planModelSync([...today(), rig], MODEL_MANIFEST).skippedTrial).toContain(rig.file);
    // 命令后面点名：只多导入它一个。
    const named = planModelSync([...today(), rig], MODEL_MANIFEST, { named: [rig.file] });
    expect(named.toImport).toEqual([rig.file]);
    expect(named.skippedTrial).toHaveLength(RAW_TRIAL.length);
    // 清单里把测试模型指给它：也算点名。
    const manifest: ModelManifest = { ...MODEL_MANIFEST, debug: { ...MODEL_MANIFEST.debug, probeFile: rig.file } };
    expect(planModelSync([...today(), rig], manifest).toImport).toEqual([rig.file]);
    // 导入过了（有 .meta.json）：不用再点名，美术覆盖以后会重新导入。
    expect(planModelSync([...today(), { ...rig, hasMeta: true, newerThanMeta: true }], MODEL_MANIFEST).toImport).toEqual([rig.file]);
    expect(planModelSync([...today(), { ...rig, hasMeta: true, newerThanMeta: false }], MODEL_MANIFEST).toImport).toEqual([]);
  });

  it('现在磁盘上的样子：试验区里没导入过的 glb，没有一个被清单点名（所以直接跑入库工具不会把它们带进游戏包）', () => {
    const dir = 'assets/models/_test';
    const raw = readdirSync(dir).filter((name) => name.endsWith('.glb') && !existsSync(`${dir}/${name}.meta.json`)).map((name) => `${MODEL_TRIAL_DIR}${name}`);
    const plan = planModelSync(raw.map((file) => ({ file, hasMeta: false, newerThanMeta: false })), MODEL_MANIFEST);
    expect(plan.toImport).toEqual([]);
    expect(plan.skippedTrial).toEqual([...raw].sort());
  });
});

/** assets/models/ 下（含子文件夹）全部的导入登记文件。 */
function allMetaFiles(dir = 'assets/models'): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...allMetaFiles(`${dir}/${entry.name}`));
    else if (entry.name.endsWith('.meta.json')) out.push(`${dir}/${entry.name}`);
  }
  return out.sort();
}

describe('导入登记文件（.meta.json）能过引擎构建时的检查', () => {
  it('过期的覆盖项：sourceOverrides 里有、subAssets 里没有的键会被认出来（覆盖同名模型、网格改了名以后就会留下这种键）', () => {
    // 战士从第 1 版（网格没名字，键是 "mesh"）换成第 2 版（6 个有名字的网格）以后，登记文件里真的出现过这种情况。
    const meta = {
      sourceOverrides: { mesh: { materialSlots: [] }, 'mesh:body': { materialSlots: [] }, 'mesh:team': { materialSlots: [] } },
      subAssets: [{ sourceKey: 'mesh:body' }, { sourceKey: 'mesh:team' }, { sourceKey: 'material:body' }, {}],
    };
    expect(staleSourceOverrideKeys(meta)).toEqual(['mesh']);
    // 引擎自己的检查（构建时资源扫描器用的同一个函数）对这种登记文件的判决：不合格。
    const verdict = validateProducerContract({ kind: 'external-asset-package', schemaVersion: 1, importer: 'gltf', source: 'x.glb', importSettings: {}, ...meta, subAssets: [{ guid: '01a27dac-ffab-7d47-9eec-201906955681', kind: 'mesh', sourceKey: 'mesh:body' }] }) as { ok: boolean; error?: { code?: string } };
    expect(verdict.ok).toBe(false);
    // 干净的、没有覆盖项的、覆盖项写错类型的：都不算过期。
    expect(staleSourceOverrideKeys({ sourceOverrides: { 'mesh:body': {} }, subAssets: [{ sourceKey: 'mesh:body' }] })).toEqual([]);
    expect(staleSourceOverrideKeys({ subAssets: [{ sourceKey: 'mesh:body' }] })).toEqual([]);
    expect(staleSourceOverrideKeys({ sourceOverrides: null, subAssets: null })).toEqual([]);
    // 一个子资产都没有登记时，所有覆盖项都是孤儿。
    expect(staleSourceOverrideKeys({ sourceOverrides: { b: {}, a: {} } })).toEqual(['a', 'b']);
  });

  it('磁盘上每一个登记文件：没有过期的覆盖项，并且引擎构建时用的那道检查（validateProducerContract）判它合格', () => {
    // 这道检查不过的话：`forgeax asset import`、入库工具的 --check、类型检查和别的测试全都发现不了（测试用的是内存加载器，不经过资源包），
    // 但构建时这个模型的全部资产会被整个拒收——严格模式下构建失败，宽容模式下模型进不了游戏包、运行时退回占位模型。
    const files = allMetaFiles();
    // 已经入库的至少有：测试小人、战士、棘妖、古龙。
    expect(files.length).toBeGreaterThanOrEqual(4);
    expect(files).toContain('assets/models/characters/hero_warrior.glb.meta.json');
    const bad: string[] = [];
    for (const file of files) {
      const meta = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      const stale = staleSourceOverrideKeys(meta);
      const verdict = validateProducerContract(meta) as { ok: boolean; error?: { code?: string; actual?: unknown } };
      if (stale.length > 0 || !verdict.ok) bad.push(`${file}: 过期的覆盖项 [${stale.join(', ')}]；引擎判决 ${verdict.ok ? '合格' : `${verdict.error?.code} (${String(verdict.error?.actual)})`}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('索引和真实文件对得上', () => {
  it('测试模型和它的导入登记都在，索引里的编号就是登记文件里的编号', () => {
    expect(existsSync(PROBE_PATH)).toBe(true);
    const meta = JSON.parse(readFileSync(`${PROBE_PATH}.meta.json`, 'utf8')) as { importer: string; subAssets: { kind: string; name?: string; guid: string }[] };
    const entry = IMPORTED_MODELS[PROBE]!;
    expect(meta.importer).toBe('gltf');
    expect(entry.scene).toBe(meta.subAssets.find((s) => s.kind === 'scene')!.guid);
    for (const kind of ['animation-clip', 'material'] as const) {
      const expected = Object.fromEntries(meta.subAssets.filter((s) => s.kind === kind).map((s) => [s.name, s.guid]));
      expect(kind === 'material' ? entry.materials : entry.clips).toEqual(expected);
    }
    expect(meta.subAssets.filter((s) => s.kind === 'skeleton').length).toBe(1);
    // 底色 × 4（身体 / 队伍布 / 金属 / 镶边）+ 镶边的自发光图。
    expect(meta.subAssets.filter((s) => s.kind === 'texture').length).toBe(5);
    // 武器和头盔各有两个材质（两个图元），引擎把每个节点并成一个带两个材质位的网格：一共 4 个网格，不是 6 个。
    expect(meta.subAssets.filter((s) => s.kind === 'mesh').length).toBe(4);
  });

  it('用引擎的 glTF 解析器读这个 glb：节点、骨骼、动画、材质和索引一致', async () => {
    const bytes = probeBytes();
    const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, PROBE);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const doc = parsed.value as unknown as {
      nodes: { name: string }[]; materials: { name: string }[]; animationClips: { name: string; duration: number }[];
      skeletons: { jointCount: number; jointPaths: string[] }[]; images: { mimeType?: string }[];
    };
    const entry = IMPORTED_MODELS[PROBE]!;
    expect(doc.nodes.map((n) => n.name)).toEqual([...entry.nodes]);
    expect(doc.materials.map((m) => m.name).sort()).toEqual(Object.keys(entry.materials).sort());
    expect(doc.animationClips.map((c) => c.name).sort()).toEqual(Object.keys(entry.clips).sort());
    expect(Object.fromEntries(doc.animationClips.map((c) => [c.name, Math.round(c.duration * 100) / 100]))).toEqual({ idle: 1, run: 0.6, attack_1: 0.5 });
    expect(doc.skeletons[0]!.jointCount).toBe(6);
    expect(doc.skeletons[0]!.jointPaths).toContain('rig_probe/hips/spine/socket_weapon_r');
    expect(doc.skeletons[0]!.jointPaths.at(-1)).toBe('rig_probe/hips/leg_r');
    expect(doc.images[0]!.mimeType).toBe('image/png');
  });
});

/** 带引擎场景 / 动画系统的 World + 用内存加载器的模型登记处（要在各画面模块之前建，它们之后取到的是同一个）。 */
async function modelWorld(slots: Partial<ModelManifest['slots']>, probeAsHero = false) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const manifest: ModelManifest = { ...MODEL_MANIFEST, debug: { ...MODEL_MANIFEST.debug, probeAsHero }, slots: { ...MODEL_MANIFEST.slots, ...slots } };
  const lease = acquireModelRegistry(world, assets, { manifest, source: createGlbMemorySource(assets, { [PROBE]: probeBytes() }) });
  const materials = createMaterials(assets);
  cleanups.push(() => {
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  const hidden = (entity: number) => world.get(entity as never, Visibility).unwrap().state === VisibilityStateValue.hidden;
  const posOf = (entity: number) => [...world.get(entity as never, Transform).unwrap().pos] as number[];
  const quatOf = (entity: number) => [...world.get(entity as never, Transform).unwrap().quat] as number[];
  const materialsOf = (entity: number) => [...world.get(entity as never, MeshRenderer).unwrap().materials] as number[];
  return { world, assets, materials, registry: lease.registry, hidden, posOf, quatOf, materialsOf };
}

describe('运行时：战士用美术模型（调试开关打开时）', () => {
  async function setup() {
    const ctx = await modelWorld({}, true);
    const actors = new ActorView(ctx.world, ctx.assets, ctx.materials, createHeightField());
    cleanups.push(() => actors.dispose());
    const state = createMatch({ seed: 7 });
    state.tick = 600;
    actors.beginMatch(state);
    /** 走一帧：画面模块按规则状态摆模型，然后引擎跑一遍（动画播放器在这里取样）。 */
    const frame = (s: MatchState, now: number) => {
      actors.update(s, 1, DT, now, 0);
      ctx.world.update(DT).unwrap();
    };
    return { ...ctx, actors, state, frame };
  }

  it('加载完成前画占位木偶；加载完成后 8 个战士都换成模型，占位木偶藏起来', async () => {
    const { actors, state, frame, registry, hidden, world, materials } = await setup();
    expect(registry.status('character.hero')).toBe('loading');
    frame(state, 1);
    expect(actors.heroModels.count).toBe(0);
    expect(hidden(actors.fighters[0]!.root)).toBe(false);
    // 这时占位木偶是完整的：每个 14 个部件 + 1 个软阴影，52 个材质都在。
    expect(actors.meshEntityCount).toBe(8 * 15);
    expect(materials.count).toBe(52);
    const oldParts = [...actors.fighters[0]!.parts];
    expect(oldParts.length).toBe(14);
    await registry.settled;
    expect(registry.report().find((r) => r.id === 'character.hero')).toMatchObject({ status: 'ready', file: PROBE, error: '' });
    frame(state, 1 + DT);
    expect(actors.heroModels.count).toBe(8);
    expect(registry.instanceCount).toBe(8);
    for (let i = 0; i < 8; i += 1) {
      const p = actors.fighters[i]!, model = actors.heroModels.instanceOf(i)!;
      expect(hidden(p.root)).toBe(true);
      expect(model.isShown).toBe(true);
      expect(hidden(model.root)).toBe(false);
      // 模型就站在战士的位置上（脚踩地形）。
      expect(model.issues).toEqual([]);
    }
    // 每个模型：4 个带网格的实体（身体、队伍布、头盔、武器；两个材质位的节点仍然只是 1 个实体），6 根骨骼都是实体。
    const model = actors.heroModels.instanceOf(0)!;
    expect(model.meshNodeNames().sort()).toEqual(['body', 'helmet_a', 'team', 'weapon_a']);
    expect(['hips', 'spine', 'head', 'socket_weapon_r', 'leg_l', 'leg_r'].every((n) => model.hasNode(n))).toBe(true);
    expect(registry.meshEntityCount).toBe(32);
    // 预算统计：模型文件自带 4 个材质；染色材质按“用到了才建”——此刻只有 8 个队伍色。
    expect(registry.baseMaterialCount).toBe(4);
    expect(registry.tintMaterialCount).toBe(8);
    expect(registry.materialCount).toBe(12);
    // 上半身叠加可用（骨架里有 spine）。
    expect(model.overlayStates).toEqual(['attack', 'hit']);
    // 占位木偶不只是藏起来：部件实体全部删掉了（藏着的实体照样占“网格实体 ≤ 900”的名额），每个战士只剩 1 个软阴影；
    // 只给占位木偶用的 24 个材质（防具 8 + 武器 8 + 队伍色 8）也还掉了。
    expect(actors.retiredPuppets).toBe(8);
    expect(actors.meshEntityCount).toBe(8);
    expect(actors.fighters.every((p) => p.parts.length === 0)).toBe(true);
    for (const part of oldParts) expect(world.get(part, Transform).ok).toBe(false);
    expect(materials.fighterMaterialsLive).toBe(false);
    expect([materials.gear.length, materials.weapon.length, materials.identity.length]).toEqual([0, 0, 0]);
    expect(materials.count).toBe(52 - 24);
    // 根实体和软阴影还在：镜头、标签读的位置照常更新，软阴影跟着战士走。
    const p0 = actors.fighters[0]!;
    expect(world.get(p0.root, Transform).ok).toBe(true);
    expect(hidden(p0.shadow)).toBe(false);
    expect([...world.get(p0.shadow, Transform).unwrap().pos][0]).toBeCloseTo(p0.x, 4);
  });

  it('模型中途用不了了（槽位失效）：模型实例拆掉，占位木偶原样建回来（部件、材质、装备外观）；槽位恢复后模型重新建、木偶再退役', async () => {
    const { actors, state, frame, registry, hidden, world, materials, materialsOf } = await setup();
    await registry.settled;
    const f = state.fighters[2]!;
    f.gear[0] = newItem(state, 'weapon', 3);
    frame(state, 1);
    expect(actors.retiredPuppets).toBe(8);
    const model = actors.heroModels.instanceOf(2)!;
    // 让槽位真的失效（真实情况：某个实例建不出来，登记处把整个槽位标成 failed，ready() 从此返回 false）；模型层走它自己真正的失效分支。
    const ready = registry.ready.bind(registry);
    registry.ready = (id) => (id === 'character.hero' ? false : ready(id));
    frame(state, 1.1);
    expect(actors.heroModels.count).toBe(0);
    expect(registry.instancesOf('character.hero')).toHaveLength(0);
    expect(world.get(model.root, Transform).ok).toBe(false);
    expect(actors.retiredPuppets).toBe(0);
    expect(actors.meshEntityCount).toBe(8 * 15);
    expect(materials.fighterMaterialsLive).toBe(true);
    expect(materials.count).toBe(52);
    const p = actors.fighters[2]!;
    expect(p.parts.length).toBe(14);
    expect(hidden(p.root)).toBe(false);
    // 装备外观是按现在身上穿的重新摆的：武器用的是新建的那一档品质材质。
    expect(materialsOf(p.parts[p.index['weapon']!]!)).toEqual([materials.weapon[3 + 1]]);
    expect(world.get(p.parts[p.index['head']!]!, Transform).ok).toBe(true);
    // 槽位又能用了：模型重新建出来，木偶再次退役，材质再次还掉。
    registry.ready = ready;
    frame(state, 1.2);
    expect(actors.retiredPuppets).toBe(8);
    expect(actors.meshEntityCount).toBe(8);
    expect(materials.count).toBe(28);
    expect(registry.instancesOf('character.hero')).toHaveLength(8);
    expect(actors.heroModels.instanceOf(2)).not.toBe(model);
    expect(actors.heroModels.instanceOf(2)!.isShown).toBe(true);
    // 新的一局：退役的木偶没有部件可摆，不报错；模型照常显示。
    const next = createMatch({ seed: 9 });
    actors.beginMatch(next);
    frame(next, 2);
    expect(actors.retiredPuppets).toBe(8);
    expect(actors.heroModels.instanceOf(2)!.isShown).toBe(true);
  });

  it('模型跟着战士走：位置和朝向每帧更新', async () => {
    const { actors, state, frame, registry, posOf, quatOf } = await setup();
    await registry.settled;
    const f = state.fighters[3]!;
    frame(state, 1);
    const model = actors.heroModels.instanceOf(3)!;
    const p = actors.fighters[3]!;
    expect(posOf(model.root)).toEqual([p.x, p.y, p.z].map(Math.fround));
    actors.captureBeforeStep(state);
    f.x += 3;
    f.yaw = 1.2;
    for (let i = 0; i < 40; i += 1) frame(state, 1 + i * DT);
    expect(posOf(model.root)[0]).toBeCloseTo(f.x, 4);
    expect(2 * Math.atan2(quatOf(model.root)[1]!, quatOf(model.root)[3]!)).toBeCloseTo(1.2, 2);
  });

  it('动画真的在动骨骼：站着时胯骨不动，跑起来胯骨上下颠，出手时持剑的手挥下去', async () => {
    const { actors, state, frame, registry, world, posOf, quatOf } = await setup();
    await registry.settled;
    const f = state.fighters[0]!;
    frame(state, 1);
    const model = actors.heroModels.instanceOf(0)!;
    const hips = model.nodes.get('hips')!, hand = model.nodes.get('socket_weapon_r')!;
    let now = 1;
    const run = (frames: number) => {
      const seen: number[] = [];
      for (let i = 0; i < frames; i += 1) {
        now += DT;
        frame(state, now);
        seen.push(posOf(hips)[1]!);
      }
      return seen;
    };
    const idle = run(30);
    expect(Math.max(...idle) - Math.min(...idle)).toBeLessThan(1e-6);
    f.moveSpeed = 7;
    const running = run(40);
    expect(Math.max(...running)).toBeCloseTo(0.58, 2);
    expect(Math.min(...running)).toBeCloseTo(0.5, 2);
    // 引擎的动画播放器里，片段的时间和权重就是驱动算出来的那一份（权重之和为 1）。
    const player = world.get(model.root, AnimationPlayer).unwrap();
    expect([...player.weights].reduce((a, b) => a + b, 0)).toBeCloseTo(1, 5);
    expect([...player.speeds]).toEqual([0, 0, 0]);
    // 出手：片段从“规则层结算伤害的那一拍”开始播，所以命中帧在片段最开头——第 0.04 秒手已经挥到最前（绕 X 轴 +0.9 弧度）。
    f.moveSpeed = 0;
    f.lastAttackTick = state.tick;
    run(1);
    state.tick += 3;
    run(8);
    const swing = 2 * Math.atan2(quatOf(hand)[0]!, quatOf(hand)[3]!);
    expect(swing).toBeGreaterThan(0.5);
    // 0.5 秒后动作结束，回到站姿：手回到初始姿势，不停在挥出去的位置上。
    state.tick += 60;
    run(12);
    expect(Math.abs(2 * Math.atan2(quatOf(hand)[0]!, quatOf(hand)[3]!))).toBeLessThan(0.05);
  });

  it('队伍色：每个战士的 team_cloth 换成染了自己队伍色的材质（复制模型自带的材质，只改底色）', async () => {
    const { actors, state, frame, registry, assets, materialsOf } = await setup();
    await registry.settled;
    frame(state, 1);
    const seen = new Set<number>();
    for (let i = 0; i < 8; i += 1) {
      const model = actors.heroModels.instanceOf(i)!;
      const cloth = materialsOf(model.nodes.get('team')!);
      expect(cloth.length).toBe(1);
      expect(cloth[0]).toBe(registry.tint('character.hero', 'team_cloth', 'team', i));
      seen.add(cloth[0]!);
      const values = (assets.read(cloth[0] as never).unwrap() as { values: { baseColor: number[]; roughness: number } }).values;
      expect(values.baseColor.slice(0, 3)).toEqual(tintColor('team', i).map((c) => expect.closeTo(c, 5)));
      // 其他参数还是模型自带的（测试模型的布：粗糙度 0.9）。
      expect(values.roughness).toBeCloseTo(0.9, 5);
      // 身体不染色：没有替换材质。
      expect(materialsOf(model.nodes.get('body')!)).toEqual([]);
    }
    expect(seen.size).toBe(8);
  });

  it('装备：没穿武器时武器节点藏着；穿上后显示并按品质染色；烬冠档会轮换颜色；死后保持死前的样子', async () => {
    const { actors, state, frame, registry, assets, hidden, materialsOf } = await setup();
    await registry.settled;
    const f = state.fighters[0]!;
    // 这个测试只看 0 号：别人开局自带的装备先脱掉，免得材质数里混进别人的。
    for (const other of state.fighters) other.gear = [null, null, null, null];
    frame(state, 1);
    const model = actors.heroModels.instanceOf(0)!;
    const weapon = model.nodes.get('weapon_a')!;
    // 只查不建：这一档此刻没人穿就是 [null, null]。
    const tints = (rarity: number) => [registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', rarity), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', rarity)];
    /** 这个金属材质染的是第几档（认颜色不认句柄：同一档归还后再借，拿到的是新句柄，旧的作废）。 */
    const tierOf = (handle: number): number => {
      const color = (assets.read(handle as never).unwrap() as { values: { baseColor: number[] } }).values.baseColor;
      return [0, 1, 2, 3, 4, 5, 6, 7].findIndex((k) => tintColor('rarity-metal', k).every((c, i) => Math.abs(c - color[i]!) < 1e-5));
    };
    expect(hidden(weapon)).toBe(true);
    expect(registry.tintMaterialCount).toBe(8);
    f.gear[0] = newItem(state, 'weapon', 2);
    frame(state, 1.1);
    expect(hidden(weapon)).toBe(false);
    // 武器是“一个网格、两个材质位”：金属位和镶边位各换成这一档的染色材质（按材质位排成一整列）。
    expect(tints(2)).not.toContain(null);
    expect(materialsOf(weapon)).toEqual(tints(2));
    expect(tierOf(materialsOf(weapon)[0]!)).toBe(2);
    expect(registry.tintMaterialCount).toBe(8 + 2);
    expect(model.issues).toEqual([]);
    // 丙套（weapon_c）测试模型里没有：退到甲套，颜色照样是那一档的。第 2 档没人用了，当场归还：还是只多 2 个。
    f.gear[0] = newItem(state, 'weapon', 6);
    frame(state, 1.2);
    expect(hidden(weapon)).toBe(false);
    expect(tints(6)).not.toContain(null);
    expect(materialsOf(weapon)).toEqual(tints(6));
    expect(tierOf(materialsOf(weapon)[0]!)).toBe(6);
    expect(tints(2)).toEqual([null, null]);
    expect(registry.tintMaterialCount).toBe(8 + 2);
    // 烬冠：在几种品质色之间轮换；轮到哪一档就只留哪一档的 2 个。
    f.gear[0] = newItem(state, 'weapon', 7);
    const colors = new Set<number>();
    for (let t = 0; t < 6; t += 1) {
      frame(state, 2 + t);
      const tier = tierOf(materialsOf(weapon)[0]!);
      expect(tier).toBeGreaterThanOrEqual(1);
      expect(tier).toBeLessThanOrEqual(6);
      expect(materialsOf(weapon)).toEqual(tints(tier));
      expect(registry.tintMaterialCount).toBe(8 + 2);
      colors.add(tier);
    }
    expect(colors.size).toBeGreaterThan(2);
    // 死了：装备进了遗物，但倒地期间武器还在手上（材质没还）。
    f.alive = false;
    f.deathTick = state.tick;
    f.gear = [null, null, null, null];
    frame(state, 9);
    expect(hidden(weapon)).toBe(false);
    expect(registry.tintMaterialCount).toBe(8 + 2);
    // 换回没穿（活着）：藏起来，材质归还。
    f.alive = true;
    f.deathTick = -1;
    frame(state, 9.1);
    expect(hidden(weapon)).toBe(true);
    expect(materialsOf(weapon)).toEqual([]);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8, 0]);
  });

  it('倒地：测试模型没有 death 片段，由代码向后放倒；过了时间模型消失；重开一局又出现', async () => {
    const { actors, state, frame, registry, hidden, quatOf, posOf } = await setup();
    await registry.settled;
    const f = state.fighters[1]!;
    f.gear[0] = newItem(state, 'weapon', 4);
    frame(state, 1);
    const model = actors.heroModels.instanceOf(1)!;
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8 + 2, 2]);
    f.alive = false;
    f.deathTick = state.tick;
    f.gear = [null, null, null, null];
    state.tick += 30;
    frame(state, 1.5);
    expect(model.isShown).toBe(true);
    // 倒地躺着期间：剑还在手上，材质没还。
    expect(hidden(model.nodes.get('weapon_a')!)).toBe(false);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8 + 2, 2]);
    // 向后放倒了：模型的“头顶方向”不再朝上（竖直分量 = 1 - 2(x² + z²)，站直时是 1）。
    const up = () => 1 - 2 * (quatOf(model.root)[0]! ** 2 + quatOf(model.root)[2]! ** 2);
    expect(up()).toBeLessThan(0.3);
    state.tick += Math.round((0.7 + HERO_DEATH_LINGER) * 60);
    frame(state, 4);
    expect(model.isShown).toBe(false);
    expect(hidden(model.root)).toBe(true);
    expect(posOf(model.root)[1]).toBe(-500);
    // 人消失时，他手上那把剑借着的品质色材质才归还（别人都没穿装备，所以回到 0）。
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8, 0]);
    expect(registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 4)).toBeNull();
    // 占位木偶也是藏着的（没有因为模型消失而冒出来）。
    expect(hidden(actors.fighters[1]!.root)).toBe(true);
    const next = createMatch({ seed: 8 });
    actors.beginMatch(next);
    frame(next, 5);
    expect(model.isShown).toBe(true);
    expect(up()).toBeCloseTo(1, 5);
    expect(hidden(actors.fighters[1]!.root)).toBe(true);
  });

  it('上半身叠加在引擎里真的生效：边跑边砍时腿继续前后摆、胯继续上下颠，持剑的手播的是攻击', async () => {
    const { actors, state, frame, registry, world, posOf, quatOf } = await setup();
    await registry.settled;
    const f = state.fighters[0]!;
    frame(state, 1);
    const model = actors.heroModels.instanceOf(0)!;
    const hips = model.nodes.get('hips')!, hand = model.nodes.get('socket_weapon_r')!, leg = model.nodes.get('leg_l')!;
    const angle = (entity: number) => 2 * Math.atan2(quatOf(entity)[0]!, quatOf(entity)[3]!);
    let now = 1;
    f.moveSpeed = 7;
    for (let i = 0; i < 20; i += 1) frame(state, (now += DT));
    expect([...world.get(model.root, AnimationPlayer).unwrap().masks]).toEqual([]);
    // 跑着出手。
    f.lastAttackTick = state.tick;
    const legs: number[] = [], bob: number[] = [], hands: number[] = [];
    for (let i = 0; i < 24; i += 1) {
      if (i % 2 === 1) state.tick += 1;
      frame(state, (now += DT));
      legs.push(angle(leg));
      bob.push(posOf(hips)[1]!);
      hands.push(angle(hand));
    }
    // 遮罩写进了播放器：attack_1 只管上半身，run 只管下半身，idle 不遮。
    const masks = [...world.get(model.root, AnimationPlayer).unwrap().masks];
    expect(masks.length).toBe(3);
    expect(masks.filter((m) => m !== 0).length).toBe(2);
    // 腿在攻击的 0.4 秒里一直在摆（run 的幅度是 ±0.7 弧度；攻击片段里腿是不动的）。
    expect(Math.max(...legs) - Math.min(...legs)).toBeGreaterThan(0.8);
    expect(Math.max(...bob) - Math.min(...bob)).toBeGreaterThan(0.05);
    // 手播的是攻击：出手后 0.04 秒挥到 +0.9 附近，然后一路慢慢收回——不是 run 里 ±0.6 的来回摆（那样后半段会摆到负的）。
    const peak = hands.indexOf(Math.max(...hands));
    expect(hands[peak]!).toBeGreaterThan(0.7);
    expect(peak).toBeLessThan(8);
    for (let i = peak + 1; i < hands.length; i += 1) expect(hands[i]!).toBeLessThanOrEqual(hands[i - 1]! + 1e-6);
    expect(hands.at(-1)!).toBeGreaterThan(0.3);
    // 攻击播完：遮罩撤掉，手回到 run 的摆动。
    state.tick += 60;
    for (let i = 0; i < 20; i += 1) frame(state, (now += DT));
    expect([...world.get(model.root, AnimationPlayer).unwrap().masks]).toEqual([]);
  });

  it('蒙皮的头盔：没戴时藏着，戴上后显示，金属位和镶边位各自染色；镶边按品质带自发光', async () => {
    const { actors, state, frame, registry, assets, hidden, materialsOf } = await setup();
    await registry.settled;
    const f = state.fighters[0]!;
    f.gear = [null, null, null, null];
    frame(state, 1);
    const model = actors.heroModels.instanceOf(0)!;
    const helmet = model.nodes.get('helmet_a')!;
    expect(hidden(helmet)).toBe(true);
    f.gear[1] = newItem(state, 'helmet', 5);
    f.gear[0] = newItem(state, 'weapon', 1);
    frame(state, 1.1);
    expect(hidden(helmet)).toBe(false);
    const metal = registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 5)!, trim = registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', 5)!;
    expect([metal, trim]).not.toContain(null);
    expect(materialsOf(helmet)).toEqual([metal, trim]);
    // 同一个 gear_metal，头盔是龙血（5）、武器是翠铜（1）：按节点换，互不影响。
    const weaponTints = [registry.peekTint('character.hero', 'gear_metal', 'rarity-metal', 1), registry.peekTint('character.hero', 'gear_trim', 'rarity-trim', 1)];
    expect(weaponTints).not.toContain(null);
    expect(materialsOf(model.nodes.get('weapon_a')!)).toEqual(weaponTints);
    const read = (handle: number) => (assets.read(handle as never).unwrap() as { values: { baseColor: number[]; emissive?: number[]; emissiveIntensity?: number } }).values;
    expect(read(metal).baseColor.slice(0, 3)).toEqual(tintColor('rarity-metal', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trim).baseColor.slice(0, 3)).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    expect(read(trim).emissiveIntensity).toBeGreaterThan(0.2);
    expect(read(trim).emissive).toEqual(tintColor('rarity-trim', 5).map((c) => expect.closeTo(c, 5)));
    // 金属位不发光（没动模型自带的自发光设置）。
    expect((read(metal).emissiveIntensity ?? 0) * Math.max(0, ...(read(metal).emissive ?? [0]))).toBeLessThan(0.01);
    // 摘掉：藏回去。
    f.gear[1] = null;
    frame(state, 1.2);
    expect(hidden(helmet)).toBe(true);
  });

  it('拆除：模型实体全部删掉，染色材质和模型资产全部归还', async () => {
    const { actors, state, frame, registry, world } = await setup();
    await registry.settled;
    frame(state, 1);
    const root = actors.heroModels.instanceOf(0)!.root;
    const weapon = actors.heroModels.instanceOf(0)!.nodes.get('weapon_a')!;
    expect(registry.tintMaterialCount).toBeGreaterThanOrEqual(8);
    actors.dispose();
    expect(world.get(root, Transform).ok).toBe(false);
    expect(world.get(weapon, Transform).ok).toBe(false);
    expect(registry.instanceCount).toBe(0);
    // 战士这一层拆掉时，借着的品质色全部归还；登记处手里只剩 8 个常驻的队伍色（到登记处拆除时归还）。
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([8, 0]);
    // 资产句柄有没有漏，由 afterEach 里的 liveAssets() 检查。
  });
});

describe('运行时：没有模型 / 加载失败时照旧用占位模型', () => {
  it('默认清单：不加载任何东西，画面模块的行为和没有这条管线时一样', async () => {
    const ctx = await modelWorld({});
    const actors = new ActorView(ctx.world, ctx.assets, ctx.materials, createHeightField());
    cleanups.push(() => actors.dispose());
    await ctx.registry.settled;
    // 没交模型的槽位都是占位；已经交了的（战士、棘妖、古龙）在测试里没有给它们的字节，所以加载不出来，同样退回占位模型。
    const report = ctx.registry.report();
    expect(report.filter((r) => !DELIVERED_SLOTS.includes(r.id)).every((r) => r.status === 'placeholder')).toBe(true);
    expect(report.filter((r) => DELIVERED_SLOTS.includes(r.id)).every((r) => r.status === 'failed')).toBe(true);
    // 加载失败的槽位也算“接了模型”（根插件据此决定要不要核预算）；登记处拆除后全部回到占位，就不算了（见下一条的末尾）。
    expect(ctx.registry.hasModelSlots).toBe(true);
    const state = createMatch({ seed: 7 });
    actors.beginMatch(state);
    actors.update(state, 1, DT, 1, 0);
    expect(actors.heroModels.count).toBe(0);
    expect(ctx.registry.instanceCount).toBe(0);
    expect(ctx.hidden(actors.fighters[0]!.root)).toBe(false);
  });

  it('文件登记了但加载不出来（这里是没有资源包）：槽位标成 failed 并写明原因，继续画占位木偶', async () => {
    const { world, assets, liveAssets } = assetWorld();
    const manifest: ModelManifest = { ...MODEL_MANIFEST, debug: { ...MODEL_MANIFEST.debug, probeAsHero: true } };
    // 不传加载器 = 用正式的“按资产编号从资源包加载”。测试环境里没有资源包，所以一定失败。
    const lease = acquireModelRegistry(world, assets, { manifest });
    const materials = createMaterials(assets);
    const actors = new ActorView(world, assets, materials, createHeightField());
    cleanups.push(() => {
      actors.dispose();
      materials.dispose();
      lease.release();
      const leaked = liveAssets();
      assets.dispose();
      if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
    });
    await lease.registry.settled;
    const row = lease.registry.report().find((r) => r.id === 'character.hero')!;
    expect(row.status).toBe('failed');
    expect(row.error).toContain('场景加载失败');
    expect(lease.registry.hasModelSlots).toBe(true);
    const state = createMatch({ seed: 7 });
    actors.beginMatch(state);
    actors.update(state, 1, DT, 1, 0);
    expect(actors.heroModels.count).toBe(0);
    expect(world.get(actors.fighters[0]!.root, Visibility).unwrap().state).not.toBe(VisibilityStateValue.hidden);
    // 一个文件都没入库（全是占位）的登记处不算“接了模型”：
    const empty = new ModelRegistry(world, assets, { imported: {} });
    expect(empty.hasModelSlots).toBe(false);
    empty.dispose();
    // 登记处拆除以后不再算“接了模型”（再还一次租约什么也不做，收尾时那一次是安全的）。
    const registry = lease.registry;
    actors.dispose();
    lease.release();
    expect(registry.hasModelSlots).toBe(false);
  });
});

describe('运行时：怪物用美术模型（池子有上限）', () => {
  it('镜头附近的棘妖换成模型，最多 maxInstances 个，多出来的继续用占位模型；走远了模型收回', async () => {
    const ctx = await modelWorld({ 'monster.thornling': { file: PROBE, runSpeed: 4.5, maxInstances: 3 } });
    const view = new MonsterView(ctx.world, ctx.assets, ctx.materials, createHeightField());
    cleanups.push(() => view.dispose());
    await ctx.registry.settled;
    expect(ctx.registry.status('monster.thornling')).toBe('ready');
    const state = createMatch({ seed: 7 });
    state.tick = 600;
    view.beginMatch(state);
    const swarm = state.monsters.filter((m) => m.tier === 1).slice(0, 5);
    const other = state.monsters.find((m) => m.tier === 2)!;
    // 两档新怪（烬鳞龙裔 / 烬冠禁卫）各一只也摆过来：它们的槽位没有模型，必须照旧走占位画法。
    const kin = state.monsters.find((m) => m.tier === 4)!;
    const guard = state.monsters.find((m) => m.tier === 5)!;
    // 把 5 只棘妖、1 只狼和两只新怪摆到同一个地方，镜头盯着那里。
    for (const [i, m] of [...swarm, other, kin, guard].entries()) {
      m.x = 10 + i;
      m.z = 10;
    }
    view.captureBeforeStep(state);
    const frame = (now: number, focusX = 12) => {
      view.update(state, 1, DT, now, focusX, 10, 0, 30);
      ctx.world.update(DT).unwrap();
    };
    frame(1);
    expect(view.tierModels.count).toBe(3);
    expect(ctx.registry.instanceCount).toBe(3);
    const modelled = swarm.filter((m) => view.tierModels.instanceOf(1, m.id) !== null);
    const plain = swarm.filter((m) => view.tierModels.instanceOf(1, m.id) === null);
    expect(modelled.length).toBe(3);
    for (const m of modelled) {
      const p = view.monsters[m.id]!, model = view.tierModels.instanceOf(1, m.id)!;
      expect(p.body).toBeNull();
      // 由模型画的也算“画出来了”（头顶标签和眩晕星照发）。
      expect(p.drawn).toBe(true);
      expect(model.isShown).toBe(true);
      expect(ctx.posOf(model.root)[0]).toBeCloseTo(m.x, 4);
      // 头顶标签读的位置照常更新。
      expect(p.x).toBeCloseTo(m.x, 4);
    }
    // 池子满了的那 2 只，和没有模型的狼：占位模型照常显示。
    for (const m of [...plain, other, kin, guard]) {
      expect(ctx.hidden(view.monsters[m.id]!.body!.root)).toBe(false);
      expect(view.monsters[m.id]!.drawn).toBe(true);
      expect(view.tierModels.instanceOf(m.tier, m.id)).toBeNull();
    }
    // 一只有模型的怪死了：播完倒地（这里是代码放倒）后模型收回，下一帧给了排队的另一只。
    const dead = modelled[0]!;
    dead.alive = false;
    dead.deathTick = state.tick;
    state.tick += 120;
    frame(3);
    frame(3 + DT);
    expect(view.tierModels.instanceOf(1, dead.id)).toBeNull();
    expect(view.monsters[dead.id]!.body).toBeNull();
    expect(view.tierModels.count).toBe(3);
    expect(ctx.registry.instanceCount).toBe(3);
    // 镜头移走：模型全部收回（实例留在池子里备用，但都藏着）。
    frame(4, 500);
    expect(view.tierModels.count).toBe(0);
    expect(ctx.registry.instanceCount).toBe(3);
    // 新的一局：从头来。
    view.beginMatch(state);
    expect(view.tierModels.count).toBe(0);
  });
});

describe('运行时：地上的散件借模型的网格', () => {
  it('有对应节点的部位换成美术网格和染色材质；没有的部位保持占位图标', async () => {
    const gear = MODEL_MANIFEST.slots['prop.loot_gear'];
    const ctx = await modelWorld({ 'prop.loot_gear': { ...gear, file: PROBE } });
    const loot = new LootView(ctx.world, ctx.assets, ctx.materials, createHeightField());
    cleanups.push(() => loot.dispose());
    await ctx.registry.settled;
    const state = createMatch({ seed: 7 });
    state.loot.length = 0;
    placeLoot(state, 5, 5, 'weapon', 4);
    placeLoot(state, 6, 5, 'helmet', 4);
    loot.update(state.loot, 5, 5, 1);
    expect(loot.shown).toBe(2);
    expect(loot.gearKit.applied).toBe(2);
    const template = ctx.registry.template('prop.loot_gear')!;
    const weaponMesh = template.nodeMesh('weapon_a')!.mesh;
    const metal = ctx.registry.tint('prop.loot_gear', 'gear_metal', 'rarity-metal', 4);
    let weaponIcons = 0;
    for (let i = 0; i < 2; i += 1) {
      const icon = loot.iconEntityAt(i);
      const mesh = ctx.world.get(icon, MeshFilter).unwrap().assetHandle;
      if (mesh !== weaponMesh) continue;
      weaponIcons += 1;
      // 两个材质位：金属 + 镶边，用的是散件槽位自己的染色材质（不能借战士文件的：那些是给蒙皮网格用的）。
      expect(ctx.materialsOf(icon)).toEqual([metal, ctx.registry.tint('prop.loot_gear', 'gear_trim', 'rarity-trim', 4)]);
    }
    expect(weaponIcons).toBe(1);
    // 模板模型一直藏着，不出现在画面里。
    expect(template.isShown).toBe(false);
  });

  it('同一个池位先画有模型的部位、再画同品质但没有模型的部位：网格和材质都换回占位的，不会错配', async () => {
    const gear = MODEL_MANIFEST.slots['prop.loot_gear'];
    const ctx = await modelWorld({ 'prop.loot_gear': { ...gear, file: PROBE } });
    const loot = new LootView(ctx.world, ctx.assets, ctx.materials, createHeightField());
    cleanups.push(() => loot.dispose());
    await ctx.registry.settled;
    const state = createMatch({ seed: 7 });
    state.loot.length = 0;
    placeLoot(state, 5, 5, 'weapon', 4);
    loot.update(state.loot, 5, 5, 1);
    const index = [0, 1, 2].find((i) => loot.lootIdAt(i) === 0)!;
    const icon = loot.iconEntityAt(index);
    const modelMesh = ctx.world.get(icon, MeshFilter).unwrap().assetHandle;
    expect(ctx.materialsOf(icon).length).toBe(2);
    // 这一件被捡走；同一位置掉了一双同品质的靴子（测试模型里没有 boots_a）。
    state.loot[0]!.alive = false;
    for (let i = 0; i < 9; i += 1) loot.update(state.loot, 5, 5, 2 + i * 0.01);
    placeLoot(state, 5, 5, 'boots', 4);
    for (let i = 0; i < 9; i += 1) loot.update(state.loot, 5, 5, 3 + i * 0.01);
    const again = [0, 1, 2].find((i) => loot.lootIdAt(i) === 1)!;
    expect(again).toBe(index);
    expect(ctx.world.get(icon, MeshFilter).unwrap().assetHandle).not.toBe(modelMesh);
    expect(ctx.materialsOf(icon)).toEqual([ctx.materials.lootGem[4]]);
  });
});
