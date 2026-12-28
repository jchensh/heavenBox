/**
 * “第一次露面”的预备（2026-12-28，制作人试玩报的：往中心走时整个画面定住一两秒，血条还在动）。
 *
 * 为什么会卡：引擎画一帧之前要把画面里每样东西的着色器编好、贴图搬上显卡；只要有一样没好，整帧都扣住不画，一直等到好为止。
 * 游戏和界面（血条、名字）照常在走，所以看起来像“界面和人分离”。从出生点走到王座，会接连第一次看见废堡的松树和石墙、王座的石构件、
 * 山顶的体积热雾，每样卡 0.3～1.2 秒（无界面 Chrome、RTX 2060 实测；机器忙的时候更久）。
 *
 * 办法：开局选职业、加载的时候就让它们先露一次面——在镜头脚下的地里放一个看不见的小样，着色器和贴图就提前备好了，之后走到哪都不用等。
 *  - 环境摆设（env-instances.ts）：每种摆设的实例里多带一个缩得很小、埋在地里的实例，不多占实体；
 *  - 体积热雾（throne-mood.ts）：开头一小段时间在镜头旁边放一团淡到看不见的雾，之后收掉；
 *  - 怪物模型：早就有了，见 model-monster-layer.ts 的 warmFlash。
 *
 * 以后加新的东西（新材质、新套件、新的光影），只要它不是一开局就在画面里，就要在这里想办法让它先露一次面，
 * 并用 .shots 里那种“从出生点一路走到中心、量每一帧间隔”的办法核一遍。
 */

/** 小样缩到多小、埋在地下多深（米）：在镜头的视野里，但被地面挡得严严实实。 */
export const SAMPLE_SCALE = 0.02;
export const SAMPLE_DEPTH = 4;

/** 小样放哪：(x, 地面高度, z)。 */
export type SampleSpot = readonly [number, number, number];

/** 小样的实例矩阵（列优先，只缩小、不转）。 */
export function sampleMatrix([x, y, z]: SampleSpot): number[] {
  const s = SAMPLE_SCALE;
  return [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y - SAMPLE_DEPTH, z, 1];
}

/** 一批实例矩阵后面接上一个小样；不给位置就原样返回。 */
export function withSample(transforms: Float32Array, spot: SampleSpot | null): Float32Array {
  if (spot === null) return transforms;
  const out = new Float32Array(transforms.length + 16);
  out.set(transforms);
  out.set(sampleMatrix(spot), transforms.length);
  return out;
}
