/**
 * 掉落物 / 特效的造型（文件名是第 4 轮留下的；第 5 轮起是写实方向，没有描边）：弹出曲线、网格的三角形预算、朝镜头立起来的薄片、冲刺沿路的烟团、怪物死亡按档位配色。
 */
import { MeshFilter, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, describe, expect, it } from 'vitest';
import { BOSS_TIER, createMatch } from '../../sim/index.ts';
import { burstKit, critKit, haloKit, healKit, pillarKit, puffKit, slashKit, sparkKit, whiffKit, whirlKit } from '../fx-meshes.ts';
import { popIn, popOut } from '../fx-shapes.ts';
import { FxView, HALO_STRENGTH } from '../fx.ts';
import { bagGlowKit, bagKit, beamKit, gemKit, iconKits, LOOT_PAD_RADIUS, rainbowGemKit, rainbowIconKits, reachRingKit } from '../loot-meshes.ts';
import { ICON_TILT, LootView } from '../loot-view.ts';
import { createMaterials } from '../materials.ts';
import type { MeshKit } from '../mesh-kit.ts';
import { MONSTERS } from '../palette.ts';
import { CAMERA_PITCH } from '../royale-camera.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { attackEvent, placeLoot } from './loot-fixtures.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function setup() {
  const { world, assets, liveAssets } = assetWorld();
  const materials = createMaterials(assets);
  const field = createHeightField();
  const fx = new FxView(world, assets, materials, field);
  const loot = new LootView(world, assets, materials, field);
  cleanups.push(() => {
    loot.dispose();
    fx.dispose();
    materials.dispose();
    const leaked = liveAssets();
    assets.dispose();
    if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
  });
  return { world, materials, fx, loot };
}

type Slot = { entity: number; x: number; z: number; variant: number; size: number };
const pool = (fx: FxView, kind: string) => (fx as unknown as { pools: Record<string, { slots: Slot[] }> }).pools[kind]!.slots;

/** 用四元数转一个向量。 */
function rotate(q: ArrayLike<number>, v: readonly [number, number, number]): [number, number, number] {
  const [x, y, z, w] = [q[0]!, q[1]!, q[2]!, q[3]!];
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

function finite(kit: MeshKit): boolean {
  return [...kit.positions, ...kit.normals, ...kit.colors].every((v) => Number.isFinite(v)) && kit.indices.every((i) => i >= 0 && i < kit.vertexCount);
}

describe('弹出曲线', () => {
  it('从 0 冲过头再回到 1；整条曲线最后缩回 0', () => {
    expect(popIn(0)).toBe(0);
    expect(popIn(0.3, 0.2)).toBeCloseTo(1.2, 6);
    expect(popIn(0.55)).toBe(1);
    expect(popIn(2)).toBe(1);
    let peak = 0;
    for (let i = 0; i <= 100; i += 1) {
      const v = popIn(i / 100, 0.2);
      peak = Math.max(peak, v);
      // 没有跳变。
      if (i > 0) expect(Math.abs(v - popIn((i - 1) / 100, 0.2))).toBeLessThan(0.12);
    }
    expect(peak).toBeCloseTo(1.2, 2);
    expect(popOut(0.6)).toBe(1);
    expect(popOut(1)).toBe(0);
    expect(popOut(0.85)).toBeGreaterThan(0.5);
  });
});

describe('网格预算', () => {
  it('掉落物 / 遗物 / 特效的网格都是合法的，三角形数在预算内', () => {
    const icons = iconKits();
    expect(icons.length).toBe(4);
    for (const kit of icons) {
      expect(finite(kit)).toBe(true);
      // 最多同时画 48 个图标：每个不超过 650 个三角形。
      expect(kit.triangleCount).toBeLessThanOrEqual(650);
    }
    expect(bagKit().triangleCount).toBeLessThanOrEqual(1500);
    expect(gemKit().triangleCount).toBeLessThanOrEqual(130);
    for (const kit of [bagKit(), bagGlowKit(), gemKit(), reachRingKit(), beamKit()]) expect(finite(kit)).toBe(true);
    const fxKits = [sparkKit(), critKit(), whiffKit(), healKit(), whirlKit(), haloKit(HALO_STRENGTH, 8, 0.13), haloKit(HALO_STRENGTH, 12, 0.07), puffKit(), slashKit(), pillarKit(), ...MONSTERS.map((_, t) => burstKit(t))];
    for (const kit of fxKits) {
      expect(finite(kit)).toBe(true);
      expect(kit.triangleCount).toBeGreaterThan(0);
      // 烟团的球分得细（轮廓要圆），是最费的一种。
      expect(kit.triangleCount).toBeLessThanOrEqual(900);
    }
    // 六种怪（五档普通怪 + 首领）的“噗”颜色各不相同。
    const tint = (kit: MeshKit) => kit.colors.slice(-4, -1).map((v) => v.toFixed(3)).join(',');
    expect(MONSTERS.length).toBe(BOSS_TIER);
    expect(new Set(MONSTERS.map((_, t) => tint(burstKit(t)))).size).toBe(BOSS_TIER);
  });
});

describe('看得清', () => {
  it('烬冠的图标和宝石是“下余烬红、上金”的两色渐变（只占色相环的红 → 黄一格，不是彩虹），没有描边', () => {
    for (const kit of [...rainbowIconKits(), rainbowGemKit()]) {
      const hues = new Set<number>();
      let reddest = 1, goldest = 0;
      for (let i = 0; i < kit.colors.length; i += 4) {
        const [r, g, b] = [kit.colors[i]!, kit.colors[i + 1]!, kit.colors[i + 2]!];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        if (max < 0.3 || max - min < 0.15) continue;
        const hue = max === r ? ((g - b) / (max - min) + 6) % 6 : max === g ? (b - r) / (max - min) + 2 : (r - g) / (max - min) + 4;
        hues.add(Math.floor(hue));
        // 绿 / 红的比值：余烬红很低，金很高。
        reddest = Math.min(reddest, g / r);
        goldest = Math.max(goldest, g / r);
      }
      expect([...hues]).toEqual([0]);
      expect(reddest).toBeLessThan(0.45);
      expect(goldest - reddest).toBeGreaterThan(0.15);
    }
  });

  it('每件掉落物脚下有一块半透明的深色圆垫（像一小块影子，任何地面上都有深色的底）；光柱最上面淡到看不见', () => {
    const kit = beamKit();
    let padVertices = 0, topAlpha = 0, top = 0;
    for (let v = 0; v < kit.vertexCount; v += 1) {
      const [x, y, z] = [kit.positions[v * 3]!, kit.positions[v * 3 + 1]!, kit.positions[v * 3 + 2]!];
      const lum = kit.colors[v * 4]! + kit.colors[v * 4 + 1]! + kit.colors[v * 4 + 2]!;
      if (y < 0.1 && Math.hypot(x, z) <= LOOT_PAD_RADIUS + 1e-6 && lum < 0.1 && kit.colors[v * 4 + 3]! >= 0.4) padVertices += 1;
      if (y > top) top = y;
    }
    for (let v = 0; v < kit.vertexCount; v += 1) if (kit.positions[v * 3 + 1]! >= top - 1e-6) topAlpha = Math.max(topAlpha, kit.colors[v * 4 + 3]!);
    expect(padVertices).toBeGreaterThanOrEqual(17);
    expect(topAlpha).toBe(0);
  });

  it('“变强了”的光柱是围着人的几根光条，中间是空的（不罩住人）', () => {
    const kit = pillarKit();
    for (let v = 0; v < kit.vertexCount; v += 1) expect(Math.hypot(kit.positions[v * 3]!, kit.positions[v * 3 + 2]!)).toBeGreaterThan(0.85);
    // 遗物的光环是全贴地的（没有立起来的筒）。
    const glow = bagGlowKit();
    for (let v = 0; v < glow.vertexCount; v += 1) expect(glow.positions[v * 3 + 1]!).toBeLessThan(0.05);
  });
});

describe('朝镜头', () => {
  it('命中星立起来正对镜头；掉落物图标往远离镜头的方向仰', () => {
    const { world, fx, loot } = setup();
    fx.onEvent(attackEvent({ attackerKind: 'monster', attackerId: 0, targetKind: 'fighter', targetId: 0, damage: 5, x: 3, z: 4 }), 1);
    fx.update(1.05);
    const spark = world.get(pool(fx, 'spark')[0]!.entity as never, Transform).unwrap();
    // 薄片的法线（mesh 的 +Y）指向镜头：镜头在南边（-Z）的高处，俯角 CAMERA_PITCH。
    const normal = rotate(spark.quat, [0, 1, 0]);
    expect(normal[0]).toBeCloseTo(0, 5);
    expect(normal[1]).toBeCloseTo(Math.sin(CAMERA_PITCH), 5);
    expect(normal[2]).toBeCloseTo(-Math.cos(CAMERA_PITCH), 5);

    const state = createMatch({ seed: 5 });
    const item = placeLoot(state, 1, 0, 'weapon', 3);
    loot.update(state.loot, 0, 0, 1);
    loot.update(state.loot, 0, 0, 1.5);
    const slot = (loot as unknown as { slots: { icon: number; lootId: number }[] }).slots.find((s) => s.lootId === item.id)!;
    const icon = world.get(slot.icon as never, Transform).unwrap();
    const up = rotate(icon.quat, [0, 1, 0]);
    expect(up[1]).toBeCloseTo(Math.cos(ICON_TILT), 5);
    expect(up[2]).toBeCloseTo(Math.sin(ICON_TILT), 5);
    // 刚出现时是小的，弹出来之后回到正常大小。
    loot.update(state.loot, 0, 0, 3);
    expect(world.get(slot.icon as never, Transform).unwrap().scale[0]!).toBeCloseTo(1 + 3 * 0.07, 5);
  });
});

describe('冲刺和怪物死亡', () => {
  it('冲刺：起点一团烟，路上再留两团（落在这个人当时的位置）', () => {
    const { world, fx } = setup();
    const anchors = [{ x: 0, y: 0, z: 0 }];
    fx.setAnchors(anchors);
    fx.onEvent({ type: 'dash', fighterId: 0, x: 0, z: 0 }, 1);
    expect(fx.emitted.puff).toBe(3);
    const puffs = pool(fx, 'puff');
    const visible = (i: number) => world.get(puffs[i]!.entity as never, Visibility).unwrap().state !== VisibilityStateValue.hidden;
    expect([visible(0), visible(1), visible(2)]).toEqual([true, false, false]);
    anchors[0]!.z = 3;
    fx.update(1.1);
    expect([visible(0), visible(1), visible(2)]).toEqual([true, true, false]);
    expect(puffs[1]!.z).toBeCloseTo(3, 6);
    anchors[0]!.z = 6;
    fx.update(1.2);
    expect(visible(2)).toBe(true);
    expect(puffs[2]!.z).toBeCloseTo(6, 6);
    // 第二团留在原地，不跟着走。
    expect(world.get(puffs[1]!.entity as never, Transform).unwrap().pos[2]).toBeCloseTo(3, 6);
    fx.update(3);
    expect([visible(0), visible(1), visible(2)]).toEqual([false, false, false]);
    // 没接上角色位置时只放起点那一团。
    fx.setAnchors([]);
    fx.onEvent({ type: 'dash', fighterId: 0, x: 0, z: 0 }, 5);
    expect(fx.emitted.puff).toBe(4);
  });

  it('怪物死亡：按档位换成那一档配色的网格', () => {
    const { world, fx } = setup();
    // 配色表每档一种（五档普通怪 + 首领）：第几档就用第几种，首领用最后一种；个头越大那一“噗”越大。
    const tiers = [1, 2, 3, 4, 5, BOSS_TIER];
    for (const tier of tiers) fx.onEvent({ type: 'monster-death', monsterId: tier, tier, killerFighterId: 0, x: tier, z: 0 }, 1);
    const bursts = pool(fx, 'burst');
    const meshes = new Set(tiers.map((_, i) => world.get(bursts[i]!.entity as never, MeshFilter).unwrap().assetHandle));
    expect(meshes.size).toBe(tiers.length);
    expect(bursts.slice(0, tiers.length).map((s) => s.variant)).toEqual([0, 1, 2, 3, 4, 5]);
    const sizes = bursts.slice(0, tiers.length).map((s) => s.size);
    for (let i = 1; i < sizes.length; i += 1) expect(sizes[i]!).toBeGreaterThan(sizes[i - 1]!);
  });
});
