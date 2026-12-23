/**
 * 2026-12-22 到货的四种怪（都是第 1 版）的专门测试：荒牙狼、灰疤兽人、烬鳞龙裔、烬冠禁卫。
 * 四个文件都是 assets/models/_test/<名字>_v1.glb 原样拷过来的，怎么做出来的见同目录的 <名字>_v1.report.md。
 *
 * 四层，和 ember-dragon.test.ts 一样：
 *  1. 清单 / 索引：槽位用上了这个文件，6 段动作的名字对得上，叠加的根骨骼 spine 在骨架里；
 *  2. 文件本身（引擎自己的 glTF 解析器读）：动作时长、骨骼数、1 个网格、1 个材质；
 *  3. 运行时（真的引擎 World，没有渲染器）：换上模型后占位身体藏好；按引擎的蒙皮算式算顶点，核对脸朝哪、多大、脚踩没踩地；
 *  4. 动作实测：跑步时脚滑多少、命中姿势第几帧到、够不够得着人、眩晕和倒地的样子。
 * 边跑边打时武器跳不跳在 overlay-blend.test.ts。
 *
 * 这里证明不了的：画面上实际的样子（贴图、发光、影子）、帧率、动作连起来好不好看。上屏看用 showcase=1～4（站着）和 showcase=14（会做的事轮着演）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { parseGlb } from '@forgeax/engine/gltf';
import { renderComponentsPlugin, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { FIGHTER_RADIUS, MONSTER_ATTACK_RANGE, MONSTER_TIERS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { createMatch } from '../../sim/match.ts';
import { buildClipTable, missingStates, oneShotSeconds } from '../clip-map.ts';
import { createMaterials } from '../materials.ts';
import { MONSTER_DEATH_LINGER } from '../model-monster-layer.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { MONSTER_TIER_SLOTS, resolveSlot, slotReport } from '../model-slots.ts';
import { MonsterView } from '../monster-view.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { manifestWithoutCharacters } from './character-slots.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { measureSkinned, skinnedVertex, type SkinnedDoc } from './skin-measure.ts';

const DT = 1 / 60;

interface Spec {
  /** 名字：文件、网格节点、材质都叫它。 */
  readonly key: string;
  readonly tier: number;
  readonly maxInstances: number;
  readonly overlay: boolean;
  readonly joints: number;
  /** 叠加时归上半身管的骨骼有几根（spine 和它下面的）；不叠加的填 0。 */
  readonly upperJoints: number;
  readonly seconds: Readonly<Record<string, number>>;
  /** 待机一整圈里：全身最高（米）的范围、从最后到最前（含武器和尾巴）多长、左右多宽（武器和盾算在内）。 */
  readonly tall: readonly [number, number];
  readonly long: readonly [number, number];
  readonly wide: readonly [number, number];
  /** 脚的骨骼：都要在碰撞圆里。 */
  readonly feet: readonly string[];
  /** 认“脸朝哪”用的两根骨头：前一根要在后一根的前面（狼看头和尾巴，直立的看脚趾和脚踝）。 */
  readonly facing: readonly [string, string];
  /** 站着出手，武器（嘴）最远伸到身前多远。 */
  readonly reach: readonly [number, number];
  /** 停步站着打时，武器最远处离人的圆柱还差多远（米；负数 = 够得着、还伸进去了一截）。 */
  readonly short: number;
  /** 倒地以后全身最高多少米以内。 */
  readonly lying: number;
}
const SPECS: readonly Spec[] = [
  {
    key: 'fangwolf', tier: 2, maxInstances: 24, overlay: false, joints: 24, upperJoints: 0,
    seconds: { idle: 2, run: 0.5, attack: 0.6, hit: 0.267, stun: 0.8, death: 1 },
    tall: [1.1, 1.4], long: [1.7, 2.1], wide: [0.4, 0.7], feet: ['forefoot_l', 'forefoot_r', 'hindfoot_l', 'hindfoot_r'], facing: ['head', 'tail_3'], reach: [2.05, 2.35], short: 0.18, lying: 0.7,
  },
  {
    key: 'orc_brute', tier: 3, maxInstances: 20, overlay: true, joints: 31, upperJoints: 19,
    seconds: { idle: 2.4, run: 0.8, attack: 0.9, hit: 0.3, stun: 1, death: 1.4 },
    tall: [2.2, 2.6], long: [1.2, 2.4], wide: [1.3, 2.4], feet: ['foot_l', 'foot_r'], facing: ['toe_l', 'foot_l'], reach: [2, 2.6], short: 0.51, lying: 1.25,
  },
  {
    key: 'ember_dragonkin', tier: 4, maxInstances: 10, overlay: true, joints: 31, upperJoints: 14,
    seconds: { idle: 2.2, run: 0.7, attack: 0.8, hit: 0.3, stun: 1, death: 1.4 },
    tall: [3.1, 3.5], long: [1.8, 3.4], wide: [1.6, 2.8], feet: ['foot_l', 'foot_r'], facing: ['toe_l', 'foot_l'], reach: [3.75, 4.1], short: -1.13, lying: 1.4,
  },
  {
    key: 'ember_guard', tier: 5, maxInstances: 10, overlay: true, joints: 34, upperJoints: 20,
    seconds: { idle: 2.6, run: 0.8, attack: 0.9, hit: 0.3, stun: 1, death: 1.6 },
    tall: [3.2, 3.7], long: [1.2, 2.4], wide: [2, 3.5], feet: ['foot_l', 'foot_r'], facing: ['toe_l', 'foot_l'], reach: [2.9, 3.5], short: -0.34, lying: 1.1,
  },
];
const slotOf = (spec: Spec) => MONSTER_TIER_SLOTS[spec.tier - 1]!;
const fileOf = (spec: Spec) => `monsters/${spec.key}.glb`;
const bytesOf = (spec: Spec): Uint8Array => new Uint8Array(readFileSync(`assets/models/${fileOf(spec)}`));
/** 规则：圆心到圆心不超过这么远就打得到；追人时追到它的八成停步（monsters.ts）。 */
const ruleReach = (spec: Spec) => MONSTER_TIERS[spec.tier - 1]!.radius + FIGHTER_RADIUS + MONSTER_ATTACK_RANGE;

type Doc = SkinnedDoc & { nodes: { name: string }[]; materials: { name: string }[]; animationClips: { name: string; duration: number }[]; meshes: { indices: Uint16Array | Uint32Array }[] };
async function parse(spec: Spec): Promise<Doc> {
  const bytes = bytesOf(spec);
  const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, fileOf(spec));
  if (!parsed.ok) throw new Error(`解析失败：${String((parsed.error as { code?: unknown }).code)}`);
  return parsed.value as unknown as Doc;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

describe.each(SPECS)('$key：清单和文件', (spec) => {
  it('槽位用上了这个文件，没有缺项；摆法全是默认值；跑步的设计速度就是规则里的移动速度；要叠加的从 spine 往上叠加', () => {
    const id = slotOf(spec);
    expect(id).toBe(`monster.${spec.key}`);
    expect(slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === id)).toMatchObject({ use: 'model', file: fileOf(spec), reason: '文件已导入', issues: [] });
    const slot = resolveSlot(id, MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect([slot.scale, slot.yaw, slot.offset, slot.castShadow]).toEqual([1, 0, [0, 0, 0], true]);
    expect([slot.runSpeed, slot.maxInstances]).toEqual([MONSTER_TIERS[spec.tier - 1]!.speed, spec.maxInstances]);
    expect(Object.keys(slot.materials)).toEqual([spec.key]);
    expect([slot.tints, slot.gear]).toEqual([[], null]);
    expect(slot.overlay).toEqual(spec.overlay ? { root: 'spine', states: ['attack', 'hit'] } : null);
  });

  it('就是 _test/ 里那一份原样拷过来的（原件还在的话逐字节相同）', () => {
    const source = `assets/models/_test/${spec.key}_v1.glb`;
    if (!existsSync(source)) return;
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    expect(sha(`assets/models/${fileOf(spec)}`)).toBe(sha(source));
  });

  it('6 段动作的名字和索引一致、时长等于规格；眩晕有自己的动作；一下打完才轮到下一下', async () => {
    const slot = resolveSlot(slotOf(spec), MODEL_MANIFEST, IMPORTED_MODELS)!, doc = await parse(spec);
    expect(doc.animationClips.map((c) => c.name).sort()).toEqual(['attack', 'death', 'hit', 'idle', 'run', 'stun']);
    expect(Object.keys(slot.clips).sort()).toEqual(doc.animationClips.map((c) => c.name).sort());
    expect(Object.fromEntries(doc.animationClips.map((c) => [c.name, Math.round(c.duration * 1000) / 1000]))).toEqual(spec.seconds);
    const table = buildClipTable(doc.animationClips.map((c) => ({ name: c.name, duration: c.duration })), slot.clipOverrides);
    // 怪用不到的三种（突进、回旋斩、搜刮）没有就没有。
    expect(missingStates(table)).toEqual(['dash', 'whirlwind', 'loot', 'roar', 'arrive']);
    expect(oneShotSeconds(table, 'attack')).toBeLessThan(MONSTER_TIERS[spec.tier - 1]!.attackIntervalSeconds);
  });

  it('骨架：骨骼数、spine 下面有几根；1 个网格节点、1 个材质（两本预算账都按“每只 1 个实体、每种 1 个材质”算的）；名字不重复', async () => {
    const doc = await parse(spec), skeleton = doc.skeletons[0]!;
    expect(skeleton.jointCount).toBe(spec.joints);
    if (spec.overlay) expect(skeleton.jointPaths.filter((p) => p.split('/').includes('spine'))).toHaveLength(spec.upperJoints);
    expect(doc.meshes).toHaveLength(1);
    expect(doc.materials.map((m) => m.name)).toEqual([spec.key]);
    expect(new Set(doc.nodes.map((n) => n.name)).size).toBe(doc.nodes.length);
  });
});

/** 只有这一种怪的模型加载得出来的一局；镜头盯着这一档的一只怪。 */
async function world(spec: Spec) {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const lease = acquireModelRegistry(world, assets, { manifest: manifestWithoutCharacters([slotOf(spec)]), source: createGlbMemorySource(assets, { [fileOf(spec)]: bytesOf(spec) }) });
  const materials = createMaterials(assets);
  const view = new MonsterView(world, assets, materials, createHeightField());
  cleanups.push(() => {
    view.dispose();
    materials.dispose();
    lease.release();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  const doc = await parse(spec);
  await lease.registry.settled;
  const state = createMatch({ seed: 7 });
  state.tick = 10 * TICKS_PER_SECOND;
  view.beginMatch(state);
  const monster = state.monsters.find((m) => m.tier === spec.tier)!;
  // 只留这一只：同一窝的别的怪也会各占一个模型。
  for (const m of state.monsters) if (m !== monster && Math.hypot(m.x - monster.x, m.z - monster.z) < 60) m.x += 1000;
  monster.moveSpeed = 0;
  monster.yaw = 0;
  let now = 0;
  /** 走一个规则步、画一帧（渲染正好落在规则步上）。 */
  const frame = (n = 1) => {
    for (let i = 0; i < n; i += 1) {
      state.tick += 1;
      now += DT;
      view.update(state, 1, DT, now, monster.x, monster.z, 0, 8);
      world.update(DT).unwrap();
    }
  };
  const instance = () => view.tierModels.instanceOf(spec.tier, monster.id);
  const measure = () => measureSkinned(world, instance()!, doc, monster.x, monster.z);
  const hidden = (entity: number) => world.get(entity as never, Visibility).unwrap().state === VisibilityStateValue.hidden;
  frame(20);
  return { world, registry: lease.registry, view, state, monster, puppet: view.monsters[monster.id]!, doc, frame, instance, measure, hidden, clock: () => now };
}

describe.each(SPECS)('$key：运行时', (spec) => {
  it('镜头附近的换成模型：1 个带网格的实体、会投影子，占位身体藏好；头顶标签照常；叠加的根骨骼找得到', async () => {
    const { world: ecs, registry, view, monster, puppet, instance, hidden } = await world(spec);
    const model = instance()!;
    expect(model.issues).toEqual([]);
    expect(model.meshNodeNames()).toEqual([spec.key]);
    expect([registry.instanceCount, registry.meshEntityCount, registry.baseMaterialCount, registry.tintMaterialCount]).toEqual([1, 1, 1, 0]);
    expect(ecs.get(model.nodes.get(spec.key)!, ShadowParticipation).unwrap()).toMatchObject({ cast: true, receive: true });
    expect(model.isShown).toBe(true);
    expect(hidden(model.root as unknown as number)).toBe(false);
    expect(view.bodyOf(monster.id)).toBeNull();
    expect(puppet.drawn).toBe(true);
    expect(model.overlayStates).toEqual(spec.overlay ? ['attack', 'hit'] : []);
    expect(ecs.get(model.root, Transform).unwrap().scale[0]).toBe(1);
  });

  it('朝向、大小、落地（按引擎的蒙皮算式算全部顶点）：脸朝规则里的朝向，大小合规格，脚底贴地、都在碰撞圆里，头顶标签在最高点上面', async () => {
    const { monster, puppet, frame, measure } = await world(spec);
    for (const yaw of [0, 2.2]) {
      monster.yaw = yaw;
      frame(40);
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      let low = Infinity, high = -Infinity, tall = 0, front = -Infinity, back = Infinity, left = -Infinity, right = Infinity;
      // 走完一整圈待机：每隔 6 拍量一次。
      for (let i = 0; i < Math.ceil(spec.seconds['idle']! * 10); i += 1) {
        frame(6);
        const m = measure();
        const [b, f] = m.along(fx, fz), [r, l] = m.along(fz, -fx);
        [low, high, tall] = [Math.min(low, m.minY - puppet.y), Math.max(high, m.minY - puppet.y), Math.max(tall, m.maxY - puppet.y)];
        [front, back, left, right] = [Math.max(front, f), Math.min(back, b), Math.max(left, l), Math.min(right, r)];
      }
      const m = measure();
      // 脸朝规则里的朝向，脚在碰撞圆里。
      const [ahead, behind] = [m.bone(spec.facing[0]), m.bone(spec.facing[1])];
      expect((ahead[0] - behind[0]) * fx + (ahead[2] - behind[2]) * fz).toBeGreaterThan(0.1);
      for (const name of spec.feet) {
        const p = m.bone(name);
        expect(Math.hypot(p[0] - monster.x, p[2] - monster.z), name).toBeLessThan(MONSTER_TIERS[spec.tier - 1]!.radius);
      }
      // 整圈待机里脚底一直贴着地：不悬空、不陷下去。
      expect(low).toBeGreaterThan(-0.01);
      expect(high).toBeLessThan(0.02);
      const within = (value: number, [lo, hi]: readonly [number, number], what: string) => {
        expect(value, what).toBeGreaterThan(lo);
        expect(value, what).toBeLessThan(hi);
      };
      within(tall, spec.tall, '高');
      within(front - back, spec.long, '长');
      within(left - right, spec.wide, '宽');
      // 头顶血条在最高点上面，又不飘在半空（占位兽人、占位狼高得多，照它们的高度挂会空出七八十厘米）。
      expect(puppet.model.height - tall).toBeGreaterThan(0.2);
      expect(puppet.model.height - tall).toBeLessThan(0.55);
      if (yaw === 0) console.log(`[${spec.key}] 待机：高 ${tall.toFixed(2)} 米（头顶标签 ${puppet.model.height}），前 ${front.toFixed(2)}、后 ${(-back).toFixed(2)}、左 ${left.toFixed(2)}、右 ${(-right).toFixed(2)} 米；脚底离地 ${(low * 100).toFixed(1)}～${(high * 100).toFixed(1)} 厘米`);
    }
  });

  it('按规则的速度跑（跑步动画正好是原速）：踩在地上的脚往后走的速度和身体前进的速度对得上，不打滑；身体不陷进地里', async () => {
    const { world: ecs, monster, puppet, doc, frame, instance } = await world(spec);
    const speed = MONSTER_TIERS[spec.tier - 1]!.speed;
    monster.moveSpeed = speed;
    frame(12);
    const mesh = doc.meshes[0]!, soles: number[] = [];
    // 脚底 = 绑定姿势下离地不到 2 厘米的顶点。
    for (let v = 0; v < mesh.positions.length / 3; v += 1) if (mesh.positions[v * 3 + 1]! < 0.02) soles.push(v);
    expect(soles.length).toBeGreaterThan(15);
    const cycle = Math.round(spec.seconds['run']! / DT);
    const sample = () => soles.map((v) => {
      const at = skinnedVertex(ecs, instance()!, doc, v);
      return [at[1] - puppet.y, at[2] - puppet.z] as const;
    });
    let before = sample(), lowest = Infinity, frames = 0;
    const speeds: number[] = [];
    for (let i = 0; i < cycle; i += 1) {
      frame();
      const after = sample();
      lowest = Math.min(lowest, ...after.map((p) => p[0]));
      // 前后两拍都贴着地（离地不到 1.2 厘米）的那些顶点往后走多快（模型原地播，所以量到的就是脚对身体的速度）。
      const planted = after.map((_, k) => k).filter((k) => before[k]![0] < 0.012 && after[k]![0] < 0.012);
      if (planted.length > 0) {
        frames += 1;
        for (const k of planted) speeds.push((before[k]![1] - after[k]![1]) / DT);
      }
      before = after;
    }
    const mean = speeds.reduce((a, b) => a + b, 0) / speeds.length;
    console.log(`[${spec.key}] 跑步：${cycle} 拍里 ${frames} 拍有脚踩着地，踩着的地方往后走平均 ${mean.toFixed(2)} 米 / 秒（规则 ${speed}，${Math.min(...speeds).toFixed(2)}～${Math.max(...speeds).toFixed(2)}）；最低点离地 ${(lowest * 100).toFixed(1)} 厘米`);
    expect(frames).toBeGreaterThan(cycle * 0.3);
    expect(Math.abs(mean - speed) / speed).toBeLessThan(0.04);
    expect(lowest).toBeGreaterThan(-0.02);
  });

  it('站着出手：伤害在出手那一步就结算，所以 0.1 秒内武器（嘴）就伸到最远；停步站着打时离人还差多远（龙裔、禁卫够得着，狼差一掌、兽人差半米）；打完回到待机', async () => {
    const { state, monster, frame, measure } = await world(spec);
    frame(30);
    const front = () => measure().along(0, 1)[1];
    const idle = front();
    monster.lastAttackTick = state.tick;
    const track: number[] = [];
    for (let i = 0; i < 16; i += 1) {
      frame();
      track.push(front());
    }
    const most = Math.max(...track), at = track.indexOf(most);
    const stop = ruleReach(spec) * 0.8;
    console.log(`[${spec.key}] 出手：待机时最前 ${idle.toFixed(2)} 米，第 ${at + 1} 拍（${((at + 1) / 60).toFixed(2)} 秒）伸到 ${most.toFixed(2)} 米；头 0.1 秒最远 ${Math.max(...track.slice(0, 6)).toFixed(2)} 米。规则：停步时离人的圆心 ${stop.toFixed(2)} 米，人的圆柱半径 ${FIGHTER_RADIUS}`);
    expect(most).toBeGreaterThan(spec.reach[0]);
    expect(most).toBeLessThan(spec.reach[1]);
    // 够不够得着是模型动作定的，规则照样结算伤害。兽人差的这半米从游戏镜头看是“棒子砸在脚跟前”，要不要让美术改成往前跨一步由制作人定；
    // 这里钉住现在的数，动作重做或者规则改了停步距离时会提醒。
    expect(stop - FIGHTER_RADIUS - most).toBeCloseTo(spec.short, 1);
    // 命中姿势在最开头：0.1 秒内已经伸到最远处的九成五以上。
    expect(Math.max(...track.slice(0, 6))).toBeGreaterThan(most * 0.95);
    state.tick += Math.round(1.2 * TICKS_PER_SECOND);
    frame(12);
    expect(front()).toBeCloseTo(idle, 0);
  });

  it('眩晕播自己的动作；倒地最后躺平、不陷进地里，躺一会儿就收走，占位身体不出来顶替', async () => {
    const { view, state, monster, puppet, frame, instance, measure, hidden } = await world(spec);
    const table = instance()!.driver!.table, clip = (name: string) => table.clips.findIndex((c) => c.name === name);
    monster.stunTicks = 999;
    frame(12);
    expect(instance()!.driver!.weights[clip('stun')]).toBe(1);
    monster.stunTicks = 0;
    frame(12);
    const model = instance()!;
    monster.alive = false;
    monster.deathTick = state.tick;
    frame(Math.ceil(spec.seconds['death']! / DT) + 4);
    expect(model.isShown).toBe(true);
    const down = measure();
    console.log(`[${spec.key}] 倒地：最高 ${(down.maxY - puppet.y).toFixed(2)} 米，最低 ${((down.minY - puppet.y) * 100).toFixed(1)} 厘米，离原点最远 ${down.reach.toFixed(2)} 米`);
    expect(down.maxY - puppet.y).toBeLessThan(spec.lying);
    expect(down.minY - puppet.y).toBeGreaterThan(-0.02);
    frame(Math.ceil((MONSTER_DEATH_LINGER + 0.1) / DT));
    expect(instance()).toBeNull();
    expect(hidden(model.root as unknown as number)).toBe(true);
    expect(view.bodyOf(monster.id)).toBeNull();
    expect(puppet.drawn).toBe(false);
  });
});
