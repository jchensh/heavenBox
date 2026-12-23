/**
 * 烬冠古龙第 3 版（assets/models/monsters/ember_dragon.glb，2026-12-23 换上：能张开扇动的大翼、能张开的嘴、9 段动作）的专门测试。
 * 这个文件就是 assets/models/_test/ember_dragon_v3.glb 原样拷过来的（报告在同目录的 ember_dragon_v3.report.md）。
 *
 * 四层：
 *  1. 清单 / 索引（纯数据）：首领槽位用上了这个文件，9 段动作的名字对得上，叠加的根骨骼 upper 在骨架里；
 *  2. 文件本身（用引擎自己的 glTF 解析器读）：动作时长、骨骼数、脖子和两只翅膀挂在 upper 下面；
 *  3. 运行时（真的引擎 World，没有渲染器）：首领换成模型后占位身体藏好；用引擎的蒙皮算式把顶点算出来，
 *     核对脸朝哪、多长多高、脚踩没踩地、身体伸出规则的碰撞圆多少、咬的那一下够不够得着人；
 *  4. 首领换代（美术模型这条路）：倒地后藏好；下一代回来时从很小长到更大一圈、头顶标签抬高、材质换成更“烧”的一份；
 *     材质只按热度级别建（最多 4 个），带网格的实体始终是 1 个；
 *  5. 第 3 版新加的：翅膀真的在扇、三段攻击首尾接得上、喷火 / 砸地 / 落地 / 怒吼的时刻、下一代从天而降。
 *
 * 这里证明不了的：画面上实际的样子（贴图、自发光亮不亮、双面、影子）、帧率、动作连起来好不好看。要靠构建后截图 / 真人看。
 * 加载用的是 glb-memory-source.ts 的内存加载器（不解贴图、不经过资源包）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { parseGlb } from '@forgeax/engine/gltf';
import { MeshRenderer, renderComponentsPlugin, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { scenePlugin, Transform } from '@forgeax/engine/scene';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { BOSS_TIER, FIGHTER_RADIUS, MONSTER_ATTACK_RANGE, MONSTER_TIERS, TICKS_PER_SECOND } from '../../sim/config.ts';
import { BOSS_ARENA_RADIUS, bossRespawnTicks } from '../../sim/index.ts';
import { createMatch } from '../../sim/match.ts';
import { buildClipTable, missingStates, oneShotSeconds } from '../clip-map.ts';
import { DragonFire, FIRE_FRAMES, fireKit } from '../dragon-fire.ts';
import { BEACON_FAR, BEACON_NEAR, beaconWidth } from '../landmark.ts';
import { createMaterials } from '../materials.ts';
import { BOSS_HEAT_EMISSIVE, BOSS_HEAT_TINT, BOSS_HEAT_TINT_MIX, bossHeatValues, BREATH_FADE, BREATH_TO, MONSTER_DEATH_LINGER } from '../model-monster-layer.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { MONSTER_TIER_SLOTS, resolveSlot, slotReport } from '../model-slots.ts';
import { BOSS_LOOK_LEVELS, BOSS_SCALE_MAX, BOSS_SPAWN_POP_SECONDS, bossLookLevel, bossScale, MonsterView } from '../monster-view.ts';
import { SHAKE_REACH, shakeOffset, startShake } from '../royale-camera.ts';
import { MATERIAL_BUDGET } from '../royale.pack.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { extremeVertex, frontMostVertex, measureSkinned, skinnedVertex, type SkinnedDoc } from './skin-measure.ts';

const SLOT = 'monster.ember_dragon';
const DRAGON = 'monsters/ember_dragon.glb';
const DRAGON_PATH = `assets/models/${DRAGON}`;
const SOURCE_PATH = 'assets/models/_test/ember_dragon_v3.glb';
const MATERIAL = 'ember_dragon';
const MESH_NODE = 'ember_dragon';
const DT = 1 / 60;
const dragonBytes = (): Uint8Array => new Uint8Array(readFileSync(DRAGON_PATH));
/** 首领的规则数值（碰撞半径 2.2 米等）。 */
const BOSS = MONSTER_TIERS[BOSS_TIER - 1]!;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

type DragonDoc = SkinnedDoc & {
  nodes: { name: string }[];
  materials: { name: string }[];
  animationClips: { name: string; duration: number }[];
};

async function parseDragon(): Promise<DragonDoc> {
  const bytes = dragonBytes();
  const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, DRAGON);
  if (!parsed.ok) throw new Error(`解析失败：${String((parsed.error as { code?: unknown }).code)}`);
  return parsed.value as unknown as DragonDoc;
}

describe('清单和索引', () => {
  it('首领槽位用上了这个文件，没有缺项；摆法全是默认值（模型已经按真实尺寸、脸朝 +Z 做好）；同时最多 1 个', () => {
    expect(MONSTER_TIER_SLOTS[BOSS_TIER - 1]).toBe(SLOT);
    const row = slotReport(MODEL_MANIFEST, IMPORTED_MODELS).find((r) => r.id === SLOT)!;
    expect(row).toMatchObject({ use: 'model', file: DRAGON, reason: '文件已导入', issues: [] });
    const slot = resolveSlot(SLOT, MODEL_MANIFEST, IMPORTED_MODELS)!;
    expect([slot.scale, slot.yaw, slot.offset]).toEqual([1, 0, [0, 0, 0]]);
    expect(slot.runSpeed).toBe(4.8);
    // run 动画是按 4.8 米 / 秒做的，正好是首领的移动速度：跑起来按原速播，脚不滑。
    expect(slot.runSpeed).toBe(BOSS.speed);
    expect(slot.maxInstances).toBe(1);
    expect(Object.keys(slot.materials)).toEqual([MATERIAL]);
    // 不染色、没有装备。
    expect([slot.tints, slot.gear]).toEqual([[], null]);
    // 叠加的根是 upper（脖子和翅膀的共同上级）；它在文件的节点里（否则会报“缺骨骼 upper”）。
    expect(slot.overlay).toEqual({ root: 'upper', states: ['attack', 'hit', 'roar'] });
    expect(slot.nodes).toContain('upper');
  });

  it('就是 _test/ember_dragon_v3.glb 原样拷过来的（原件还在的话逐字节相同）', () => {
    if (!existsSync(SOURCE_PATH)) return;
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    expect(sha(DRAGON_PATH)).toBe(sha(SOURCE_PATH));
  });

  it('9 段动作的名字和索引一致、时长等于规格；攻击是拍地、咬、喷火三段；眩晕没有片段，走退路（首领本来也不吃眩晕）', async () => {
    const slot = resolveSlot(SLOT, MODEL_MANIFEST, IMPORTED_MODELS)!;
    const doc = await parseDragon();
    expect(Object.keys(slot.clips).sort()).toEqual(['arrive', 'attack_bite', 'attack_breath', 'attack_slam', 'death', 'hit', 'idle', 'roar', 'run']);
    expect(doc.animationClips.map((c) => c.name).sort()).toEqual(Object.keys(slot.clips).sort());
    const durations = Object.fromEntries(doc.animationClips.map((c) => [c.name, Math.round(c.duration * 1000) / 1000]));
    expect(durations).toEqual({ idle: 6, run: 1, attack_bite: 2.3, attack_breath: 2.3, attack_slam: 2.3, hit: 0.3, death: 3.2, roar: 2.6, arrive: 2.4 });
    expect(slot.clipOverrides).toEqual({ attack: ['attack_slam', 'attack_bite', 'attack_breath'] });
    const table = buildClipTable(doc.animationClips.map((c) => ({ name: c.name, duration: c.duration })), slot.clipOverrides);
    const names = (state: keyof typeof table.byState) => table.byState[state].map((i) => table.clips[i]!.name);
    expect([names('idle'), names('run'), names('attack'), names('hit'), names('death')]).toEqual([['idle'], ['run'], ['attack_slam', 'attack_bite', 'attack_breath'], ['hit'], ['death']]);
    expect([names('roar'), names('arrive')]).toEqual([['roar'], ['arrive']]);
    // 怪物用不到突进 / 回旋斩 / 搜刮；眩晕没有片段时用 idle。
    expect(missingStates(table)).toContain('stun');
    expect(oneShotSeconds(table, 'death')).toBeCloseTo(3.2, 3);
    // 首领每 1.8 秒出手一次，每一段在那之前蓄好下一段的力；没等到下一次出手，再用半秒收回站姿。所以片段比间隔长半秒（见 manifest.ts）。
    expect(oneShotSeconds(table, 'attack')).toBeCloseTo(BOSS.attackIntervalSeconds + 0.5, 3);
  });

  it('骨架：67 根骨骼（上限 70）；upper 下面是脖子、头、下颌和两只翅膀，没有腿；1 个网格、1 个材质、面数在规格以内', async () => {
    const doc = await parseDragon();
    const skeleton = doc.skeletons[0]!;
    expect(skeleton.jointCount).toBe(67);
    const under = (root: string) => skeleton.jointPaths.filter((p) => p.split('/').includes(root)).map((p) => p.split('/').pop()!);
    expect(under('neck').sort()).toEqual(['head', 'jaw', 'neck', 'neck_1', 'neck_2', 'neck_3', 'neck_4']);
    const upper = under('upper');
    expect(upper.filter((n) => n.startsWith('wing_'))).toHaveLength(30);
    expect(upper.filter((n) => /leg|foot|tail|root|spine|chest/.test(n))).toEqual([]);
    expect(upper).toHaveLength(1 + 7 + 30);
    expect(doc.meshes[0]!.positions.length / 3).toBeLessThan(13_000);
    expect(doc.meshes).toHaveLength(1);
    expect(doc.materials.map((m) => m.name)).toEqual([MATERIAL]);
    expect(new Set(doc.nodes.map((n) => n.name)).size).toBe(doc.nodes.length);
  });
});

// ── 运行时。

async function dragonWorld() {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  // 清单用正式的那一份；只给古龙文件的字节，战士和棘妖在这里加载不出来（退回占位，不影响首领）。
  const lease = acquireModelRegistry(world, assets, { source: createGlbMemorySource(assets, { [DRAGON]: dragonBytes() }) });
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
  const doc = await parseDragon();
  await lease.registry.settled;
  const state = createMatch({ seed: 7 });
  state.tick = 10 * TICKS_PER_SECOND;
  view.beginMatch(state);
  const boss = state.monsters.find((m) => m.tier === BOSS_TIER)!;
  boss.moveSpeed = 0;
  /** 镜头盯着首领（可见半径 8 米）画一帧，并让引擎的动画系统走一步。far = 把镜头挪到很远的地方。 */
  const frame = (now: number, far = false) => {
    view.update(state, 1, DT, now, boss.x + (far ? 900 : 0), boss.z, 0, 8);
    world.update(DT).unwrap();
  };
  const instance = () => view.tierModels.instanceOf(BOSS_TIER, boss.id);
  const rootOf = (entity: number) => world.get(entity as never, Transform).unwrap();
  const hidden = (entity: number) => world.get(entity as never, Visibility).unwrap().state === VisibilityStateValue.hidden;
  const materialsOf = (entity: number) => [...world.get(entity as never, MeshRenderer).unwrap().materials] as number[];
  const valuesOf = (handle: number) => (assets.read(handle as never).unwrap() as { values: { baseColor: number[]; emissive?: number[]; emissiveIntensity?: number; roughness?: number } }).values;
  const measure = () => measureSkinned(world, instance()!, doc, boss.x, boss.z);
  /** 鼻尖（绑定姿势下头上最靠前的那个顶点）现在的世界位置。 */
  const snoutVertex = frontMostVertex(doc, 'head');
  const snout = () => skinnedVertex(world, instance()!, doc, snoutVertex);
  /** 角尖现在的世界位置。 */
  const hornVertex = extremeVertex(doc, 'head', 1);
  const horn = () => skinnedVertex(world, instance()!, doc, hornVertex);
  return { world, assets, materials, registry: lease.registry, view, state, boss, puppet: view.monsters[boss.id]!, frame, instance, rootOf, hidden, materialsOf, valuesOf, measure, snout, horn, doc };
}

describe('运行时：首领用 ember_dragon 第 3 版', () => {
  it('镜头附近的首领换成模型：1 个带网格的实体，占位身体（含光环、软阴影）藏好；受击叠加可用；头顶标签照常', async () => {
    const { registry, view, boss, puppet, frame, instance, hidden, rootOf } = await dragonWorld();
    expect(registry.report().find((r) => r.id === SLOT)).toMatchObject({ status: 'ready', file: DRAGON, error: '' });
    // 模型还没轮到用（镜头在远处）：不建实例。
    frame(0, true);
    expect(registry.instanceCount).toBe(0);
    frame(1);
    const model = instance()!;
    expect(model).not.toBeNull();
    expect(model.issues).toEqual([]);
    expect(model.meshNodeNames()).toEqual([MESH_NODE]);
    expect([registry.instanceCount, registry.meshEntityCount, view.tierModels.count]).toEqual([1, 1, 1]);
    expect(model.driver).not.toBeNull();
    expect(model.overlayStates).toEqual(['attack', 'hit', 'roar']);
    expect(model.isShown).toBe(true);
    // 占位首领不画了：身体还给池子，池子里那一套（身体 + 光环 + 软阴影）全藏着。
    expect(view.bodyOf(boss.id)).toBeNull();
    const pools = (view as unknown as { pools: { all: { root: number; shadow: number | null }[] }[] }).pools;
    const body = pools[BOSS_TIER - 1]!.all[0]!;
    expect(hidden(body.root)).toBe(true);
    expect(hidden(body.shadow!)).toBe(true);
    // 仍然算“画出来了”（头顶的名字和血条照发）；位置跟着规则走；第 1 代不放大。
    expect(puppet.drawn).toBe(true);
    expect([rootOf(model.root).pos[0], rootOf(model.root).pos[2]]).toEqual([expect.closeTo(boss.x, 4), expect.closeTo(boss.z, 4)]);
    expect(rootOf(model.root).scale[0]).toBeCloseTo(1, 6);
    // 材质：模型自带 1 个，第 1 代不建别的。
    expect([registry.baseMaterialCount, registry.tintMaterialCount]).toEqual([1, 0]);
  });

  it('朝向、大小、落地（按引擎的蒙皮算式算全部顶点）：脸朝首领的朝向，体长 9 米，脚底贴地，头顶标签够高', async () => {
    const ctx = await dragonWorld();
    const { boss, puppet, frame, measure, horn } = ctx;
    for (const yaw of [0, Math.PI / 2, -2.2]) {
      boss.yaw = yaw;
      for (let i = 0; i < 40; i += 1) frame(1 + i * DT);
      const m = measure();
      // 模拟层约定 yaw = 0 朝 +Z，前进方向 = (sin yaw, cos yaw)。
      const fx = Math.sin(puppet.yaw), fz = Math.cos(puppet.yaw);
      // 画面上的朝向已经追上规则里的朝向（差整圈不算）。
      expect(Math.abs(Math.sin((puppet.yaw - yaw) / 2))).toBeLessThan(0.01);
      const [back, front] = m.along(fx, fz);
      const [right, left] = m.along(fz, -fx);
      // 头在前面、尾巴在后面：头骨在原点前方 2 米以上，尾巴尖在后方 4 米以上。
      const head = m.bone('head'), tail = m.bone('tail_10');
      expect((head[0] - boss.x) * fx + (head[2] - boss.z) * fz).toBeGreaterThan(2);
      expect((tail[0] - boss.x) * fx + (tail[2] - boss.z) * fz).toBeLessThan(-4);
      // 体长约 9 米（待机时趴踞，头收回来一点）；左右基本对称。
      expect(front - back).toBeGreaterThan(8.2);
      expect(front - back).toBeLessThan(9.4);
      expect(Math.abs(left + right)).toBeLessThan(0.6);
      // 脚底贴地（不悬空、不陷地）；待机时角尖约 4 米，头顶标签的高度（5.2 米）在它上面（伸展翅膀那两秒，翅膀会高过标签，没关系）。
      expect(Math.abs(m.minY - puppet.y)).toBeLessThan(0.02);
      expect(horn()[1] - puppet.y).toBeGreaterThan(3.3);
      expect(horn()[1] - puppet.y).toBeLessThan(puppet.model.height);
    }
  });

  it('占地和规则的碰撞圆（半径 2.2 米）对不上的地方：四只脚在圆里，但头、尾、翼都伸在圆外（量出来的数打印在日志里）', async () => {
    const { boss, puppet, frame, measure } = await dragonWorld();
    boss.yaw = 0;
    for (let i = 0; i < 40; i += 1) frame(1 + i * DT);
    const m = measure();
    const feet = ['forefoot_l', 'forefoot_r', 'hindfoot_l', 'hindfoot_r'].map((name) => {
      const p = m.bone(name);
      return Math.hypot(p[0] - boss.x, p[2] - boss.z);
    });
    // 四只脚（脚骨的位置）都在碰撞圆里。
    expect(Math.max(...feet)).toBeLessThan(BOSS.radius);
    const [back, front] = m.along(0, 1);
    const [right, left] = m.along(1, 0);
    // 身体比碰撞圆大得多：前面伸出 1 米以上（头和脖子），后面伸出 3 米以上（尾巴）；左右在圆以内。
    expect(front).toBeGreaterThan(BOSS.radius + 1);
    expect(-back).toBeGreaterThan(BOSS.radius + 3);
    expect(Math.max(left, -right)).toBeLessThan(BOSS.radius);
    // 玩家最近能贴到离首领中心 2.7 米（两个碰撞圆相切）：正面站在头的下方，背面站在尾巴里。
    const closest = BOSS.radius + FIGHTER_RADIUS;
    expect(front).toBeGreaterThan(closest);
    expect(-back).toBeGreaterThan(closest);
    console.log(
      `[古龙·占地] 规则碰撞圆半径 ${BOSS.radius} 米；模型待机时（第 1 代）：前 ${front.toFixed(2)} 米、后 ${(-back).toFixed(2)} 米、左 ${left.toFixed(2)} 米、右 ${(-right).toFixed(2)} 米，` +
        `最远点离中心 ${m.reach.toFixed(2)} 米，最高 ${(m.maxY - puppet.y).toFixed(2)} 米；四只脚离中心 ${feet.map((d) => d.toFixed(2)).join(' / ')} 米。` +
        `最大的一代（×${BOSS_SCALE_MAX}）：前 ${(front * BOSS_SCALE_MAX).toFixed(2)}、后 ${(-back * BOSS_SCALE_MAX).toFixed(2)}、脚最远 ${(Math.max(...feet) * BOSS_SCALE_MAX).toFixed(2)} 米（碰撞圆不变）`,
    );
  });

  it('咬：出手后头往前下方探出去，鼻尖够到的距离和规则的出手距离（5.1 米）差不多；一口播完回到待机', async () => {
    const { state, boss, puppet, frame, measure } = await dragonWorld();
    boss.yaw = 0;
    for (let i = 0; i < 40; i += 1) frame(1 + i * DT);
    const idle = measure();
    const idleFront = idle.along(0, 1)[1], idleHead = idle.bone('head');
    // 这一步出手；画面在同一步开始播 attack_bite，命中姿势在最开头。
    boss.lastAttackTick = state.tick;
    let reach = 0, lowestHead = Infinity;
    for (let i = 1; i <= 12; i += 1) {
      state.tick += 1;
      frame(2 + i * DT);
      const m = measure();
      reach = Math.max(reach, m.along(0, 1)[1]);
      lowestHead = Math.min(lowestHead, m.bone('head')[1] - puppet.y);
    }
    // 规则：首领中心到玩家中心不超过 碰撞半径 + 玩家半径 + 出手距离 就能打到。
    const ruleReach = BOSS.radius + FIGHTER_RADIUS + MONSTER_ATTACK_RANGE;
    expect(ruleReach).toBeCloseTo(5.1, 6);
    expect(reach).toBeGreaterThan(idleFront + 0.8);
    // 鼻尖最远探到的地方：比“最远能打到的玩家”的身体表面（中心距 5.1 米 − 玩家半径 0.5 米 = 4.6 米）不短于半米，也不会穿过去一大截。
    expect(reach).toBeGreaterThan(ruleReach - FIGHTER_RADIUS - 0.5);
    expect(reach).toBeLessThan(ruleReach + 0.5);
    // 头压低到 1.5 米以下（玩家身高 1.8 米）：是往人身上咬，不是在头顶上空咬。
    expect(lowestHead).toBeLessThan(1.5);
    expect(lowestHead).toBeLessThan(idleHead[1] - puppet.y - 1);
    // 一口播完（2.3 秒，含蓄下一段的力）再过一会儿：回到待机的姿势。
    state.tick += Math.round(2.6 * TICKS_PER_SECOND);
    for (let i = 0; i < 30; i += 1) frame(4 + i * DT);
    const after = measure();
    expect(after.along(0, 1)[1]).toBeCloseTo(idleFront, 0);
    console.log(`[古龙·咬] 待机时鼻尖在前方 ${idleFront.toFixed(2)} 米；咬的时候最远探到 ${reach.toFixed(2)} 米、头最低压到离地 ${lowestHead.toFixed(2)} 米；规则的出手距离（中心到中心）${ruleReach.toFixed(1)} 米`);
  });

  it('咬完甩头是连着甩的，不是在左右两边瞬移：鼻尖每一拍挪得不远，左右掉头之间至少隔 0.1 秒', async () => {
    // 这一版动作之前出过的毛病：甩头 4.6 帧一个来回，30 帧 / 秒下头“停两帧、一帧横跳 1.2 米、再停两帧”，0.2 秒内来回 3 次，
    // 游戏里看着是抖。改成 10 帧一个来回以后，这里按游戏的节拍（每秒 60 拍）逐拍量鼻尖，守住两条：
    //  ① 咬到位以后，鼻尖一拍最多挪 0.4 米（毛病版是 0.65 米）；② 左右方向两次掉头之间至少隔 6 拍 = 0.1 秒（毛病版只隔 2 拍）。
    const { state, boss, frame, snout } = await dragonWorld();
    boss.yaw = 0;
    for (let i = 0; i < 40; i += 1) frame(1 + i * DT);
    boss.lastAttackTick = state.tick;
    const track: [number, number, number][] = [];
    for (let i = 1; i <= 48; i += 1) {
      state.tick += 1;
      frame(2 + i * DT);
      track.push(snout());
    }
    // 朝向 0 = 脸朝 +Z，所以世界 X 就是“龙的左右”。前 8 拍（0.13 秒）是出手那一下猛地探出去，有意做得快，不算在内。
    const SETTLED = 8;
    let maxStep = 0, swing = 0;
    const turns: number[] = [];
    for (let i = SETTLED; i < track.length; i += 1) {
      const a = track[i - 1]!, b = track[i]!;
      maxStep = Math.max(maxStep, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
      swing = Math.max(swing, Math.abs(b[0] - boss.x));
      if (i + 1 < track.length) {
        const before = b[0] - a[0], after = track[i + 1]![0] - b[0];
        if (before * after < 0 && Math.min(Math.abs(before), Math.abs(after)) > 0.01) turns.push(i);
      }
    }
    const gaps = turns.slice(1).map((t, k) => t - turns[k]!);
    console.log(`[古龙·甩头] 鼻尖最多甩到中线旁 ${swing.toFixed(2)} 米；咬到位后一拍最多挪 ${maxStep.toFixed(2)} 米；左右掉头在第 ${turns.map((t) => t + 1).join('、')} 拍（间隔 ${gaps.join('、')} 拍）`);
    // 确实甩了（不是把甩头删掉了事），而且是一个来回以上。
    expect(swing).toBeGreaterThan(0.4);
    expect(turns.length).toBeGreaterThanOrEqual(2);
    expect(maxStep).toBeLessThan(0.4);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(6);
  });

  it('受击：脖子和头甩一下、翅膀一抖，四只脚不动', async () => {
    const { view, state, boss, frame, measure } = await dragonWorld();
    boss.yaw = 0;
    for (let i = 0; i < 40; i += 1) frame(1 + i * DT);
    const before = measure();
    const feet = ['forefoot_l', 'forefoot_r', 'hindfoot_l', 'hindfoot_r'];
    // bone() 是调用时现算的，所以“之前的位置”要现在就取出来。
    const was = before.bone('head');
    const feetBefore = feet.map((name) => before.bone(name));
    view.onEvent({ type: 'attack', targetKind: 'monster', targetId: boss.id } as never, 1 + 40 * DT);
    let headMoved = 0, feetMoved = 0;
    for (let i = 1; i <= 8; i += 1) {
      state.tick += 1;
      frame(1 + (40 + i) * DT);
      const m = measure();
      const head = m.bone('head');
      headMoved = Math.max(headMoved, Math.hypot(head[0] - was[0], head[1] - was[1], head[2] - was[2]));
      feet.forEach((name, k) => {
        const p = m.bone(name), q = feetBefore[k]!;
        feetMoved = Math.max(feetMoved, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
      });
    }
    expect(headMoved).toBeGreaterThan(0.05);
    expect(feetMoved).toBeLessThan(0.02);
  });
});

describe('首领换代：美术模型也跟着变（更大、更热、标签更高、出场从地里拔起来、倒地后藏好）', () => {
  it('热度材质的算法：0 级不变；越热底色越往烧红的铁色靠、自发光越亮；只做乘法，不碰别的参数', () => {
    const base = { baseColor: [0.8, 0.8, 0.8, 1], emissive: [1, 1, 1], emissiveIntensity: 2 };
    expect(bossHeatValues(base, 0)).toEqual({ baseColor: [0.8, 0.8, 0.8, 1], emissiveIntensity: 2 });
    const hot = bossHeatValues(base, 1) as { baseColor: number[]; emissiveIntensity: number };
    expect(hot.baseColor).toEqual([0, 1, 2].map((i) => expect.closeTo(0.8 * (1 + (BOSS_HEAT_TINT[i]! - 1) * BOSS_HEAT_TINT_MIX), 9)).concat([1]));
    expect(hot.emissiveIntensity).toBeCloseTo(2 * (1 + BOSS_HEAT_EMISSIVE), 9);
    // 红色通道不变，绿、蓝被压低：整体变红，不会比原来更亮（不靠提亮底色来“发光”）。
    expect(hot.baseColor[0]).toBeCloseTo(0.8, 9);
    expect(hot.baseColor[1]).toBeLessThan(0.8);
    expect(hot.baseColor[2]).toBeLessThan(hot.baseColor[1]!);
    // 一级比一级热。
    let last = 2;
    for (let level = 1; level < BOSS_LOOK_LEVELS; level += 1) {
      const v = bossHeatValues(base, level / (BOSS_LOOK_LEVELS - 1)) as { emissiveIntensity: number };
      expect(v.emissiveIntensity).toBeGreaterThan(last);
      last = v.emissiveIntensity;
    }
    // 文件里没写自发光的模型：只改底色，不凭空加自发光。文件里什么都没写：按白色算。乱七八糟的热度不出错。
    expect(Object.keys(bossHeatValues({ baseColor: [1, 1, 1, 1] }, 1))).toEqual(['baseColor']);
    expect((bossHeatValues({}, 0) as { baseColor: number[] }).baseColor).toEqual([1, 1, 1, 1]);
    for (const bad of [Number.NaN, -3, Infinity]) expect((bossHeatValues(base, bad) as { emissiveIntensity: number }).emissiveIntensity).toBeGreaterThanOrEqual(2);
  });

  it('倒地：播倒地动作时还显示着；播完再躺一会儿就藏好（模型和占位身体都不留在原地）；下一代回来时还是那 1 个实例，动作从头来', async () => {
    const { registry, view, state, boss, puppet, frame, instance, hidden, measure } = await dragonWorld();
    frame(1);
    const model = instance()!;
    const headUp = measure().bone('head')[1] - puppet.y;
    expect(headUp).toBeGreaterThan(2);
    // 第 1 代被打死：这一帧起播 death（3.2 秒），模型还在。
    boss.alive = false;
    boss.deathTick = state.tick;
    for (let i = 1; i <= 192; i += 1) {
      state.tick += 1;
      frame(1 + i * DT);
    }
    expect(instance()).toBe(model);
    expect(model.isShown).toBe(true);
    expect(puppet.drawn).toBe(true);
    // 倒地的姿势：头落到地上附近，全身最高不到 2.6 米；没有陷进地里。
    const down = measure();
    expect(down.bone('head')[1] - puppet.y).toBeLessThan(1.2);
    expect(down.maxY - puppet.y).toBeLessThan(2.6);
    expect(down.minY - puppet.y).toBeGreaterThan(-0.03);
    // death 播完（3.2 秒）+ 再躺 MONSTER_DEATH_LINGER 秒之后：模型收回藏好（挪到地下），占位身体也不出来顶替，头顶标签不画。
    state.tick += Math.round((MONSTER_DEATH_LINGER + 0.2) * TICKS_PER_SECOND);
    frame(5);
    expect(instance()).toBeNull();
    expect(view.tierModels.count).toBe(0);
    expect(model.isShown).toBe(false);
    expect(hidden(model.root)).toBe(true);
    expect(view.bodyOf(boss.id)).toBeNull();
    expect(puppet.drawn).toBe(false);
    // 死着的这段时间一直藏着。
    state.tick += 30 * TICKS_PER_SECOND;
    frame(35);
    expect(model.isShown).toBe(false);
    expect(view.bodyOf(boss.id)).toBeNull();
    // 第 2 代出现（规则层：同一个 id，generation + 1）：还是那一个实例，不多建实体；过了出场的时间后是站着的待机姿势，不是倒地的姿势。
    boss.alive = true;
    boss.deathTick = -1;
    boss.generation = 2;
    for (let i = 0; i <= 80; i += 1) frame(40 + i * DT);
    expect(instance()).toBe(model);
    expect([registry.instanceCount, registry.meshEntityCount]).toEqual([1, 1]);
    expect(model.isShown).toBe(true);
    expect(puppet.drawn).toBe(true);
    // 第 3 版待机时头会慢慢起伏（呼吸、转头），两次量的相位不同，差几厘米是正常的；躺在地上的话头不到 1.2 米。
    expect(Math.abs(measure().bone('head')[1] - puppet.y - headUp * bossScale(2))).toBeLessThan(0.25);
  });

  it('新一代：从很小拔起来，长到比上一代大一圈；头顶标签按倍数抬高；材质换成更热的一份（每级只建 1 个）；重开一局回到原样', async () => {
    const { registry, materials, view, state, boss, puppet, frame, instance, rootOf, materialsOf, valuesOf, horn } = await dragonWorld();
    frame(1);
    const model = instance()!;
    const mesh = model.nodes.get(MESH_NODE)! as unknown as number;
    const baseHandle = registry.baseMaterial(SLOT, MATERIAL)! as unknown as number;
    const baseValues = valuesOf(baseHandle);
    const height1 = puppet.model.height;
    /** 待机时角尖最高到过多少米：量 6 秒，每 0.1 秒一次。 */
    const idlePeak = (from: number): number => {
      let peak = 0;
      for (let i = 0; i < 360; i += 1) {
        frame(from + i * DT);
        if (i % 6 === 0) peak = Math.max(peak, horn()[1] - puppet.y);
      }
      return peak;
    };
    const tall1 = idlePeak(1);
    // 待机时角尖在头顶标签（5.2 米）下面。
    expect(tall1).toBeGreaterThan(3.5);
    expect(tall1).toBeLessThan(height1);
    // 第 1 代：模型原样（没有替换材质），大小 1，标签高度就是清单里的 5.2 米。
    expect(materialsOf(mesh)).toEqual([]);
    expect(height1).toBeCloseTo(5.2, 6);
    expect(registry.materialCount).toBe(1);
    // 文件里的自发光：系数 [1,1,1]、亮度 1（靠自发光贴图决定哪里亮）。
    expect([baseValues.emissive, baseValues.emissiveIntensity]).toEqual([[1, 1, 1], 1]);
    // 死掉、藏好。
    boss.alive = false;
    boss.deathTick = state.tick - 10 * TICKS_PER_SECOND;
    frame(5);
    expect(model.isShown).toBe(false);
    // 第 2 代在画面里出现：第一帧很小，然后长到这一代的大小（先冲过头一点再落回，和占位首领同一条曲线）。
    boss.alive = true;
    boss.deathTick = -1;
    boss.generation = 2;
    frame(6);
    expect(instance()).toBe(model);
    expect(rootOf(model.root).scale[0]).toBeLessThan(0.2);
    frame(6 + BOSS_SPAWN_POP_SECONDS * 0.6);
    expect(rootOf(model.root).scale[0]).toBeGreaterThan(bossScale(2));
    frame(6 + BOSS_SPAWN_POP_SECONDS + 0.2);
    expect([...rootOf(model.root).scale]).toEqual([0, 1, 2].map(() => expect.closeTo(bossScale(2), 5)));
    // 头顶标签抬高；模型真的更高了，标签仍然在最高点上面。
    expect(puppet.model.height).toBeCloseTo(height1 * bossScale(2), 9);
    const tall2 = idlePeak(8);
    expect(tall2).toBeCloseTo(tall1 * bossScale(2), 1);
    expect(tall2).toBeLessThan(puppet.model.height);
    console.log(`[古龙·换代] 待机时最高点：第 1 代 ${tall1.toFixed(2)} 米（标签 ${height1.toFixed(2)} 米），第 2 代 ${tall2.toFixed(2)} 米（标签 ${puppet.model.height.toFixed(2)} 米）`);
    // 材质：换成第 1 级热度的那一份（复制自带的，自发光更亮、底色偏红；粗糙度等其他参数不变）。
    const heat1 = materialsOf(mesh);
    expect(heat1).toHaveLength(1);
    expect(heat1[0]).not.toBe(baseHandle);
    expect(registry.materialCount).toBe(2);
    const v1 = valuesOf(heat1[0]!);
    expect(v1.emissiveIntensity).toBeCloseTo((baseValues.emissiveIntensity ?? 1) * (1 + BOSS_HEAT_EMISSIVE / (BOSS_LOOK_LEVELS - 1)), 5);
    expect(v1.baseColor[0]).toBeCloseTo(baseValues.baseColor[0]!, 5);
    expect(v1.baseColor[2]).toBeLessThan(baseValues.baseColor[2]!);
    expect(v1.roughness).toBe(baseValues.roughness);
    expect(valuesOf(baseHandle)).toEqual(baseValues);
    // 一直换到很后面的代：一代不比一代小，封顶 1.4 倍；热度一共 4 级，到顶后不再变；实体始终 1 个。
    // 热度材质是按使用借的：换到新的一级时旧的一级当场归还，所以任何一刻只留着 1 个（自带 1 + 热度 1 = 2）。
    // 同一级热度归还后再借，拿到的是新句柄（旧的作废），所以“见过几级”认自发光亮度，不认句柄。
    let lastScale = bossScale(2), lastGlow = v1.emissiveIntensity!;
    const seen = new Set<number>([Math.round(v1.emissiveIntensity! * 1e4)]);
    for (let g = 3; g <= 9; g += 1) {
      boss.generation = g;
      frame(20 + g);
      const scale = rootOf(model.root).scale[0]!;
      expect(scale).toBeCloseTo(bossScale(g), 5);
      expect(scale).toBeGreaterThanOrEqual(lastScale - 1e-6);
      lastScale = scale;
      const handle = materialsOf(mesh)[0]!;
      const glow = valuesOf(handle).emissiveIntensity!;
      seen.add(Math.round(glow * 1e4));
      // 挂在网格上的就是账本上这一级的那一个；上一级的已经不在了。
      expect(handle).toBe(registry.peekVariant(SLOT, MATERIAL, `boss-heat-${bossLookLevel(g)}`));
      expect([registry.baseMaterialCount, registry.tintMaterialCount, registry.variantMaterialCount]).toEqual([1, 1, 1]);
      expect(glow).toBeGreaterThanOrEqual(lastGlow - 1e-6);
      lastGlow = glow;
      expect(puppet.model.height).toBeCloseTo(height1 * bossScale(g), 9);
      expect([registry.instanceCount, registry.meshEntityCount]).toEqual([1, 1]);
    }
    expect(lastScale).toBeCloseTo(BOSS_SCALE_MAX, 5);
    expect(bossLookLevel(9)).toBe(BOSS_LOOK_LEVELS - 1);
    expect(seen.size).toBe(BOSS_LOOK_LEVELS - 1);
    expect(lastGlow).toBeCloseTo((baseValues.emissiveIntensity ?? 1) * (1 + BOSS_HEAT_EMISSIVE), 5);
    // 材质预算：古龙这条线任何一刻最多 1（自带）+ 1（正在用的那一级热度）= 2 个（以前建过的 4 级全留着，是 5 个）；整机的数见 hero-session.test.ts。
    expect([registry.baseMaterialCount, registry.tintMaterialCount]).toEqual([1, 1]);
    for (let level = 1; level < BOSS_LOOK_LEVELS - 1; level += 1) expect(registry.peekVariant(SLOT, MATERIAL, `boss-heat-${level}`)).toBeNull();
    expect(materials.count + registry.materialCount).toBeLessThanOrEqual(MATERIAL_BUDGET);
    // 首领死透、模型收回藏好：热度材质归还，网格换回自带的；同一代再出现时重新建一份，亮度还是那一级的。
    boss.alive = false;
    boss.deathTick = state.tick - 10 * TICKS_PER_SECOND;
    frame(40);
    expect(model.isShown).toBe(false);
    expect(materialsOf(mesh)).toEqual([]);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([0, 0]);
    boss.alive = true;
    boss.deathTick = -1;
    frame(41);
    expect(model.isShown).toBe(true);
    expect(materialsOf(mesh)).toEqual([registry.peekVariant(SLOT, MATERIAL, `boss-heat-${BOSS_LOOK_LEVELS - 1}`)]);
    expect(valuesOf(materialsOf(mesh)[0]!).emissiveIntensity).toBeCloseTo((baseValues.emissiveIntensity ?? 1) * (1 + BOSS_HEAT_EMISSIVE), 5);
    expect(valuesOf(materialsOf(mesh)[0]!).baseColor[2]).toBeLessThan(v1.baseColor[2]!);
    expect(registry.tintMaterialCount).toBe(1);
    // 新的一局：首领回到第 1 代——同一个实例，材质换回模型自带的，大小回到 1，标签回到原来的高度。热度材质全部归还，一个不留。
    const next = createMatch({ seed: 7 });
    next.tick = 10 * TICKS_PER_SECOND;
    view.beginMatch(next);
    const nextBoss = next.monsters.find((m) => m.tier === BOSS_TIER)!;
    nextBoss.moveSpeed = 0;
    view.update(next, 1, DT, 60, nextBoss.x, nextBoss.z, 0, 8);
    expect(view.tierModels.instanceOf(BOSS_TIER, nextBoss.id)).toBe(model);
    expect(materialsOf(mesh)).toEqual([]);
    expect(rootOf(model.root).scale[0]).toBeCloseTo(1, 6);
    expect(view.monsters[nextBoss.id]!.model.height).toBeCloseTo(height1, 9);
    expect([registry.tintMaterialCount, registry.borrowedMaterialCount]).toEqual([0, 0]);
    // 拆除时由 afterEach 核对：热度材质和模型资产全部归还，没有漏掉的句柄。
  });

  it('新一代在画面外出现：镜头过去时直接是新的大小和材质，不再播出场', async () => {
    const { state, boss, frame, instance, rootOf, materialsOf } = await dragonWorld();
    frame(1);
    const model = instance()!;
    const mesh = model.nodes.get(MESH_NODE)! as unknown as number;
    boss.alive = false;
    boss.deathTick = state.tick - 10 * TICKS_PER_SECOND;
    frame(2, true);
    boss.alive = true;
    boss.deathTick = -1;
    boss.generation = 3;
    frame(3, true);
    expect(instance()).toBeNull();
    frame(20);
    expect(instance()).toBe(model);
    expect(rootOf(model.root).scale[0]).toBeCloseTo(bossScale(3), 5);
    expect(materialsOf(mesh)).toHaveLength(1);
  });
});

describe('第 3 版：翅膀、三段攻击、喷火、怒吼、从天而降', () => {
  const tipOf = (m: { bone(name: string): [number, number, number] }) => m.bone('wing_l_a3');

  it('翅膀真的在动：站着时每 6 秒伸展一次（翼展十几米），跑起来每秒大扇一下；收拢时贴着身子', async () => {
    const { boss, frame, measure } = await dragonWorld();
    boss.yaw = 0;
    const width = (): number => {
      const [a, b] = measure().along(1, 0);
      return b - a;
    };
    let widest = 0, narrowest = Infinity, high = -Infinity, low = Infinity;
    for (let i = 0; i < 360; i += 1) {
      frame(1 + i * DT);
      if (i % 5 !== 0) continue;
      const w = width();
      [widest, narrowest] = [Math.max(widest, w), Math.min(narrowest, w)];
    }
    expect(widest).toBeGreaterThan(14);
    expect(narrowest).toBeLessThan(4.5);
    boss.moveSpeed = 4.8;
    for (let i = 0; i < 90; i += 1) {
      frame(8 + i * DT);
      if (i < 20) continue;
      const y = tipOf(measure())[1] ;
      [high, low] = [Math.max(high, y), Math.min(low, y)];
    }
    console.log(`[古龙·翅膀] 收拢时宽 ${narrowest.toFixed(1)} 米，张开最宽 ${widest.toFixed(1)} 米；跑动时翅尖上下 ${(high - low).toFixed(1)} 米`);
    expect(high - low).toBeGreaterThan(4);
  });

  it('三段攻击轮着来，前一段的结尾就是后一段的开头：下一次出手的那一刻，头和翅尖都不会跳', async () => {
    const { state, boss, frame, measure } = await dragonWorld();
    boss.yaw = 0;
    for (let i = 0; i < 30; i += 1) frame(1 + i * DT);
    const every = Math.round(BOSS.attackIntervalSeconds * TICKS_PER_SECOND);
    let head: number[] | null = null, tip: number[] | null = null, worst = 0;
    const far = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
    for (let i = 0; i < every * 4; i += 1) {
      if (i % every === 0) boss.lastAttackTick = state.tick;
      state.tick += 1;
      frame(2 + i * DT);
      const m = measure();
      // 出手后的第一拍（还没开始往前扑）：和上一拍比。第一次出手是从站姿来的，不算。
      if (i > every && i % every === 0) worst = Math.max(worst, far(m.bone('head'), head!), far(tipOf(m), tip!));
      [head, tip] = [[...m.bone('head')], [...tipOf(m)]];
    }
    console.log(`[古龙·连招] 换段的那一拍，头和翅尖最多挪 ${worst.toFixed(2)} 米`);
    expect(worst).toBeLessThan(0.9);
  });

  it('喷火只在喷火那一段里、嘴张着的时候：从嘴边往前、往下斜着喷；火只占 1 个实体，喷完藏好，不漏句柄', async () => {
    const { world, assets, materials, view, state, boss, frame, measure } = await dragonWorld();
    const fire = new DragonFire(world, assets, materials.glowSoft);
    cleanups.push(() => fire.dispose());
    boss.yaw = 0;
    for (let i = 0; i < 30; i += 1) frame(1 + i * DT);
    const burning: string[] = [];
    for (const n of [0, 1, 2]) {
      boss.lastAttackTick = state.tick;
      let first = -1, end = -1;
      for (let i = 0; i < 108; i += 1) {
        state.tick += 1;
        frame(2 + n * 1.8 + i * DT);
        fire.update(view.breath);
        expect(fire.visible).toBe(view.breath !== null);
        const b = view.breath;
        if (b === null) continue;
        if (first < 0) first = i * DT;
        end = i * DT;
        if (i % 10 !== 0 || i < 12) continue;
        // 嘴在头骨前面、离地一到三米；朝前（+Z）、朝下。
        const head = measure().bone('head');
        expect(b.at[2]).toBeGreaterThan(head[2]);
        expect(b.at[1]).toBeGreaterThan(0.6);
        expect(b.at[1]).toBeLessThan(3);
        expect(b.dir[2]).toBeGreaterThan(0.8);
        expect(b.dir[1]).toBeLessThan(0);
        expect(Math.hypot(...b.dir)).toBeCloseTo(1, 5);
      }
      if (first >= 0) burning.push(`第 ${n + 1} 段 ${first.toFixed(2)}～${end.toFixed(2)} 秒`);
      if (first >= 0) {
        expect(first).toBeLessThan(0.1);
        expect(end).toBeCloseTo(BREATH_TO + BREATH_FADE, 1);
      }
    }
    expect(burning).toHaveLength(1);
    console.log(`[古龙·喷火] ${burning.join('、')}`);
    expect(fire.meshEntityCount).toBe(1);
    expect(fireKit(0).triangleCount).toBeLessThan(5000);
    // 首尾相接的翻页动画：每张都不一样。
    expect(new Set(Array.from({ length: FIRE_FRAMES }, (_, i) => fireKit(i).positions[0]!.toFixed(4))).size).toBe(FIRE_FRAMES);
  });

  it('盯上人就吼一声（隔得太近不重复）；砸地、怒吼各报一次给特效和镜头', async () => {
    const { view, state, boss, frame, instance } = await dragonWorld();
    boss.yaw = 0;
    const seen: string[] = [];
    let now = 1;
    const run = (beats: number) => {
      for (let i = 0; i < beats; i += 1) {
        state.tick += 1;
        frame((now += DT));
        for (const cue of view.takeBossCues()) seen.push(cue.kind);
      }
    };
    run(60);
    expect(seen).toEqual([]);
    boss.targetFighterId = 0;
    run(60);
    expect(seen).toEqual(['roar']);
    const driver = instance()!.driver!;
    expect(driver.table.clips[driver.weights.indexOf(Math.max(...driver.weights))]!.name).toBe('roar');
    // 跟丢了马上又盯上：不再吼。
    boss.targetFighterId = -1;
    run(20);
    boss.targetFighterId = 0;
    run(60);
    expect(seen).toEqual(['roar']);
    // 连着出手三次：拍地那一段报一次。
    for (let n = 0; n < 3; n += 1) {
      boss.lastAttackTick = state.tick;
      run(108);
    }
    expect(seen).toEqual(['roar', 'slam']);
  });

  it('下一代从天而降：规则里还死着的最后 2.4 秒，画面上从十几米高飞下来，出现的那一步正好落稳，接着怒吼；不再“从地里拔起来”；规则状态一点没动', async () => {
    const { registry, view, state, boss, puppet, frame, instance, rootOf, measure } = await dragonWorld();
    boss.yaw = 0;
    frame(1);
    boss.alive = false;
    boss.deathTick = state.tick;
    state.tick += 12 * TICKS_PER_SECOND;
    frame(13);
    expect(instance()).toBeNull();
    const seen: string[] = [];
    let highest = 0, now = 20;
    for (let i = 0; i < 143; i += 1) {
      view.arrivalOverride = { seconds: 2.4 - i * DT, x: boss.x, z: boss.z };
      const before = JSON.stringify(boss);
      state.tick += 1;
      frame((now += DT));
      expect(JSON.stringify(boss)).toBe(before);
      for (const cue of view.takeBossCues()) seen.push(cue.kind);
      if (i === 5) {
        highest = measure().bone('head')[1] - puppet.y;
        // 飞来的已经是下一代：大小按第 2 代。
        expect(rootOf(instance()!.root).scale[0]).toBeCloseTo(bossScale(2), 5);
      }
    }
    expect(highest).toBeGreaterThan(12);
    expect(seen).toEqual(['land']);
    const feet = () => ['forefoot_l', 'forefoot_r', 'hindfoot_l', 'hindfoot_r'].map((n) => measure().bone(n));
    const landed = feet();
    expect(Math.max(...landed.map((p) => p[1] - puppet.y))).toBeLessThan(0.8);
    const model = instance();
    boss.alive = true;
    boss.deathTick = -1;
    boss.generation = 2;
    view.arrivalOverride = null;
    for (let i = 0; i < 40; i += 1) {
      state.tick += 1;
      frame((now += DT));
      expect(rootOf(instance()!.root).scale[0]).toBeCloseTo(bossScale(2), 5);
      for (const cue of view.takeBossCues()) seen.push(cue.kind);
    }
    expect(instance()).toBe(model);
    expect(seen).toEqual(['land', 'roar']);
    feet().forEach((p, i) => expect(Math.hypot(p[0] - landed[i]![0], p[2] - landed[i]![2])).toBeLessThan(0.35));
    expect([registry.instanceCount, registry.meshEntityCount]).toEqual([1, 1]);
  });

  it('按规则的时间表：缩圈缩完前 2.4 秒开始飞来，落点和规则层出现的位置一致', async () => {
    const { view, state, boss, instance, world } = await dragonWorld();
    boss.alive = false;
    boss.deathTick = state.tick;
    const total = bossRespawnTicks(state);
    expect(total).toBeGreaterThan(20 * TICKS_PER_SECOND);
    state.tick += total - Math.round(3 * TICKS_PER_SECOND);
    const look = () => {
      view.update(state, 1, DT, state.tick / TICKS_PER_SECOND, boss.homeX, boss.homeZ, 0, 8);
      world.update(DT).unwrap();
    };
    look();
    expect(instance()).toBeNull();
    state.tick += Math.round(1 * TICKS_PER_SECOND);
    look();
    const p = view.monsters[boss.id]!;
    expect(instance()!.isShown).toBe(true);
    expect([p.x, p.z]).toEqual([boss.homeX, boss.homeZ]);
  });
});

describe('中心的热气柱不罩在龙身上', () => {
  it('镜头在首领场地里（半径 30 米）时没有，走远了慢慢变粗到原样', () => {
    expect(beaconWidth(0)).toBe(0);
    expect(beaconWidth(BOSS_ARENA_RADIUS)).toBe(0);
    expect(beaconWidth((BEACON_NEAR + BEACON_FAR) / 2)).toBeCloseTo(0.5, 9);
    expect([beaconWidth(BEACON_FAR), beaconWidth(300), beaconWidth(Infinity)]).toEqual([1, 1, 1]);
  });
});

describe('镜头抖动', () => {
  it('离得越远抖得越轻、超过范围不抖；抖完归零；轻的一下顶不掉正在抖的重的一下', () => {
    const shake = { at: -9, seconds: 1, size: 0 };
    startShake(shake, 10, 0.4, 0.5, SHAKE_REACH + 1);
    expect(shakeOffset(shake, 10.05)).toEqual([0, 0]);
    startShake(shake, 10, 0.4, 0.5, 0);
    let most = 0;
    for (let t = 10; t < 10.5; t += DT) most = Math.max(most, Math.hypot(...shakeOffset(shake, t)));
    expect(most).toBeGreaterThan(0.2);
    expect(most).toBeLessThanOrEqual(0.4 * Math.hypot(1, 0.6));
    expect(shakeOffset(shake, 10.51)).toEqual([0, 0]);
    startShake(shake, 10.05, 0.1, 0.5, 0);
    expect(shake.at).toBe(10);
    startShake(shake, 20, 0.4, 0.5, SHAKE_REACH / 2);
    expect(shake.size).toBeCloseTo(0.2, 6);
  });
});
