/**
 * 品质光的颜色搬进网格（beam-tint.ts + MeshKit.tintRgba）：纯数据的测试，不建实体。
 * 以前 8 个 lootBeam 材质各带一个底色（品质色 × 1.25，透明度 0.46），网格是白的；现在材质是 1 个白色的 beam，颜色和透明度烘在网格的顶点色里。
 * 这里守三件事：颜色还是以前那 7 个材质的底色（写死的旧值）；每种形状烘出来的顶点色 = 原顶点色 × 那个底色（按 float32，和显卡上的乘法逐位一致）；
 * 烘色只动顶点色，不动形状。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BEAM_TINTS, beamRgba, beamTint, beamTintKits } from '../beam-tint.ts';
import { haloKit, pillarKit, slashKit } from '../fx-meshes.ts';
import { HALO_STRENGTH } from '../fx.ts';
import { bagGlowKit, beamKit } from '../loot-meshes.ts';
import { LOOT_BEAM_ALPHA } from '../materials.ts';
import { MeshKit } from '../mesh-kit.ts';
import { auraKits } from '../power-aura.ts';
import { lootingMarkKit } from '../status-view.ts';

/**
 * 重构前 lootBeam[0～6] 这 7 个材质的底色（从旧代码里读出来的原值；第 3 档那一行和旧代码上 assets.read 打印出来的逐位一样）。
 * 这是写死的样本：颜色表或亮度倍数要是被改了，这里会红——那是画面变了，不是重构。
 */
const OLD_LOOT_BEAM_BASE_COLORS: readonly (readonly number[])[] = [
  [0.8673397016149874, 0.8673397016149874, 0.8673397016149874, 0.46],
  [0.05833135792110012, 0.8946168756331009, 0.12780216636012665, 0.46],
  [0.05833135792110012, 0.32272856615199474, 1.25, 0.46],
  [0.5705137789755058, 0.1135521389792596, 1.25, 0.46],
  [1.25, 0.6979254870428349, 0.036946043047261, 0.46],
  [1.25, 0.08795011962074484, 0.060214780283611775, 0.46],
  [0.044501643593775425, 0.9317552619254843, 0.9317552619254843, 0.46],
];

/** 用到品质光的每一种形状。 */
const SHAPES: readonly (readonly [string, () => MeshKit])[] = [
  ['散件光柱（带墨色圆垫）', beamKit],
  ['遗物光环', bagGlowKit],
  ['战力光环 1 档', () => auraKits()[0]!],
  ['战力光环 2 档', () => auraKits()[1]!],
  ['战力光环 3 档', () => auraKits()[2]!],
  ['升级光柱', pillarKit],
  ['地面光环', () => haloKit(HALO_STRENGTH, 8, 0.13)],
  ['冲击环', () => haloKit(HALO_STRENGTH, 12, 0.07)],
  ['刀光', slashKit],
  ['搜刮圈', lootingMarkKit],
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('品质光的颜色（beam-tint.ts）', () => {
  it('7 档的颜色和透明度就是以前 lootBeam[0～6] 那 7 个材质的底色，一位不差；两两不同', () => {
    expect(BEAM_TINTS).toBe(7);
    expect(LOOT_BEAM_ALPHA).toBe(0.46);
    for (let r = 0; r < BEAM_TINTS; r += 1) expect([...beamRgba(r)]).toEqual(OLD_LOOT_BEAM_BASE_COLORS[r]);
    expect(new Set(OLD_LOOT_BEAM_BASE_COLORS.map((c) => c.join(','))).size).toBe(7);
  });

  it('只有第 0～6 档：越界（烬冠 7、-1、小数、NaN）直接报错，不悄悄当成第 0 档', () => {
    for (let r = 0; r < BEAM_TINTS; r += 1) expect(beamTint(r)).toBe(r);
    for (const bad of [7, 8, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => beamTint(bad)).toThrow(RangeError);
      expect(() => beamRgba(bad)).toThrow(RangeError);
    }
  });

  it('正式运行时（不在测试里）越界不抛错：退到最近的一档接着画，控制台只报一次——测试里平时走的是“直接抛错”那条路，这里把开关摘掉走发布的那条', async () => {
    // beam-tint.ts 在加载时看环境变量 VITEST 决定严不严格：摘掉它再重新加载一份模块，拿到的就是正式运行时的行为。
    vi.stubEnv('VITEST', undefined as unknown as string);
    vi.resetModules();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const live = await import('../beam-tint.ts');
    // 合法的档位照旧，不报。
    for (let r = 0; r < live.BEAM_TINTS; r += 1) expect(live.beamTint(r)).toBe(r);
    expect(error).not.toHaveBeenCalled();
    // 烬冠 7 → 第 6 档；-1 → 第 0 档；小数四舍五入；远超的压到头；不是数的按第 0 档。都不抛错。
    expect([7, -1, 1.5, 2.4, 99, -99, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY].map((r) => live.beamTint(r))).toEqual([6, 0, 2, 2, 6, 0, 0, 0, 0]);
    // 颜色就是退到的那一档的（和严格模式下那一档逐位相同）。
    expect([...live.beamRgba(7)]).toEqual(OLD_LOOT_BEAM_BASE_COLORS[6]);
    expect([...live.beamRgba(-1)]).toEqual(OLD_LOOT_BEAM_BASE_COLORS[0]);
    // 越界了十来次，控制台只有第一次那一行，说了收到的是几。
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toContain('[fx] 品质光只有第 0～6 档颜色，收到 7');
    // 这一份是另外加载的：平时测试用的那一份（文件开头引入的）仍然是严格的。
    expect(() => beamTint(7)).toThrow(RangeError);
  });

  it('每种形状 × 7 档：烘出来的每个顶点色 = 原顶点色 × 那一档的颜色和透明度（float32 相乘）；位置、法线、索引原样不动', () => {
    for (const [name, build] of SHAPES) {
      const plain = build();
      const kits = beamTintKits(build);
      expect(kits, name).toHaveLength(BEAM_TINTS);
      for (let r = 0; r < BEAM_TINTS; r += 1) {
        const kit = kits[r]!;
        const by = OLD_LOOT_BEAM_BASE_COLORS[r]!.map((c) => Math.fround(c));
        // 和显卡上“材质底色（float32）× 顶点色（float32）”逐位相同。
        const expected = plain.colors.map((c, i) => Math.fround(Math.fround(c) * by[i % 4]!));
        expect(kit.colors, `${name} 第 ${r} 档`).toEqual(expected);
        // 烘完的值已经是 float32：转成引擎的顶点数据（Float32Array）时不会再变。
        expect([...new Float32Array(kit.colors)]).toEqual(kit.colors);
        expect(kit.positions).toEqual(plain.positions);
        expect(kit.normals).toEqual(plain.normals);
        expect(kit.indices).toEqual(plain.indices);
      }
      // 每张都是新建的网格，互不共用数据（就地改色不会串）。
      expect(new Set(kits).size).toBe(BEAM_TINTS);
      expect(new Set(kits.map((kit) => kit.colors.join(','))).size, name).toBe(BEAM_TINTS);
    }
  });

  it('散件光柱里的墨色圆垫也跟着乘了（它以前同样被材质的颜色和透明度乘着）：整张网格没有一个顶点漏掉', () => {
    const plain = beamKit();
    const tinted = beamTintKits(beamKit)[5]!;
    const [r, g, b, a] = OLD_LOOT_BEAM_BASE_COLORS[5]!.map((c) => Math.fround(c));
    let dark = 0;
    for (let i = 0; i < plain.colors.length; i += 4) {
      // 墨垫的顶点：原颜色很暗（三个分量都不到 0.1）。
      if (Math.max(plain.colors[i]!, plain.colors[i + 1]!, plain.colors[i + 2]!) < 0.1 && plain.colors[i + 3]! > 0) dark += 1;
      expect(tinted.colors[i]).toBe(Math.fround(Math.fround(plain.colors[i]!) * r!));
      expect(tinted.colors[i + 1]).toBe(Math.fround(Math.fround(plain.colors[i + 1]!) * g!));
      expect(tinted.colors[i + 2]).toBe(Math.fround(Math.fround(plain.colors[i + 2]!) * b!));
      expect(tinted.colors[i + 3]).toBe(Math.fround(Math.fround(plain.colors[i + 3]!) * a!));
    }
    expect(dark).toBeGreaterThan(0);
  });

  it('tintRgba 和老的 tint() 不是一回事：tint() 按双精度乘、不动透明度，转成 float32 后会有一部分数差最后一位——所以烘品质光必须用 tintRgba', () => {
    const color = [0.5705137789755058, 0.1135521389792596, 1.25] as const;
    const viaTint = new Float32Array(beamKit().tint(color).colors);
    const viaRgba = new Float32Array(beamKit().tintRgba(color, 1).colors);
    let differ = 0;
    for (let i = 0; i < viaTint.length; i += 1) if (!Object.is(viaTint[i], viaRgba[i])) differ += 1;
    expect(differ).toBeGreaterThan(0);
    // tintRgba 的结果才等于显卡上的 float32 乘法。
    const plain = new Float32Array(beamKit().colors);
    const by = [...color, 1].map((c) => Math.fround(c));
    for (let i = 0; i < plain.length; i += 1) expect(viaRgba[i]).toBe(Math.fround(plain[i]! * by[i % 4]!));
  });
});
