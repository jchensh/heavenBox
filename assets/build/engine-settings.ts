/**
 * 交给引擎的启动设置：构建时由 build-cache.pack.ts 递给引擎，写进生成的启动代码。现在只有一项。
 *
 * renderPublicationTransferBudgetBytes：一次最多能把多少数据“搬”给画图的那个线程，引擎默认 256 MiB。
 *
 * 为什么要改：模型的贴图第一次上场时，要把没压缩的原图整张搬过去（一张 2048 见方的图 16 MiB，和 glb 里压缩后的大小无关）。
 * 平时一帧搬一点，不会超；但画图线程忙着编材质的那一两秒里，引擎会先不画、只推进游戏，这期间到的模型全攒着，等它空出来一次搬完。
 * 2026-12-22 废堡、原野、王座三个套件入库后，四个环境套件加上巨龙、荆棘怪正好攒到一起，一次要搬 268 MiB，超了默认的上限，
 * 游戏直接停掉（控制台报 render-publication-invalid … above renderPublicationTransferBudgetBytes）。
 * 让套件一帧接一个也躲不开：不画的那几帧照样攒在一起（试过，照样停）。
 *
 * 为什么是 512 MiB：现在全部模型的贴图加起来约 340 MiB，就算全部一起搬也放得下，还留了余地给网格和占位模型。
 * 它只是“一次最多搬多少”的上限，不会预先占用内存，也不改变画面。以后再加模型，__tests__/engine-settings.test.ts 会拿真实文件重新算这笔账，
 * 快不够时先红——那时更该先想想贴图是不是该做小一点，而不是接着往上调。
 */
import type { EngineConfigurationDefinition } from '@forgeax/engine/app/configuration';

/** 一次搬运的上限（字节）。 */
export const RENDER_TRANSFER_LIMIT_BYTES = 512 * 1024 * 1024;

export const ENGINE_CONFIGURATION: EngineConfigurationDefinition = {
  settings: { execution: { renderPublicationTransferBudgetBytes: RENDER_TRANSFER_LIMIT_BYTES } },
};
