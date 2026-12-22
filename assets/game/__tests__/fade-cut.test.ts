/**
 * “开洞”公式的 CPU 那一份：该抽的抽、不该抽的不抽；并且和着色器里的写法对得上。
 * 拿真的古林套件三角形核对“人有没有露出来”的在 fade-cover.test.ts。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FADE_FOCUS_NAMES, FADE_GATE_NAMES, FADE_SLOT_COUNT, FADE_TEXTURE_NAMES } from '../../materials/tree-fade-names.ts';
import { treeFadeMaterial } from '../../materials/tree-fade-material.ts';
import { cutBy, FADE_SHAPE, fadeRadius, FIGHTER_FADE_RADIUS, keepAt, MAX_RADIUS, PRIMARY_RADIUS, type FadePoint } from '../fade-cut.ts';
import { cameraOffset, DEFAULT_DISTANCE, MAX_DISTANCE, MIN_DISTANCE } from '../royale-camera.ts';

/** 站在原点、脚底高度 0、身高 1.8 的人。 */
const HERO: FadePoint = { x: 0, y: 0.9, z: 0, radius: PRIMARY_RADIUS, floorY: FADE_SHAPE.floor, strength: 1 };
const eyeAt = (distance: number): [number, number, number] => {
  const o = cameraOffset(distance);
  return [o[0], o[1] + 1, o[2]];
};
/** 从身上的点 (x, y, 0) 往镜头走 t 米。 */
const onRay = (eye: readonly [number, number, number], x: number, y: number, t: number): [number, number, number] => {
  const d = [eye[0] - x, eye[1] - y, eye[2]] as const;
  const l = Math.hypot(...d);
  return [x + (d[0] / l) * t, y + (d[1] / l) * t, (d[2] / l) * t];
};

describe('开洞的形状', () => {
  it('三个镜头距离（21 / 36 / 48 米）下，挡在头、胸、腰前面的叶子都抽到最稀；膝盖以下贴着地的留着', () => {
    for (const distance of [MIN_DISTANCE, DEFAULT_DISTANCE, MAX_DISTANCE]) {
      const eye = eyeAt(distance);
      for (const x of [-0.35, 0, 0.35]) for (const y of [0.9, 1.35, 1.7]) for (const t of [0.4, 1, 2, 4, 6]) {
        expect(keepAt(...onRay(eye, x, y, t), [HERO], eye), `距离 ${distance}，点 ${x}/${y}，前面 ${t} 米`).toBeCloseTo(FADE_SHAPE.minOpacity, 6);
      }
      // 树根和树干底部：离地半米以内，挡在脚前也不抽。
      for (const z of [-0.5, -1, -2]) for (const y of [0, 0.2, 0.5]) expect(cutBy(0, y, z, HERO, eye)).toBe(0);
    }
  });

  it('人背后隔开一点的、身边和离得远的不抽；边缘由稀到密，单调，没有硬边', () => {
    const eye = eyeAt(DEFAULT_DISTANCE);
    // 背后水平 0.9 米起一点不动：背后隔着碰撞圆的另一棵树不受影响。
    for (const y of [0.6, 1, 2, 3, 5]) for (const z of [0.9, 1.2, 2, 3]) for (const x of [-1, 0, 1]) for (const inner of [false, true]) expect(cutBy(x, y, z, HERO, eye, inner)).toBe(0);
    // 紧贴背后、在头顶上的（人站在树冠底下时，同一棵树的后半边）抽满：不然头上会飘着几团黑叶子。
    for (const z of [0, 0.15, 0.3]) for (const y of [1.2, 1.8, 2.2]) expect(cutBy(0, y, z, HERO, eye), `背后 ${z} 米、高 ${y} 米`).toBeCloseTo(1, 9);
    let last = 1;
    for (let x = 0; x <= 3; x += 0.05) {
      const [px, py, pz] = onRay(eye, 0, 0.9, 3);
      const cut = cutBy(px + x, py, pz, HERO, eye);
      expect(cut).toBeLessThanOrEqual(last + 1e-12);
      expect(last - cut).toBeLessThan(0.12);
      last = cut;
      if (x < PRIMARY_RADIUS) expect(cut).toBeCloseTo(1, 9);
      if (x > PRIMARY_RADIUS + FADE_SHAPE.soft) expect(cut).toBe(0);
    }
  });

  it('树干内壁（背面）不受离地线管：外皮抽掉以后看得见的那个黑坑一直抽到底；朝外的那一面照样留着', () => {
    for (const distance of [MIN_DISTANCE, DEFAULT_DISTANCE, MAX_DISTANCE]) {
      const eye = eyeAt(distance);
      for (const y of [0, 0.2, 0.45]) {
        expect(cutBy(0, y, -0.8, HERO, eye)).toBe(0);
        expect(cutBy(0, y, -0.8, HERO, eye, true)).toBeCloseTo(1, 6);
      }
      // 洞外面的内壁不动。
      expect(cutBy(PRIMARY_RADIUS + FADE_SHAPE.soft + 0.05, 0.2, -0.8, HERO, eye, true)).toBe(0);
    }
  });

  it('进度减半就抽一半；几个洞重叠时取抽得最狠的，不叠加；没有洞 = 原样', () => {
    const eye = eyeAt(DEFAULT_DISTANCE);
    const p = onRay(eye, 0, 0.9, 3);
    expect(cutBy(...p, { ...HERO, strength: 0.5 }, eye)).toBeCloseTo(0.5, 9);
    expect(keepAt(...p, [{ ...HERO, strength: 0.5 }, { ...HERO, strength: 0.25 }], eye)).toBeCloseTo(1 - 0.5 * (1 - FADE_SHAPE.minOpacity), 9);
    expect(keepAt(...p, [], eye)).toBe(1);
    expect(keepAt(...p, [{ ...HERO, strength: 0 }], eye)).toBe(1);
  });

  it('洞的大小跟着个头走：棘妖 1.1 米、狼 1.3 米、一般人 1.1 米；镜头跟着的人大一圈；再大的怪封顶 2.6 米', () => {
    expect(fadeRadius(1.3, 0.6)).toBeCloseTo(1.055, 3);
    expect(fadeRadius(1.9, 0.7)).toBeCloseTo(1.301, 3);
    expect(FIGHTER_FADE_RADIUS).toBeCloseTo(1.106, 3);
    expect(PRIMARY_RADIUS).toBeGreaterThan(FIGHTER_FADE_RADIUS);
    expect(fadeRadius(4.4 * 2, 2.2)).toBe(MAX_RADIUS);
  });
});

describe('和着色器对得上', () => {
  const wgsl = readFileSync('assets/materials/tree-fade.wgsl', 'utf8');
  /** 去掉注释和空白的 cutBy。 */
  const code = (/fn cutBy\([\s\S]*?\n\}/.exec(wgsl)?.[0] ?? '').replace(/\/\/.*$/gm, '').split('\n').map((line) => line.trim()).filter(Boolean);

  it('着色器里的 cutBy 就是这几行：改了它就要同时改 fade-cut.ts 的 cutBy，再来改这里', () => {
    expect(code).toEqual([
      'fn cutBy(p : vec3<f32>, focus : vec4<f32>, floorY : f32, strength : f32, inner : bool) -> f32 {',
      'if (strength <= 0.0) { return 0.0; }',
      'let toEye = view.cameraPos.xyz - focus.xyz;',
      'let far = max(length(toEye), 0.0001);',
      'let axis = toEye / far;',
      'let rel = p - focus.xyz;',
      'let away = length(rel - axis * dot(rel, axis));',
      'let flat = max(length(toEye.xz), 0.0001);',
      'let ahead = dot(rel.xz, toEye.xz) / flat * (far / flat);',
      'let side = 1.0 - smoothstep(focus.w, focus.w + material.fadeShape.x, away);',
      'let front = smoothstep(material.fadeShape.z, material.fadeShape.w, ahead);',
      'let above = select(smoothstep(floorY, floorY + material.fadeRise, p.y), 1.0, inner);',
      'return strength * side * front * above;',
      '}',
    ]);
    expect(wgsl).toContain('let keep = 1.0 - cut * (1.0 - material.fadeShape.y);');
  });

  it('效果真正靠这几行：少了哪一行画面都会坏，而别的测试看不出来（真机截图才看得到），所以逐字钉住', () => {
    const lines = wgsl.replace(/\/\/.*$/gm, '').split('\n').map((line) => line.trim()).filter(Boolean);
    for (const [line, why] of [
      ['if (keep < 1.0 && keep <= alphaHashInterleavedGradient(pixel)) { opacity = 0.0; }', '抽掉网点：没有它就什么效果都没有'],
      ['let pixel = alphaHashTemporalSample.xy;', '只有主画面才有像素编号'],
      ['if (pixel.x + pixel.y > 0.0) {', '画影子时不开洞：没有它地上的树影会跟着破洞'],
      ['out.normalWS = applyTBN(input.vertexNormalWS, input.tangentWS, tangentNormal) * select(-1.0, 1.0, input.frontFacing);', '叶子背面的法线翻过来：没有它不开洞时就和自带材质不一样'],
      ['out.alphaClipThreshold = max(material.alphaCut, 0.001);', '裁剪线不能是 0：树干的裁剪线本来是 0，那样引擎不裁，抽掉的网点还在'],
      ['let inner = !input.frontFacing;', '内壁的判断'],
      ['out.opacity = opacity;', '算好的不透明度要交出去'],
    ] as const) expect(lines.filter((each) => each === line), why).toHaveLength(1);
  });

  it('8 个名额的参数名和着色器一一对应：每个 focus 配它自己的那两个 gate 分量；材质里声明的参数着色器都用到了', () => {
    expect([FADE_FOCUS_NAMES.length, FADE_GATE_NAMES.length]).toEqual([FADE_SLOT_COUNT, FADE_SLOT_COUNT / 2]);
    FADE_FOCUS_NAMES.forEach((name, i) => {
      const [floor, strength] = i % 2 === 0 ? ['x', 'y'] : ['z', 'w'];
      const gate = FADE_GATE_NAMES[i >> 1]!;
      expect(wgsl).toContain(`cutBy(p, material.${name}, material.${gate}.${floor}, material.${gate}.${strength}, inner)`);
    });
    const texture = { texture: '11111111-1111-7111-8111-111111111111', sampler: '22222222-2222-7222-8222-222222222222' } as never;
    const material = treeFadeMaterial({ baseColorTexture: texture, metallicRoughnessTexture: texture, normalTexture: texture });
    const names = ['baseColor', 'metallic', 'roughness', 'occlusionStrength', 'alphaCut', 'fadeShape', 'fadeRise', ...FADE_FOCUS_NAMES, ...FADE_GATE_NAMES];
    for (const name of names) {
      expect(material.parameters!.some((p) => p.name === name), name).toBe(true);
      expect(wgsl, name).toContain(`material.${name}`);
    }
    for (const name of FADE_TEXTURE_NAMES) expect(wgsl).toContain(`${name}_sampler, input.uv0, bias`);
  });
});
