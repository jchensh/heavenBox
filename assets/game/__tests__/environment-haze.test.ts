/** 雾的远近只跟镜头自己的距离走（environment.ts）：注视点突然挪开（观战换人、往屏幕下方冲刺）时，画面不许整个白一下。 */
import { Fog } from '@forgeax/engine/render';
import { afterEach, describe, expect, it } from 'vitest';
import { createEnvironment } from '../environment.ts';
import { DEFAULT_DISTANCE, MIN_DISTANCE } from '../royale-camera.ts';
import { assetWorld } from './asset-world.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});

function scene() {
  const { world } = assetWorld(), environment = createEnvironment(world);
  cleanups.push(() => environment.dispose());
  let seen = { near: 0, far: 0 };
  const real = world.set.bind(world) as (...a: unknown[]) => unknown;
  (world as unknown as { set: (...a: unknown[]) => unknown }).set = (...a) => {
    const data = a[2] as { near?: number; far?: number };
    if (a[1] === Fog && data.near !== undefined) seen = { near: data.near, far: data.far! };
    return real(...a);
  };
  const fog = (): { near: number; far: number } => seen;
  return { environment, fog };
}

describe('远处的薄雾', () => {
  it('注视点往南一下跳 11 米、200 米，雾一点不动；镜头拉近才跟着变', () => {
    const { environment, fog } = scene();
    environment.update(0, 0, 1 / 60, DEFAULT_DISTANCE);
    const { near, far } = fog();
    for (const z of [-11, -20, -200, 60]) {
      environment.update(0, z, 1 / 60, DEFAULT_DISTANCE);
      expect(fog(), `注视点 z = ${z}`).toEqual({ near, far });
    }
    environment.update(0, 0, 1 / 60, MIN_DISTANCE);
    expect(fog().near / near).toBeCloseTo(MIN_DISTANCE / DEFAULT_DISTANCE, 4);
  });
});
