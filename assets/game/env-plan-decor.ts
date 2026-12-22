/**
 * 不挡路的小件 → 哪些换成美术模型、摆在哪（纯函数，不碰引擎的 World）。
 *
 * 输入是 ground-decor.ts 规划好的全图装饰（planDecor 的结果，一万多件）和小件规则（env-rules.ts 的 DECOR_RULES）。
 * 现在生效的：外环（古林）的灌木 → bush_a / fern_a / fern_b，外环的蘑菇 → mushrooms_a。其余的装饰（草丛、花、碎石、色斑、小路……）一律照旧由程序画。
 *
 * 输出：
 *  - batches：每种用到的节点一批矩阵（灌木约 700 处、蘑菇约 470 处，各是一个实体上的几百个实例；小件不投影子）；
 *  - claims：下标 = 装饰在 planDecor 结果里的序号，1 = 这一处由模型画（ground-decor.ts 的 drawDecor 照它跳过）；一处都没接管时是 null；
 *  - reports：每个节点摆了几处、有几处因为什么退回了占位。
 *
 * 规矩和树石一样：每一处先在“这一类的完整候选表”里按自己的坐标固定选一款，再看这一款现在能不能用；不能用就这一处继续用占位，不重抽。
 * 大小：占地对到“占位那一处的大小”，高度不超过 1 米（小件没有碰撞，必须矮）；被限高压得太小的那一处继续用占位。
 * 沿小路摆的倒木 / 界碑 / 栅栏 / 车轮（规则里 replaces = 'path-side' 的那几条）没有对应的占位，摆放还没实现——这里直接跳过；
 * 那几个节点现在也是关着的（看着像障碍却没有碰撞，要不要摆等制作人定）。
 */
import { fitNode } from './env-fit.ts';
import { BatchBook, FAILURE_FIELD, type FitReport, type PlanContext, type PropBatch } from './env-plan-obstacles.ts';
import { DECOR_MIN_FILL, DECOR_RULES, envNodeDef, envNodeEnabled, type DecorRule } from './env-rules.ts';
import type { DecorItem } from './ground-decor.ts';
import { hash2 } from './terrain-mesh.ts';

export interface DecorPlan {
  readonly batches: readonly PropBatch[];
  /** 下标 = 装饰的序号，1 = 模型画。一处都没接管时是 null。 */
  readonly claims: Uint8Array | null;
  readonly reports: readonly FitReport[];
}

/** 规则表 → “哪一类、哪个环带”的候选（只留开着的节点；path-side 没有对应的占位，不在这里）。 */
function ruleTable(rules: readonly DecorRule[]): Map<string, DecorRule[]> {
  const table = new Map<string, DecorRule[]>();
  for (const rule of rules) {
    if (rule.replaces === 'path-side' || !envNodeEnabled(rule.slot, rule.node)) continue;
    const key = `${rule.replaces}|${rule.ring}`;
    const list = table.get(key);
    if (list === undefined) table.set(key, [rule]);
    else list.push(rule);
  }
  return table;
}

const DEFAULT_TABLE = ruleTable(DECOR_RULES);

/** 这一件装饰该用哪条规则（只看装饰自己和规则表，不看到没到货）；这一类没有规则时返回 null。 */
export function pickDecorRule(item: DecorItem, table: ReadonlyMap<string, readonly DecorRule[]> = DEFAULT_TABLE): DecorRule | null {
  const candidates = table.get(`${item.kind}|${item.ring}`);
  if (candidates === undefined || candidates.length === 0) return null;
  const pick = hash2(Math.round(item.x * 17) + 43, Math.round(item.z * 17) - 29);
  return candidates[Math.min(candidates.length - 1, Math.floor(pick * candidates.length))]!;
}

/** 占位那一处的大小倍数（蘑菇簇的大小是从随机量算的，其余直接记在 scale 上）。 */
export function decorSize(item: DecorItem): number {
  return item.kind === 'mushrooms' ? 0.8 + item.rnd * 0.4 : item.scale;
}

export function planDecorProps(items: readonly DecorItem[], ctx: PlanContext): DecorPlan {
  const book = new BatchBook();
  let claims: Uint8Array | null = null;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const rule = pickDecorRule(item);
    if (rule === null) continue;
    const def = envNodeDef(rule.slot, rule.node);
    if (def === null) continue;
    const report = book.report(rule.slot, rule.node);
    const info = ctx.lookup(rule.slot, rule.node);
    if (info === null) {
      report.missing += 1;
      continue;
    }
    const target = rule.size * decorSize(item);
    const fit = fitNode({ def, info, x: item.x, z: item.z, yaw: item.rnd * Math.PI * 2, target, minFootprint: target * DECOR_MIN_FILL, sample: ctx.sample });
    if (!fit.ok) {
      report[FAILURE_FIELD[fit.reason]] += 1;
      continue;
    }
    book.place(rule.slot, rule.node, fit.value.matrix);
    claims ??= new Uint8Array(items.length);
    claims[index] = 1;
  }
  return { batches: book.batches(), claims, reports: book.ordered() };
}
