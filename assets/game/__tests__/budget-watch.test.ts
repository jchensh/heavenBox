/**
 * 预算看门人（budget-watch.ts）：材质数会上下浮动以后，两次核对之间冒出来的峰值也要报；整局只报一次；
 * 全是占位模型时不查；判断“有没有美术模型”看的是槽位，不是“此刻场上有没有模型实例”。
 */
import { describe, expect, it } from 'vitest';
import { BUDGET_CHECK_FRAMES, createBudgetWatch } from '../budget-watch.ts';

const LIMITS = { meshEntities: 900, materials: 60 };
const ok = () => ({ meshEntities: 700, hasModels: true });

describe('预算看门人', () => {
  it('默认 300 帧核对一次；一直没超就一直不报，不是核对的那一帧不去数实体', () => {
    expect(BUDGET_CHECK_FRAMES).toBe(300);
    const watch = createBudgetWatch(LIMITS);
    let sampled = 0;
    for (let i = 1; i <= 900; i += 1) {
      expect(watch.frame(57, () => ((sampled += 1), ok()))).toBeNull();
      expect(sampled).toBe(Math.floor(i / 300));
    }
    // 正好等于上限不算超。
    const edge = createBudgetWatch(LIMITS, 10);
    for (let i = 0; i < 30; i += 1) expect(edge.frame(60, () => ({ meshEntities: 900, hasModels: true }))).toBeNull();
  });

  it('两次核对之间只冒了一帧的材质峰值也会报（核对那一帧已经回落了），报的是峰值；只报一次', () => {
    const watch = createBudgetWatch(LIMITS, 10);
    const reports: unknown[] = [];
    for (let i = 1; i <= 40; i += 1) {
      const out = watch.frame(i === 13 ? 62 : 54, ok);
      if (out !== null) reports.push([i, out]);
    }
    // 第 13 帧冒到 62：第 10 帧那次核对还看不到，第 20 帧那次报出来；之后再超也不重复报。
    expect(reports).toEqual([[20, { meshEntities: 700, materials: 62 }]]);
    for (let i = 0; i < 40; i += 1) expect(watch.frame(99, () => ({ meshEntities: 9999, hasModels: true }))).toBeNull();
  });

  it('峰值按“每两次核对之间”算：上一段没报的峰值不会拖到后面去', () => {
    const watch = createBudgetWatch(LIMITS, 10);
    // 第一段：全是占位模型，材质冒到过 70——不查，也不记到下一段头上。
    for (let i = 1; i <= 10; i += 1) expect(watch.frame(i === 5 ? 70 : 52, () => ({ meshEntities: 700, hasModels: false }))).toBeNull();
    // 第二段：有模型了，材质一直是 57——不报。
    for (let i = 1; i <= 10; i += 1) expect(watch.frame(57, ok)).toBeNull();
  });

  it('带网格的实体超了也报；场上此刻一个模型实例都没有、但槽位接了模型（比如战士槽位失效、木偶建回来了）照样查', () => {
    const entities = createBudgetWatch(LIMITS, 10);
    let out = null;
    for (let i = 0; i < 10; i += 1) out = entities.frame(50, () => ({ meshEntities: 901, hasModels: true }));
    expect(out).toEqual({ meshEntities: 901, materials: 50 });
    // 槽位失效：木偶的材质建回来，登记处的又没还，一共 66 个，一直是这个数（数字是举例；这种情况现在实际多少见 all-kits-session.test.ts）。
    const failed = createBudgetWatch(LIMITS, 10);
    out = null;
    for (let i = 0; i < 10; i += 1) out = failed.frame(66, () => ({ meshEntities: 760, hasModels: true }));
    expect(out).toEqual({ meshEntities: 760, materials: 66 });
  });
});
