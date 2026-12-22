/**
 * “这一帧保护谁”的挑选和排队（tree-fade.ts）：用手摆的树和手摆的人，不建引擎的东西。
 * 名额的淡入淡出在 fade-targets.test.ts；整机里每帧真的写进材质在 tree-fade-session.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { createMatch } from '../../sim/match.ts';
import { composeInstance } from '../env-fit.ts';
import { PRIMARY_RADIUS, type FadePoint } from '../fade-cut.ts';
import { buildFadeOccluders, NO_OCCLUDERS, type FadeOccluders } from '../fade-occluders.ts';
import { CAMERA_FOV, cameraOffset, DEFAULT_DISTANCE } from '../royale-camera.ts';
import { createProjector } from '../screen-projection.ts';
import { bodyKey, FADE_MONSTER_RANGE, TreeFade, type FadeFrame } from '../tree-fade.ts';
import { boxNode } from './env-fixtures.ts';

const OAK = boxNode(4, 4.5, 4);
const fighter = (id: number) => bodyKey('fighter', id), monster = (id: number) => bodyKey('monster', id);

/** 一个空场子：主角在原点，别的人都在天边；hide(x, z) = 在 (x, z) 站的人南边种一棵正好挡住他的树。 */
function stage() {
  const state = createMatch({ seed: 5 });
  const fighters = state.fighters.map((f) => ({ x: f.id === 0 ? 0 : 200, y: 0, z: 0 }));
  const monsters = state.monsters.map(() => ({ x: 200, y: 0, z: 0, drawn: true, model: { height: 1.3 } }));
  const planted: number[] = [];
  let occluders: FadeOccluders = NO_OCCLUDERS;
  const written: (readonly FadePoint[])[] = [];
  const fade = new TreeFade({ get fadeOccluders() { return occluders; }, writeFade: (points) => void written.push(points.map((p) => ({ ...p }))) });
  const offset = cameraOffset(DEFAULT_DISTANCE);
  const frame: FadeFrame = {
    state, fighters, monsters, targetId: 0, loot: null, dt: 1 / 60, snap: false,
    eye: [offset[0], offset[1] + 1, offset[2]],
    project: createProjector({ eye: [offset[0], offset[1] + 1, offset[2]], look: [0, 1, 0], fovY: CAMERA_FOV, aspect: 16 / 9 }),
  };
  return {
    state, fighters, monsters, fade, frame, written,
    hide(x: number, z: number) {
      planted.push(...composeInstance(x, 0, z - 2, 0, 1, OAK.rs));
      occluders = buildFadeOccluders([{ slot: 'env.forest_kit', node: 'oak_a', transforms: new Float32Array(planted) } as never], () => OAK);
    },
    /** 走一帧，返回占着名额的人（按号）。 */
    step(patch: Partial<FadeFrame> = {}) {
      fade.update({ ...frame, ...patch });
      return fade.slots.filter((slot) => slot.key !== -1).map((slot) => slot.key);
    },
  };
}

describe('保护谁', () => {
  it('镜头跟着的人永远在 0 号，但没被树挡住就不开洞（只是从树旁边走过，树不能破一个洞）；挡得越多开得越大；别人只有真的被树挡住才占名额', () => {
    const s = stage();
    s.hide(-6, 4);
    s.fighters[1] = { x: -6, y: 0, z: 4 };
    s.fighters[2] = { x: 6, y: 0, z: 4 };
    expect(s.step()).toEqual([fighter(0), fighter(1)]);
    expect(s.fade.slots[0]!.radius).toBe(PRIMARY_RADIUS);
    expect(s.fade.lastWanted).toBe(1);
    for (let i = 0; i < 60; i += 1) s.step();
    expect(s.fade.slots[0]!.strength).toBe(0);
    expect(s.written.at(-1)![0]!.strength).toBe(0);
    // 观战别人：0 号换成他，原来的主角没被挡住，不占名额。
    s.fade.reset();
    expect(s.step({ targetId: 2 })).toEqual([fighter(2), fighter(1)]);
    // 主角从树的正后方往旁边走：洞从开满一路变小到不开，中间有开一半的时候。
    const beside = stage();
    beside.hide(0, 0);
    const strengths = [0, 1.2, 1.8, 2.03, 2.05, 2.4].map((x) => {
      beside.fighters[0]!.x = x;
      beside.step({ snap: true });
      return beside.fade.slots[0]!.strength;
    });
    expect(strengths[0]).toBe(1);
    expect(strengths.at(-1)).toBe(0);
    expect(strengths.some((v) => v > 0.1 && v < 0.9)).toBe(true);
    expect([...strengths].sort((a, b) => b - a)).toEqual(strengths);
  });

  it('先后：正在打的目标 → 正看着的掉落物 → 其他角色 → 怪；同一类里近的优先', () => {
    const s = stage();
    // 都被挡住：怪 3（近）、怪 4（更近）、角色 1（远）、角色 2（近）、掉落物、正在打的怪 5（最远）。
    const put = (list: { x: number; y: number; z: number }[], id: number, x: number, z: number) => {
      Object.assign(list[id]!, { x, y: 0, z });
      s.hide(x, z);
    };
    put(s.monsters, 3, 5, 3);
    put(s.monsters, 4, 0, 3);
    put(s.fighters, 1, -11, 5);
    put(s.fighters, 2, -5, 5);
    put(s.monsters, 5, 11, 5);
    s.hide(-5, -3);
    Object.assign(s.state.fighters[0]!, { targetKind: 'monster', targetId: 5 });
    const loot = { kind: 'loot' as const, id: 9, x: -5, y: 0, z: -3 };
    expect(s.step({ loot })).toEqual([fighter(0), monster(5), bodyKey('loot', 9), fighter(2), fighter(1), monster(4), monster(3)]);
    expect(s.fade.lastWanted).toBe(6);
  });

  it('不管的：死了的、这一帧没画出来的、画面外的、离镜头跟着的人 18 米以外的怪', () => {
    const s = stage();
    for (const [id, x, z] of [[1, -4, 4], [2, 4, 4], [3, 0, 60], [4, 8, 6]] as const) {
      Object.assign(s.monsters[id]!, { x, z });
      s.hide(x, z);
    }
    Object.assign(s.fighters[1]!, { x: -9, z: 6 });
    s.hide(-9, 6);
    s.state.fighters[1]!.alive = false;
    s.state.monsters[1]!.alive = false;
    s.monsters[2]!.drawn = false;
    expect(s.step()).toEqual([fighter(0), monster(4)]);
    // 同样的位置，放到 18 米以外（但还在画面里）的怪不管、角色照管。
    const far = stage();
    const x = 17.5, z = 7;
    expect(Math.hypot(x, z)).toBeGreaterThan(FADE_MONSTER_RANGE);
    expect(far.frame.project(x, 0.6, z).sx).toBeGreaterThan(0);
    Object.assign(far.monsters[1]!, { x, z });
    Object.assign(far.fighters[1]!, { x: -x, z });
    far.hide(x, z);
    far.hide(-x, z);
    expect(far.step()).toEqual([fighter(0), fighter(1)]);
  });

  it('两只怪离得差不多、来回交替着更近：已经占着名额的不会被挤来挤去', () => {
    const s = stage();
    for (let id = 1; id <= 8; id += 1) {
      const x = -10.5 + (id - 1) * 3;
      Object.assign(s.monsters[id]!, { x, z: 6 });
      s.hide(x, 6);
    }
    // 主角自己也站在树后面：八个名额全都开满。
    s.hide(0, 0);
    s.step({ snap: true });
    const first = s.fade.slots.map((slot) => slot.key);
    expect(new Set(first).size).toBe(8);
    for (let i = 0; i < 60; i += 1) {
      // 1 号和 8 号（最远的两只）轮流近半米。
      s.monsters[1]!.x = -10.5 + (i % 2) * 0.5;
      s.monsters[8]!.x = 10.5 - ((i + 1) % 2) * 0.5;
      s.step();
      expect(s.fade.slots.map((slot) => slot.key)).toEqual(first);
      expect(s.fade.slots.every((slot) => slot.strength === 1)).toBe(true);
    }
  });

  it('一棵会淡化的树都没有：什么也不算、不写；关掉（展台对比用）时写一份空的，名额照常推进', () => {
    const s = stage();
    expect(s.step()).toEqual([]);
    expect(s.written).toEqual([]);
    s.hide(0, 0);
    s.fade.enabled = false;
    s.step();
    expect(s.written.at(-1)).toEqual([]);
    expect(s.fade.slots[0]!.key).toBe(fighter(0));
    s.fade.enabled = true;
    s.step();
    expect(s.written.at(-1)).toHaveLength(8);
  });
});
