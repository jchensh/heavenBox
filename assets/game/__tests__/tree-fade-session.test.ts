/**
 * 整机测试（真的根插件 + 真的古林套件，没有渲染器）：树挡住人就变半透明，从镜头位置一路到材质数值。
 *  - 换装那一帧树就挂上了淡化材质，每帧把 8 个名额写进去；树的矩阵、实体数一个不变；材质恰好多 1 个；
 *  - 展台第 10 档按“自带材质 / 不开洞 / 开洞”轮流；
 *  - 根插件每帧交给它的东西接对了：这一帧的镜头位置（不是上一帧的）、镜头跟着谁、正看着哪件掉落物、过了多久、是不是跳过去的；
 *  - 淡化材质加载失败：树原样显示（自带材质），控制台恰好一行；
 *  - 拆掉以后没有漏放的句柄（disposeHarnesses 会核对）。
 * 证明不了的：着色器真的把叶子抽掉了、不开洞时和自带材质看不出差别（靠构建 + 无界面截图）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FADE_FOCUS_NAMES, FADE_GATE_NAMES } from '../../materials/tree-fade-names.ts';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { FADE_HOLD_SECONDS, FADE_IN_SECONDS, FADE_OUT_SECONDS } from '../fade-targets.ts';
import { FADE_SHAPE, PRIMARY_RADIUS } from '../fade-cut.ts';
import { setFadeMaterialSource, type FadeMaterialSource } from '../fade-materials.ts';
import type { MaterialHandle } from '../materials.ts';
import { setModelRegistryOverride } from '../model-registry.ts';
import { DEFAULT_DISTANCE } from '../royale-camera.ts';
import { COVER_LOOK_SECONDS, COVER_STAGE } from '../showcase.ts';
import { bodyKey, TreeFade, type FadeFrame } from '../tree-fade.ts';
import { assetWorld } from './asset-world.ts';
import { FOREST_FILE, materialValues, memoryFadeSource } from './fade-fixtures.ts';
import { importedWithOnlyEnvKits } from './env-probe-tools.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { placeLoot, quiet } from './loot-fixtures.ts';
import { disposeHarnesses, install, type Harness } from './royale-harness.ts';

vi.setConfig({ testTimeout: 120_000 });
afterEach(() => {
  try {
    disposeHarnesses();
  } finally {
    setModelRegistryOverride(null);
    setFadeMaterialSource(null);
    vi.restoreAllMocks();
  }
});

/** 装一局：环境套件只装古林一套（四套一起时材质多几个在 all-kits-session.test.ts 量）；战士和怪没有字节，加载失败用占位——这里不关心它们。 */
async function forestGame(source: FadeMaterialSource): Promise<{ h: Harness; warnings: () => string[]; infos: () => string[] }> {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), info = vi.spyOn(console, 'info').mockImplementation(() => {});
  setFadeMaterialSource(source);
  setModelRegistryOverride({ imported: importedWithOnlyEnvKits(['env.forest_kit']), source: (assets) => createGlbMemorySource(assets, { [FOREST_FILE]: new Uint8Array(readFileSync(`assets/models/${FOREST_FILE}`)) }) });
  const base = assetWorld();
  await createWorldContext(base.world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const h = install({ base });
  for (let i = 0; i < 600 && h.read().envProps.kits.length === 0; i += 1) {
    await h.frame(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  expect(h.read().envProps.kits).toEqual(['env.forest_kit']);
  await h.frame(20);
  return { h, warnings: () => warn.mock.calls.map((call) => String(call[0])), infos: () => info.mock.calls.map((call) => String(call[0])) };
}

const showcase = (h: Harness, stage: number) => h.front!.postMessage({ type: 'br-debug', kind: 'showcase', stage });
/** 走到展台的第 n 种画法中段（每种 COVER_LOOK_SECONDS 秒）。 */
async function toLook(h: Harness, index: number): Promise<void> {
  const step = COVER_LOOK_SECONDS * TICKS_PER_SECOND;
  const target = index * step + step / 2;
  const at = h.read().tick % (step * 3);
  await h.frame((target - at + step * 3) % (step * 3) || step * 3);
  expect(Math.floor((h.read().tick % (step * 3)) / step)).toBe(index);
}

describe('树挡住人就变半透明（整机）', () => {
  it('古林接上：恰好多 1 个材质，实体一个不多；主角站在树后面时 0 号名额是他、洞开满；展台轮流三种画法；重开一局清零', async () => {
    const plain = await forestGame(async () => ({ ok: false, error: { code: 'asset-not-found' } }));
    const before = plain.h.read();
    expect(before.treeFade).toMatchObject({ kits: [], trees: 0, wanted: 0 });
    disposeHarnesses();
    vi.restoreAllMocks();

    const { h, warnings } = await forestGame(memoryFadeSource);
    const read = h.read();
    expect(read.treeFade.kits).toEqual(['env.forest_kit']);
    expect(read.treeFade.trees).toBeGreaterThan(50);
    expect(read.materials).toBe(before.materials + 1);
    expect(read.envProps).toEqual(before.envProps);
    expect(warnings().filter((line) => line.startsWith('[fade]'))).toEqual([]);

    showcase(h, COVER_STAGE);
    await h.frame(3);
    expect(h.read().cameraDistance).toBeCloseTo(DEFAULT_DISTANCE, 6);
    await toLook(h, 2);
    const on = h.read();
    expect(on.treeFade.slots[0]).toEqual({ key: bodyKey('fighter', 0), strength: 1 });
    // 第二个角色和至少两只怪也被挡住、也占着名额。
    const keys = on.treeFade.slots.filter((slot) => slot.key !== -1).map((slot) => slot.key);
    expect(keys).toContain(bodyKey('fighter', 1));
    expect(keys.filter((key) => key >= bodyKey('monster', 0) && key < bodyKey('loot', 0)).length).toBeGreaterThanOrEqual(2);
    expect(on.materials).toBe(read.materials);
    expect(on.envProps).toEqual(read.envProps);

    h.send({ type: 'br-command', kind: 'restart' });
    await h.frame(3);
    const again = h.read();
    expect(again.materials).toBe(read.materials);
    // 重开的那一帧镜头是跳过去的：旧的洞全清；新主角站在空地上，占着 0 号但不开洞。
    expect(again.treeFade.slots[0]).toEqual({ key: bodyKey('fighter', 0), strength: 0 });
    expect(again.treeFade.slots.slice(1).every((slot) => slot.key === -1 || slot.strength > 0)).toBe(true);
  });

  it('每帧把主角的位置写进树的材质：身体中点、洞的大小、离地线；不开洞那几秒进度全是 0；树的矩阵从头到尾没动过', async () => {
    const seen: MaterialHandle[] = [];
    const { h } = await forestGame(async (assets) => {
      const result = await memoryFadeSource(assets);
      // 套件用的是它的复制品：记住“复制”出来的那一个。
      const copy = assets.copy.bind(assets);
      vi.spyOn(assets, 'copy').mockImplementation(((handle: never) => {
        const out = copy(handle);
        if (result.ok && handle === (result.value as never) && out.ok) seen.push(out.value as never);
        return out;
      }) as never);
      return result;
    });
    expect(seen).toHaveLength(1);
    const values = () => materialValues(h.assets, seen[0]!);
    const writes = vi.spyOn(h.world, 'set');
    showcase(h, COVER_STAGE);
    await h.frame(3);
    await toLook(h, 2);
    const self = h.driver.state.fighters[0]!;
    const focus = values()['focus0'] as number[], gate = values()['gate01'] as number[];
    expect(focus[0]).toBeCloseTo(self.x, 3);
    expect(focus[2]).toBeCloseTo(self.z, 3);
    expect(focus[3]).toBe(PRIMARY_RADIUS);
    expect(focus[1]! - gate[0]!).toBeCloseTo(0.9 - FADE_SHAPE.floor, 5);
    expect(gate[1]).toBe(1);
    expect(values()['fadeShape']).toEqual([FADE_SHAPE.soft, FADE_SHAPE.minOpacity, FADE_SHAPE.aheadStart, FADE_SHAPE.aheadEnd]);
    const strengths = () => FADE_GATE_NAMES.flatMap((name) => [(values()[name] as number[])[1], (values()[name] as number[])[3]]);
    expect(strengths().filter((s) => s === 1).length).toBeGreaterThanOrEqual(3);
    // 不开洞（第二种画法）和换回自带材质（第一种）时，进度都是 0。
    await toLook(h, 1);
    expect(strengths()).toEqual(FADE_FOCUS_NAMES.map(() => 0));
    await toLook(h, 0);
    expect(strengths()).toEqual(FADE_FOCUS_NAMES.map(() => 0));
    // 一局里没有任何一次写实例矩阵（洞只在材质里）。
    expect(writes.mock.calls.filter((call) => (call[1] as { name?: string } | undefined)?.name === 'Instances')).toEqual([]);
  });

  it('根插件每帧交的东西：镜头位置就是这一帧画面用的那个（滚轮拉远、人在走的时候也是）；过了多久 = 一帧；只有跳过去的那一帧才算跳', async () => {
    const { h } = await forestGame(memoryFadeSource);
    quiet(h.driver.state);
    await h.frame(2);
    const update = vi.spyOn(TreeFade.prototype, 'update');
    const frames: { eye: number[]; read: number[]; dt: number; snap: boolean; target: number }[] = [];
    const step = async (n: number) => {
      for (let i = 0; i < n; i += 1) {
        await h.frame(1);
        const frame = update.mock.calls.at(-1)![0] as FadeFrame, read = h.read();
        frames.push({ eye: [...frame.eye], read: [...read.cameraEye], dt: frame.dt, snap: frame.snap, target: frame.targetId });
      }
    };
    h.mouse.wheelDelta = 50;
    h.keyboard.down.add('KeyD');
    await step(20);
    h.keyboard.down.delete('KeyD');
    await step(5);
    expect(update).toHaveBeenCalledTimes(25);
    // 镜头真的一直在动（不然“同一帧”和“上一帧”分不出来）。
    const moved = frames.slice(1).filter((f, i) => Math.hypot(...f.eye.map((v, k) => v - frames[i]!.eye[k]!)) > 0.01);
    expect(moved.length).toBeGreaterThan(15);
    for (const [i, f] of frames.entries()) {
      f.eye.forEach((v, k) => expect(v, `第 ${i} 帧`).toBeCloseTo(f.read[k]!, 9));
      expect(f.dt).toBeCloseTo(1 / TICKS_PER_SECOND, 6);
      expect([f.snap, f.target]).toEqual([false, 0]);
    }
    showcase(h, COVER_STAGE);
    await step(3);
    expect(frames.slice(25).map((f) => f.snap)).toEqual([true, false, false]);
  });

  it('根插件每帧交的东西：主角死了以后 0 号换成镜头跟着的那个人；正看着的掉落物躺在树后面也占一个名额；洞是慢慢开的', async () => {
    const { h } = await forestGame(memoryFadeSource);
    showcase(h, COVER_STAGE);
    await h.frame(3);
    await toLook(h, 2);
    const state = h.driver.state, self = state.fighters[0]!;
    // 路过的野怪先清掉，只留展台自己摆的那几只（每档编号最小的一只）：名额一共 8 个，2026-12-23 换了地形，展台旁边多了一窝野怪，树后面站满了，
    // 掉落物要等别人淡完才轮得到（满员时怎么排队由 fade-targets.test.ts 守着）；这里要看的是有空名额时它马上占一个。
    const shown = new Set([1, 2, 3, 4, 5].map((tier) => state.monsters.find((m) => m.tier === tier)!.id));
    for (const m of state.monsters) if (!shown.has(m.id) && Math.hypot(m.x - self.x, m.z - self.z) < 40) m.alive = false;
    await h.frame(Math.ceil((FADE_HOLD_SECONDS + FADE_OUT_SECONDS) * TICKS_PER_SECOND) + 2);
    // 主角脚边放一件：他自己在树后面，这一件也在树后面。
    const loot = placeLoot(state, self.x + 0.4, self.z, 'weapon', 3);
    const fading: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      await h.frame(1);
      const slot = h.read().treeFade.slots.find((each) => each.key === bodyKey('loot', loot.id));
      if (slot !== undefined) fading.push(slot.strength);
    }
    expect(h.read().lootFocus).toEqual({ kind: 'loot', id: loot.id });
    expect(fading[0]).toBeCloseTo(1 / TICKS_PER_SECOND / FADE_IN_SECONDS, 5);
    expect(fading.at(-1)).toBe(1);
    expect([...fading].sort((a, b) => a - b)).toEqual(fading);

    // 主角死了：镜头去看别人，0 号跟着换；他自己那个洞不会一帧合上。
    self.alive = false;
    self.hp = 0;
    self.deathTick = state.tick;
    let changed = false;
    for (let i = 0; i < 600 && !changed; i += 1) {
      await h.frame(1);
      const read = h.read();
      expect(read.treeFade.slots[0]!.key).toBe(bodyKey('fighter', read.cameraTarget));
      if (read.cameraTarget === 0) {
        expect(read.treeFade.slots[0]!.strength).toBe(1);
        continue;
      }
      changed = true;
      const left = read.treeFade.slots.slice(1).find((slot) => slot.key === bodyKey('fighter', 0));
      expect(left?.strength).toBeCloseTo(1 - 1 / TICKS_PER_SECOND / FADE_OUT_SECONDS, 5);
    }
    expect(changed).toBe(true);
  });

  it('淡化材质加载失败：树照样接上、实体和材质和没有这个功能时一样；控制台恰好一行 [fade]，之后整局不再提', async () => {
    const { h, warnings } = await forestGame(async () => ({ ok: false, error: { code: 'asset-not-found' } }));
    const read = h.read();
    expect(read.envProps.instanceEntities).toBe(9);
    showcase(h, COVER_STAGE);
    await h.frame(COVER_LOOK_SECONDS * TICKS_PER_SECOND * 3);
    expect(h.read().treeFade).toMatchObject({ kits: [], trees: 0, wanted: 0 });
    expect(h.read().treeFade.slots.every((slot) => slot.key === -1)).toBe(true);
    const lines = warnings().filter((line) => line.startsWith('[fade]'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('asset-not-found');
  });
});
