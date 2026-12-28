/**
 * 血契的钢刃回旋：人带着斧子转一整圈，斧刃一直在月牙刀光的头上。用真的战士模型（骨骼、动作、蒙皮都是真的）加真的特效画布量，没有渲染器。
 * 旧做法是人播回旋踢（横在空中）、刀光自己反着转一圈，斧刃和刀光最多差 160 度。好不好看要上屏看。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext } from '@forgeax/engine/ecs';
import { parseGlb } from '@forgeax/engine/gltf';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { MODEL_MANIFEST } from '../../models/manifest.ts';
import { createMatch } from '../../sim/match.ts';
import { ActorView } from '../actor-view.ts';
import { whirl } from '../class-ult-bloodpact.ts';
import { UltCanvas } from '../class-ult-canvas.ts';
import type { Body } from '../class-ult-common.ts';
import { IMPACT } from '../impact.ts';
import { createMaterials } from '../materials.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import { createHeightField } from '../terrain-mesh.ts';
import { assetWorld } from './asset-world.ts';
import { giveClass, release, startCast } from './class-fixtures.ts';
import { findTip } from './clip-motion.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { skinnedVertex, type SkinnedDoc, worldMatrix } from './skin-measure.ts';
import { corners } from './ult-fixtures.ts';

const DT = 1 / 60, TAU = Math.PI * 2, HERO = MODEL_MANIFEST.slots['character.hero'].file, BLOOD = 2, PLAIN = 3;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
});
const near = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
const degrees = (a: number): number => (a * 180) / Math.PI;

async function stage() {
  const { world, assets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const bytes = new Uint8Array(readFileSync(`assets/models/${HERO}`));
  const lease = acquireModelRegistry(world, assets, { source: createGlbMemorySource(assets, { [HERO]: bytes }) });
  const materials = createMaterials(assets), field = createHeightField(), actors = new ActorView(world, assets, materials, field), canvas = new UltCanvas(world, assets, materials.glowSoft, field);
  cleanups.push(() => {
    canvas.dispose();
    actors.dispose();
    materials.dispose();
    lease.release();
    assets.dispose();
  });
  const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, HERO);
  if (!parsed.ok) throw new Error('战士文件解析失败');
  const doc = parsed.value as unknown as SkinnedDoc;
  await lease.registry.settled;
  const state = createMatch({ seed: 7 }), blood = giveClass(state.fighters[BLOOD]!, 'bloodpact'), clock = { now: 10 };
  state.tick = 600;
  for (const f of state.fighters) f.yaw = 0.4;
  actors.beginMatch(state);
  const frame = (): void => {
    clock.now += DT;
    actors.update(state, 1, DT, clock.now, 0);
    world.update(DT).unwrap();
  };
  frame();
  const model = (id: number) => actors.heroModels.instanceOf(id)!, tip = findTip(doc, { bone: 'socket_weapon_r', node: 'weapon_bloodpact' });
  const bone = (id: number, name: string): [number, number, number] => {
    const m = worldMatrix(world, model(id).nodes.get(name)!);
    return [m[12]!, m[13]!, m[14]!];
  };
  /** 斧刃在血契的哪个方位（弧度，相对他站的地方）。 */
  const axe = (): number => {
    const p = skinnedVertex(world, model(BLOOD), doc, tip.vertex, tip.primitive), at = actors.fighters[BLOOD]!;
    return Math.atan2(p[0] - at.x, p[2] - at.z);
  };
  /** 月牙刀光的头在哪个方位：最后画的那片钢色弧光，尖上那一格的外沿。 */
  const crescent = (act: ReturnType<typeof whirl>, age: number): number => {
    canvas.begin(0, 0);
    act(canvas, 'ground', age, {} as Body);
    canvas.end();
    const p = corners(canvas).at(-2)!;
    return Math.atan2(p.x, p.z);
  };
  /** 前摇走完、放出来。 */
  const cast = (): void => {
    for (let k = 0; k < 15; k += 1) {
      state.tick += 1;
      if (k < 14) startCast(blood, 'whirl', Math.sin(0.4), Math.cos(0.4), (k + 1) / 15);
      else release(state, blood, 'whirl', Math.sin(0.4), Math.cos(0.4));
      frame();
    }
  };
  return { state, blood, actors, clock, frame, model, bone, axe, crescent, cast };
}

describe('钢刃回旋（真模型）', () => {
  it('转圈的 0.25 秒里，斧刃和刀光的头始终差不到 25 度，一起朝同一边转满一圈；命中“顿”住也不落后；人是站着的，不是横在空中', async () => {
    const { actors, clock, state, frame, bone, axe, crescent, cast } = await stage();
    cast();
    const act = whirl(0, 0, actors.fighters[BLOOD]!.yaw);
    // 打中了人：出手的人照常“顿”。
    actors.hold(BLOOD, clock.now, IMPACT.hold.whirl, IMPACT.hold.contact);
    let last = axe(), turned = 0, most = Math.abs(near(last - crescent(act, 0)));
    const heads: number[] = [];
    for (let k = 1; k <= 15; k += 1) {
      state.tick += 1;
      frame();
      const at = axe(), step = near(at - last);
      expect(step, `第 ${k} 帧还在往前转`).toBeGreaterThan(0);
      turned += step;
      last = at;
      most = Math.max(most, Math.abs(near(at - crescent(act, k * DT))));
      heads.push(bone(BLOOD, 'head')[1] - bone(BLOOD, 'hips')[1]);
    }
    expect(degrees(most)).toBeLessThan(25);
    expect(turned).toBeGreaterThan(TAU);
    expect(Math.min(...heads)).toBeGreaterThan(0.5);
    console.log(`[回旋] 斧刃和刀光最多差 ${degrees(most).toFixed(0)} 度，一共转了 ${degrees(turned).toFixed(0)} 度，头最低在胯上面 ${Math.min(...heads).toFixed(2)} 米`);
  });

  it('放完立刻朝别处走：转圈的时候斧刃照样跟着刀光，人正好转满一圈；转完才平滑转到走的方向', async () => {
    for (const off of [90, 135, 180, -135]) {
      const { actors, blood, state, frame, axe, crescent, cast } = await stage();
      cast();
      const p = actors.fighters[BLOOD]!, facing = p.yaw, act = whirl(0, 0, facing), want = 0.4 + (off * Math.PI) / 180;
      let last = axe(), turned = 0, most = 0;
      for (let k = 1; k <= 14; k += 1) {
        state.tick += 1;
        // 规则在放出来的下一步就把朝向改成走路的方向。
        blood.yaw = want;
        frame();
        const at = axe();
        turned += near(at - last);
        last = at;
        most = Math.max(most, Math.abs(near(at - crescent(act, k * DT))));
      }
      expect(degrees(most), `朝 ${off} 度走`).toBeLessThan(25);
      // 14 帧走完 0.233 秒：松开蓄力的 60 度 + 将近一整圈，和站着放一样多。
      expect(degrees(turned), `朝 ${off} 度走`).toBeGreaterThan(380);
      expect(degrees(turned), `朝 ${off} 度走`).toBeLessThan(425);
      // 转完了：半秒内转到走的方向，一帧不超过平时转身的快慢（每帧追上差距的四分之一）。
      let before = p.yaw;
      for (let k = 0; k < 30; k += 1) {
        state.tick += 1;
        frame();
        expect(Math.abs(near(p.yaw - before))).toBeLessThan(Math.PI / 4);
        before = p.yaw;
      }
      expect(Math.abs(degrees(near(p.yaw - want)))).toBeLessThan(2);
    }
  });

  it('只有血契的回旋不跟着走路转身：没有职业的老回旋照旧边转边朝走的方向', async () => {
    const { actors, state, frame } = await stage(), plain = state.fighters[PLAIN]!;
    plain.lastWhirlwindTick = state.tick;
    plain.yaw = 0.4 + Math.PI / 2;
    for (let k = 0; k < 6; k += 1) {
      state.tick += 1;
      frame();
    }
    expect(near(actors.fighters[PLAIN]!.yaw - 0.4)).toBeGreaterThan(1);
  });

  it('转完接着收招：斧刃一帧挪不出 60 度（转圈时每帧 24 度以上，横扫的收招每帧约 15 度），收完站稳', async () => {
    const { state, frame, axe, cast, model } = await stage();
    cast();
    let last = axe(), most = 0;
    for (let k = 1; k <= 60; k += 1) {
      state.tick += 1;
      frame();
      const at = axe();
      most = Math.max(most, Math.abs(near(at - last)));
      last = at;
    }
    expect(degrees(most)).toBeLessThan(60);
    const clips = model(BLOOD).driver!, strongest = clips.weights.indexOf(Math.max(...clips.weights)), calm = last;
    expect(clips.table.clips[strongest]!.name).toBe('idle');
    // 再站半秒也不动了：没有哪一步还在转。
    for (let k = 0; k < 30; k += 1) {
      state.tick += 1;
      frame();
    }
    expect(Math.abs(degrees(near(axe() - calm)))).toBeLessThan(10);
    console.log(`[回旋] 收招时斧刃一帧最多挪 ${degrees(most).toFixed(0)} 度`);
  });

  it('没有职业的老回旋不变：还是原来那段回旋踢，身子跳起来', async () => {
    const { state, frame, model } = await stage();
    state.fighters[PLAIN]!.lastWhirlwindTick = state.tick;
    for (let k = 0; k < 8; k += 1) {
      state.tick += 1;
      frame();
    }
    const driver = model(PLAIN).driver!, strongest = driver.weights.indexOf(Math.max(...driver.weights));
    expect(driver.table.clips[strongest]!.name).toBe('skill_whirl');
  });
});
