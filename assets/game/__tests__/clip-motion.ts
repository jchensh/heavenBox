/**
 * 测试辅助（不是测试文件）：让一个真实模型按“脚本”走一段（跑 → 出手 → 停下……），逐帧量手和武器尖端走了多远。
 *
 * 走的是游戏里的同一条路：pickAnimState 选状态 → ClipDriver 算权重 → ModelInstance 写给引擎的动画播放器 → 引擎自己混合骨骼，
 * 再按引擎的蒙皮算式把一个顶点的位置算出来。模型站在原点不动，所以量到的都是动作本身的移动。
 * 用来守住“换动作时武器不会一帧跳出去一大截”（clip-map.ts 的上下半身各自淡入淡出）。
 */
import { animationPlugin } from '@forgeax/engine/animation';
import { createWorldContext, type World } from '@forgeax/engine/ecs';
import { parseGlb } from '@forgeax/engine/gltf';
import { renderComponentsPlugin } from '@forgeax/engine/render';
import { scenePlugin } from '@forgeax/engine/scene';
import { readFileSync } from 'node:fs';
import { pickAnimState, type AnimFacts, type ClipTable } from '../clip-map.ts';
import type { ModelInstance } from '../model-instance.ts';
import { acquireModelRegistry } from '../model-registry.ts';
import type { ModelSlotId } from '../model-slots.ts';
import { assetWorld } from './asset-world.ts';
import { createGlbMemorySource } from './glb-memory-source.ts';
import { skinnedVertex, type SkinnedDoc } from './skin-measure.ts';

export const MOTION_DT = 1 / 60;
export type Vec = readonly [number, number, number];

/** 量哪个点：主要挂在某根骨骼上的顶点里，离骨头最远的那一个（武器的骨头 → 武器的尖端，脚趾的骨头 → 脚尖）。 */
export interface TipRule {
  /** 骨骼名。 */
  readonly bone: string;
  /** 只在这个节点的网格里找（战士的剑是单独的节点）；不写 = 第 0 个图元。 */
  readonly node?: string;
}

const CALM: AnimFacts = { deadFor: -1, stunned: false, looting: false, whirlAge: 9, attackAge: 9, hitAge: 9, dashing: false, moveSpeed: 0 };

export function findTip(doc: SkinnedDoc, rule: TipRule): { vertex: number; primitive: number } {
  const skeleton = doc.skeletons[0]!;
  const joint = skeleton.jointPaths.findIndex((path) => path.split('/').pop() === rule.bone);
  if (joint < 0) throw new Error(`骨架里没有 ${rule.bone}`);
  const inv = skeleton.inverseBindMatrices.subarray(joint * 16, joint * 16 + 16);
  let best = -1, primitive = 0, bestD = -1;
  doc.meshes.forEach((mesh, p) => {
    if (rule.node === undefined ? p !== 0 : mesh.name !== rule.node) return;
    for (let v = 0; v < mesh.positions.length / 3; v += 1) {
      let w = 0;
      for (let k = 0; k < 4; k += 1) if (mesh.joints0[v * 4 + k] === joint) w += mesh.weights0[v * 4 + k]!;
      if (w < 0.6) continue;
      const [x, y, z] = [mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!];
      const at = (r: number) => inv[r]! * x + inv[4 + r]! * y + inv[8 + r]! * z + inv[12 + r]!;
      const d = Math.hypot(at(0), at(1), at(2));
      if (d > bestD) [best, primitive, bestD] = [v, p, d];
    }
  });
  if (best < 0) throw new Error(`没有顶点挂在 ${rule.bone} 上`);
  return { vertex: best, primitive };
}

/** 一段脚本里的一帧：这一帧和“站着没事”不一样的地方。 */
export type Beat = Partial<AnimFacts>;

export interface MotionRig {
  readonly table: ClipTable;
  readonly instance: ModelInstance;
  readonly world: World;
  /** 清单里写的跑步设计速度（按它跑，跑步循环就是原速）。 */
  readonly runSpeed: number;
  /**
   * 复位以后按脚本走一遍，返回第 from 帧起每一帧这几个点的位置：track[点][帧 - from]。
   * 前面的帧只推进状态机、不让引擎算骨骼（姿势只由这一帧的时间和权重决定，和前面算没算过无关），省时间。
   */
  play(beats: readonly Beat[], tips: readonly TipRule[], from?: number): Vec[][];
  /** 片段的长度（秒）。 */
  seconds(clip: string): number;
}

/** 把几个真实模型装进同一个世界。用完调 dispose（没还干净的资产会报错）。 */
export async function motionRigs(slots: readonly ModelSlotId[]): Promise<{ rigs: Map<ModelSlotId, MotionRig>; dispose(): void }> {
  const { world, assets, liveAssets } = assetWorld();
  await createWorldContext(world, [renderComponentsPlugin(), scenePlugin(), animationPlugin()]);
  const { MODEL_MANIFEST } = await import('../../models/manifest.ts');
  const files = Object.fromEntries(slots.map((id) => [MODEL_MANIFEST.slots[id]!.file, new Uint8Array(readFileSync(`assets/models/${MODEL_MANIFEST.slots[id]!.file}`))]));
  const lease = acquireModelRegistry(world, assets, { source: createGlbMemorySource(assets, files) });
  await lease.registry.settled;
  const rigs = new Map<ModelSlotId, MotionRig>();
  for (const id of slots) {
    const slot = lease.registry.resolved(id)!, table = lease.registry.clipTable(id)!, instance = lease.registry.create(id)!;
    const bytes = files[slot.file]!;
    const parsed = await parseGlb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, slot.file);
    if (!parsed.ok) throw new Error(`${slot.file} 解析失败`);
    const doc = parsed.value as unknown as SkinnedDoc;
    instance.place(0, 0, 0, 0);
    const vertices = new Map<string, { vertex: number; primitive: number }>();
    const vertexOf = (rule: TipRule) => {
      const key = `${rule.bone}|${rule.node ?? ''}`;
      if (!vertices.has(key)) vertices.set(key, findTip(doc, rule));
      return vertices.get(key)!;
    };
    rigs.set(id, {
      table, instance, world, runSpeed: slot.runSpeed,
      seconds: (clip) => table.clips.find((c) => c.name === clip)!.duration,
      play(beats, tips, from = 0) {
        const track: Vec[][] = tips.map(() => []);
        const at = tips.map(vertexOf);
        instance.driver!.reset();
        beats.forEach((beat, frame) => {
          const facts = { ...CALM, ...beat };
          const runScale = Math.min(1.8, Math.max(0.5, facts.moveSpeed / slot.runSpeed));
          instance.driver!.step(pickAnimState(facts, table), MOTION_DT, runScale, 0, instance.overlayStates);
          instance.applyAnimation();
          if (frame < from) return;
          world.update(MOTION_DT).unwrap();
          at.forEach((tip, i) => track[i]!.push(skinnedVertex(world, instance, doc, tip.vertex, tip.primitive)));
        });
        return track;
      },
    });
  }
  return {
    rigs,
    dispose() {
      lease.release();
      const leaked = liveAssets();
      assets.dispose();
      if (leaked !== 0) throw new Error(`还有 ${leaked} 个资产句柄没有释放`);
    },
  };
}

export const distance = (a: Vec, b: Vec): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 一帧最多走多远。 */
export function largestStep(track: readonly Vec[]): number {
  let most = 0;
  for (let i = 1; i < track.length; i += 1) most = Math.max(most, distance(track[i - 1]!, track[i]!));
  return most;
}
