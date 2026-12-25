/** 测试辅助（不是测试文件）：给人职业、照契约摆出“正在前摇 / 刚放出来 / 被打断”的状态和事件；量地面色块盖住了哪些地方。 */
import { VisibilityStateValue, Visibility } from '@forgeax/engine/render';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { TICKS_PER_SECOND } from '../../sim/config.ts';
import { emptyClassState, skillConfig } from '../../sim/classes.ts';
import type { ClassId, ClassSkillId, Fighter, MatchState, SimEvent } from '../../sim/types.ts';
import { type GroundPatch, PATCH_COLS, PATCH_ROWS } from '../class-patch.ts';

export function giveClass(f: Fighter, id: ClassId | null): Fighter {
  f.classId = id;
  f.cls = emptyClassState(id);
  return f;
}

/** 按契约开始前摇：写 cls.cast、发 cast-start。done = 前摇已经走了几成。 */
export function startCast(f: Fighter, skill: ClassSkillId, dirX: number, dirZ: number, done = 0): SimEvent {
  const cfg = skillConfig(skill), total = Math.round(cfg.windupSeconds * TICKS_PER_SECOND);
  f.cls.cast = { skill, ult: cfg.ult, dirX, dirZ, ticks: Math.max(1, Math.round(total * (1 - done))), totalTicks: total };
  return { type: 'cast-start', fighterId: f.id, skill, ult: cfg.ult, x: f.x, z: f.z, dirX, dirZ, seconds: cfg.windupSeconds };
}

/** 按契约放出来：清 cast、记 lastSkill、发 cast-release。 */
export function release(state: MatchState, f: Fighter, skill: ClassSkillId, dirX = 0, dirZ = 1): SimEvent {
  f.cls.cast = null;
  f.cls.lastSkill = skill;
  f.cls.lastSkillTick = f.lastWhirlwindTick = state.tick;
  return { type: 'cast-release', fighterId: f.id, skill, ult: skillConfig(skill).ult, x: f.x, z: f.z, dirX, dirZ };
}

export const isVisible = (world: World, e: EntityHandle): boolean => world.get(e, Visibility).unwrap().state !== VisibilityStateValue.hidden;

/** 色块的平面投影盖不盖得住相对原点的 (x, z)。 */
export function covers(patch: GroundPatch, x: number, z: number): boolean {
  const p = patch.positions, side = (a: number, b: number): number => (p[b * 3]! - p[a * 3]!) * (z - p[a * 3 + 2]!) - (p[b * 3 + 2]! - p[a * 3 + 2]!) * (x - p[a * 3]!);
  for (let row = 0; row + 1 < PATCH_ROWS; row += 1) {
    for (let col = 0; col + 1 < PATCH_COLS; col += 1) {
      const a = row * PATCH_COLS + col, b = a + PATCH_COLS;
      for (const [i, j, k] of [[a, b, b + 1], [a, b + 1, a + 1]] as const) {
        const s1 = side(i, j), s2 = side(j, k), s3 = side(k, i);
        // 退化成一条线的三角形（扇形的尖、渐变线叠在一起的地方）不算。
        if (Math.abs(s1 + s2 + s3) < 1e-9) continue;
        if ((s1 >= -1e-7 && s2 >= -1e-7 && s3 >= -1e-7) || (s1 <= 1e-7 && s2 <= 1e-7 && s3 <= 1e-7)) return true;
      }
    }
  }
  return false;
}

/** 色块上每个点的 [亮度, 透明度]（亮度取三个通道里最大的）。 */
export function tones(patch: GroundPatch): { readonly bright: number; readonly alpha: number }[] {
  const c = patch.colors;
  return Array.from({ length: PATCH_ROWS * PATCH_COLS }, (_, i) => ({ bright: Math.max(c[i * 4]!, c[i * 4 + 1]!, c[i * 4 + 2]!), alpha: c[i * 4 + 3]! }));
}
