// 可读性量数工具（tools/readability.mjs）的纯计算部分：颜色换算、取样区域、量数、汇总、读写 PNG。
// 要浏览器的那一半（打开预览、截图）不在这里测，用 tools/readability/selfcheck.mjs 的合成图片和真截图上的示意图核。
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// @ts-expect-error 工具脚本是纯 .mjs，没有类型声明
import { decodePng, encodePng } from '../../../tools/lib/png-io.mjs';
// @ts-expect-error 同上
import { isNearWhite, lightness, rgbToLab, srgbToLinear } from '../../../tools/readability/color.mjs';
// @ts-expect-error 同上
import { FINE_STEP, fineDetail, measureItems, MIN_BODY_PIXELS, regionStats, screenStats } from '../../../tools/readability/measure.mjs';
// @ts-expect-error 同上
import { drawOverlay } from '../../../tools/readability/overlay.mjs';
// @ts-expect-error 同上
import { bodyRegion, GROUND_INNER, GROUND_OUTER, groundRing, keepOutRegion, pixelsOf } from '../../../tools/readability/regions.mjs';
// @ts-expect-error 同上
import { buildReport, compareMarkdown, reportMarkdown } from '../../../tools/readability/report.mjs';
// @ts-expect-error 同上
import { DEFAULT_SCENES, sceneQuery, SEED, SET_TITLES } from '../../../tools/readability/scenes.mjs';
// @ts-expect-error 同上
import { MOVE_LIMIT, settleItems } from '../../../tools/readability/settle.mjs';
// @ts-expect-error 同上
import { groupOf, markdownSummary, summarize, summarizeGroup, verdict } from '../../../tools/readability/summarize.mjs';

interface Image {
  width: number;
  height: number;
  data: Uint8Array;
}
type Rgb = readonly [number, number, number];

/** 一张纯色的图。 */
function solid(width: number, height: number, color: Rgb): Image {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([color[0], color[1], color[2], 255], i * 4);
  return { width, height, data };
}
function fillRect(image: Image, x0: number, y0: number, x1: number, y1: number, color: Rgb): void {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) image.data.set([color[0], color[1], color[2], 255], (y * image.width + x) * 4);
}
/** 一个站在 (fx, fy) 像素处、高 tall 像素的对象；1 米 = 40 像素宽、24 像素深（和 36 米镜头差不多的扁度）。 */
function standing(width: number, height: number, footX: number, footY: number, tall: number, extra: Record<string, unknown> = {}) {
  return {
    kind: 'fighter', id: 1, tier: 0, boss: false, ring: 1, radius: 0.5, dist: 36,
    fx: footX / width, fy: footY / height, hx: footX / width, hy: (footY - tall) / height, mx: 40 / width, mz: 24 / height,
    ...extra,
  };
}

describe('颜色换算：sRGB → L*', () => {
  it('黑是 0、白是 100、中灰 119 大约是 50', () => {
    expect(lightness(0, 0, 0)).toBeCloseTo(0, 6);
    expect(lightness(255, 255, 255)).toBeCloseTo(100, 3);
    expect(lightness(119, 119, 119)).toBeCloseTo(50.03, 1);
  });
  it('三原色对得上公开的参考值（D65）', () => {
    expect(rgbToLab(255, 0, 0).map((v: number) => Math.round(v * 10) / 10)).toEqual([53.2, 80.1, 67.2]);
    expect(rgbToLab(0, 255, 0).map((v: number) => Math.round(v * 10) / 10)).toEqual([87.7, -86.2, 83.2]);
    expect(rgbToLab(0, 0, 255).map((v: number) => Math.round(v * 10) / 10)).toEqual([32.3, 79.2, -107.9]);
  });
  it('越亮 L* 越大（单调），线性化在折点两边接得上', () => {
    let last = -1;
    for (let v = 0; v < 256; v++) {
      const l = lightness(v, v, v);
      expect(l).toBeGreaterThan(last);
      last = l;
    }
    expect(srgbToLinear(10)).toBeCloseTo(10 / 255 / 12.92, 9);
    expect(srgbToLinear(11)).toBeCloseTo(((11 / 255 + 0.055) / 1.055) ** 2.4, 9);
  });
  it('近白：又亮又没颜色才算', () => {
    expect(isNearWhite(rgbToLab(250, 250, 250))).toBe(true);
    expect(isNearWhite(rgbToLab(150, 150, 150))).toBe(false);
    // 很亮但很黄：不算白。
    expect(isNearWhite(rgbToLab(255, 240, 80))).toBe(false);
  });
});

describe('取样区域', () => {
  const W = 400, H = 300;
  it('身体是脚到头中间的一条窄条，不碰脚边和头顶', () => {
    const item = standing(W, H, 200, 200, 100);
    const pixels: number[] = pixelsOf(bodyRegion(item, W, H), W, H);
    const xs = pixels.map((p) => p % W), ys = pixels.map((p) => Math.floor(p / W));
    // 半宽 = 0.5 米 × 0.42 × 40 像素 = 8.4 像素。
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(191);
    expect(Math.max(...xs)).toBeLessThanOrEqual(208);
    // 沿脚 → 头取 28%～86%：y 从 200 - 86 到 200 - 28。
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(113);
    expect(Math.max(...ys)).toBeLessThanOrEqual(172);
    expect(pixels.length).toBeGreaterThan(800);
  });
  it('地面是脚下一圈扁的环：横着宽、竖着窄，里外半径按米算', () => {
    const item = standing(W, H, 200, 200, 100);
    const ring = groundRing(item, W, H), inner = 0.5 + GROUND_INNER, outer = 0.5 + GROUND_OUTER;
    // 正右方：1 米 40 像素。
    expect(ring.has(200 + Math.round(inner * 40) + 2, 200)).toBe(true);
    expect(ring.has(200 + Math.round(inner * 40) - 3, 200)).toBe(false);
    expect(ring.has(200 + Math.round(outer * 40) + 2, 200)).toBe(false);
    // 正下方：1 米 24 像素。
    expect(ring.has(200, 200 + Math.round(outer * 24) - 3)).toBe(true);
    expect(ring.has(200, 200 + Math.round(outer * 24) + 2)).toBe(false);
  });
  it('量地面时让开所有对象的身体（包括它自己），出了画面的不要', () => {
    const me = standing(W, H, 200, 200, 100), other = standing(W, H, 270, 205, 100, { id: 2 });
    const ring = groundRing(me, W, H);
    const all: number[] = pixelsOf(ring, W, H), kept: number[] = pixelsOf(ring, W, H, [keepOutRegion(me, W, H), keepOutRegion(other, W, H)]);
    expect(kept.length).toBeLessThan(all.length);
    const blocked = keepOutRegion(other, W, H);
    for (const p of kept) expect(blocked.has(p % W, Math.floor(p / W))).toBe(false);
    // 贴着画面边的对象：圈有一半在外面，只留里面的。
    const edge = standing(W, H, 5, 200, 100);
    for (const p of pixelsOf(groundRing(edge, W, H), W, H) as number[]) expect(p % W).toBeLessThan(W);
  });
});

describe('量数：身体比地面亮多少', () => {
  const W = 400, H = 300;
  const GROUND: Rgb = [90, 100, 70], BODY: Rgb = [150, 140, 130];
  it('纯色地面上一个纯色的人：差值就是两种颜色的 L* 之差，地面起伏是 0', () => {
    const image = solid(W, H, GROUND);
    fillRect(image, 188, 95, 212, 205, BODY);
    const [r] = measureItems(image, [standing(W, H, 200, 200, 100)]);
    const want = lightness(...BODY) - lightness(...GROUND);
    expect(r.ok).toBe(true);
    expect(r.delta).toBeCloseTo(want, 1);
    expect(r.bodyL).toBeCloseTo(lightness(...BODY), 1);
    expect(r.groundL).toBeCloseTo(lightness(...GROUND), 1);
    expect(r.groundStd).toBe(0);
    expect(r.nearWhite).toBe(0);
    // 身体和地面的色差超过“跳出来”的门槛（20），整条都算；换一个只比地面亮一点点的身体就一个都不算。
    expect(r.pop).toBe(1);
    fillRect(image, 188, 95, 212, 205, [100, 110, 80]);
    const [faint] = measureItems(image, [standing(W, H, 200, 200, 100)]);
    expect(faint.pop).toBe(0);
    expect(faint.delta).toBeGreaterThan(0);
    expect(faint.delta).toBeLessThan(8);
  });
  it('比地面暗的量出来是负数', () => {
    const image = solid(W, H, [140, 140, 120]);
    fillRect(image, 188, 95, 212, 205, [40, 40, 40]);
    const [r] = measureItems(image, [standing(W, H, 200, 200, 100)]);
    expect(r.delta).toBeLessThan(-30);
    expect(verdict(r.delta)).toBe('比地面暗');
  });
  it('地面有明暗（棋盘格）时起伏量得出来，平均亮度在两种格子中间', () => {
    const image = solid(W, H, GROUND);
    const dark: Rgb = [60, 70, 40];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if ((Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0) image.data.set(dark, (y * W + x) * 4);
    fillRect(image, 188, 95, 212, 205, BODY);
    const [r] = measureItems(image, [standing(W, H, 200, 200, 100)]);
    const a = lightness(...GROUND), b = lightness(...dark);
    expect(r.groundL).toBeGreaterThan(Math.min(a, b));
    expect(r.groundL).toBeLessThan(Math.max(a, b));
    // 两种格子各一半：标准差 = 两者之差的一半。
    expect(r.groundStd).toBeCloseTo(Math.abs(a - b) / 2, 0);
  });
  it('细碎纹理：平地是 0；细条纹量得出来；一大块影子几乎不算', () => {
    const flat = solid(W, H, GROUND);
    expect(measureItems(flat, [standing(W, H, 200, 200, 100)])[0].groundFine).toBe(0);
    // 竖条纹，一条正好 FINE_STEP 个像素宽：左右邻居在另一种颜色上、上下邻居在同一种颜色上，每个像素都差“两色之差的一半”。
    const dark: Rgb = [60, 70, 40], striped = solid(W, H, GROUND);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (Math.floor(x / FINE_STEP) % 2 === 0) striped.data.set(dark, (y * W + x) * 4);
    const all = Array.from({ length: W * H }, (_, i) => i);
    const gap = Math.abs(lightness(...GROUND) - lightness(...dark));
    expect(fineDetail(striped, all)).toBeCloseTo(gap / 2, 6);
    expect(measureItems(striped, [standing(W, H, 200, 200, 100)])[0].groundFine).toBeCloseTo(gap / 2, 1);
    // 左半边整块压暗（像一片影子）：明暗起伏很大，细碎纹理却很小。
    const shaded = solid(W, H, GROUND);
    fillRect(shaded, 0, 0, 200, H, dark);
    const [r] = measureItems(shaded, [standing(W, H, 200, 200, 100)]);
    expect(r.groundStd).toBeGreaterThan(gap / 2 - 1);
    expect(r.groundFine).toBeLessThan(r.groundStd / 4);
    // 一个邻居都凑不齐（只有零星几个像素）时是 0，不报错。
    expect(fineDetail(striped, [0, 5, 999])).toBe(0);
  });
  it('旁边站着别人：他的身体不混进我脚下的地面', () => {
    const image = solid(W, H, GROUND);
    fillRect(image, 188, 95, 212, 205, BODY);
    // 邻居是一块刺眼的白，就站在我的取样圈里。
    fillRect(image, 255, 85, 285, 215, [255, 255, 255]);
    const [mine] = measureItems(image, [standing(W, H, 200, 200, 100), standing(W, H, 270, 205, 100, { id: 2 })]);
    expect(mine.groundL).toBeCloseTo(lightness(...GROUND), 1);
    expect(mine.groundStd).toBe(0);
  });
  it('太小的、地面被挡光的不算数，并说明原因', () => {
    const image = solid(W, H, GROUND);
    const tiny = standing(W, H, 200, 200, 3, { radius: 0.02 });
    const [r] = measureItems(image, [tiny]);
    expect(pixelsOf(bodyRegion(tiny, W, H), W, H).length).toBeLessThan(MIN_BODY_PIXELS);
    expect(r.ok).toBe(false);
    expect(r.why).toContain('太小');
    // 一个巨大的邻居把我的圈几乎全挡了。
    const giant = standing(W, H, 200, 290, 280, { id: 2, radius: 6 });
    const [blocked] = measureItems(image, [standing(W, H, 200, 200, 100), giant]);
    expect(blocked.ok).toBe(false);
    expect(blocked.why).toContain('挡');
  });
  it('整屏：平均亮度、近白比例', () => {
    expect(screenStats(solid(40, 20, [255, 255, 255]))).toEqual({ luma: 255, meanL: 100, nearWhite: 1 });
    const half = solid(40, 20, [0, 0, 0]);
    fillRect(half, 0, 0, 20, 20, [255, 255, 255]);
    const s = screenStats(half, 1);
    expect(s.luma).toBeCloseTo(127.5, 1);
    expect(s.nearWhite).toBe(0.5);
    expect(regionStats(half, [0, 39]).meanL).toBeCloseTo(50, 3);
  });
  it('示意图：只在取样的地方动了像素，原图不变', () => {
    const image = solid(W, H, GROUND);
    const results = measureItems(image, [standing(W, H, 200, 200, 100)]);
    const marked = drawOverlay(image, results);
    expect(image.data.every((v, i) => v === (i % 4 === 3 ? 255 : GROUND[i % 4]))).toBe(true);
    let changed = 0;
    for (let i = 0; i < W * H; i++) if (marked.data[i * 4] !== GROUND[0] || marked.data[i * 4 + 1] !== GROUND[1]) changed += 1;
    expect(changed).toBeGreaterThan(200);
    // 远离对象的角落没动。
    expect([...marked.data.subarray(0, 3)]).toEqual([...GROUND]);
  });
});

describe('截图前后的位置合成一份', () => {
  it('没动的取中间，挪动超过门槛的标成正在走动，只在一份里出现的不要', () => {
    const still = { kind: 'monster', id: 3, fx: 0.5, fy: 0.5, hx: 0.5, hy: 0.4 };
    const walker = { kind: 'fighter', id: 1, fx: 0.2, fy: 0.5, hx: 0.2, hy: 0.4 };
    const before = { items: [still, walker, { kind: 'loot', id: 9, fx: 0.1, fy: 0.1, hx: 0.1, hy: 0.05 }] };
    const after = { items: [{ ...still, fx: 0.5005 }, { ...walker, fx: 0.21, hx: 0.21 }] };
    const settled = settleItems(before, after, 1000, 1000);
    expect(settled.map((s: { id: number }) => s.id)).toEqual([3, 1]);
    expect(settled[0].moved).toBe(false);
    expect(settled[0].fx).toBeCloseTo(0.50025, 6);
    expect(settled[1].moved).toBe(true);
    expect(settled[1].shift).toBeGreaterThan(MOVE_LIMIT);
    expect(settleItems(null, after, 1000, 1000)).toEqual([]);
  });
});

describe('汇总和报告', () => {
  const item = (kind: string, ring: number, delta: number, extra: Record<string, unknown> = {}) => ({
    kind, id: 0, tier: 0, boss: false, ring, ok: true, moved: false, delta, bodyL: 40 + delta, groundL: 40, groundStd: 3, groundFine: 0.8, pop: 0.5, nearWhite: 0, ...extra,
  });
  it('分组：主角、其他战士、各档怪、首领、掉落物各一行', () => {
    expect(groupOf(item('self', 0, 1))).toBe('主角');
    expect(groupOf(item('fighter', 0, 1))).toBe('其他战士');
    expect(groupOf(item('monster', 0, 1, { tier: 2 }))).toBe('2 档怪·荒牙狼');
    expect(groupOf(item('monster', 0, 1, { tier: 6, boss: true }))).toBe('首领古龙');
    expect(groupOf(item('loot', 0, 1))).toBe('掉落·散件');
    expect(groupOf(item('bag', 0, 1))).toBe('掉落·遗物');
  });
  it('一组的平均、最小、最大；走动的和取样不够的不算', () => {
    const s = summarizeGroup([item('fighter', 0, 6), item('fighter', 0, 12), item('fighter', 0, 99, { moved: true }), item('fighter', 0, 99, { ok: false })]);
    expect(s).toMatchObject({ count: 2, skipped: 2, delta: 9, contrast: 9, deltaMin: 6, deltaMax: 12, darker: 0 });
    // 一个比地面亮 10 级、一个暗 10 级：平均差是 0，但“和地面差多少”是 10。
    expect(summarizeGroup([item('monster', 0, 10), item('monster', 0, -10)])).toMatchObject({ delta: 0, contrast: 10, darker: 1 });
    expect(summarizeGroup([]).count).toBe(0);
  });
  it('判词：8～14 达标', () => {
    expect([verdict(-1), verdict(5), verdict(8), verdict(14), verdict(15), verdict(Number.NaN)]).toEqual(['比地面暗', '偏低', '达标', '达标', '偏高', '没量到']);
  });
  it('按环带分列，行的先后固定；表里写明量了几个和判词', () => {
    const results = [item('monster', 2, 3, { tier: 3 }), item('self', 0, 10), item('self', 1, 20), item('loot', 3, 30), item('monster', 0, -4, { tier: 1 })];
    const summary = summarize(results);
    expect(summary.table.map((r: { name: string }) => r.name)).toEqual(['主角', '1 档怪·棘妖', '3 档怪·灰疤兽人', '掉落·散件']);
    expect(summary.table[0].rings.map((r: { count: number }) => r.count)).toEqual([1, 1, 0, 0]);
    expect(summary.table[0].all.delta).toBe(15);
    expect(summary.ground.map((g: { count: number }) => g.count)).toEqual([2, 1, 1, 1]);
    const md = markdownSummary(summary, '测试表');
    expect(md).toContain('| 主角 | +10.0（1 个，10.0～10.0） | +20.0（1 个，20.0～20.0） 偏高 | — | — |');
    expect(md).toContain('-4.0（1 个，-4.0～-4.0） 比地面暗');
    expect(md).toContain('地面明暗起伏');
    expect(md).toContain('| 地面细碎纹理（隔几个像素的明暗差，L* 级，各取样圈的中位数） | 0.80 | 0.80 | 0.80 | 0.80 |');
    expect(md).toContain('| 主角 | 10.0 级 / 50% | 20.0 级 / 50% | — | — | 15.0 级 / 50% |');
  });
  it('整份报告和改前改后对比都能出', () => {
    const record = (delta: number) => ({
      id: 'ring0-d36', set: 'default', note: '古林', query: 'q', t: 10, distance: 36, measured: 1, skipped: 0, problems: [],
      screenSeen: { luma: 80, meanL: 30, nearWhite: 0.01 }, screenClean: { luma: 78, meanL: 29, nearWhite: 0.005 }, items: [item('self', 0, delta)],
    });
    const meta = { url: 'http://x', seed: SEED, width: 1920, height: 1080, when: 'now' };
    const before = buildReport([record(9)], meta), after = buildReport([record(11), { id: 'bad', set: 'default', note: '', query: 'q', error: '打不开', items: [] }], meta);
    const md = reportMarkdown(after);
    expect(md).toContain(SET_TITLES.default);
    expect(md).toContain('| ring0-d36 | 古林 | 10 | 36 米 | 80.0 / 78.0 | 1.00% / 0.50% | 1 | 0 |');
    expect(md).toContain('失败：打不开');
    expect(compareMarkdown(before, after)).toContain('| 主角 | +9.0 → +11.0 | — | — | — | +9.0 → +11.0 |');
  });
  it('默认的场景清单：四个环带都有默认镜头和最远镜头，编号不重复，网址都带固定种子和 probe=1', () => {
    const ids = DEFAULT_SCENES.map((s: { id: string }) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const set of ['default', 'far']) expect(DEFAULT_SCENES.filter((s: { set: string }) => s.set === set).length).toBe(4);
    for (const s of DEFAULT_SCENES) {
      expect(sceneQuery(s)).toMatch(new RegExp(`&seed=${SEED}&probe=1$`));
      expect(SET_TITLES[s.set]).toBeTypeOf('string');
    }
    expect(DEFAULT_SCENES.filter((s: { set: string }) => s.set === 'default').map((s: { query: string }) => s.query)).toEqual([1, 2, 3, 4].map((n) => `showcase=${n}&dist=36`));
  });
});

describe('读写 PNG', () => {
  it('写出去再读回来，像素一样', () => {
    const image = solid(7, 5, [10, 200, 30]);
    fillRect(image, 2, 1, 5, 4, [250, 3, 77]);
    const back = decodePng(encodePng(image));
    expect(back.width).toBe(7);
    expect(back.height).toBe(5);
    expect([...back.data]).toEqual([...image.data]);
  });
  it('五种行滤波都解得对（截图工具写出来的 PNG 每行会挑不同的滤波）', () => {
    const W = 6, H = 5, C = 4;
    const pixels = new Uint8Array(W * H * C);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 37 + (i >> 3) * 11) & 255;
    const at = (x: number, y: number, c: number) => (x < 0 || y < 0 ? 0 : pixels[(y * W + x) * C + c]!);
    const paeth = (a: number, b: number, c: number) => {
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    };
    const raw = Buffer.alloc((W * C + 1) * H);
    for (let y = 0; y < H; y++) {
      raw[y * (W * C + 1)] = y;
      for (let x = 0; x < W; x++) {
        for (let c = 0; c < C; c++) {
          const a = at(x - 1, y, c), b = at(x, y - 1, c), d = at(x - 1, y - 1, c);
          const predict = [0, a, b, (a + b) >> 1, paeth(a, b, d)][y]!;
          raw[y * (W * C + 1) + 1 + x * C + c] = (at(x, y, c) - predict) & 255;
        }
      }
    }
    const chunk = (type: string, body: Buffer) => {
      const out = Buffer.alloc(12 + body.length);
      out.writeUInt32BE(body.length, 0);
      out.write(type, 4, 'latin1');
      body.copy(out, 8);
      return out; // 校验码解码时不查，留 0。
    };
    const head = Buffer.alloc(13);
    head.writeUInt32BE(W, 0);
    head.writeUInt32BE(H, 4);
    head[8] = 8;
    head[9] = 6;
    const file = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    expect([...decodePng(file).data]).toEqual([...pixels]);
  });
  it('不是 PNG、格式不支持的直接报错', () => {
    expect(() => decodePng(Buffer.from('hello world!'))).toThrow('不是 PNG');
  });
});
