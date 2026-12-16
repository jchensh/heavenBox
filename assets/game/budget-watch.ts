/**
 * 预算看门人：盯着两条硬预算（带网格的实体、材质），超了让根插件在控制台留一行警告，整局只报一次。
 *
 * 为什么不是“每隔几秒看一眼当时的数”：品质染色和首领热度材质改成按使用借还以后，材质数会上下浮动
 * （烬冠档 0.67 秒就借还一次），隔几秒才看一眼，两次之间冒出来的峰值就漏了。
 * 所以材质数每帧都记一下峰值（只是读两个数，不花什么），到了核对的那一帧拿“这段时间里的峰值”去比。
 * 带网格的实体数要把十几个画面模块的数加一遍，稍贵，仍然只在核对的那一帧数一次（它本来就是随镜头浮动的，和以前一样）。
 */
export interface BudgetLimits {
  readonly meshEntities: number;
  readonly materials: number;
}

/** 核对那一帧才去取的数。hasModels = 有没有接了美术模型的槽位（全是占位模型时不用查：那套数字是测试钉死的）。 */
export interface BudgetSample {
  readonly meshEntities: number;
  readonly hasModels: boolean;
}

/** 超预算时交给根插件去打印的数：材质是自上次核对以来的峰值。 */
export interface BudgetOverrun {
  readonly meshEntities: number;
  readonly materials: number;
}

export interface BudgetWatch {
  /**
   * 每个画面帧调一次。materials = 此刻的材质数；sample 只在核对的那一帧才会被调用。
   * 返回非 null = 这次核对发现超了（只会返回一次，之后永远是 null）。
   */
  frame(materials: number, sample: () => BudgetSample): BudgetOverrun | null;
}

/** 默认每 300 帧（约 5 秒）核对一次。 */
export const BUDGET_CHECK_FRAMES = 300;

export function createBudgetWatch(limits: BudgetLimits, everyFrames = BUDGET_CHECK_FRAMES): BudgetWatch {
  let frames = 0;
  let peakMaterials = 0;
  let warned = false;
  return {
    frame(materials, sample) {
      if (warned) return null;
      frames += 1;
      if (materials > peakMaterials) peakMaterials = materials;
      if (frames % everyFrames !== 0) return null;
      const peak = peakMaterials;
      // 峰值按“每两次核对之间”算：核对完从当前的数重新记起。
      peakMaterials = materials;
      const now = sample();
      if (!now.hasModels) return null;
      if (now.meshEntities <= limits.meshEntities && peak <= limits.materials) return null;
      warned = true;
      return { meshEntities: now.meshEntities, materials: peak };
    },
  };
}
