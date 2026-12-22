/**
 * 废墟 → 用哪种配方、哪些部件、摆在哪（纯函数，不碰引擎的 World）。
 *
 * 占位废墟（scenery.ts 的 addRuin）是“地基 + 断墙 / 转角 / 石拱 / 断柱 / 碎石 / 破旗六个段落 + 一块铜绿屋面板”。
 * 废堡套件（env.ruins_kit）到货后，段落换成美术部件，换法由配方（env-rules.ts 的 RUIN_RECIPES）决定：
 * 一个配方分成几组，每组的部件顶替一个或几个段落。地基和屋面板永远由程序画——地基是“占地 = 碰撞圆”的依据。
 *
 * 输出：
 *  - batches：每种用到的部件一批矩阵；
 *  - masks：下标 = 障碍序号，废墟那一格是“哪几个段落由模型画”的位掩码（树 / 石头是 0）。scenery.ts 照它少画那几段；
 *  - reports：每个节点摆了几处、有几处因为什么没摆。
 *
 * 退回占位的粒度是“组”：一组里必需的部件缺节点、太高、放不进碰撞圆时，这一组整组不用（它顶替的那几个段落照旧程序画），别的组不受影响。
 * 不必需的部件（多立的一根整柱、火盆、第二堆碎石）没有就少摆一件；但一组里一件都没摆成时，这一组也算没用上。
 * 选配方的规矩和树石一样：先按废墟自己的坐标在完整的配方表里选定，再看到没到货，不重抽。
 *
 * 位置：部件的包围盒水平中心摆到“圆心 + 配方给的比例 × 半径”，跟着废墟自己的转向和左右镜像走（和占位废墟用同一组随机数）；
 * 最低点立在地基顶面上（塔基例外：埋两三厘米，见 env-rules.ts 的 TOWER_SINK）。大小：按规格大小（半径 ÷ 4）或按占地对齐，然后保证整个部件（按外接圆算）在碰撞圆以内、最高点不超过 5 米。
 */
import type { Obstacle } from '../sim/types.ts';
import { fitPart, type FitResult } from './env-fit.ts';
import { BatchBook, FAILURE_FIELD, type FitReport, type PlanContext, type PropBatch } from './env-plan-obstacles.ts';
import {
  envNodeDef, envNodeEnabled, PROP_MAX_HEIGHT, RUIN_FLOOR, RUIN_PART_MIN_SHRINK, RUIN_RECIPES, RUIN_SMALL_RADIUS, RUIN_SPEC_RADIUS, ruinSectionBit,
  type RuinGroup, type RuinPart, type RuinRecipe,
} from './env-rules.ts';
import { hash2 } from './terrain-mesh.ts';

const SLOT = 'env.ruins_kit' as const;

export interface RuinPlan {
  readonly batches: readonly PropBatch[];
  /** 下标 = 障碍序号；废墟是被接管段落的位掩码，其余是 0。 */
  readonly masks: Uint8Array;
  readonly reports: readonly FitReport[];
}

/** 这处废墟自己的转向（弧度）和左右镜像（1 / -1）：和占位废墟用同一个随机数，换成模型以后朝向不变。 */
export function ruinFrame(o: Obstacle): { yaw: number; dir: 1 | -1 } {
  const rnd = hash2(Math.round(o.x * 3), Math.round(o.z * 3));
  return { yaw: rnd * Math.PI * 2, dir: rnd > 0.5 ? 1 : -1 };
}

/** 这处废墟该用哪个配方（只看废墟自己和配方表，不看到没到货）；不是废墟、是小废墟、或没有合适的配方时返回 null。 */
export function pickRuinRecipe(o: Obstacle): RuinRecipe | null {
  if (o.kind !== 'ruin' || o.r < RUIN_SMALL_RADIUS) return null;
  const candidates = RUIN_RECIPES.filter((recipe) => o.r >= (recipe.rMin ?? -Infinity) && o.r <= (recipe.rMax ?? Infinity));
  const total = candidates.reduce((n, recipe) => n + recipe.weight, 0);
  if (!(total > 0)) return null;
  let pick = hash2(Math.round(o.x * 3) + 211, Math.round(o.z * 3) - 97) * total;
  for (const recipe of candidates) {
    pick -= recipe.weight;
    if (pick < 0) return recipe;
  }
  return candidates[candidates.length - 1]!;
}

/** 一个部件在这处废墟上的世界位置（包围盒水平中心）和转向。 */
export function ruinPartSpot(o: Obstacle, part: RuinPart): { x: number; z: number; yaw: number } {
  const { yaw, dir } = ruinFrame(o);
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const lx = part.at[0] * dir * o.r, lz = part.at[1] * o.r;
  const turn = dir > 0 ? part.yawDeg : -part.yawDeg + (part.mirrorYawDeg ?? 0);
  return { x: o.x + lx * cos + lz * sin, z: o.z - lx * sin + lz * cos, yaw: yaw + (turn * Math.PI) / 180 };
}

/** 把一个部件摆到这处废墟上（y = 废墟圆心处的地面高度）。节点没登记时返回 null。 */
export function fitRuinPart(o: Obstacle, part: RuinPart, ctx: PlanContext): FitResult | 'missing' | null {
  const def = envNodeDef(SLOT, part.node);
  if (def === null) return null;
  const info = ctx.lookup(SLOT, part.node);
  if (info === null) return 'missing';
  const spot = ruinPartSpot(o, part);
  return fitPart({
    def,
    info,
    cx: o.x,
    cz: o.z,
    radius: o.r,
    x: spot.x,
    z: spot.z,
    yaw: spot.yaw,
    ...(part.fill !== undefined ? { fill: part.fill * o.r } : { scale: (o.r / RUIN_SPEC_RADIUS) * (part.scale ?? 1) }),
    minShrink: RUIN_PART_MIN_SHRINK,
    base: ctx.sample(o.x, o.z) + RUIN_FLOOR - (part.sink ?? 0),
    maxHeight: Math.min(def.maxHeight ?? PROP_MAX_HEIGHT, PROP_MAX_HEIGHT) - RUIN_FLOOR,
  });
}

/** 一组部件在这处废墟上摆不摆得成；摆得成就返回每个摆上的部件的矩阵。账照实记（缺节点、太高、放不进）。 */
function fitGroup(o: Obstacle, group: RuinGroup, ctx: PlanContext, book: BatchBook): { node: string; matrix: number[] }[] | null {
  if (o.r < (group.rMin ?? -Infinity)) return null;
  const placed: { node: string; matrix: number[] }[] = [];
  let usable = true;
  for (const part of group.parts) {
    // 关着的节点当它不在配方里；它要是必需的，这一组就用不了（不报——关着是我们自己的决定）。
    if (!envNodeEnabled(SLOT, part.node)) {
      if (part.required === true) usable = false;
      continue;
    }
    const fit = fitRuinPart(o, part, ctx);
    if (fit === null) continue;
    if (fit === 'missing') book.report(SLOT, part.node).missing += 1;
    else if (!fit.ok) book.report(SLOT, part.node)[FAILURE_FIELD[fit.reason]] += 1;
    else {
      placed.push({ node: part.node, matrix: fit.value.matrix });
      continue;
    }
    if (part.required === true) usable = false;
  }
  return usable && placed.length > 0 ? placed : null;
}

export function planRuins(obstacles: readonly Obstacle[], ctx: PlanContext): RuinPlan {
  const masks = new Uint8Array(obstacles.length);
  const book = new BatchBook();
  obstacles.forEach((o, index) => {
    const recipe = pickRuinRecipe(o);
    if (recipe === null) return;
    for (const group of recipe.groups) {
      const placed = fitGroup(o, group, ctx, book);
      if (placed === null) continue;
      for (const row of placed) book.place(SLOT, row.node, row.matrix);
      for (const section of group.replaces) masks[index] = masks[index]! | ruinSectionBit(section);
    }
  });
  return { batches: book.batches(), masks, reports: book.ordered() };
}
