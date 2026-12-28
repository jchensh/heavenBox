/**
 * 王座体积热雾的预备（throne-mood.ts）：走近了才出现的东西，开局先露一次面，不然引擎现编着色器，整个画面会定住
 *（制作人 2026-12-28 报的：往中心走时画面卡一两秒，血条还在动）。怪物的那一半在 hit-flash.test.ts 的“预热”。
 * 真的不卡了没有只能在浏览器里量每一帧的间隔；这里守的是：一开局就备、备的看不见、备完会收。
 */
import { VolumetricFog } from '@forgeax/engine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { createEnvironment } from '../environment.ts';
import { createMaterials } from '../materials.ts';
import { THRONE_LOOK, ThroneMood, VOLUME_SAMPLE_SECONDS } from '../throne-mood.ts';
import { createWorldField } from '../world-field.ts';
import { assetWorld } from './asset-world.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

describe('王座的体积热雾', () => {
  function stage() {
    const { world, assets, liveAssets } = assetWorld(), before = liveAssets(), materials = createMaterials(assets), environment = createEnvironment(world), field = createWorldField();
    const fogs = new Map<unknown, { extinction: readonly number[]; boundsMin: readonly number[]; boundsMax: readonly number[] }>();
    // 记下场上现在有哪几团体积雾。
    const spawn = world.spawn.bind(world) as (...a: unknown[]) => { unwrap(): unknown }, set = world.set.bind(world) as (...a: unknown[]) => unknown, despawn = world.despawn.bind(world) as (e: unknown) => unknown;
    Object.assign(world, {
      spawn: (...parts: { component: unknown; data: never }[]) => {
        const made = spawn(...parts), fog = parts.find((p) => p.component === VolumetricFog);
        if (fog !== undefined) fogs.set(made.unwrap(), { ...(fog.data as object) } as never);
        return made;
      },
      set: (e: unknown, component: unknown, data: object) => {
        if (component === VolumetricFog) Object.assign(fogs.get(e)!, data);
        return set(e, component, data);
      },
      despawn: (e: unknown) => {
        fogs.delete(e);
        return despawn(e);
      },
    });
    const mood = new ThroneMood(world, assets, materials.glowAdd, field, environment.sun);
    let open = true;
    const close = (): void => {
      if (!open) return;
      open = false;
      mood.dispose();
      expect(fogs.size).toBe(0);
      environment.dispose();
      materials.dispose();
      expect(liveAssets()).toBe(before);
      assets.dispose();
    };
    cleanups.push(close);
    return { mood, fogs, close };
  }
  const real = (f: { extinction: readonly number[] }): boolean => f.extinction[0]! >= THRONE_LOOK.mistExtinction;

  it('离山顶很远的开局：头二十秒镜头旁边有一团看不见的雾、跟着镜头走；之后收掉；走近山顶换成真的', () => {
    const { mood, fogs } = stage();
    mood.update(5, 270, 10);
    expect(fogs.size).toBe(1);
    const sample = [...fogs.values()][0]!;
    expect(sample.extinction[0]!).toBeLessThan(THRONE_LOOK.mistExtinction / 1000);
    mood.update(6, 250, -30);
    expect(fogs.size).toBe(1);
    expect([sample.boundsMin[0]! < 250 && sample.boundsMax[0]! > 250, sample.boundsMin[2]! < -30 && sample.boundsMax[2]! > -30]).toEqual([true, true]);
    mood.update(5 + VOLUME_SAMPLE_SECONDS - 0.1, 250, -30);
    expect(fogs.size).toBe(1);
    mood.update(5 + VOLUME_SAMPLE_SECONDS + 0.1, 250, -30);
    expect(fogs.size).toBe(0);
    mood.update(60, 0, -20);
    expect([...fogs.values()].map(real)).toEqual([true]);
    mood.update(61, 250, -30);
    expect(fogs.size, '走开以后不再放那团看不见的').toBe(0);
  });

  it('开局就在山顶：直接放真的，不多放一团；关掉热雾时什么都不放；拆除时收干净', () => {
    const near = stage();
    near.mood.update(0, 0, -20);
    expect([...near.fogs.values()].map(real)).toEqual([true]);
    near.close();
    const off = stage();
    off.mood.setParts(['beam']);
    off.mood.update(0, 270, 10);
    expect(off.fogs.size).toBe(0);
    off.mood.setParts(null);
    off.mood.update(1, 270, 10);
    expect(off.fogs.size).toBe(1);
    off.close();
  });
});
