/**
 * 金样测试：代码拼的占位场景（树 / 石头 / 废墟、整张地图的摆设块和装饰块、龙眠王座地标的各个构件）现在的输出，
 * 逐顶点、逐颜色分量、逐索引都和样本文件（scenery-golden.baseline.json）一样。
 *
 * 样本是 2026-12-21 在“环境套件读美术模型”这项改动动手之前录的（当时 scenery.ts / landmark.ts / ground-decor.ts 一个字都没改）。
 * 约定：一个环境套件都没到货时，画面必须和改动之前完全一样——以后重构这几个占位文件（加接管表、拆构件、拆“规划 / 绘制”两步）都靠这条守着。
 *
 * 这里故意没有“重新录制”的开关。真的要改占位模型的样子（那是另一件事，要看截图），请：
 * 临时写一个只跑一次的小测试，调 scenery-golden-scenes.ts 的 goldenFingerprints() 把结果写回样本文件，录完删掉那个小测试，
 * 并在提交说明里写清楚哪些指纹变了、为什么。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { goldenFingerprints, GOLDEN_SEEDS } from './scenery-golden-scenes.ts';

const baseline = JSON.parse(readFileSync('assets/game/__tests__/scenery-golden.baseline.json', 'utf8')) as Record<string, string>;

describe('占位场景的输出和样本逐位相同', () => {
  const now = goldenFingerprints();

  it('样本的范围：三种障碍 × 三个环带 × 三个半径 × 三个随机量 × 两个位置（162 条），地标 4 个构件 + 5 个实体，两张地图各 16 块装饰 + 32 个场景实体', () => {
    const keys = Object.keys(baseline);
    expect(keys.filter((k) => /^(tree|rock|ruin)\//.test(k))).toHaveLength(3 * 3 * 3 * 3 * 2);
    expect(keys.filter((k) => /^landmark\/(dais|groundGlow|throne|throneGlow)$/.test(k))).toHaveLength(4);
    expect(baseline['landmark/entities']).toBe('5');
    for (const seed of GOLDEN_SEEDS) {
      expect(keys.filter((k) => k.startsWith(`decor/seed${seed}/block`))).toHaveLength(16);
      // 摆设 16 块 + 装饰 16 块，每块一个实体。
      expect(baseline[`scenery/seed${seed}/entities`]).toBe('32');
      expect(keys.filter((k) => k.startsWith(`scenery/seed${seed}/entity`))).toHaveLength(32);
    }
    // 指纹之间互不相同的至少有这么多（不是一堆一样的空网格）：单个障碍 162 条里没有重复。
    const props = keys.filter((k) => /^(tree|rock|ruin)\//.test(k)).map((k) => baseline[k]);
    expect(new Set(props).size).toBe(props.length);
  });

  it('单个障碍（addTree / addRock / addRuin）', () => {
    for (const key of Object.keys(baseline).filter((k) => /^(tree|rock|ruin)\//.test(k))) expect(`${key} = ${now[key]}`).toBe(`${key} = ${baseline[key]}`);
  });

  it('地标的构件（buildDais / buildGroundGlow / buildThrone / buildThroneGlow）和 createLandmark 建出来的 5 个实体', () => {
    for (const key of Object.keys(baseline).filter((k) => k.startsWith('landmark/'))) expect(`${key} = ${now[key]}`).toBe(`${key} = ${baseline[key]}`);
  });

  it('地面装饰（buildDecorKits，两张地图各 16 块）', () => {
    for (const key of Object.keys(baseline).filter((k) => k.startsWith('decor/'))) expect(`${key} = ${now[key]}`).toBe(`${key} = ${baseline[key]}`);
  });

  it('整张地图（createScenery 不带接管表）：实体个数、每个实体的网格、影子、材质', () => {
    for (const key of Object.keys(baseline).filter((k) => k.startsWith('scenery/'))) expect(`${key} = ${now[key]}`).toBe(`${key} = ${baseline[key]}`);
  });

  it('现在算出来的条目和样本一一对应（没有多出来的，也没有少的）', () => {
    expect(Object.keys(now)).toEqual(Object.keys(baseline));
  });
});
