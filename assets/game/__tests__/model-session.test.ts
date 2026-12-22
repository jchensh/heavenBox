/**
 * 整机（真的根插件，没有渲染器）+ 真的战士和六种怪的模型：一帧走完以后，画面上的模型有没有哪一个停在“初始姿势”（双臂张开的那个绑定姿势）。
 *
 * 为什么要单独守：一个动作淡完退场的那一帧，model-instance.ts 会先把全身骨骼摆回初始姿势，再指望引擎在同一帧里把还在播的动作写上去。
 * 这只在“摆画面”（royale-view）排在“引擎算骨骼”（AnimationPlayback）之前时才成立。2026-12-22 以前没有写明这个先后，引擎先写、我们后摆，
 * 于是每换一次动作就有一帧画的是张开双臂的初始姿势，战士和怪都闪。
 * 别的动作测试（clip-motion.ts 那一套）是自己按对的顺序一步步调的，看不出系统的先后，所以要在整机里量。
 */
import { AnimationPlayer } from '@forgeax/engine/animation';
import type { EntityHandle } from '@forgeax/engine/ecs';
import { Transform } from '@forgeax/engine/scene';
import { afterEach, expect, it, vi } from 'vitest';
import type { ModelInstance } from '../model-instance.ts';
import { MONSTER_TIER_SLOTS } from '../model-slots.ts';
import { MOTION_SECONDS } from '../showcase-motion.ts';
import { MOTION_STAGE } from '../showcase.ts';
import { CHARACTER_SLOTS } from './character-slots.ts';
import { installReal, registryOf, releaseRegistries } from './real-session-tools.ts';
import { disposeHarnesses, DT } from './royale-harness.ts';

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => {
  releaseRegistries();
  disposeHarnesses();
});

it('走一整轮“怪物动作”展台（跑、出手、挨打、眩晕、倒地都有）：没有一帧画的是初始姿势', async () => {
  const h = await installReal([]);
  const registry = registryOf(h);
  h.send({ type: 'br-debug', kind: 'showcase', stage: MOTION_STAGE, spot: 0 } as never);
  await h.frame(1);
  const rested = new Map<string, number>(), changes = new Map<string, number>(), before = new Map<ModelInstance, string>();
  /** 每种模型演过哪几个片段。 */
  const played = new Map<string, Set<string>>();
  const frames = Math.round(MOTION_SECONDS / DT);
  for (let f = 0; f < frames; f += 1) {
    await h.frame(1);
    for (const id of CHARACTER_SLOTS) {
      for (const model of registry.instancesOf(id)) {
        if (!model.isShown) continue;
        // 这一帧正在播哪几个片段：少了一个 = 有片段刚退场，正是会闪的那一帧。
        const playing = [...h.world.get(model.root, AnimationPlayer).unwrap().weights].map((w) => (w > 0 ? '1' : '0')).join('');
        const names = registry.clipTable(id)!.clips.map((c) => c.name);
        if (!played.has(id)) played.set(id, new Set());
        for (let i = 0; i < names.length; i += 1) if (playing[i] === '1') played.get(id)!.add(names[i]!);
        const last = before.get(model);
        if (last !== undefined && [...last].some((on, i) => on === '1' && playing[i] === '0')) changes.set(id, (changes.get(id) ?? 0) + 1);
        before.set(model, playing);
        const bones = (model as unknown as { rest: readonly { entity: EntityHandle; quat: readonly number[] }[] }).rest;
        let still = 0;
        for (const bone of bones) {
          const quat = h.world.get(bone.entity, Transform).unwrap().quat;
          if (bone.quat.every((q, i) => Math.abs(q - quat[i]!) < 1e-6)) still += 1;
        }
        if (still > bones.length * 0.95) rested.set(id, (rested.get(id) ?? 0) + 1);
      }
    }
  }
  console.log(`[整机动作] ${frames} 帧里片段退场的次数：${[...changes].map(([id, n]) => `${id} ${n}`).join('，')}`);
  // 展台上的五档普通怪和战士都真的换过好几次动作（不然下面那条什么也没证明）。
  for (const id of CHARACTER_SLOTS.filter((id) => id !== 'monster.ember_dragon')) expect(changes.get(id) ?? 0, id).toBeGreaterThan(5);
  // 五档普通怪把自己文件里的动作全演了一遍（挨打那一下要靠根插件把展台的假事件也转给怪，少了这一步它就不会甩头）。
  for (const id of MONSTER_TIER_SLOTS.slice(0, 5)) expect([...played.get(id)!].sort(), id).toEqual(registry.clipTable(id)!.clips.map((c) => c.name).sort());
  expect([...rested]).toEqual([]);
});
