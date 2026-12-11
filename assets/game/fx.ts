/**
 * 便宜的小特效。每种一个小池子（开场建好、循环复用），不用粒子系统、不加灯光；
 * 每个特效只是一个网格在很短的时间里放大（外加上升）然后隐藏。
 *
 *   spark   命中火花（每一下都有；武器品质越高越大）
 *   slash   刀光：朝出手方向的一道弧，颜色和大小跟武器品质走（白 → 绿 → 蓝 → 紫）
 *   burst   怪物死亡的“爆开”：一圈碎片炸出去（配合 monster-view.ts 的压扁缩没）
 *   ring    旋风斩的扩散环
 *   puff    冲刺 / 玩家死亡的烟团
 *   pillar  换上更强装备：一根品质色的光柱从脚下升起（跟着角色走）
 *   halo    换上更强装备：一圈品质色的地面光环扩散出去（跟着角色走）
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { SKILL_WHIRLWIND } from '../sim/config.ts';
import type { MatchState, SimEvent } from '../sim/types.ts';
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import { hex, MeshKit, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import type { HeightField } from './terrain-mesh.ts';

export type FxKind = 'spark' | 'slash' | 'burst' | 'ring' | 'puff' | 'pillar' | 'halo';
const KINDS: readonly FxKind[] = ['spark', 'slash', 'burst', 'ring', 'puff', 'pillar', 'halo'];

interface FxSpec {
  readonly pool: number;
  readonly life: number;
  readonly scaleFrom: number;
  readonly scaleTo: number;
  readonly rise: number;
}

const SPECS: Record<FxKind, FxSpec> = {
  spark: { pool: 24, life: 0.16, scaleFrom: 0.3, scaleTo: 1.3, rise: 0 },
  slash: { pool: 12, life: 0.18, scaleFrom: 0.7, scaleTo: 1.25, rise: 0 },
  burst: { pool: 16, life: 0.26, scaleFrom: 0.35, scaleTo: 1.9, rise: 0.5 },
  ring: { pool: 8, life: 0.36, scaleFrom: 0.8, scaleTo: SKILL_WHIRLWIND.radius, rise: 0 },
  puff: { pool: 10, life: 0.55, scaleFrom: 0.4, scaleTo: 1.8, rise: 1.4 },
  pillar: { pool: 6, life: 0.9, scaleFrom: 1, scaleTo: 1, rise: 0 },
  halo: { pool: 6, life: 0.7, scaleFrom: 0.5, scaleTo: 4.2, rise: 0 },
};

/** 武器品质（-1 没武器～3 紫）→ 刀光 / 火花的大小倍数。 */
export function slashSize(weaponRarity: number): number {
  return 1 + 0.22 * (Math.max(-1, Math.min(3, weaponRarity)) + 1);
}

function sparkKit(): MeshKit {
  const kit = new MeshKit();
  const c: Rgb = shade(hex('#fff2b0'), 6);
  kit.octa(0, 0, 0, 0.5, 0.09, 0.09, c);
  kit.octa(0, 0, 0, 0.09, 0.5, 0.09, c);
  kit.octa(0, 0, 0, 0.09, 0.09, 0.5, c);
  return kit;
}

/** 贴地的圆环（外亮内空），半径 1。color 是顶点色（白色 = 颜色交给材质）。 */
function ringKit(color: Rgb): MeshKit {
  const kit = new MeshKit();
  const sides = 28;
  for (let i = 0; i < sides; i += 1) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const p = (a: number, r: number, y: number): Vec3 => [Math.sin(a) * r, y, Math.cos(a) * r];
    const base = kit.vertexCount;
    // 内缘透明、外缘不透明的一圈带子，再加一圈矮矮的竖边。
    for (const [pos, alpha] of [[p(a0, 0.72, 0.1), 0], [p(a1, 0.72, 0.1), 0], [p(a1, 1, 0.1), 0.85], [p(a0, 1, 0.1), 0.85], [p(a1, 1, 0.5), 0], [p(a0, 1, 0.5), 0]] as const) {
      kit.positions.push(pos[0], pos[1], pos[2]);
      kit.normals.push(0, 1, 0);
      kit.colors.push(color[0], color[1], color[2], alpha);
    }
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3, base + 3, base + 2, base + 4, base + 3, base + 4, base + 5);
  }
  return kit;
}

function puffKit(): MeshKit {
  const kit = new MeshKit();
  kit.blob(0, 0, 0, 0.6, 0.5, 0.6, 6, 3, [0.5, 0.5, 0.55], [0.9, 0.9, 0.95]);
  kit.blob(0.45, 0.2, 0.1, 0.35, 0.3, 0.35, 5, 3, [0.5, 0.5, 0.55], [0.85, 0.85, 0.9]);
  kit.blob(-0.4, 0.1, -0.2, 0.3, 0.28, 0.3, 5, 3, [0.5, 0.5, 0.55], [0.85, 0.85, 0.9]);
  // 半透明材质读顶点色里的透明度：烟团整体半透明。
  for (let i = 3; i < kit.colors.length; i += 4) kit.colors[i] = 0.45;
  return kit;
}

/** 刀光：朝 +Z 的一道月牙弧（张角约 150°），半径 1，离地一点；中间亮、两头和内缘淡出。 */
function slashKit(): MeshKit {
  const kit = new MeshKit();
  const segments = 12;
  const spread = (150 * Math.PI) / 180;
  for (let i = 0; i < segments; i += 1) {
    const t0 = i / segments, t1 = (i + 1) / segments;
    const base = kit.vertexCount;
    for (const t of [t0, t1]) {
      const a = (t - 0.5) * spread;
      const fade = Math.sin(t * Math.PI);
      const inner = 1 - 0.42 * fade;
      for (const [r, alpha] of [[inner, 0], [1, 0.95 * fade], [1.12, 0]] as const) {
        kit.positions.push(Math.sin(a) * r, 0, Math.cos(a) * r);
        kit.normals.push(0, 1, 0);
        kit.colors.push(2, 2, 2, alpha);
      }
    }
    kit.indices.push(base, base + 3, base + 4, base, base + 4, base + 1, base + 1, base + 4, base + 5, base + 1, base + 5, base + 2);
  }
  return kit;
}

/** 爆开：朝四周和斜上方飞出去的一圈碎片（放大 = 飞远）。 */
function burstKit(): MeshKit {
  const kit = new MeshKit();
  const hot: Rgb = shade(hex('#fff6c8'), 5);
  const warm: Rgb = shade(hex('#ffb04a'), 4);
  for (let i = 0; i < 10; i += 1) {
    const a = (i / 10) * Math.PI * 2;
    const up = i % 2 === 0 ? 0.15 : 0.7;
    const r = i % 2 === 0 ? 1 : 0.7;
    kit.octa(Math.sin(a) * r, up, Math.cos(a) * r, 0.13, 0.13, 0.13, i % 2 === 0 ? hot : warm);
  }
  kit.octa(0, 0.3, 0, 0.22, 0.22, 0.22, hot);
  return kit;
}

/** 光柱：一个六棱的光幕筒，半径 1、高 1（用缩放拉高），底部亮、往上淡出。 */
function pillarKit(): MeshKit {
  const kit = new MeshKit();
  const sides = 6;
  for (const [radius, strength] of [[1, 1], [0.55, 1.6]] as const) {
    for (let i = 0; i < sides; i += 1) {
      const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
      const base = kit.vertexCount;
      for (const [a, y, alpha] of [[a0, 0, 0.9], [a1, 0, 0.9], [a1, 1, 0], [a0, 1, 0]] as const) {
        kit.positions.push(Math.sin(a) * radius, y, Math.cos(a) * radius);
        kit.normals.push(Math.sin(a), 0, Math.cos(a));
        kit.colors.push(strength, strength, strength, alpha);
      }
      kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return kit;
}

/** 特效可以跟着走的东西（角色这一帧的画面位置）。 */
export interface FxAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface FxSlot {
  readonly entity: EntityHandle;
  start: number;
  x: number;
  y: number;
  z: number;
  size: number;
  yaw: number;
  /** 跟着谁走；null = 留在原地。 */
  follow: FxAnchor | null;
  material: MaterialHandle;
  active: boolean;
}

export interface EmitOptions {
  readonly size?: number;
  /** 朝向（弧度，同模拟：0 = 朝 +Z）。 */
  readonly yaw?: number;
  /** 换成这个材质（品质色）；不给就用这种特效的默认材质。 */
  readonly material?: MaterialHandle;
  readonly follow?: FxAnchor;
}

export class FxView {
  private readonly pools: Record<FxKind, { slots: FxSlot[]; next: number; material: MaterialHandle }>;
  readonly meshEntityCount: number;
  /** 玩家角色的画面位置（由 royale.pack.ts 接上）：刀光的方向和跟随特效要用。 */
  private anchors: readonly FxAnchor[] = [];
  /** 每种特效累计放了多少次（给测试看）。 */
  readonly emitted: Record<FxKind, number> = { spark: 0, slash: 0, burst: 0, ring: 0, puff: 0, pillar: 0, halo: 0 };

  constructor(private readonly world: World, assets: AssetRegistry, private readonly materials: RoyaleMaterials, private readonly field: HeightField) {
    const build = (kind: FxKind, kit: MeshKit, material: MaterialHandle) => {
      const mesh = assets.createOwned(kit.toMeshAsset()).unwrap();
      const slots: FxSlot[] = [];
      for (let i = 0; i < SPECS[kind].pool; i += 1) {
        slots.push({
          entity: world
            .spawn(
              { component: Transform, data: { pos: [0, -500, 0] } },
              { component: MeshFilter, data: { assetHandle: mesh } },
              { component: MeshRenderer, data: { materials: [material] } },
              { component: Visibility, data: { state: VisibilityStateValue.hidden } },
              { component: ShadowParticipation, data: { cast: false, receive: false } },
            )
            .unwrap(),
          start: 0, x: 0, y: 0, z: 0, size: 1, yaw: 0, follow: null, material, active: false,
        });
      }
      assets.release(mesh).unwrap();
      return { slots, next: 0, material };
    };
    const white: Rgb = [1, 1, 1];
    this.pools = {
      spark: build('spark', sparkKit(), materials.glow),
      slash: build('slash', slashKit(), materials.glowSoft),
      burst: build('burst', burstKit(), materials.glow),
      ring: build('ring', ringKit(shade(hex('#ffe08a'), 3)), materials.glowSoft),
      puff: build('puff', puffKit(), materials.glowSoft),
      pillar: build('pillar', pillarKit(), materials.lootBeam[0]!),
      halo: build('halo', ringKit(shade(white, 1.6)), materials.lootBeam[0]!),
    };
    this.meshEntityCount = KINDS.reduce((sum, kind) => sum + SPECS[kind].pool, 0);
  }

  /** 接上玩家角色的画面位置（数组下标 = 玩家 id）。 */
  setAnchors(anchors: readonly FxAnchor[]): void {
    this.anchors = anchors;
  }

  /** 在 (x, z) 的地面以上 height 米处放一个特效。 */
  emit(kind: FxKind, x: number, z: number, height: number, now: number, options: EmitOptions = {}): void {
    const pool = this.pools[kind];
    const slot = pool.slots[pool.next]!;
    pool.next = (pool.next + 1) % pool.slots.length;
    this.emitted[kind] += 1;
    slot.start = now;
    slot.x = x;
    slot.z = z;
    slot.y = this.field.sample(x, z) + height;
    slot.size = options.size ?? 1;
    slot.yaw = options.yaw ?? 0;
    slot.follow = options.follow ?? null;
    const material = options.material ?? pool.material;
    if (material !== slot.material) {
      slot.material = material;
      this.world.set(slot.entity, MeshRenderer, { materials: [material] }).unwrap();
    }
    if (!slot.active) {
      slot.active = true;
      this.world.set(slot.entity, Visibility, { state: VisibilityStateValue.inherited }).unwrap();
    }
  }

  /** 把模拟事件翻译成特效。state 用来查出手的人拿着什么品质的武器。 */
  onEvent(event: SimEvent, now: number, state?: MatchState): void {
    switch (event.type) {
      case 'attack': {
        let size = 1;
        if (event.attackerKind === 'fighter') {
          // 玩家出手：刀光从出手的人指向目标，颜色和大小跟武器品质走。
          const rarity = state?.fighters[event.attackerId]?.gear[0] ?? -1;
          size = slashSize(rarity);
          const from = this.anchors[event.attackerId];
          if (from !== undefined && !event.skill) {
            const yaw = Math.atan2(event.x - from.x, event.z - from.z);
            const reach = Math.min(2.2, Math.hypot(event.x - from.x, event.z - from.z));
            this.emit('slash', from.x + Math.sin(yaw) * reach * 0.35, from.z + Math.cos(yaw) * reach * 0.35, 1.15, now, {
              size: size * 1.5,
              yaw,
              material: rarity >= 0 ? this.materials.lootBeam[rarity]! : this.materials.glowSoft,
            });
          }
        }
        this.emit('spark', event.x, event.z, 1.1, now, { size: size * (event.skill ? 1.6 : 1) });
        break;
      }
      case 'whirlwind':
        this.emit('ring', event.x, event.z, 0, now);
        break;
      case 'dash':
        this.emit('puff', event.x, event.z, 0.4, now, { size: 0.7 });
        break;
      case 'monster-death':
        this.emit('burst', event.x, event.z, 0.5, now, { size: 0.75 + event.tier * 0.4, yaw: event.monsterId * 1.3 });
        break;
      case 'fighter-death':
        this.emit('puff', event.x, event.z, 0.9, now, { size: 1.6 });
        break;
      case 'loot-pickup': {
        // 换上了更强的装备：光柱 + 地面光环，品质色，跟着这个人走。
        if (!event.equipped || !(event.powerAfter > event.powerBefore)) break;
        const follow = this.anchors[event.fighterId];
        const material = this.materials.lootBeam[event.item.rarity] ?? this.materials.lootBeam[0]!;
        const size = 1 + event.item.rarity * 0.22;
        const x = follow?.x ?? state?.fighters[event.fighterId]?.x ?? 0;
        const z = follow?.z ?? state?.fighters[event.fighterId]?.z ?? 0;
        const options = follow === undefined ? { size, material } : { size, material, follow };
        this.emit('pillar', x, z, 0.05, now, options);
        this.emit('halo', x, z, 0.1, now, options);
        break;
      }
      default:
        break;
    }
  }

  update(now: number): void {
    for (const kind of KINDS) {
      const spec = SPECS[kind];
      for (const slot of this.pools[kind].slots) {
        if (!slot.active) continue;
        const t = (now - slot.start) / spec.life;
        if (t >= 1 || t < 0) {
          slot.active = false;
          this.world.set(slot.entity, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
          continue;
        }
        const ease = 1 - (1 - t) * (1 - t);
        const s = (spec.scaleFrom + (spec.scaleTo - spec.scaleFrom) * ease) * slot.size;
        let sx = s, sy = s, sz = s;
        let yaw = slot.yaw;
        if (kind === 'spark') {
          // 火花最后缩回去，边放边转。
          sx = sy = sz = s * (1 - t * t);
          yaw = now * 9;
        } else if (kind === 'ring' || kind === 'halo') {
          sy = 1;
        } else if (kind === 'slash') {
          // 刀光：放大的同时往前扫，最后压扁消失。
          sy = 1;
          sx = s * (1 - t * t * 0.6);
        } else if (kind === 'burst') {
          sx = sy = sz = s * (1 - t * t * 0.7);
        } else if (kind === 'pillar') {
          // 光柱：先猛地升起，再变细消失。
          const grow = Math.min(1, t / 0.25);
          const thin = 1 - Math.max(0, (t - 0.45) / 0.55);
          sx = sz = (0.9 + 0.5 * (1 - grow)) * thin * slot.size;
          sy = (1.5 + 7.5 * (1 - (1 - grow) * (1 - grow))) * slot.size;
        }
        const follow = slot.follow;
        const x = follow === null ? slot.x : follow.x;
        const z = follow === null ? slot.z : follow.z;
        const y = follow === null ? slot.y : follow.y + 0.1;
        this.world
          .set(slot.entity, Transform, {
            pos: [x, y + spec.rise * ease, z],
            quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
            scale: [Math.max(0.001, sx), Math.max(0.001, sy), Math.max(0.001, sz)],
          })
          .unwrap();
      }
    }
  }

  /** 新的一局：清掉还在播的特效。 */
  reset(): void {
    for (const kind of KINDS) {
      for (const slot of this.pools[kind].slots) {
        slot.follow = null;
        if (!slot.active) continue;
        slot.active = false;
        this.world.set(slot.entity, Visibility, { state: VisibilityStateValue.hidden }).unwrap();
      }
    }
  }

  dispose(): void {
    for (const kind of KINDS) {
      for (const slot of this.pools[kind].slots.splice(0)) this.world.despawn(slot.entity).unwrap();
    }
  }
}
