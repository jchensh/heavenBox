/**
 * 便宜的小特效。每种一个小池子（开场建好、循环复用），不用粒子系统、不加灯光；
 * 每个特效只是一个网格在很短的时间里“弹出来（冲过头）→ 停一下 → 缩没”，然后隐藏。
 * 第 5 轮（写实方向）：形状是细的十字闪光、细环、拖尾的火花和暗土色的尘（见 fx-meshes.ts），亮度大多压在泛光阈值上下；大小仍走“冲过头再回来”的曲线；
 * 命中星 / 暴击星芒 / 闪避 / 吸血这四种是薄片，整体朝镜头立起来（镜头角度固定，所以用一个固定的倾角就行）。
 *
 *   spark   命中：一道细的十字闪光 + 朝受击方向甩出去的拖尾火花（每一下都有；武器品质越高越大）
 *   slash   刀光：朝出手方向的一道细长的弧形刃痕，颜色和大小跟武器品质走
 *   burst   怪物倒下扬起的土：几小团贴地的暗土色尘 + 这只怪主色的几块碎屑崩出去（配合 monster-view.ts 的倒地缩没）
 *   ring    钢刃回旋：一道边转边扩散的暖钢色细刃痕，带六道顺着圈甩出去的刃光
 *   puff    冲刺（沿路留三团）/ 玩家倒地的烟团
 *   pillar  替换上更强的装备 / 升阶位：围着人往上升的几根光条 + 脚下一圈光（跟着角色走，不罩住人）；装备用品质色，阶位用大阶位的代表色
 *   halo    同上：一圈带小星的地面光环扩散出去（跟着角色走）
 *   nova    跨大阶位（扈从 → 骑士 → 领主）：一圈冲击环（半径 NOVA_RADIUS），配上大一号的光条和两圈光环
 *   crit    暴击：一颗八角的黄色大星芒 + 一圈环（命中星和刀光也跟着放大）
 *   whiff   闪避：被打的人身上一左一右两道淡蓝的月牙和几团小烟，没有命中星（这一下没打中）
 *   heal    吸血：出手的人身上几颗往上飘的绿色水滴
 *   proc    职业机制触发（必暴 / 满层风势 / 反隙 / 落空）：头顶上方一个小小的骨白记号，四种形状；借用 crit 的池子，只多四张网格
 * 连击多打的那一下：刀光斜着再来一道，和第一道交叉；反击的那一下：刀光是红色的、更大；打晕：头顶再炸一颗大星。
 *
 * 职业技能放出来的剑痕、风痕、开大的一圈是贴着地形的色块，在 class-strike.ts；第一次有人放才建，没有职业的对局里没有。
 *
 * 首领换代（不新建池子，借用上面的 pillar / halo / nova，所以不多占实体）：
 *   预兆  首领死着、离下一代出现还剩 BOSS_OMEN_SECONDS 秒以内：出现的位置每秒一圈往里收的红色地面光环，越近越大越密；
 *   出场  'boss-spawn' 那一步：一根粗的余烬色光柱 + 两圈冲击环（红、金各一，一先一后）+ 两圈地面光环。代数越高越大（有上限）。
 *   这是唯一允许超过 NOVA_RADIUS 的环：它要圈住的是一条体长 9 米的龙，而且一局最多放 6 次。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import { monsterTierSlot, REALMS, SKILL_WHIRLWIND, TICKS_PER_SECOND } from '../sim/config.ts';
import { bossMonster, bossRespawnTicks } from '../sim/index.ts';
import type { ClassProc, MatchState, SimEvent } from '../sim/types.ts';
import { beamTint, beamTintKits } from './beam-tint.ts';
import { ClassStrikes } from './class-strike.ts';
import { burstKit, critKit, evadeKit, gustKit, haloKit, healKit, openingKit, pillarKit, puffKit, riposteKit, slashKit, sparkKit, whiffKit, whirlKit } from './fx-meshes.ts';
import { popIn, popOut } from './fx-shapes.ts';
import { skillWeight } from './impact.ts';
import type { MaterialHandle, RoyaleMaterials } from './materials.ts';
import type { MeshKit } from './mesh-kit.ts';
import { MONSTERS } from './palette.ts';
import { colorRarity, gearRarity, lookLevel } from './rarity-look.ts';
import { CAMERA_PITCH } from './royale-camera.ts';
import { bodyScale } from './self-look.ts';
import type { BossCue } from './model-monster-layer.ts';
import type { HeightField } from './terrain-mesh.ts';

export type FxKind = 'spark' | 'slash' | 'burst' | 'ring' | 'puff' | 'pillar' | 'halo' | 'nova' | 'crit' | 'whiff' | 'heal';
const KINDS: readonly FxKind[] = ['spark', 'slash', 'burst', 'ring', 'puff', 'pillar', 'halo', 'nova', 'crit', 'whiff', 'heal'];

/**
 * 三个大阶位（扈从 / 骑士 / 领主）的升级特效用哪一档的品质色：白、青、金，
 * 和 config 的 REALM_MAJOR_COLORS（灰白 / 天青 / 金）对得上，不用为阶位另建材质或网格。
 */
export const REALM_FX_RARITY = [0, 6, 4] as const;
/** 反击的刀光用哪一档的品质色（龙血 = 红）。 */
const COUNTER_SLASH_RARITY = 5;
/** 首领出场 / 预兆用哪两档的品质色：龙血红（余烬）和辉金。 */
export const BOSS_FX_RARITY = [5, 4] as const;
/** 首领出场前多少秒开始放预兆。 */
export const BOSS_OMEN_SECONDS = 5;
/** 首领出场的冲击环半径（米）：第 2 代这么大，之后每代加 BOSS_SPAWN_RADIUS_STEP，最多 BOSS_SPAWN_RADIUS_MAX。 */
export const BOSS_SPAWN_RADIUS = 6;
export const BOSS_SPAWN_RADIUS_STEP = 0.5;
export const BOSS_SPAWN_RADIUS_MAX = 8;
/** 第几代首领 → 出场冲击环的半径（米）。 */
export function bossSpawnRadius(generation: number): number {
  return Math.min(BOSS_SPAWN_RADIUS_MAX, BOSS_SPAWN_RADIUS + BOSS_SPAWN_RADIUS_STEP * Math.max(0, Math.round(generation) - 2));
}
/**
 * 怪物倒下那一“噗”的大小（下标 = 档位 - 1，和个头对应）。首领那一下最大。
 */
const BURST_SIZE: readonly number[] = [1.15, 1.55, 1.95, 2.15, 2.4, 3.1];

/**
 * 每种特效的池子大小（和第 3 轮一样，一共 111 个实体）、时长（秒）、大小和上升高度。
 * “弹出来”的那几种：大小 = scaleTo × 弹出曲线（scaleFrom 不用）；“扩散 / 挥过去”的那几种：从 scaleFrom 匀减速放大到 scaleTo。
 */
interface FxSpec {
  readonly pool: number;
  readonly life: number;
  readonly scaleFrom: number;
  readonly scaleTo: number;
  readonly rise: number;
}

/**
 * 跨大阶位的冲击环最大半径（米）：约两个半角色宽。除了钢刃回旋（按技能的真实半径画）以外，
 * 所有环形特效都不超过它——特效不能盖住一屏的人（docs/art-direction.md 第 14 节）。
 */
export const NOVA_RADIUS = 3.2;
/** 机制触发的四种记号在 crit 池子里是第几张网格（第 0 张是暴击星芒）。 */
const PROC_VARIANT: Readonly<Record<ClassProc, number>> = { opening: 1, gust: 2, riposte: 3, evade: 4 };

/** 命中星最大放到几倍（星的半径 0.62 米 × 它）。 */
export const SPARK_MAX_SIZE = 1.8;
/** 跨大阶位时光柱 / 光环比平时大多少。 */
export const MAJOR_UPLIFT_SIZE = 1.3;

/**
 * pool = 这种特效同时最多几个（每个占 1 个网格实体，循环复用：满了顶掉最老的）。
 * 特效是全图的事件都放（不只镜头附近），怪物密度翻三倍后一刀顺劈 / 一圈钢刃回旋打到的怪更多，
 * 所以命中星 24 → 31（原来 32，让出 1 个给古龙喷的火，见 dragon-fire.ts，总数不变）、怪物死亡的“噗” 16 → 24、暴击星芒 8 → 12（合计多 20 个实体）；其余和怪物数量无关，不动。
 */
const SPECS: Record<FxKind, FxSpec> = {
  spark: { pool: 31, life: 0.22, scaleFrom: 0, scaleTo: 1, rise: 0 },
  slash: { pool: 12, life: 0.2, scaleFrom: 0.7, scaleTo: 1.25, rise: 0 },
  burst: { pool: 24, life: 0.34, scaleFrom: 0, scaleTo: 1.15, rise: 0.4 },
  ring: { pool: 8, life: 0.4, scaleFrom: 0.8, scaleTo: SKILL_WHIRLWIND.radius, rise: 0 },
  puff: { pool: 10, life: 0.5, scaleFrom: 0.4, scaleTo: 1.35, rise: 1.0 },
  pillar: { pool: 8, life: 0.9, scaleFrom: 1, scaleTo: 1, rise: 0 },
  halo: { pool: 10, life: 0.6, scaleFrom: 0.5, scaleTo: 1.6, rise: 0 },
  nova: { pool: 3, life: 0.9, scaleFrom: 1, scaleTo: NOVA_RADIUS, rise: 0 },
  crit: { pool: 12, life: 0.3, scaleFrom: 0, scaleTo: 0.85, rise: 0.2 },
  whiff: { pool: 6, life: 0.32, scaleFrom: 0.7, scaleTo: 1.6, rise: 0.25 },
  heal: { pool: 6, life: 0.6, scaleFrom: 0, scaleTo: 1.1, rise: 1.3 },
};

/** 地面光环 / 冲击环的亮度（乘在品质色上；1 以下不会泛光发白）。 */
export const HALO_STRENGTH = 0.85;

/** 整体朝镜头立起来的特效（网格是躺平画的薄片）。 */
const FACING: Record<FxKind, boolean> = { spark: true, slash: false, burst: false, ring: false, puff: false, pillar: false, halo: false, nova: false, crit: true, whiff: true, heal: true };
/** 把躺平的薄片立到正对镜头：绕 X 轴转 -(90° - 俯角)，法线就指向南边高处的镜头。 */
const FACE_ANGLE = -(Math.PI / 2 - CAMERA_PITCH);
const FACE_SIN = Math.sin(FACE_ANGLE / 2);
const FACE_COS = Math.cos(FACE_ANGLE / 2);
/** 冲刺沿路的烟团：第几秒放、多大（第一团在起点立刻放）。 */
const DASH_TRAIL: readonly (readonly [number, number])[] = [[0.08, 0.6], [0.16, 0.48]];

/** 武器品质（-1 没武器，0～7）→ 刀光 / 火花的大小倍数（没武器 1，烬冠约 1.9）。 */
export function slashSize(weaponRarity: number): number {
  return 1 + 0.22 * (lookLevel(Math.max(-1, weaponRarity)) + 1);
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
  /** 延迟出现的那一刻，把位置定在谁身上（冲刺沿路的烟团）；定完就留在原地。 */
  trail: FxAnchor | null;
  /** 离地（或离跟随对象脚底）多高。 */
  height: number;
  material: MaterialHandle;
  /** 正用着第几种网格（同一种特效的不同配色）。 */
  variant: number;
  active: boolean;
  /** 实体现在是不是显示着（延迟出现的特效在等的时候是藏着的）。 */
  visible: boolean;
}

export interface EmitOptions {
  readonly size?: number;
  /** 朝向（弧度，同模拟：0 = 朝 +Z）。 */
  readonly yaw?: number;
  /** 换成这个材质；不给就用这种特效的默认材质。（品质色不靠换材质：用 variant 选带色的网格。） */
  readonly material?: MaterialHandle;
  readonly follow?: FxAnchor;
  /** 晚这么多秒再出现。 */
  readonly delay?: number;
  /** 出现的那一刻落在谁的位置上（配合 delay）。 */
  readonly trail?: FxAnchor;
  /**
   * 用第几种网格（同一种特效的不同配色）：怪物死亡的“噗”按档位；光柱 / 地面光环 / 冲击环 = 第几档品质色（0～6）；
   * 刀光 0 = 没武器的白色（配 glowSoft），1～7 = 第 0～6 档品质色（配 beam）。
   */
  readonly variant?: number;
}

export class FxView {
  private readonly pools: Record<FxKind, { slots: FxSlot[]; next: number; material: MaterialHandle; meshes: AssetHandle<'mesh'>[] }>;
  private readonly poolEntityCount: number;
  /** 职业技能的地面特效；没人放过为 null。 */
  private strikes: ClassStrikes | null = null;
  /** 玩家角色的画面位置（由 royale.pack.ts 接上）：刀光的方向和跟随特效要用。 */
  private anchors: readonly FxAnchor[] = [];
  /** 每种特效累计放了多少次（给测试看）。 */
  readonly emitted: Record<FxKind, number> = { spark: 0, slash: 0, burst: 0, ring: 0, puff: 0, pillar: 0, halo: 0, nova: 0, crit: 0, whiff: 0, heal: 0 };
  /** 首领换代的两种表现各放了几次（给测试和状态摘要看）。 */
  readonly bossFx = { omens: 0, spawns: 0 };
  /** 上一次预兆是“还剩几秒”时放的（每秒只放一圈）；-1 = 现在没有在倒数。 */
  private omenSecond = -1;

  constructor(private readonly world: World, private readonly assets: AssetRegistry, private readonly materials: RoyaleMaterials, private readonly field: HeightField) {
    // kits[0] 是默认网格；多于一个时是同一种特效的不同配色（emit 的 variant 选）。网格一直留到 dispose。
    const build = (kind: FxKind, kits: readonly MeshKit[], material: MaterialHandle) => {
      const meshes = kits.map((kit) => assets.createOwned(kit.toMeshAsset()).unwrap());
      const slots: FxSlot[] = [];
      for (let i = 0; i < SPECS[kind].pool; i += 1) {
        slots.push({
          entity: world
            .spawn(
              { component: Transform, data: { pos: [0, -500, 0] } },
              { component: MeshFilter, data: { assetHandle: meshes[0]! } },
              { component: MeshRenderer, data: { materials: [material] } },
              { component: Visibility, data: { state: VisibilityStateValue.hidden } },
              { component: ShadowParticipation, data: { cast: false, receive: false } },
            )
            .unwrap(),
          start: 0, x: 0, y: 0, z: 0, size: 1, yaw: 0, follow: null, trail: null, height: 0, material, variant: 0, active: false, visible: false,
        });
      }
      return { slots, next: 0, material, meshes };
    };
    this.pools = {
      // 命中星、暴击星芒、吸血水滴：叠加发光（越叠越亮）。
      spark: build('spark', [sparkKit()], materials.glowAdd),
      // 刀光：第 0 张是没武器时的白色刀光（配 glowSoft）；后 7 张是 7 档品质色（emit 时换成 beam）。
      slash: build('slash', [slashKit(), ...beamTintKits(slashKit)], materials.glowSoft),
      burst: build('burst', MONSTERS.map((_, tier) => burstKit(tier)), materials.glow),
      ring: build('ring', [whirlKit()], materials.glowSoft),
      puff: build('puff', [puffKit()], materials.glowSoft),
      // 光柱 / 地面光环 / 冲击环：各 7 张带品质色的网格（variant 选），材质都是 beam。
      pillar: build('pillar', beamTintKits(pillarKit), materials.beam),
      halo: build('halo', beamTintKits(() => haloKit(HALO_STRENGTH, 8, 0.13)), materials.beam),
      nova: build('nova', beamTintKits(() => haloKit(HALO_STRENGTH, 12, 0.07)), materials.beam),
      crit: build('crit', [critKit(), openingKit(), gustKit(), riposteKit(), evadeKit()], materials.glowAdd),
      whiff: build('whiff', [whiffKit()], materials.glowSoft),
      heal: build('heal', [healKit()], materials.glowAdd),
    };
    this.poolEntityCount = KINDS.reduce((sum, kind) => sum + SPECS[kind].pool, 0);
  }

  get meshEntityCount(): number {
    return this.poolEntityCount + (this.strikes?.meshEntityCount ?? 0);
  }

  /** 职业技能的地面特效（第一次用到时才建）。 */
  get classStrikes(): ClassStrikes {
    this.strikes ??= new ClassStrikes(this.world, this.assets, this.materials, this.field);
    return this.strikes;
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
    slot.x = x;
    slot.z = z;
    slot.start = now + (options.delay ?? 0);
    slot.height = height;
    slot.y = this.field.sample(x, z) + height;
    slot.size = options.size ?? 1;
    slot.yaw = options.yaw ?? 0;
    slot.follow = options.follow ?? null;
    slot.trail = options.trail ?? null;
    const material = options.material ?? pool.material;
    if (material !== slot.material) {
      slot.material = material;
      this.world.set(slot.entity, MeshRenderer, { materials: [material] }).unwrap();
    }
    const variant = Math.min(pool.meshes.length - 1, Math.max(0, options.variant ?? 0));
    if (variant !== slot.variant) {
      slot.variant = variant;
      this.world.set(slot.entity, MeshFilter, { assetHandle: pool.meshes[variant]! }).unwrap();
    }
    slot.active = true;
    // 延迟出现的先藏着，到点了再由 update 显示。
    this.show(slot, slot.start <= now);
  }

  private show(slot: FxSlot, visible: boolean): void {
    if (slot.visible === visible) return;
    slot.visible = visible;
    this.world.set(slot.entity, Visibility, { state: visible ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
  }

  /**
   * “变强了”的一套：光柱 + 地面光环，跟着这个人走。grand = 跨大阶位：光柱更粗更高，多一圈光环，再加一圈大冲击环。
   * rarity = 用哪一档的品质色（0～6）。
   */
  private uplift(fighterId: number, rarity: number, size: number, grand: boolean, now: number, state?: MatchState): void {
    const follow = this.anchors[fighterId];
    const variant = beamTint(rarity);
    const x = follow?.x ?? state?.fighters[fighterId]?.x ?? 0;
    const z = follow?.z ?? state?.fighters[fighterId]?.z ?? 0;
    const options = follow === undefined ? { size, variant } : { size, variant, follow };
    this.emit('pillar', x, z, 0.05, now, options);
    this.emit('halo', x, z, 0.1, now, options);
    if (!grand) return;
    this.emit('halo', x, z, 0.1, now, { ...options, size: size * 1.3 });
    this.emit('nova', x, z, 0.12, now, { variant });
  }

  /** 机制记号画在谁头顶（落空 = 自己，其余 = 正在打的目标），那个人放大了几倍。 */
  private procScale(event: Extract<SimEvent, { type: 'class-proc' }>, state?: MatchState): number {
    const f = state?.fighters[event.fighterId];
    if (event.proc === 'evade') return bodyScale(event.fighterId);
    return f?.targetKind === 'fighter' ? bodyScale(f.targetId) : 1;
  }

  /** 把模拟事件翻译成特效。state 用来查出手的人拿着什么品质的武器。 */
  onEvent(event: SimEvent, now: number, state?: MatchState): void {
    switch (event.type) {
      case 'attack': {
        let size = 1;
        // 命中星的水滴朝哪边甩：玩家出手时 = 从出手的人指向目标；怪物出手时每只怪错开一点。
        let fling = event.attackerId * 2.4;
        if (event.attackerKind === 'fighter') {
          // 玩家出手：刀光从出手的人指向目标，颜色和大小跟武器品质走（烬冠档循环变色）。
          const attacker = state?.fighters[event.attackerId];
          const rarity = attacker === undefined ? -1 : gearRarity(attacker.gear, 0);
          size = slashSize(rarity);
          const from = this.anchors[event.attackerId];
          if (from !== undefined) fling = Math.atan2(event.x - from.x, event.z - from.z);
          if (from !== undefined && !event.skill) {
            const aim = fling;
            const reach = Math.min(2.2, Math.hypot(event.x - from.x, event.z - from.z));
            // 连击多打的那一下斜着扫（和第一道交叉、高一点）；反击的那一下是红色的、大一圈；暴击的更大。
            const yaw = aim + (event.combo ? 0.95 : 0);
            const tint = event.counter ? COUNTER_SLASH_RARITY : rarity >= 0 ? colorRarity(rarity, now, event.attackerId) : -1;
            this.emit('slash', from.x + Math.sin(aim) * reach * 0.35, from.z + Math.cos(aim) * reach * 0.35, event.combo ? 1.5 : 1.15, now, {
              size: size * 1.15 * (event.crit ? 1.25 : 1) * (event.counter ? 1.15 : 1),
              yaw,
              ...(tint >= 0 ? { material: this.materials.beam, variant: 1 + beamTint(tint) } : {}),
            });
          }
          if (event.lifesteal > 0) {
            const x = from?.x ?? attacker?.x ?? event.x, z = from?.z ?? attacker?.z ?? event.z;
            this.emit('heal', x, z, 1.3 * bodyScale(event.attackerId), now, from === undefined ? {} : { follow: from });
          }
        }
        if (event.dodged) {
          // 闪开了：没有命中星，被打的人身上闪两道月牙（每次歪的角度不一样）。
          this.emit('whiff', event.x, event.z, 1.1, now, { yaw: Math.sin(now * 3) * 0.35 });
          break;
        }
        // 命中星最大不超过 SPARK_MAX_SIZE 倍（技能 + 暴击 + 高品质武器叠起来也一样）：再大就把挨打的人整个盖住了。
        this.emit('spark', event.x, event.z, 1.1, now, { size: Math.min(SPARK_MAX_SIZE, size * (event.skill && (state === undefined || skillWeight(event, state) !== 'light') ? 1.6 : 1) * (event.crit ? 1.35 : 1)), yaw: fling });
        if (event.crit) this.emit('crit', event.x, event.z, 1.3, now, { size: Math.min(1.4, size), yaw: now * 5 });
        if (event.stun) this.emit('spark', event.x, event.z, 2.3, now, { size: 1.5 });
        break;
      }
      case 'whirlwind':
        this.emit('ring', event.x, event.z, 0, now, { yaw: event.fighterId * 0.9 });
        break;
      case 'dash': {
        // 起点一团大的，冲出去的路上再留两团小的（落在这个人当时所在的位置）。
        this.emit('puff', event.x, event.z, 0.4, now, { size: 0.75 });
        const runner = this.anchors[event.fighterId];
        if (runner === undefined) break;
        for (const [delay, size] of DASH_TRAIL) this.emit('puff', event.x, event.z, 0.4, now, { size, delay, trail: runner });
        const f = state?.fighters[event.fighterId];
        if (f?.classId === 'bloodpact' || f?.classId === 'mist') {
          const long = Math.hypot(f.dashDx, f.dashDz) || 1;
          this.classStrikes.emit(f.classId === 'mist' ? 'mist-dash' : 'blood-dash', event.x, event.z, f.dashDx / long, f.dashDz / long, now);
        } else if (f?.classId === 'cleaver') {
          // 压步：剑刃亮一下，跟着人走。
          this.emit('spark', event.x, event.z, 1.2 * bodyScale(f.id), now, { size: 0.8, delay: 0.08, follow: runner });
        }
        break;
      }
      case 'cast-start':
        // 有人开始放职业技能了：先把那几块地面特效建好，别等到放出来那一帧才建。
        void this.classStrikes;
        break;
      case 'cast-release':
        // 钢刃回旋照旧发 whirlwind，走上面那圈刃光。
        if (event.skill !== 'whirl') this.classStrikes.emit(event.skill, event.x, event.z, event.dirX, event.dirZ, now);
        break;
      case 'class-proc':
        this.emit('crit', event.x, event.z, 2.45 * this.procScale(event, state), now, { variant: PROC_VARIANT[event.proc] });
        break;
      case 'monster-death': {
        const slot = monsterTierSlot(event.tier, MONSTERS.length);
        this.emit('burst', event.x, event.z, 0.5, now, { size: BURST_SIZE[slot] ?? 1.95, yaw: event.monsterId * 1.3, variant: slot });
        break;
      }
      case 'boss-spawn': {
        // 新一代首领出场：粗光柱 + 红、金两圈冲击环（一先一后）+ 两圈地面光环。都在它出现的那一点，不跟着它走。
        const [red, gold] = BOSS_FX_RARITY;
        const radius = bossSpawnRadius(event.generation);
        const ember = beamTint(red);
        const crown = beamTint(gold);
        this.emit('pillar', event.x, event.z, 0.05, now, { size: radius * 0.6, variant: ember });
        this.emit('nova', event.x, event.z, 0.12, now, { size: radius / NOVA_RADIUS, variant: ember });
        this.emit('nova', event.x, event.z, 0.14, now, { size: (radius * 0.7) / NOVA_RADIUS, variant: crown, delay: 0.18 });
        this.emit('halo', event.x, event.z, 0.1, now, { size: radius / SPECS.halo.scaleTo, variant: crown });
        this.emit('halo', event.x, event.z, 0.1, now, { size: (radius * 0.55) / SPECS.halo.scaleTo, variant: ember, delay: 0.12 });
        this.bossFx.spawns += 1;
        this.omenSecond = -1;
        break;
      }
      case 'fighter-death':
        this.emit('puff', event.x, event.z, 0.9, now, { size: 1.3 });
        break;
      case 'loot-replace':
        // 替换上了更强的装备：光柱 + 带星的地面光环，品质色（烬冠档取这一刻轮到的颜色），跟着这个人走。战力没涨不放。
        if (!(event.powerAfter > event.powerBefore)) break;
        this.uplift(event.fighterId, colorRarity(event.item.rarity, now, event.fighterId), 1 + lookLevel(event.item.rarity) * 0.22, false, now, state);
        break;
      case 'realm-up': {
        // 升阶位：小阶段是一根普通的光柱；跨大阶位（扈从 → 骑士 → 领主）是一整套大的。颜色 = 新阶位所属大阶位的代表色。
        const major = REALMS[event.level]?.major ?? 0;
        this.uplift(event.fighterId, REALM_FX_RARITY[major] ?? 0, event.major ? MAJOR_UPLIFT_SIZE : 1, event.major, now, state);
        break;
      }
      default:
        break;
    }
  }

  /**
   * 古龙做了一件有分量的事（人立拍地 / 从天上落地）：两只前爪（落地时是四只脚）底下扬起尘土，地面推出去一圈冲击环。怒吼不放特效，只抖镜头。
   * 借用现成的池子，不多占实体。环的半径按规则的出手距离来（拍地 5 米左右就是它能打到的地方），不会让人以为站远了也会挨打。
   */
  bossCue(cue: BossCue, now: number): void {
    if (cue.kind === 'roar') return;
    const s = Math.sin(cue.yaw), c = Math.cos(cue.yaw), land = cue.kind === 'land';
    const ahead = land ? 0 : 1.6 * cue.scale;
    const x = cue.x + s * ahead, z = cue.z + c * ahead;
    this.emit('nova', x, z, 0.14, now, { size: ((land ? 5.5 : 3.6) * cue.scale) / NOVA_RADIUS, variant: beamTint(BOSS_FX_RARITY[0]) });
    for (const [side, along] of land ? [[1, 1.2], [-1, 1.2], [1.2, -1.4], [-1.2, -1.4]] as const : [[0.9, 0.2], [-0.9, 0.2]] as const) {
      this.emit('burst', x + c * side * 1.3 + s * along, z - s * side * 1.3 + c * along, 0.25, now, { size: (land ? 2.4 : 1.9) * cue.scale, yaw: side, variant: BURST_SIZE.length - 1 });
    }
  }

  /**
   * 首领出场前的预兆：每个固定步（模拟走完之后）调一次。首领死着、离下一代出现不到 BOSS_OMEN_SECONDS 秒时，
   * 在它将要出现的位置每秒放一圈红色的地面光环（越近越大），让站在那里的人知道“这里要出东西了”。
   * 只读模拟状态；时间加速时一步跨过好几秒也只放一圈。
   */
  bossOmen(state: MatchState, now: number): void {
    const ticks = bossRespawnTicks(state);
    const second = ticks <= 0 ? -1 : Math.ceil(ticks / TICKS_PER_SECOND);
    if (second < 0 || second > BOSS_OMEN_SECONDS) {
      this.omenSecond = -1;
      return;
    }
    if (second === this.omenSecond) return;
    this.omenSecond = second;
    const boss = bossMonster(state);
    if (boss === undefined) return;
    // 出现的位置和规则层一样：老家还在安全区里就在老家（地图中心），否则在安全区的圆心。
    const circle = state.circle;
    const inside = (boss.homeX - circle.cx) ** 2 + (boss.homeZ - circle.cz) ** 2 <= circle.radius * circle.radius;
    const x = inside ? boss.homeX : circle.cx, z = inside ? boss.homeZ : circle.cz;
    // 还剩 5 秒时是半径一半的小圈，最后 1 秒长到出场冲击环那么大。
    const grow = 0.5 + 0.5 * (1 - (second - 1) / Math.max(1, BOSS_OMEN_SECONDS - 1));
    const radius = bossSpawnRadius(boss.generation + 1) * grow;
    this.emit('halo', x, z, 0.1, now, { size: radius / SPECS.halo.scaleTo, variant: beamTint(BOSS_FX_RARITY[0]), yaw: second * 0.7 });
    this.bossFx.omens += 1;
  }

  update(now: number): void {
    this.strikes?.update(now);
    for (const kind of KINDS) {
      const spec = SPECS[kind];
      const facing = FACING[kind];
      for (const slot of this.pools[kind].slots) {
        if (!slot.active) continue;
        const t = (now - slot.start) / spec.life;
        // 播完了；或者时间倒退了很多（换了一局）：收起来。
        if (t >= 1 || now < slot.start - 2) {
          slot.active = false;
          this.show(slot, false);
          continue;
        }
        // 延迟出现的还没到点。
        if (t < 0) continue;
        if (!slot.visible) {
          const trail = slot.trail;
          if (trail !== null) {
            slot.x = trail.x;
            slot.z = trail.z;
            slot.y = trail.y + slot.height;
            slot.trail = null;
          }
          this.show(slot, true);
        }
        const ease = 1 - (1 - t) * (1 - t);
        // 最后 30% 的时间缩没（不能改透明度，用“缩回去”代替淡出）。
        const fade = t <= 0.7 ? 1 : 1 - ((t - 0.7) / 0.3) ** 2;
        const spread = (spec.scaleFrom + (spec.scaleTo - spec.scaleFrom) * ease) * slot.size;
        const pop = spec.scaleTo * popOut(t, 0.22) * slot.size;
        let sx = pop, sy = pop, sz = pop;
        let yaw = slot.yaw;
        let lift = spec.rise * ease;
        switch (kind) {
          case 'spark':
            // 命中星：弹出来，同时轻轻转一点。
            yaw = slot.yaw + t * 0.5;
            break;
          case 'crit':
            // 暴击星芒：弹得更过头，边放边转。
            sx = sy = sz = spec.scaleTo * popOut(t, 0.35) * slot.size;
            // 机制触发的记号靠形状认，不转。
            yaw = slot.yaw + (slot.variant === 0 ? t * 1.6 : 0);
            break;
          case 'burst':
            // 噗：烟球弹开，同时压扁一点（落地感），最后缩没。
            sy = pop * (1 - 0.18 * ease);
            break;
          case 'heal':
            break;
          case 'whiff':
            // 月牙往两边拉开，最后缩没（mesh 的 X = 屏幕左右，Z = 屏幕上下）。
            sx = spread * fade;
            sz = slot.size * (0.6 + 0.4 * popIn(t, 0.2)) * fade;
            sy = 1;
            break;
          case 'puff':
            // 烟团：鼓起来往上飘，变宽的同时变矮一点，最后缩没。
            sx = sz = spread * fade;
            sy = spread * fade * (1 - 0.15 * ease);
            break;
          case 'ring':
            // 钢刃回旋：边转边扩散到技能的实际半径。
            sx = sz = spread;
            sy = 1;
            yaw = slot.yaw - t * 5;
            break;
          case 'halo':
          case 'nova':
            sx = sz = spread;
            sy = 1;
            yaw = slot.yaw + t * 0.8;
            break;
          case 'slash':
            // 刀光：从一侧挥到另一侧（转过约 50°），同时放大；最后变薄缩没。
            sx = spread * fade;
            sz = spread * (1 - t * t * 0.45) * fade;
            sy = 1;
            yaw = slot.yaw + (ease - 0.55) * 0.9;
            break;
          case 'pillar': {
            // 光柱：先猛地升起（冲过头再落回），再变细消失。
            const grow = Math.min(1, t / 0.25);
            const settle = Math.min(1, Math.max(0, (t - 0.25) / 0.15));
            const height = grow < 1 ? 1.12 * (1 - (1 - grow) * (1 - grow)) : 1 + 0.12 * (1 - settle);
            const thin = 1 - Math.max(0, (t - 0.45) / 0.55);
            // 半径比人宽一点（光条围在人外面，不穿过身体）；高度到头顶上方一米左右，不再是顶到屏幕外的一根柱子。
            sx = sz = (0.62 + 0.25 * (1 - grow)) * (0.6 + 0.4 * thin) * slot.size;
            sy = (0.6 + 2.2 * height) * thin * slot.size;
            lift = 0;
            break;
          }
        }
        const follow = slot.follow;
        const x = follow === null ? slot.x : follow.x;
        const z = follow === null ? slot.z : follow.z;
        const y = follow === null ? slot.y : follow.y + Math.max(0.1, slot.height);
        const hs = Math.sin(yaw / 2), hc = Math.cos(yaw / 2);
        this.world
          .set(slot.entity, Transform, {
            pos: [x, y + lift, z],
            // 朝镜头立起来的：先在自己的平面里转 yaw，再整体仰起来；其余的只绕竖轴转。
            quat: facing ? [FACE_SIN * hc, FACE_COS * hs, FACE_SIN * hs, FACE_COS * hc] : [0, hs, 0, hc],
            scale: [Math.max(0.001, sx), Math.max(0.001, sy), Math.max(0.001, sz)],
          })
          .unwrap();
      }
    }
  }

  /** 新的一局：清掉还在播的特效。 */
  reset(): void {
    this.omenSecond = -1;
    this.strikes?.reset();
    for (const kind of KINDS) {
      for (const slot of this.pools[kind].slots) {
        slot.follow = null;
        slot.trail = null;
        slot.active = false;
        this.show(slot, false);
      }
    }
  }

  dispose(): void {
    this.strikes?.dispose();
    this.strikes = null;
    for (const kind of KINDS) {
      const pool = this.pools[kind];
      for (const slot of pool.slots.splice(0)) this.world.despawn(slot.entity).unwrap();
      for (const mesh of pool.meshes.splice(0)) this.assets.release(mesh).unwrap();
    }
  }
}
