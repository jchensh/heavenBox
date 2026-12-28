// 量数（纯计算）：一张截图（RGBA 像素）+ 这一帧各对象在屏幕的哪里 → 每个对象“身体多亮、脚下的地面多亮、差多少”，以及整屏的亮度。
// 图片格式：{ width, height, data }，data 是按行排的 RGBA（每个通道 0～255），和 tools/lib/png-io.mjs 解出来的一样。
import { isNearWhite, lightness, rgbToLab } from './color.mjs';
import { bodyRegion, groundRing, keepOutRegion, pixelsOf } from './regions.mjs';

/** 取样太少就不算数：身体至少这么多像素；地面那一圈至少这么多像素，而且挖掉别人以后至少还剩这么大比例。 */
export const MIN_BODY_PIXELS = 12;
export const MIN_GROUND_PIXELS = 60;
export const MIN_GROUND_KEPT = 0.2;
/** “跳出来”的门槛：身体上的一个像素和地面平均色差（Lab 里的距离）超过这么多，就算一眼分得开。 */
export const POP_DELTA = 20;

/** 量“细碎纹理”时和隔几个像素的邻居比（1920 宽、36 米镜头下 4 个像素大约是地上 7 厘米）。 */
export const FINE_STEP = 4;

const round2 = (v) => Math.round(v * 100) / 100;

/**
 * 细碎纹理：每个取样像素的亮度，和它上下左右各隔 FINE_STEP 个像素的四个邻居的平均亮度差多少，取均方根（L* 级）。
 * 大块的影子、整片的深浅渐变几乎不影响它（只有影子的边会算进去一点）；草叶、石缝、砂粒这种几个像素大小的明暗才会让它变大。
 * 邻居也必须在取样像素里（不拿旁边的身体当邻居）；四个邻居不齐的像素不算。一个都算不了时返回 0。
 */
export function fineDetail(image, pixels) {
  const { width, data } = image, inside = new Set(pixels), light = new Map();
  const at = (p) => {
    let v = light.get(p);
    if (v === undefined) {
      v = lightness(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]);
      light.set(p, v);
    }
    return v;
  };
  let sum = 0, n = 0;
  for (const p of pixels) {
    const x = p % width;
    if (x < FINE_STEP || x >= width - FINE_STEP) continue;
    const left = p - FINE_STEP, right = p + FINE_STEP, up = p - FINE_STEP * width, down = p + FINE_STEP * width;
    if (!inside.has(left) || !inside.has(right) || !inside.has(up) || !inside.has(down)) continue;
    const d = at(p) - (at(left) + at(right) + at(up) + at(down)) / 4;
    sum += d * d;
    n += 1;
  }
  return n === 0 ? 0 : Math.sqrt(sum / n);
}

/** 一组像素的平均 L*、L* 的标准差、平均 Lab、近白比例。 */
export function regionStats(image, pixels) {
  const lab = [0, 0, 0], d = image.data;
  let sumL = 0, sumL2 = 0, sumA = 0, sumB = 0, white = 0;
  for (const p of pixels) {
    rgbToLab(d[p * 4], d[p * 4 + 1], d[p * 4 + 2], lab);
    sumL += lab[0];
    sumL2 += lab[0] * lab[0];
    sumA += lab[1];
    sumB += lab[2];
    if (isNearWhite(lab)) white += 1;
  }
  const n = pixels.length || 1, meanL = sumL / n;
  return { count: pixels.length, meanL, stdL: Math.sqrt(Math.max(0, sumL2 / n - meanL * meanL)), meanA: sumA / n, meanB: sumB / n, nearWhite: white / n };
}

/**
 * 量一张图里的所有对象。items = ProbeItem 数组（可以多带字段，原样带到结果里）。
 * 每个结果：bodyL / groundL / delta（身体比地面亮多少级，负数 = 比地面暗）/ groundStd（脚下地面自己的明暗起伏，含影子和深浅渐变）/
 *           groundFine（脚下地面的细碎纹理，见 fineDetail）/
 *           pop（身体上有多大比例的像素和地面色差超过 POP_DELTA）/ nearWhite（身体上近白像素的比例）/
 *           ok（取样够不够）和 why（不够的原因）。bodyPixels / groundPixels 是取了哪些像素，画示意图用。
 */
export function measureItems(image, items) {
  const { width, height } = image;
  const keepOuts = items.map((item) => keepOutRegion(item, width, height));
  return items.map((item) => {
    const bodyPixels = pixelsOf(bodyRegion(item, width, height), width, height);
    const ring = groundRing(item, width, height);
    const ringAll = pixelsOf(ring, width, height);
    const groundPixels = pixelsOf(ring, width, height, keepOuts);
    const result = { ...item, ok: true, why: '', bodyPixels, groundPixels };
    if (bodyPixels.length < MIN_BODY_PIXELS) return { ...result, ok: false, why: '身体在画面上太小' };
    if (groundPixels.length < MIN_GROUND_PIXELS || groundPixels.length < ringAll.length * MIN_GROUND_KEPT) return { ...result, ok: false, why: '脚下的地面被别的对象挡掉太多' };
    const body = regionStats(image, bodyPixels), ground = regionStats(image, groundPixels);
    const d = image.data, lab = [0, 0, 0];
    let pop = 0;
    for (const p of bodyPixels) {
      rgbToLab(d[p * 4], d[p * 4 + 1], d[p * 4 + 2], lab);
      if (Math.hypot(lab[0] - ground.meanL, lab[1] - ground.meanA, lab[2] - ground.meanB) > POP_DELTA) pop += 1;
    }
    return {
      ...result,
      bodyL: round2(body.meanL), groundL: round2(ground.meanL), delta: round2(body.meanL - ground.meanL), groundStd: round2(ground.stdL),
      groundFine: round2(fineDetail(image, groundPixels)),
      pop: round2(pop / bodyPixels.length), nearWhite: round2(body.nearWhite),
    };
  });
}

/**
 * 整屏：平均亮度（和 RTS 那边同一个算法：先求整屏平均颜色，再按 0.2126 / 0.7152 / 0.0722 加权，0～255）、平均 L*、近白像素比例。
 * step = 每隔几个像素取一个（整屏两百万像素没必要全算）。
 */
export function screenStats(image, step = 2) {
  const { width, height, data } = image, lab = [0, 0, 0];
  let r = 0, g = 0, b = 0, sumL = 0, white = 0, n = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const k = (y * width + x) * 4;
      r += data[k];
      g += data[k + 1];
      b += data[k + 2];
      rgbToLab(data[k], data[k + 1], data[k + 2], lab);
      sumL += lab[0];
      if (isNearWhite(lab)) white += 1;
      n += 1;
    }
  }
  n = n || 1;
  return { luma: round2((0.2126 * r + 0.7152 * g + 0.0722 * b) / n), meanL: round2(sumL / n), nearWhite: Math.round((white / n) * 10000) / 10000 };
}

export { lightness };
