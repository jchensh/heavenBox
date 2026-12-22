/**
 * 龙眠王座地标 → 哪些立体构件换成美术模型、摆在哪（纯函数，不碰引擎的 World）。
 *
 * 套件 env.throne_landmark 里四个节点：throne（王座，1 座）、hoard（宝藏堆，1 堆）、arch_ring_segment（断拱，绕圆心 6 座）、
 * obelisk（方尖碑，4 座）。位置和朝向用 landmark-layout.ts 里和占位地标共用的那套常量。
 *
 * 输出：
 *  - batches：每种节点一批矩阵；
 *  - parts：哪些占位构件已经由模型画了（landmark.ts 照它不画那几座）；
 *  - reports：每个节点摆了几座、有几座因为什么没摆。
 *
 * “不挡首领场地”（这些东西都没有碰撞，而且镜头从南往北俯视，南半圈的东西高了会挡住场地）逐座核两条：
 *  ① 底下不伸进净空线（THRONE_CLEARANCE）；② 高处不挡住场地里的地面——和 world-look.test.ts 对占位地标的检查是同一条规矩（env-fit.ts 的 arenaViolation；这里核的是模型的整个包围盒，四条边连同四个角）。
 * 不过就一步步缩小（最多缩到 LANDMARK_MIN_SHRINK），还不过就这一座不用模型、继续画占位的矮墩。所以六座断拱 / 四座方尖碑会是一座一座各自的大小，
 * 南边的被自动压矮，和占位“南边只剩矮墩”的意思一样。
 * 王座地面的焦裂（floor_cracks）现在是关着的，继续由程序画。
 */
import { fitLandmark, type ArenaGuard } from './env-fit.ts';
import { BatchBook, FAILURE_FIELD, type FitReport, type PlanContext, type PropBatch } from './env-plan-obstacles.ts';
import { envNodeDef, envNodeEnabled, LANDMARK_MIN_SHRINK, LANDMARK_PLACEMENTS } from './env-rules.ts';
import { ARENA, landmarkSpots, THRONE_CLEARANCE, type LandmarkPartId } from './landmark-layout.ts';
import { CAMERA_PITCH } from './royale-camera.ts';

const SLOT = 'env.throne_landmark' as const;

/** 地标的三条线：净空线、首领场地半径、镜头俯角。 */
export const LANDMARK_GUARD: ArenaGuard = { clearance: THRONE_CLEARANCE, arena: ARENA, pitch: CAMERA_PITCH };

export interface LandmarkPlan {
  readonly batches: readonly PropBatch[];
  /** 已经由模型画的占位构件。 */
  readonly parts: ReadonlySet<LandmarkPartId>;
  readonly reports: readonly FitReport[];
}

/** 王庭中心在世界里的位置（地图正中）。 */
const ORIGIN_X = 0, ORIGIN_Z = 0;

export function planLandmark(ctx: PlanContext): LandmarkPlan {
  const book = new BatchBook();
  const parts = new Set<LandmarkPartId>();
  const arenaY = ctx.sample(ORIGIN_X, ORIGIN_Z);
  for (const placement of LANDMARK_PLACEMENTS) {
    if (!envNodeEnabled(SLOT, placement.node)) continue;
    const def = envNodeDef(SLOT, placement.node);
    if (def === null) continue;
    const spots = landmarkSpots(placement.replaces).slice(0, placement.count);
    const report = book.report(SLOT, placement.node);
    const info = ctx.lookup(SLOT, placement.node);
    for (const spot of spots) {
      if (info === null) {
        report.missing += 1;
        continue;
      }
      const fit = fitLandmark({
        def,
        info,
        x: ORIGIN_X + spot.x,
        z: ORIGIN_Z + spot.z,
        yaw: spot.yaw,
        originX: ORIGIN_X,
        originZ: ORIGIN_Z,
        arenaY,
        guard: LANDMARK_GUARD,
        minShrink: LANDMARK_MIN_SHRINK,
        sample: ctx.sample,
      });
      if (!fit.ok) {
        report[FAILURE_FIELD[fit.reason]] += 1;
        continue;
      }
      book.place(SLOT, placement.node, fit.value.matrix);
      parts.add(spot.part);
    }
  }
  return { batches: book.batches(), parts, reports: book.ordered() };
}
