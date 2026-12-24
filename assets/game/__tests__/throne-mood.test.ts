/**
 * 王座山顶的光影（throne-mood.ts）和比效果用的网址参数（light-lab-message.ts）。
 * 好不好看只能看截图；这里守的是：离开山顶就没有这些东西、收得干净、不多占材质和实体、浓度表的边是空的、火星不会飘到地底下、光束对得准王座。
 */
import { describe, expect, it } from 'vitest';
import { isLightLabMessage, LIGHT_PARTS, parseLightLab } from '../../shared/light-lab-message.ts';
import { courtCracks } from '../landmark.ts';
import { ARENA } from '../landmark-layout.ts';
import { beamField, buildCrackHalo, mistField, SparkField, THRONE_LOOK, throneAmount } from '../throne-mood.ts';
import { GlowLights } from '../glow-lights.ts';
import { BREATH_FADE, BREATH_FROM, BREATH_TO } from '../model-monster-layer.ts';
import { createWorldField } from '../world-field.ts';

const field = createWorldField();

describe('比光影效果的网址参数', () => {
  it('没写就什么也不发；seed 只认非负整数；light 只认写在清单里的名字，light=0 = 全关，不写 = 全开', () => {
    expect(parseLightLab('')).toBeNull();
    expect(parseLightLab('?tour=1')).toBeNull();
    expect(parseLightLab('?seed=143')).toEqual({ type: 'br-debug', kind: 'light-lab', seed: 143, parts: null });
    expect(parseLightLab('?light=0')).toEqual({ type: 'br-debug', kind: 'light-lab', seed: null, parts: [] });
    expect(parseLightLab('?light=mist, embers,没有这个&seed=-3')).toEqual({ type: 'br-debug', kind: 'light-lab', seed: null, parts: ['mist', 'embers'] });
    expect(parseLightLab('?seed=1.5')).toBeNull();
    for (const query of ['?seed=0', '?light=0', `?light=${LIGHT_PARTS.join(',')}&seed=9`]) expect(isLightLabMessage(parseLightLab(query))).toBe(true);
    for (const bad of [null, {}, { type: 'br-debug', kind: 'light-lab', seed: 1.5, parts: null }, { type: 'br-debug', kind: 'light-lab', seed: 1, parts: ['x'] }]) expect(isLightLabMessage(bad)).toBe(false);
  });
});

describe('王座山顶的光影', () => {
  it('首领场地里是全套，走远了平滑地退干净；雾和光束放出来的范围比过渡区大（不会还没退完就突然没了）', () => {
    expect([throneAmount(0), throneAmount(ARENA), throneAmount(THRONE_LOOK.far), throneAmount(400)]).toEqual([1, 1, 0, 0]);
    for (let d = 0; d < 120; d += 1) expect(throneAmount(d + 1)).toBeLessThanOrEqual(throneAmount(d));
    expect(THRONE_LOOK.active).toBeGreaterThan(THRONE_LOOK.far);
    // 雾的边在镜头拉到最远时画面看得到的地方以外才放 / 收。
    expect(THRONE_LOOK.active - THRONE_LOOK.mistRadius).toBeGreaterThan(48);
  });

  it('两张浓度表：四周和顶上最外一层是 0（盒子的边看不出来），里面有浓有淡；雾越往上越稀，王庭正中比断拱那一圈淡', () => {
    const [fx, fy, fz] = THRONE_LOOK.beamFrom;
    for (const { size: [nx, ny, nz], data } of [mistField(), beamField({ min: [-8, -1.5, -8], max: [fx + 1, fy * 0.86, fz + 4] })]) {
      expect(data).toHaveLength(nx * ny * nz);
      const at = (i: number, j: number, k: number): number => data[i + nx * (j + ny * k)]!;
      for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) expect(at(i, j, 0) + at(i, j, nz - 1)).toBe(0);
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) expect(at(i, ny - 1, k)).toBe(0);
      expect(Math.max(...data)).toBeGreaterThan(120);
      expect(data.reduce((n, v) => n + (v > 0 ? 1 : 0), 0) / data.length).toBeGreaterThan(0.02);
    }
    const { size: [nx, ny, nz], data } = mistField();
    const layer = (j: number, lo: number, hi: number): number => {
      let sum = 0, n = 0;
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
        const r = Math.hypot(((i + 0.5) / nx) * 2 - 1, ((k + 0.5) / nz) * 2 - 1) * THRONE_LOOK.mistRadius;
        if (r >= lo && r < hi) { sum += data[i + nx * (j + ny * k)]!; n += 1; }
      }
      return sum / n;
    };
    expect(layer(6, 0, 45)).toBeLessThan(layer(0, 0, 45) * 0.4);
    expect(layer(0, 0, 12)).toBeLessThan(layer(0, 28, 42) * 0.7);
  });

  it('裂纹光晕：每个顶点都贴在地面上方一点点；最外沿全黑（叠加上去看不出边）；中线亮到会泛光', () => {
    const kit = buildCrackHalo(field);
    let brightest = 0, black = 0;
    for (let i = 0; i < kit.vertexCount; i += 1) {
      const lift = kit.positions[i * 3 + 1]! - field.sample(kit.positions[i * 3]!, kit.positions[i * 3 + 2]!);
      expect(lift).toBeGreaterThan(0.05);
      expect(lift).toBeLessThan(0.25);
      const [r, g, b] = [kit.colors[i * 4]!, kit.colors[i * 4 + 1]!, kit.colors[i * 4 + 2]!];
      if (r === 0) black += 1;
      brightest = Math.max(brightest, r);
      expect(r).toBeGreaterThanOrEqual(g);
      expect(g).toBeGreaterThanOrEqual(b);
    }
    expect(brightest).toBeGreaterThan(2);
    expect(black).toBeGreaterThan(kit.vertexCount * 0.2);
    // 一张网格、一万六千个三角形以内：贴地的小东西不该比龙还重。
    expect(kit.triangleCount).toBeLessThan(16_000);
  });

  it('火星：同一时刻算出来的完全一样；从裂纹边上冒出来、一直在地面以上、不会飘出山顶；刚冒头和快熄的时候是暗的', () => {
    const a = new SparkField(200, field), b = new SparkField(200, field);
    const cracks = courtCracks().flatMap((c) => c.points);
    for (const time of [0, 3.7, 61.2, 905.5]) {
      a.update(time);
      b.update(time);
      expect([...a.position]).toEqual([...b.position]);
      for (let i = 0; i < a.count; i += 1) {
        const [x, y, z] = [a.position[i * 3]!, a.position[i * 3 + 1]!, a.position[i * 3 + 2]!];
        expect(y).toBeGreaterThan(field.sample(x, z));
        expect(y - field.sample(0, 0)).toBeLessThan(20);
        expect(Math.min(...cracks.map(([cx, cz]) => Math.hypot(cx - x, cz - z)))).toBeLessThan(6);
        for (let c = 0; c < 3; c += 1) expect(a.color[i * 4 + c]).toBeGreaterThanOrEqual(0);
        expect(a.size[i * 2]).toBeGreaterThan(0);
      }
    }
    // 一颗火星走完一圈：两头暗、中间亮。
    const one = new SparkField(1, field), track = Array.from({ length: 400 }, (_, k) => { one.update(k * 0.02); return one.color[0]!; });
    expect(Math.min(...track)).toBeLessThan(0.1);
    expect(Math.max(...track)).toBeGreaterThan(1.5);
  });

  it('喷火的光：没张嘴和收完火是黑的，喷的时候一直亮着（会跳，但不会灭）', () => {
    for (const elapsed of [0, 1.3, 77.7]) {
      expect([GlowLights.breathCurve(BREATH_FROM - 0.01, elapsed), GlowLights.breathCurve(BREATH_TO + BREATH_FADE, elapsed)]).toEqual([0, 0]);
      for (let age = BREATH_FROM + 0.12; age < BREATH_TO - 0.06; age += 0.05) {
        const k = GlowLights.breathCurve(age, elapsed + age);
        expect(k).toBeGreaterThan(0.6);
        expect(k).toBeLessThanOrEqual(1);
      }
    }
  });
});
