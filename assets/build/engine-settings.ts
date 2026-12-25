/**
 * 交给引擎的启动设置：构建时由 build-cache.pack.ts 递给引擎，写进生成的启动代码。
 *
 * renderPublicationTransferBudgetBytes：一次最多能把多少数据“搬”给画图的那个线程，引擎默认 256 MiB。
 *
 * 为什么要改：模型的贴图第一次上场时，要把没压缩的原图整张搬过去（一张 2048 见方的图 16 MiB，和 glb 里压缩后的大小无关）。
 * 平时一帧搬一点，不会超；但画图线程忙着编材质的那一两秒里，引擎会先不画、只推进游戏，这期间到的模型全攒着，等它空出来一次搬完。
 * 2026-12-22 废堡、原野、王座三个套件入库后，四个环境套件加上巨龙、荆棘怪正好攒到一起，一次要搬 268 MiB，超了默认的上限，
 * 游戏直接停掉（控制台报 render-publication-invalid … above renderPublicationTransferBudgetBytes）。
 * 让套件一帧接一个也躲不开：不画的那几帧照样攒在一起（试过，照样停）。
 *
 * 为什么原来是 640 MiB：狼、兽人、龙裔、禁卫到货后，全部模型的贴图摊开是 399 MiB，其余的东西（网格、着色器、占位模型）180 MiB，
 * 就算从开局到加载完的东西一次全搬也是 579 MiB，放得下。平时远没有这么多：2026-12-22 在浏览器里逐次数过，一次最多的在 245～267 MiB
 *（四个环境套件换上的那一下），“还在路上的 + 这一次”最多见过 386 MiB——攒多少全看那一刻画图线程忙不忙，换台慢机器会更多，所以按最坏的算。
 *（原来是 512 MiB，那时贴图 339 MiB、其余按 150 算；四种新怪加了 60 MiB 就不够了。）
 *
 * 四个职业的装束（2026-12-25）：每个职业一套 1024 见方的底色 / 法线 / ORM，4 × 12 = 48 MiB，贴图从 399 变成 447；网格按上限算每人 0.6 MiB，8 个人 5 MiB。
 * 加上原来的 180 是 632 MiB；职业技能的特效总图（assets/fx/class-fx.png，2048 × 1536）又是 12 MiB，一次全搬就是 644 MiB，超了 640，所以调到 768，留 124 MiB。
 *
 * 调高它要付出什么：它只是“一次最多搬多少”的上限，引擎只在搬之前拿它比一下，不会按它预先占内存，也不改变画面；同一台机器上调高前后搬的东西一样多。
 * 显存花在贴图本身：摊开的 459 MiB 全部上场以后要常驻（再加逐级缩小的那几层，约 610 MiB），和这个上限无关，想省只能把贴图做小。
 * 以后再加模型，__tests__/engine-settings.test.ts 会拿真实文件重新算这笔账，快不够时先红——那时更该先想想贴图是不是该做小一点，而不是接着往上调
 *（最大的三个：战士 111 MiB、古龙和王座各 64 MiB）。
 */
import type { EngineConfigurationDefinition } from '@forgeax/engine/app/configuration';

/** 一次搬运的上限（字节）。 */
export const RENDER_TRANSFER_LIMIT_BYTES = 768 * 1024 * 1024;

/** 画布倍数的上限：真正画多少由 assets/ui/canvas-sharpness.ts 按屏幕的真实像素封顶。1.5 够 125% 和 150% 缩放画满；更密的屏只画到 1.5 倍，免得太慢。 */
export const CANVAS_PIXEL_RATIO = 1.5;

export const ENGINE_CONFIGURATION: EngineConfigurationDefinition = {
  settings: { presentation: { canvasPixelRatio: CANVAS_PIXEL_RATIO }, execution: { renderPublicationTransferBudgetBytes: RENDER_TRANSFER_LIMIT_BYTES } },
  // 两类画质单独降档，给王座山顶的光影腾出时间（2026-12-24，在 2560×1440 的 RTX 2060 上量的），其余都是最高档：
  //  - 体积雾：画面分成 16 像素一格来算（默认 4 像素），俯视镜头下看不出区别；
  //  - 环境遮蔽（墙根、脚下的暗角）：采样少一档。
  quality: { base: { kind: 'device-default' }, groups: { volumetrics: 'low', ambientOcclusion: 'medium' } },
};
