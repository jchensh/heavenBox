/**
 * “第一次露面”的预备（first-sight.ts）：走近了才看见的东西，开局就先在镜头脚下的地里露一次面，
 * 不然引擎现编着色器、现搬贴图，整个画面会定住（制作人 2026-12-28 报的：往中心走时画面卡一两秒，血条还在动）。
 * 真的不卡了没有只能在浏览器里量每一帧的间隔；这里守的是：每样都备了、备的东西看不见、不多占实体、备完会收。
 */
import { VolumetricFog } from '@forgeax/engine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { envRuleNodes } from '../env-rules.ts';
import { createEnvironment } from '../environment.ts';
import { SAMPLE_DEPTH, SAMPLE_SCALE, sampleMatrix, withSample } from '../first-sight.ts';
import { createMaterials } from '../materials.ts';
import { THRONE_LOOK, ThroneMood, VOLUME_SAMPLE_SECONDS } from '../throne-mood.ts';
import { createWorldField } from '../world-field.ts';
import { assetWorld } from './asset-world.ts';
import { cleanupKitWorlds, propsWorld, settle, transformsOf, watchWarnings } from './env-kit-world.ts';

const cleanups: (() => void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  await cleanupKitWorlds();
});

describe('小样的矩阵', () => {
  it('接在真的实例后面，前面的一个数不动；缩得很小、埋在地面以下；不给位置就原样返回', () => {
    const real = new Float32Array(32).map((_, i) => i + 1), out = withSample(real, [30, 7, -12]);
    expect(out.length).toBe(48);
    expect(out.subarray(0, 32)).toEqual(real);
    expect([...out.subarray(32)]).toEqual([...new Float32Array(sampleMatrix([30, 7, -12]))]);
    expect([out[32], out[37], out[42]].map((v) => v!.toFixed(3))).toEqual(Array.from({ length: 3 }, () => SAMPLE_SCALE.toFixed(3)));
    expect([out[44], out[45], out[46], out[47]]).toEqual([30, 7 - SAMPLE_DEPTH, -12, 1]);
    // 最高的摆设也就十几米：缩完以后离地面还差得远，不会冒头。
    expect(20 * SAMPLE_SCALE).toBeLessThan(SAMPLE_DEPTH - 1);
    expect(withSample(real, null)).toBe(real);
  });
});

describe('环境摆设', () => {
  it('每种摆设都在镜头脚下埋了一个；不多占实体、不算进摆放数；重开一局挪到新的出生点', async () => {
    watchWarnings();
    let spot: [number, number, number] = [120, 3, -40];
    const plain = await propsWorld(), warm = await propsWorld({ sampleSpot: () => spot });
    for (const { registry, props } of [plain, warm]) {
      await registry.settled;
      props.refresh();
      settle(props);
    }
    expect(warm.props.instanceEntityCount).toBeGreaterThan(1);
    expect([warm.props.instanceEntityCount, warm.props.instanceCount, warm.props.meshEntityCount]).toEqual([plain.props.instanceEntityCount, plain.props.instanceCount, plain.props.meshEntityCount]);
    const last = (): number[][] => envRuleNodes('env.forest_kit').flatMap((node) => {
      const entity = warm.props.instanceEntity('env.forest_kit', node);
      return entity === null ? [] : [[...transformsOf(warm.world, entity).slice(-16)]];
    });
    expect(last().length).toBe(warm.props.instanceEntityCount);
    for (const m of last()) expect(m).toEqual([...new Float32Array(sampleMatrix(spot))]);
    const oaks = transformsOf(plain.world, plain.props.instanceEntity('env.forest_kit', 'oak_a')!);
    expect(transformsOf(warm.world, warm.props.instanceEntity('env.forest_kit', 'oak_a')!).subarray(0, oaks.length)).toEqual(oaks);
    spot = [-200, 1, 60];
    warm.props.beginMatch(warm.obstacles);
    for (const m of last()) expect(m).toEqual([...new Float32Array(sampleMatrix(spot))]);
  });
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
