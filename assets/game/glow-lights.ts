/**
 * 小光源：让“会发光的东西”真的把周围照亮（在这之前，全场只有一盏太阳 + 一盏轮廓光，发光体只是自己亮）。
 *
 * 五类，全部是引擎的点光源（PointLight，不投影，开销很小）：
 *  1. 王庭：正中和一圈余烬裂纹上的橙色火光（会轻微闪动）、四座方尖碑符文的青光——固定的；
 *  2. 掉落物：每件散件按品质色在脚下打一小圈色光，品质越高越亮、照得越远；遗物是暖金色，跟着袋子一起长出来才亮（bag-view.ts），不照着刚倒地的人。
 *     光源是一个固定大小的池子，每帧分给离镜头焦点最近（高品质优先）的那几件，画面外的不占名额；
 *  3. 主角补光：跟着镜头正在看的人，从镜头这一侧的斜上方打一盏很弱的暖光，让画面中心比四周亮一点、人脸和盔甲正面不发闷；
 *     身后上方再打一盏冷光，头盔和肩膀上出一圈亮边（2026-12-24，配合 self-look.ts 的放大和提亮）；
 *  4. 战斗闪光：暴击、钢刃回旋和各职业的 Q / 大招、升阶位、古龙砸地 / 落地 / 怒吼的一瞬间闪一下，很快熄掉。一共 6 盏：主角自己的、离镜头近的优先，画面外的不占；
 *  5. 古龙喷火时跟着火焰走的一盏橙光：把地面、王座和身边的人都照红。
 *
 * 亮度的参照：太阳照在地面上约 3.5（见 environment.ts 的 LOOK），点光源在 d 米外是 强度 / d²。
 * 数值集中在 GLOW_LOOK 里，对着截图调。这里不建网格、不占材质，也不碰规则。
 */
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { PointLight } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { BOSS_ARENA_RADIUS } from '../sim/index.ts';
import type { Loot, LootBag, SimEvent } from '../sim/types.ts';
import { bagGrown } from './bag-view.ts';
import { RARITY_LINEAR } from './materials.ts';
import { IMPACT } from './impact.ts';
import { hex, type Rgb } from './mesh-kit.ts';
import { FX, GROUND, PROPS } from './palette.ts';
import { BREATH_FADE, BREATH_FROM, BREATH_TO, type BossBreath, type BossCue } from './model-monster-layer.ts';
import { SELF_ID } from './self-look.ts';
import type { HeightField } from './terrain-mesh.ts';

export const GLOW_LOOK = {
  /** 掉落物色光的强度，下标 = 品质 0～7（粗铁不打光）。 */
  lootIntensity: [0, 1.2, 2.2, 3.4, 5, 7, 9.5, 13],
  /** 色光照多远（米），下标 = 品质。 */
  lootRange: [0, 3, 3.5, 4, 4.5, 5.5, 6.5, 8],
  /** 色光离地多高（米）：太低只是地上一个亮点，太高照不出颜色。 */
  lootHeight: 0.9,
  bagIntensity: 6,
  bagRange: 5,
  /** 只给离镜头焦点这么近的掉落物打光（镜头拉到最远、32:9 的屏幕能看到约 60 米，再多留一点）。光源个数不变，近的、品质高的优先。 */
  lootRadius: 62,
  /** 王庭正中的火光、一圈余烬的火光、方尖碑的青光。 */
  emberCore: 60,
  emberRing: 22,
  emberRange: 16,
  rune: 12,
  runeRange: 9,
  /** 主角补光：强度、照多远、离地多高、往镜头这一侧（-Z）偏多少米。 */
  heroIntensity: 11,
  heroRange: 9,
  heroHeight: 3.6,
  heroBack: 2.6,
  /** 主角的轮廓光：从他身后上方打一盏冷光，头盔、肩膀和剑上出一圈亮边。强度、照多远（只够到人：再远会把脚下的地面染青）、离地多高、往画面里侧（+Z）偏多少米。 */
  heroRim: 22,
  heroRimRange: 3.6,
  heroRimHeight: 3.1,
  heroRimBehind: 1.5,
  /** 战斗闪光：暴击 / 钢刃回旋 / 升阶位的峰值强度，以及各自持续多少秒。 */
  critFlash: 26,
  whirlFlash: 20,
  /** 大招放出来那一下（其他职业的 Q 和钢刃回旋一样亮）。 */
  ultFlash: 38,
  realmFlash: 44,
  flashSeconds: 0.22,
  realmSeconds: 0.7,
  /** 古龙砸地 / 落地 / 怒吼：峰值强度、照多远（米）、持续多少秒。跟着首领的个头放大。 */
  boss: { slam: [130, 15, 0.4], land: [220, 20, 0.6], roar: [70, 18, 1.1] },
  /** 古龙喷火的光：强度、照多远（米）、在火焰的几米处。 */
  breath: 190,
  breathRange: 15,
  breathAhead: 2.6,
} as const;

/** 给掉落物用的光源个数、给战斗闪光用的个数。 */
export const LOOT_LIGHTS = 14;
export const FLASH_LIGHTS = 6;
const EMBER_RING_LIGHTS = 6;

const EMBER: Rgb = hex(GROUND[3].accent);
const RUNE: Rgb = hex(PROPS.crystal[1]);
const BAG_GOLD: Rgb = hex(PROPS.gold[2]);
const HERO_WARM: Rgb = [1, 0.9, 0.74];
const HERO_RIM: Rgb = [0.62, 0.86, 1];
/** 龙火的颜色（线性）。 */
const FIRE: Rgb = [1, 0.36, 0.07];
const OFF: [number, number, number] = [0, -500, 0];

interface Flash {
  x: number;
  y: number;
  z: number;
  color: Rgb;
  peak: number;
  range: number;
  start: number;
  seconds: number;
  /** 抢灯的名次，越小越优先：主角相关的是 0，其余的是离镜头焦点多少米。 */
  rank: number;
}

interface LootPick {
  x: number;
  z: number;
  color: Rgb;
  intensity: number;
  range: number;
  score: number;
}

/**
 * 从活着的掉落物和遗物里挑出最该打光的几件（纯函数，可单测）：只看离焦点 radius 米以内的，
 * 近的优先，品质每高一档相当于近 6 米（高品质的光最亮，缺了最显眼），遗物相当于近 30 米；粗铁不打光。结果按优先级从高到低，最多 limit 件。
 * grown = 这个遗物的袋子长到几成（0～1）；还没长出来的不占名额。不给 = 都长满了。
 * 灯按体积（几成的三次方）亮：刚开始长的袋子还埋在倒地的人身子里，按大小亮的话，连拍看他背上会有一块亮斑。
 */
export function pickLootLights(loot: readonly Loot[], bags: readonly LootBag[], focusX: number, focusZ: number, limit = LOOT_LIGHTS, radius: number = GLOW_LOOK.lootRadius, grown: (bag: LootBag) => number = () => 1): LootPick[] {
  const picks: LootPick[] = [];
  for (const l of loot) {
    if (!l.alive) continue;
    const rarity = l.item.rarity;
    const intensity = GLOW_LOOK.lootIntensity[rarity] ?? 0;
    if (intensity <= 0) continue;
    const d = Math.hypot(l.x - focusX, l.z - focusZ);
    if (d > radius) continue;
    picks.push({ x: l.x, z: l.z, color: RARITY_LINEAR[rarity]!, intensity, range: GLOW_LOOK.lootRange[rarity]!, score: d - rarity * 6 });
  }
  for (const b of bags) {
    if (!b.alive) continue;
    const d = Math.hypot(b.x - focusX, b.z - focusZ);
    const size = grown(b);
    if (d > radius || size <= 0) continue;
    picks.push({ x: b.x, z: b.z, color: BAG_GOLD, intensity: GLOW_LOOK.bagIntensity * size ** 3, range: GLOW_LOOK.bagRange, score: d - 30 });
  }
  picks.sort((a, b) => a.score - b.score);
  if (picks.length > limit) picks.length = limit;
  return picks;
}

/** 闪光的亮度曲线：一瞬间到顶，然后平滑熄掉（t = 已经过了几成）。 */
export function flashCurve(t: number): number {
  if (t < 0 || t >= 1) return 0;
  const k = 1 - t;
  return k * k;
}

export class GlowLights {
  private readonly entities: EntityHandle[] = [];
  private readonly embers: { e: EntityHandle; base: number; phase: number }[] = [];
  private readonly lootSlots: EntityHandle[] = [];
  private readonly flashSlots: EntityHandle[] = [];
  private readonly hero: EntityHandle;
  private readonly heroRim: EntityHandle;
  private readonly breath: EntityHandle;
  private breathing = false;
  private readonly flashes: Flash[] = [];
  /** 每个遗物第一次看见是什么时候（遗物编号 → 画面时间，秒）：袋子也是从这一刻数着长的。 */
  private readonly bagBorn = new Map<number, number>();
  /** 上一帧镜头正在看的地方；还没画过第一帧时为 null（不按远近筛）。 */
  private focus: { readonly x: number; readonly z: number } | null = null;

  constructor(private readonly world: World, private readonly field: HeightField) {
    const y0 = field.sample(0, 0);
    // 1. 王庭的火光和符文光（固定位置）。
    this.embers.push({ e: this.spawn([0, y0 + 2.4, 0], EMBER, GLOW_LOOK.emberCore, GLOW_LOOK.emberRange + 6), base: GLOW_LOOK.emberCore, phase: 0 });
    for (let i = 0; i < EMBER_RING_LIGHTS; i += 1) {
      const a = (i / EMBER_RING_LIGHTS) * Math.PI * 2 + 0.4, r = BOSS_ARENA_RADIUS * 0.62;
      const x = Math.sin(a) * r, z = Math.cos(a) * r;
      this.embers.push({ e: this.spawn([x, field.sample(x, z) + 1.1, z], EMBER, GLOW_LOOK.emberRing, GLOW_LOOK.emberRange), base: GLOW_LOOK.emberRing, phase: 1 + i * 1.7 });
    }
    for (let i = 0; i < 4; i += 1) {
      // 方尖碑的位置和 landmark.ts 的 obelisk() 一致：王庭外沿 2.5 米、四个斜角。
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4, r = BOSS_ARENA_RADIUS + 2.5;
      const x = Math.sin(a) * r * 0.94, z = Math.cos(a) * r * 0.94;
      this.spawn([x, y0 + 2.2, z], RUNE, GLOW_LOOK.rune, GLOW_LOOK.runeRange);
    }
    // 2～4. 会移动的光源：先建在地底下、强度 0，用的时候再搬上来。
    for (let i = 0; i < LOOT_LIGHTS; i += 1) this.lootSlots.push(this.spawn(OFF, [1, 1, 1], 0, 1));
    for (let i = 0; i < FLASH_LIGHTS; i += 1) this.flashSlots.push(this.spawn(OFF, [1, 1, 1], 0, 1));
    this.hero = this.spawn(OFF, HERO_WARM, 0, GLOW_LOOK.heroRange);
    this.heroRim = this.spawn(OFF, HERO_RIM, 0, GLOW_LOOK.heroRimRange);
    this.breath = this.spawn(OFF, FIRE, 0, GLOW_LOOK.breathRange);
  }

  /** 光源实体的个数（不带网格，不算进网格预算；给测试核对用）。 */
  get count(): number {
    return this.entities.length;
  }

  private spawn(pos: readonly [number, number, number], color: Rgb, intensity: number, range: number): EntityHandle {
    const e = this.world
      .spawn(
        { component: Transform, data: { pos: [pos[0], pos[1], pos[2]] } },
        { component: PointLight, data: { color: [color[0], color[1], color[2]], intensity, range } },
      )
      .unwrap();
    this.entities.push(e);
    return e;
  }

  private place(e: EntityHandle, x: number, y: number, z: number, color: Rgb, intensity: number, range: number): void {
    this.world.set(e, Transform, { pos: [x, y, z] }).unwrap();
    this.world.set(e, PointLight, { color: [color[0], color[1], color[2]], intensity, range }).unwrap();
  }

  /** 模拟事件：暴击、钢刃回旋、升阶位各闪一下。now = 画面时间（秒）。 */
  onEvent(event: SimEvent, now: number): void {
    let flash: Omit<Flash, 'rank'> | null = null, own = false;
    if (event.type === 'attack' && event.crit && !event.dodged) {
      own = (event.attackerKind === 'fighter' && event.attackerId === SELF_ID) || (event.targetKind === 'fighter' && event.targetId === SELF_ID);
      flash = { x: event.x, y: 1.2, z: event.z, color: hex(FX.crit), peak: GLOW_LOOK.critFlash, range: 6, start: now, seconds: GLOW_LOOK.flashSeconds };
    } else if (event.type === 'whirlwind') {
      own = event.fighterId === SELF_ID;
      flash = { x: event.x, y: 1.4, z: event.z, color: hex(FX.hitHot), peak: GLOW_LOOK.whirlFlash, range: 7, start: now, seconds: GLOW_LOOK.flashSeconds * 1.5 };
    } else if (event.type === 'cast-release' && event.skill !== 'whirl') {
      // 钢刃回旋自己有 whirlwind 事件，上面已经闪过了。
      own = event.fighterId === SELF_ID;
      flash = { x: event.x, y: 1.4, z: event.z, color: hex(FX.hitHot), peak: event.ult ? GLOW_LOOK.ultFlash : GLOW_LOOK.whirlFlash, range: event.ult ? 9 : 7, start: now, seconds: GLOW_LOOK.flashSeconds * (event.ult ? 2 : 1.5) };
    } else if (event.type === 'realm-up') {
      own = event.fighterId === SELF_ID;
      flash = { x: event.x, y: 1.8, z: event.z, color: hex(FX.levelUp), peak: GLOW_LOOK.realmFlash * (event.major ? 1.5 : 1), range: 10, start: now, seconds: GLOW_LOOK.realmSeconds };
    }
    if (flash !== null) this.push(flash, own);
  }

  /** 古龙做了一件有分量的事：砸地在它身前闪，落地和怒吼在它身上闪。 */
  bossCue(cue: BossCue, now: number): void {
    const [peak, range, seconds] = GLOW_LOOK.boss[cue.kind], ahead = cue.kind === 'slam' ? 1.8 * cue.scale : 0;
    this.push({ x: cue.x + Math.sin(cue.yaw) * ahead, y: cue.kind === 'roar' ? 3 : 1.6, z: cue.z + Math.cos(cue.yaw) * ahead, color: FIRE, peak: peak * cue.scale, range: range * cue.scale, start: now, seconds }, true);
  }

  /** own = 主角相关的，或者古龙的大动静：只要在画面里就优先。 */
  private push(spec: Omit<Flash, 'rank'>, own: boolean): void {
    const away = this.focus === null ? 0 : Math.hypot(spec.x - this.focus.x, spec.z - this.focus.z);
    if (away > IMPACT.lightReach) return;
    const flash: Flash = { ...spec, y: spec.y + this.field.sample(spec.x, spec.z), rank: own ? 0 : away };
    if (this.flashes.length >= FLASH_LIGHTS) {
      // 灯都占着：顶掉名次最靠后的（一样靠后就顶最老的）；新来的比它们都靠后就不亮。
      let worst = 0;
      for (let i = 1; i < this.flashes.length; i += 1) if (this.flashes[i]!.rank > this.flashes[worst]!.rank) worst = i;
      if (this.flashes[worst]!.rank < flash.rank) return;
      this.flashes.splice(worst, 1);
    }
    this.flashes.push(flash);
  }

  /** 喷火的光有多亮（0～1）：张嘴就亮、收火时跟着暗下去，中间像火一样跳。纯函数。 */
  static breathCurve(age: number, elapsed: number): number {
    const on = Math.min(1, Math.max(0, (age - BREATH_FROM) / 0.1)), off = Math.min(1, Math.max(0, (BREATH_TO + BREATH_FADE - age) / (BREATH_FADE + 0.05)));
    return on * off * (0.82 + 0.18 * Math.sin(elapsed * 31) * Math.sin(elapsed * 17 + 1));
  }

  /** 每帧调用。focus = 镜头正在看的人在画面上的位置（已插值）；breath = 古龙这一帧喷不喷火。 */
  update(loot: readonly Loot[], bags: readonly LootBag[], focusX: number, focusY: number, focusZ: number, elapsed: number, breath: BossBreath | null = null): void {
    const world = this.world;
    this.focus = { x: focusX, z: focusZ };
    if (breath !== null) {
      const reach = GLOW_LOOK.breathAhead * breath.scale, k = GlowLights.breathCurve(breath.age, elapsed);
      // 光抬高一点：贴着地面的话只照亮一小块，照不到人。
      this.place(this.breath, breath.at[0] + breath.dir[0] * reach, breath.at[1] + breath.dir[1] * reach + 0.9, breath.at[2] + breath.dir[2] * reach, FIRE, GLOW_LOOK.breath * breath.scale * k, GLOW_LOOK.breathRange * breath.scale);
      this.breathing = true;
    } else if (this.breathing) {
      this.breathing = false;
      world.set(this.breath, PointLight, { intensity: 0 }).unwrap();
    }
    // 余烬的火光轻微闪动（两个不同频率的正弦相乘，不规则但不抖）。
    for (const ember of this.embers) {
      const flicker = 0.88 + 0.12 * Math.sin(elapsed * 6.3 + ember.phase) * Math.sin(elapsed * 2.7 + ember.phase * 0.6);
      world.set(ember.e, PointLight, { intensity: ember.base * flicker }).unwrap();
    }
    // 远的也记，走近时才知道它早就长满了。
    for (const b of bags) if (b.alive && !this.bagBorn.has(b.id)) this.bagBorn.set(b.id, elapsed);
    const picks = pickLootLights(loot, bags, focusX, focusZ, LOOT_LIGHTS, GLOW_LOOK.lootRadius, (b) => bagGrown(elapsed - this.bagBorn.get(b.id)!));
    for (let i = 0; i < this.lootSlots.length; i += 1) {
      const slot = this.lootSlots[i]!;
      const pick = picks[i];
      if (pick === undefined) world.set(slot, PointLight, { intensity: 0 }).unwrap();
      else this.place(slot, pick.x, this.field.sample(pick.x, pick.z) + GLOW_LOOK.lootHeight, pick.z, pick.color, pick.intensity, pick.range);
    }
    this.place(this.hero, focusX, focusY + GLOW_LOOK.heroHeight, focusZ - GLOW_LOOK.heroBack, HERO_WARM, GLOW_LOOK.heroIntensity, GLOW_LOOK.heroRange);
    this.place(this.heroRim, focusX, focusY + GLOW_LOOK.heroRimHeight, focusZ + GLOW_LOOK.heroRimBehind, HERO_RIM, GLOW_LOOK.heroRim, GLOW_LOOK.heroRimRange);
    // 熄掉的闪光先清出去，剩下的按顺序占光源。
    for (let i = this.flashes.length - 1; i >= 0; i -= 1) if (elapsed - this.flashes[i]!.start >= this.flashes[i]!.seconds) this.flashes.splice(i, 1);
    for (let i = 0; i < this.flashSlots.length; i += 1) {
      const slot = this.flashSlots[i]!;
      const flash = this.flashes[i];
      if (flash === undefined) world.set(slot, PointLight, { intensity: 0 }).unwrap();
      else this.place(slot, flash.x, flash.y, flash.z, flash.color, flash.peak * flashCurve((elapsed - flash.start) / flash.seconds), flash.range);
    }
  }

  /** 新的一局：熄掉还没放完的闪光，忘掉上一局的遗物（编号会从 0 重来）。掉落物的光每帧都会重新分配，不用管。 */
  reset(): void {
    this.focus = null;
    this.bagBorn.clear();
    this.flashes.length = 0;
  }

  dispose(): void {
    for (const e of this.entities.splice(0).reverse()) this.world.despawn(e).unwrap();
  }
}
