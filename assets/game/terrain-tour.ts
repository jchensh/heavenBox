/**
 * “看风景”调试模式（网址带 ?tour=K；默认关）：主角站到第 K 处风景，全图的怪都钉在自己窝里，人不会被打。只为截图和验收，不碰规则。
 * 第 0 处是全图俯瞰：镜头升到九百多米高、关掉雾，一张图看完整张地图。
 */
import type { MatchState } from '../sim/types.ts';
import { worldTerrain } from '../sim/index.ts';
import { DEFAULT_DISTANCE, MAX_DISTANCE } from './royale-camera.ts';

export interface TourSpot {
  readonly x: number;
  readonly z: number;
  /** 镜头距离（米）。 */
  readonly distance: number;
  /** 不要雾（俯瞰时镜头太高，整张图都会蒙在雾里）。 */
  readonly clear?: boolean;
}

/** 离 (方位角, 半径) 最近的过河处旁边：站在桥 / 浅滩的南边一点，把它整个留在画面里。 */
function beside(kind: 'bridge' | 'ford', index: number, dx: number, dz: number, distance: number): TourSpot {
  const c = worldTerrain().crossings.filter((each) => each.kind === kind)[index]!;
  return { x: c.x + dx, z: c.z + dz, distance };
}

/** 顺序和 terrain-tour-message.ts 的 TOUR_NAMES 一致。 */
export function tourSpots(): readonly TourSpot[] {
  return [
    { x: 0, z: -34, distance: 1130, clear: true },
    { x: -26, z: -76, distance: MAX_DISTANCE },
    beside('bridge', 0, -2, -3, 40),
    { x: 160, z: -78, distance: MAX_DISTANCE },
    { x: 0, z: 270, distance: DEFAULT_DISTANCE },
    { x: 3, z: -204, distance: 44 },
    { x: 44, z: 124, distance: MAX_DISTANCE },
    beside('ford', 1, 0, -4, DEFAULT_DISTANCE),
    { x: 62, z: -64, distance: 44 },
    beside('bridge', 2, -3, -3, 40),
    { x: 203, z: -208, distance: 44 },
    { x: -124, z: 4, distance: MAX_DISTANCE },
    { x: -138, z: 98, distance: MAX_DISTANCE },
    { x: -168, z: -132, distance: MAX_DISTANCE },
    { x: 160, z: -34, distance: 40 },
  ];
}

export class TerrainTour {
  private spot: TourSpot | null = null;
  private pins: { readonly body: { x: number; z: number; attackCdTicks: number; hp: number }; readonly x: number; readonly z: number; readonly hp: number }[] = [];

  get active(): boolean {
    return this.spot !== null;
  }

  reset(): void {
    this.spot = null;
    this.pins = [];
  }

  /** 摆好；返回这一处的镜头设置。 */
  arrange(state: MatchState, index: number): TourSpot {
    const spot = tourSpots()[index] ?? tourSpots()[0]!;
    this.spot = spot;
    this.pins = [];
    state.fighters.forEach((f, i) => {
      f.isBot = false;
      f.goal = 'human';
      // 主角站在风景正中，别人留在出生点。
      if (i === 0) this.pins.push({ body: f, x: spot.x, z: spot.z, hp: f.stats.maxHp });
    });
    for (const m of state.monsters) if (m.alive) this.pins.push({ body: m, x: m.homeX, z: m.homeZ, hp: m.maxHp });
    state.fighters[0]!.yaw = Math.PI;
    this.pin();
    return spot;
  }

  /** 每个固定步（模拟走完之后）把人和怪钉回原位。 */
  pin(): void {
    for (const p of this.pins) {
      p.body.x = p.x;
      p.body.z = p.z;
      p.body.hp = p.hp;
      p.body.attackCdTicks = 30;
    }
  }
}
