/**
 * “改前样本”对照：品质色 / 队伍色的每个使用点，实体“最终乘出来的样子”必须和重构前逐位相同。
 *
 * 背景：为了省材质，光柱 / 光环 / 刀光的品质色、战士的队伍色和装备金属色从“每种颜色一个材质”改成“一个白材质 + 带颜色的网格”。
 * 着色器里底色 = 材质底色 × 贴图 × 顶点色，所以只要“材质底色 × 顶点色”逐顶点逐位不变、材质的其余参数不变，画面就不变。
 * 样本文件 look-parity.baseline.json 是在重构前的代码上、用 look-scenes.ts + effective-look.ts 录下来的（每个材质位一行：
 * look = 乘积的指纹，material = 材质除底色 / 自发光以外全部内容的指纹，geometry = 形状的指纹，first = 第一个顶点乘出来的颜色，emissive = 自发光）。
 * 这里把同样的场景再摆一遍，逐条比对。比的是值，不比句柄。
 *
 * 样本不许跟着代码改：对不上就是画面变了，要改的是代码。这里没有“重新录制”的开关。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { heroTintCompare, setHeroTintCompare } from '../model-hero-layer.ts';
import { VertexTintBook } from '../model-vertex-tint.ts';
import { recordEffectLooks, recordHeroLooks, type LookRecords } from './look-scenes.ts';
import { setSelfLook } from '../self-look.ts';

// 这个文件核对的是染色规则本身：关掉主角的放大和提亮，0 号和别人一样（那一层在 hero-warrior.test.ts 里测）。
setSelfLook(false);

const baseline = JSON.parse(readFileSync('assets/game/__tests__/look-parity.baseline.json', 'utf8')) as { effects: LookRecords; hero: LookRecords };

/** 逐条比，对不上时报出是哪个标签（整块 toEqual 的差异太长，看不出是谁）。 */
function compare(actual: LookRecords, expected: LookRecords): void {
  expect(Object.keys(actual.looks).sort()).toEqual(Object.keys(expected.looks).sort());
  for (const label of Object.keys(expected.looks)) expect({ label, slots: actual.looks[label] }).toEqual({ label, slots: expected.looks[label] });
  expect(actual.materials).toEqual(expected.materials);
}

describe('改前样本：颜色搬进网格以后，每个使用点乘出来的样子不变', () => {
  it('光效：散件光柱和图标、遗物光环和宝石、战力光环、升级光柱 / 地面光环 / 冲击环、刀光、首领出场和预兆、搜刮圈', () => {
    const actual = recordEffectLooks();
    // 样本本身够不够数：4 部位 × 8 档散件的光柱和图标就有 64 条。
    expect(Object.keys(baseline.effects.looks).length).toBeGreaterThan(180);
    compare(actual, baseline.effects);
  });

  it('战士：8 个人的队伍布和身体；穿 0～6 档和烬冠时四件装备的金属位和镶边位', async () => {
    const actual = await recordHeroLooks();
    expect(Object.keys(baseline.hero.looks).length).toBeGreaterThan(100);
    compare(actual, baseline.hero);
  });

  it('退路：顶点色的网格一份都建不出来时，战士整个退回材质染色——乘出来的样子仍然和样本逐位相同（只是多占材质），控制台只警告一次', async () => {
    // 让登记处“建带色网格”这一步每次都失败（真机上对应的情况：网格数据读不出来）。
    const build = vi.spyOn(VertexTintBook.prototype as unknown as { build: () => unknown }, 'build').mockReturnValue('测试里强行让它失败');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let actual: LookRecords;
    let warnings: string[];
    try {
      actual = await recordHeroLooks();
      warnings = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('顶点色染色不可用'));
      expect(build).toHaveBeenCalled();
    } finally {
      build.mockRestore();
      warn.mockRestore();
    }
    compare(actual, baseline.hero);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('测试里强行让它失败');
  });

  it('调试用的同屏对照开关：单号战士走材质染色、双号走顶点色，一对人用同一个队伍色——两条路乘出来逐位相同；开关默认是关的', async () => {
    expect(heroTintCompare()).toBe(false);
    setHeroTintCompare(true);
    let actual: LookRecords;
    try {
      actual = await recordHeroLooks();
    } finally {
      setHeroTintCompare(false);
    }
    expect(heroTintCompare()).toBe(false);
    for (const label of Object.keys(baseline.hero.looks)) {
      const team = /^hero\/f(\d)\/team$/.exec(label);
      if (team === null) {
        // 装备和身体：量的是 0 号（走顶点色）和 5 号（走材质），都和样本一样。
        expect({ label, slots: actual.looks[label] }).toEqual({ label, slots: baseline.hero.looks[label] });
        continue;
      }
      // 队伍布：一对人（0 和 1、2 和 3……）都用双号那个人的颜色。双号走顶点色、单号走材质，两条路量出来是同一行。
      const id = Number(team[1]);
      const pair = id - (id % 2);
      expect({ label, slots: actual.looks[label] }).toEqual({ label, slots: baseline.hero.looks[`hero/f${pair}/team`] });
    }
    expect(actual.materials).toEqual(baseline.hero.materials);
    // 样本里 8 个人的队伍布颜色本来两两不同（不然上面这条比不出东西）。
    expect(new Set([0, 1, 2, 3, 4, 5, 6, 7].map((id) => baseline.hero.looks[`hero/f${id}/team`]!.join())).size).toBe(8);
  });
});
