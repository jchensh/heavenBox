/**
 * 角色头顶 / 脚下的“状态”表现——PvP 里判断“现在能不能下手”全靠它，所以对所有玩家都画，不只是自己：
 *  - 眩晕：头顶一圈转着的胖五角星（玩家每人 1 个实体；怪物用一个小池子，只画镜头附近被晕的）；
 *  - 搜刮中：脚下一圈转着的圆头虚线光圈 + 头顶一个上下跳的小布袋标记（每人 1 个实体）。
 *    这个人开着窗口刚挨了打（和 HUD 窗口闪红同一个判定）时，光圈换成红色。
 * 颜色全写在顶点色里，材质用现成的 glow / glowSoft / beam，不新建材质（变红的光圈是另一张烘了龙血色的网格，配 beam）。
 * 这里只读模拟，绝不改它；配合 actor-view.ts 里的蹲下 / 摇晃姿势一起看。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import type { MatchState } from '../sim/types.ts';
import { beamRgba } from './beam-tint.ts';
import { lootingUnderAttack } from './hud-loot.ts';
import type { RoyaleMaterials } from './materials.ts';
import { hex, MeshKit, shade, type Rgb, type Vec3 } from './mesh-kit.ts';
import { FX } from './palette.ts';
import { bodyScale } from './self-look.ts';
import { flatStar } from './star-shape.ts';

/**
 * 同时最多给多少只怪画眩晕星（每个占 1 个网格实体）。一屏里同时被晕的怪很多，所以是 16 个；
 * 满了以后多出来的不画（先扫到的优先），不报错。没有身体的怪（身体池满了没画出来）不画星。
 */
export const MONSTER_STUN_POOL = 16;
/** 搜刮光圈变红时用哪一档的品质色（龙血 = 红）。 */
const ALERT_RARITY = 5;

/** 画面上某个角色这一帧的位置和头顶高度（ActorView / MonsterView 的木偶满足它）。 */
export interface StatusAnchor {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly model: { readonly height: number };
  /** 只有怪物的记录带：上一帧有没有被画出来（MonsterPuppet.drawn）。false = 没有身体，不给它画眩晕星。 */
  readonly drawn?: boolean;
}

/** 发光的亮度倍数（画面是 HDR 的，超过泛光阈值才有光晕）。 */
const STAR_GLOW = 3.2;

/** 眩晕星：三颗平躺的胖五角星绕成一圈（半径 0.5），中间一圈细环把它们串起来；转起来就是“头顶冒星星”。 */
export function stunStarsKit(): MeshKit {
  const kit = new MeshKit();
  const gold: Rgb = shade(hex(FX.stun), STAR_GLOW);
  const hot: Rgb = shade(hex(FX.hitHot), STAR_GLOW * 1.4);
  const sides = 18;
  for (let i = 0; i < sides; i += 1) {
    const at = (k: number, r: number): Vec3 => [Math.sin((k / sides) * Math.PI * 2) * r, 0, Math.cos((k / sides) * Math.PI * 2) * r];
    kit.quad(at(i, 0.47), at(i + 1, 0.47), at(i + 1, 0.53), at(i, 0.53), shade(gold, 0.55), [0, 1, 0]);
  }
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * Math.PI * 2;
    flatStar(kit, Math.sin(a) * 0.5, 0.02 + i * 0.01, Math.cos(a) * 0.5, { points: 2, outer: 0.2, inner: 0.07, core: hot, rim: gold, spin: a + Math.PI / 2 });
  }
  return kit;
}

/** 搜刮标记：脚下 8 段圆头的虚线光圈（半径 1.15）+ 往里淡下去的一片柔光 + 头顶（y = 2.75）一个鼓鼓的小布袋。原点在脚底。 */
export function lootingMarkKit(): MeshKit {
  const kit = new MeshKit();
  const color: Rgb = shade(hex(FX.levelUp), 2.2);
  const at = (a: number, r: number, y: number): Vec3 => [Math.sin(a) * r, y, Math.cos(a) * r];
  const segments = 8;
  // 每一段沿弧线分 4 小段，两头收窄，看起来是圆头的“药丸”而不是方块。
  const widths = [0.03, 0.1, 0.1, 0.1, 0.03];
  for (let i = 0; i < segments; i += 1) {
    const a0 = (i / segments) * Math.PI * 2;
    const span = (Math.PI * 2 * 0.62) / segments;
    for (let j = 0; j < 4; j += 1) {
      const u0 = a0 + (span * j) / 4, u1 = a0 + (span * (j + 1)) / 4;
      const w0 = widths[j]!, w1 = widths[j + 1]!;
      kit.quad(at(u0, 1.15 - w0, 0.12), at(u1, 1.15 - w1, 0.12), at(u1, 1.15 + w1, 0.12), at(u0, 1.15 + w0, 0.12), color, [0, 1, 0], 0.9);
    }
  }
  // 圈里一片往中心淡下去的柔光。
  const sides = 16;
  for (let i = 0; i < sides; i += 1) {
    const u0 = (i / sides) * Math.PI * 2, u1 = ((i + 1) / sides) * Math.PI * 2;
    const base = kit.vertexCount;
    for (const [u, r, alpha] of [[u0, 0.45, 0], [u1, 0.45, 0], [u1, 1.02, 0.22], [u0, 1.02, 0.22]] as const) {
      kit.vert(at(u, r, 0.11), [0, 1, 0], color, alpha);
    }
    kit.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  // 头顶的小布袋：鼓鼓的袋身 + 扎口上面的一小团。
  const mark: Rgb = shade(hex(FX.hitHot), 2.8);
  const first = kit.vertexCount;
  kit.ball(0, 2.72, 0, 0.21, 0.19, 0.21, shade(mark, 0.8), mark, 8, 5);
  kit.ball(0, 2.96, 0, 0.09, 0.07, 0.09, mark, mark, 6, 3);
  for (let i = first; i < kit.vertexCount; i += 1) kit.colors[i * 4 + 3] = 0.95;
  return kit;
}

interface Mark {
  readonly entity: EntityHandle;
  shown: boolean;
}

export class StatusView {
  private readonly fighterStun: Mark[] = [];
  private readonly fighterLoot: (Mark & { alert: boolean })[] = [];
  private readonly monsterStun: Mark[] = [];
  private readonly stars: AssetHandle<'mesh'>;
  private readonly lootMark: AssetHandle<'mesh'>;
  /** 挨打时变红的搜刮标记：同一个形状整体乘上龙血色的品质光颜色（配 beam；以前是原网格配龙血色的光柱材质，乘出来一样）。 */
  private readonly lootMarkAlert: AssetHandle<'mesh'>;
  /** 这一帧画了几个眩晕星（玩家 / 怪物）、几个搜刮标记（给测试和状态摘要用）。 */
  stunnedFighters = 0;
  stunnedMonsters = 0;
  lootingFighters = 0;

  constructor(private readonly world: World, private readonly assets: AssetRegistry, private readonly materials: RoyaleMaterials) {
    this.stars = assets.createOwned(stunStarsKit().toMeshAsset()).unwrap();
    this.lootMark = assets.createOwned(lootingMarkKit().toMeshAsset()).unwrap();
    const [r, g, b, a] = beamRgba(ALERT_RARITY);
    this.lootMarkAlert = assets.createOwned(lootingMarkKit().tintRgba([r, g, b], a).toMeshAsset()).unwrap();
    for (let i = 0; i < MONSTER_STUN_POOL; i += 1) this.monsterStun.push({ entity: this.spawn(this.stars, materials.glow), shown: false });
  }

  get meshEntityCount(): number {
    return this.fighterStun.length + this.fighterLoot.length + this.monsterStun.length;
  }

  private spawn(mesh: AssetHandle<'mesh'>, material: AssetHandle<'material'>): EntityHandle {
    return this.world
      .spawn(
        { component: Transform, data: { pos: [0, -500, 0] } },
        { component: MeshFilter, data: { assetHandle: mesh } },
        { component: MeshRenderer, data: { materials: [material] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: false, receive: false } },
      )
      .unwrap();
  }

  private show(mark: Mark, shown: boolean): void {
    if (mark.shown === shown) return;
    mark.shown = shown;
    this.world.set(mark.entity, Visibility, { state: shown ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
  }

  /**
   * 每帧调用。fighters / monsters = 木偶这一帧的画面位置（下标 = id）；
   * (focusX, focusZ) + range = 镜头看得到的范围，范围外被晕的怪不画。
   */
  update(state: MatchState, fighters: readonly StatusAnchor[], monsters: readonly StatusAnchor[], now: number, focusX: number, focusZ: number, range: number): void {
    const world = this.world;
    while (this.fighterStun.length < state.fighters.length) {
      this.fighterStun.push({ entity: this.spawn(this.stars, this.materials.glow), shown: false });
      this.fighterLoot.push({ entity: this.spawn(this.lootMark, this.materials.glowSoft), shown: false, alert: false });
    }
    const running = state.phase === 'running';
    let stunned = 0;
    let looting = 0;
    for (let i = 0; i < this.fighterStun.length; i += 1) {
      const f = state.fighters[i];
      const anchor = fighters[i];
      const live = running && f !== undefined && anchor !== undefined && f.alive;
      const stun = this.fighterStun[i]!;
      const isStunned = live && f.stunTicks > 0;
      this.show(stun, isStunned);
      if (isStunned) {
        stunned += 1;
        const spin = now * 7 + i;
        world.set(stun.entity, Transform, { pos: [anchor.x, anchor.y + anchor.model.height * bodyScale(i) + 0.3, anchor.z], quat: [0, Math.sin(spin / 2), 0, Math.cos(spin / 2)] }).unwrap();
      }
      const loot = this.fighterLoot[i]!;
      const isLooting = live && f.looting !== null;
      this.show(loot, isLooting);
      if (isLooting) {
        looting += 1;
        const alert = lootingUnderAttack(state, f);
        if (alert !== loot.alert) {
          loot.alert = alert;
          // 变红 / 变回来：网格和材质一起换（红的那张配 beam，平时那张配 glowSoft）。
          world.set(loot.entity, MeshFilter, { assetHandle: alert ? this.lootMarkAlert : this.lootMark }).unwrap();
          world.set(loot.entity, MeshRenderer, { materials: [alert ? this.materials.beam : this.materials.glowSoft] }).unwrap();
        }
        const spin = now * (alert ? 5 : 1.8) + i;
        // 布袋和脚下的光圈跟着人一起放大，不然布袋会扣在主角头上。
        const size = bodyScale(i), pulse = (1 + Math.sin(now * (alert ? 14 : 4) + i) * 0.06) * size;
        world
          .set(loot.entity, Transform, { pos: [anchor.x, anchor.y, anchor.z], quat: [0, Math.sin(spin / 2), 0, Math.cos(spin / 2)], scale: [pulse, (1 + Math.sin(now * 5 + i) * 0.04) * size, pulse] })
          .unwrap();
      }
    }
    // 怪物：扫一遍（只读两个数，一千多只也很便宜），镜头范围内被晕的才占一个位置。
    let used = 0;
    if (running) {
      const rangeSq = range * range;
      for (const m of state.monsters) {
        if (used >= this.monsterStun.length) break;
        if (!m.alive || m.stunTicks <= 0) continue;
        const anchor = monsters[m.id];
        if (anchor === undefined || anchor.drawn === false || (m.x - focusX) ** 2 + (m.z - focusZ) ** 2 > rangeSq) continue;
        const mark = this.monsterStun[used]!;
        used += 1;
        this.show(mark, true);
        const spin = now * 7 + m.id;
        const size = 0.8 + m.radius * 0.6;
        world
          .set(mark.entity, Transform, { pos: [anchor.x, anchor.y + anchor.model.height + 0.2, anchor.z], quat: [0, Math.sin(spin / 2), 0, Math.cos(spin / 2)], scale: [size, size, size] })
          .unwrap();
      }
    }
    for (let i = used; i < this.monsterStun.length; i += 1) this.show(this.monsterStun[i]!, false);
    this.stunnedFighters = stunned;
    this.stunnedMonsters = used;
    this.lootingFighters = looting;
  }

  /** 新的一局：全部藏起来。 */
  reset(): void {
    for (const mark of [...this.fighterStun, ...this.fighterLoot, ...this.monsterStun]) this.show(mark, false);
    this.stunnedFighters = 0;
    this.stunnedMonsters = 0;
    this.lootingFighters = 0;
  }

  dispose(): void {
    for (const mark of [...this.fighterStun.splice(0), ...this.fighterLoot.splice(0), ...this.monsterStun.splice(0)]) this.world.despawn(mark.entity).unwrap();
    this.assets.release(this.stars).unwrap();
    this.assets.release(this.lootMark).unwrap();
    this.assets.release(this.lootMarkAlert).unwrap();
  }
}
