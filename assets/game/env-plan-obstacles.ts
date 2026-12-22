/**
 * 障碍（树 / 石头）→ 用哪个套件节点、摆在哪（纯函数，不碰引擎的 World）。
 *
 * 输入：这一局的障碍表 + “查一个节点现在能不能用、多大”的函数（NodeLookup）。
 * 输出：
 *  - batches：每种用到的节点一批矩阵（一个矩阵 = 一处摆放），交给后端去画（现在的后端是 env-instances.ts：一批一个实体）；
 *  - claims：哪些障碍已经由模型画了（接管表）。scenery.ts 画占位摆设时跳过它们——接管的 + 占位的 = 全部障碍，一个不多一个不少；
 *  - reports：每个节点摆了几处、有几处因为什么退回了占位（给控制台和测试看）。
 *
 * 选款的规矩：每个障碍先在“这个环带的完整候选表”里按自己的坐标固定选一款，再看这一款现在能不能用。
 * 不能用（文件里没有这个节点、太高放不进……）就只有这一处退回占位，**不在能用的几款里重抽**——
 * 所以美术后来补交一个节点时，只有原本就该用它的那些障碍换上模型，别的障碍不会跟着换款。
 *
 * 废墟不归这里管（这里给它们留的是 0）：废墟的那一格由 env-plan-ruins.ts 填成“哪几个段落被接管”的位掩码，总管（env-props.ts）把两边合起来。
 * 这个文件还放着几个规划器共用的东西：批次（PropBatch）、接管表（SceneryClaims）、每个节点的账（FitReport）和把它们合并的函数。
 */
import type { Obstacle } from '../sim/types.ts';
import { fitNode, type FitFailure, type NodeLookup } from './env-fit.ts';
import { ENV_NODES, envNodeDef, envNodeEnabled, ROCK_RULES, TREE_RULES, type EnvSlotId, type ObstacleRule } from './env-rules.ts';
import { hash2 } from './terrain-mesh.ts';

/** 一种节点的全部摆放。 */
export interface PropBatch {
  readonly slot: EnvSlotId;
  readonly node: string;
  readonly castShadow: boolean;
  /** 每 16 个数一个矩阵（列主序）。 */
  readonly transforms: Float32Array;
}

/**
 * 接管表：哪些占位已经由美术模型画了（scenery.ts 画占位时照它跳过）。
 *  - obstacles：下标 = 障碍在障碍表里的序号。树 / 石头是 0（占位画）或 1（模型画）；
 *    废墟是位掩码——哪几个段落由模型画（env-rules.ts 的 ruinSectionBit），0 = 整处都是占位；
 *  - decor：下标 = 地面装饰在 ground-decor.ts 的 planDecor() 结果里的序号，1 = 这一处由模型画。不给 = 一处都不接管。
 */
export interface SceneryClaims {
  readonly obstacles: Uint8Array;
  readonly decor?: Uint8Array | null;
}

/** 一个节点这一局的账。 */
export interface FitReport {
  readonly slot: EnvSlotId;
  readonly node: string;
  /** 用模型摆了几处。 */
  placed: number;
  /** 选中了它、但它现在查不到（套件没到货 / 文件里没有这个节点 / 这个节点读不出来），退回占位的处数。 */
  missing: number;
  /** 太高放不进、退回占位的处数。 */
  tooTall: number;
  /** 原点出界、退回占位的处数。 */
  badOrigin: number;
  /** 包围盒无效、退回占位的处数。 */
  degenerate: number;
  /** 废墟的部件：放不进碰撞圆、没摆的处数。 */
  noRoom: number;
  /** 地标的构件：会挡住首领场地、退回占位的座数。 */
  blocked: number;
}

/** 一笔空账。 */
export function emptyReport(slot: EnvSlotId, node: string): FitReport {
  return { slot, node, placed: 0, missing: 0, tooTall: 0, badOrigin: 0, degenerate: 0, noRoom: 0, blocked: 0 };
}

/** 退回占位的原因 → 账上的哪一栏。 */
export const FAILURE_FIELD: Readonly<Record<FitFailure, 'tooTall' | 'badOrigin' | 'degenerate' | 'noRoom' | 'blocked'>> = {
  'too-tall': 'tooTall', 'bad-origin': 'badOrigin', degenerate: 'degenerate', 'no-room': 'noRoom', blocked: 'blocked',
};

/**
 * 规划器内部记账用的小本子：按节点攒矩阵和账，最后按规则表里节点的先后排好交出来（同样的输入永远得到同样的顺序）。
 * 一个规划器的输出里，同一种节点只有一批。
 */
export class BatchBook {
  private readonly rows = new Map<string, number[]>();
  private readonly reports = new Map<string, FitReport>();

  /** 这个节点的账（没有就新开一笔）。 */
  report(slot: EnvSlotId, node: string): FitReport {
    const key = `${slot}|${node}`;
    let report = this.reports.get(key);
    if (report === undefined) {
      report = emptyReport(slot, node);
      this.reports.set(key, report);
    }
    return report;
  }

  /** 记一处摆放。 */
  place(slot: EnvSlotId, node: string, matrix: readonly number[]): void {
    const key = `${slot}|${node}`;
    let list = this.rows.get(key);
    if (list === undefined) {
      list = [];
      this.rows.set(key, list);
    }
    for (const v of matrix) list.push(v);
    this.report(slot, node).placed += 1;
  }

  batches(): PropBatch[] {
    const out: PropBatch[] = [];
    for (const def of ENV_NODES) {
      const list = this.rows.get(`${def.slot}|${def.node}`);
      if (list !== undefined) out.push({ slot: def.slot, node: def.node, castShadow: def.castShadow, transforms: new Float32Array(list) });
    }
    return out;
  }

  ordered(): FitReport[] {
    const out: FitReport[] = [];
    for (const def of ENV_NODES) {
      const report = this.reports.get(`${def.slot}|${def.node}`);
      if (report !== undefined) out.push(report);
    }
    return out;
  }
}

/**
 * 把几个规划器的批次合成一组：同一种节点的矩阵接在一起（后端要求一种节点只有一批、一个实体）。
 * 比如碎石堆 rubble_a 既顶替内环的石头，又是废墟配方里的碎石——两边的矩阵合成一批。顺序：按规则表里节点的先后；同一种节点里按传进来的先后。
 */
export function mergeBatches(groups: readonly (readonly PropBatch[])[]): PropBatch[] {
  const byKey = new Map<string, PropBatch[]>();
  for (const group of groups) {
    for (const batch of group) {
      const key = `${batch.slot}|${batch.node}`;
      const list = byKey.get(key);
      if (list === undefined) byKey.set(key, [batch]);
      else list.push(batch);
    }
  }
  const out: PropBatch[] = [];
  for (const def of ENV_NODES) {
    const list = byKey.get(`${def.slot}|${def.node}`);
    if (list === undefined) continue;
    if (list.length === 1) {
      out.push(list[0]!);
      continue;
    }
    const transforms = new Float32Array(list.reduce((n, b) => n + b.transforms.length, 0));
    let at = 0;
    for (const batch of list) {
      transforms.set(batch.transforms, at);
      at += batch.transforms.length;
    }
    out.push({ slot: def.slot, node: def.node, castShadow: def.castShadow, transforms });
  }
  return out;
}

/** 把几个规划器的账合成一份：同一种节点的各栏相加。顺序同上。 */
export function mergeReports(groups: readonly (readonly FitReport[])[]): FitReport[] {
  const byKey = new Map<string, FitReport>();
  for (const group of groups) {
    for (const row of group) {
      const key = `${row.slot}|${row.node}`;
      let sum = byKey.get(key);
      if (sum === undefined) {
        sum = emptyReport(row.slot, row.node);
        byKey.set(key, sum);
      }
      sum.placed += row.placed;
      sum.missing += row.missing;
      sum.tooTall += row.tooTall;
      sum.badOrigin += row.badOrigin;
      sum.degenerate += row.degenerate;
      sum.noRoom += row.noRoom;
      sum.blocked += row.blocked;
    }
  }
  const out: FitReport[] = [];
  for (const def of ENV_NODES) {
    const row = byKey.get(`${def.slot}|${def.node}`);
    if (row !== undefined) out.push(row);
  }
  return out;
}

export interface ObstaclePlan {
  readonly batches: readonly PropBatch[];
  readonly claims: SceneryClaims;
  readonly reports: readonly FitReport[];
}

export interface PlanContext {
  readonly lookup: NodeLookup;
  /** 地面高度。 */
  readonly sample: (x: number, z: number) => number;
  /** (x, z) 在哪个环带（terrain-mesh.ts 的 groundRing）。 */
  readonly ring: (x: number, z: number) => number;
}

/** “一个套件都没到货”时的查表函数。 */
export const NO_KITS: NodeLookup = () => null;

/**
 * 这个障碍该用哪条规则（只看障碍自己和规则表，不看到没到货）；废墟、或这个环带没有可用的候选时返回 null。
 * ring 传 groundRing 的结果：3（王座场地，那里其实没有障碍）按内环算，和占位模型的做法一样。
 */
export function pickObstacleRule(o: Obstacle, ring: number): ObstacleRule | null {
  if (o.kind === 'ruin') return null;
  const table = (o.kind === 'tree' ? TREE_RULES : ROCK_RULES)[Math.min(2, Math.max(0, ring))] ?? [];
  const candidates = table.filter((rule) => envNodeEnabled(rule.slot, rule.node) && o.r >= (rule.rMin ?? -Infinity) && o.r <= (rule.rMax ?? Infinity));
  if (candidates.length === 0) return null;
  const pick = hash2(Math.round(o.x * 13) + 101, Math.round(o.z * 13) - 57);
  return candidates[Math.min(candidates.length - 1, Math.floor(pick * candidates.length))]!;
}

/** 这个障碍的转向（弧度）：和占位模型用同一个随机数，换成模型以后朝向不变。 */
export function obstacleYaw(o: Obstacle): number {
  const k = o.kind === 'tree' ? 7 : 5;
  return hash2(Math.round(o.x * k), Math.round(o.z * k)) * Math.PI * 2;
}

export function planObstacles(obstacles: readonly Obstacle[], ctx: PlanContext): ObstaclePlan {
  const claims = new Uint8Array(obstacles.length);
  const book = new BatchBook();
  obstacles.forEach((o, index) => {
    const rule = pickObstacleRule(o, ctx.ring(o.x, o.z));
    if (rule === null) return;
    const def = envNodeDef(rule.slot, rule.node);
    if (def === null) return;
    const report = book.report(rule.slot, rule.node);
    const info = ctx.lookup(rule.slot, rule.node);
    if (info === null) {
      report.missing += 1;
      return;
    }
    const fit = fitNode({ def, info, x: o.x, z: o.z, yaw: obstacleYaw(o), target: rule.fill * o.r, minFootprint: rule.minFill * o.r, sample: ctx.sample });
    if (!fit.ok) {
      report[FAILURE_FIELD[fit.reason]] += 1;
      return;
    }
    book.place(rule.slot, rule.node, fit.value.matrix);
    claims[index] = 1;
  });
  return { batches: book.batches(), claims: { obstacles: claims }, reports: book.ordered() };
}
