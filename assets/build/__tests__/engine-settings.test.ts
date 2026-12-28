/**
 * 引擎启动设置里的“一次最多搬多少数据”（../engine-settings.ts）：拿真实的模型文件算一遍，够不够用。
 * 2026-12-22 三个新环境套件入库后，游戏加载完一秒左右就停掉，原因就是一次要搬的东西超过了引擎默认的 256 MiB；
 * 那种停法在没有渲染器的测试里出不来（只有真机会搬），所以这里守算术。
 */
import { resolveEngineStartup } from '@forgeax/engine/app/configuration';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readGlbJson } from '../../game/__tests__/glb-patch.ts';
import { GROUND_LAYERS, GROUND_LOOK } from '../../game/ground-look.ts';
import { IMPORTED_MODELS } from '../../models/imported.generated.ts';
import { build } from '../build-cache.pack.ts';
import { ENGINE_CONFIGURATION, RENDER_TRANSFER_LIMIT_BYTES } from '../engine-settings.ts';

const MIB = 1024 * 1024;
/** 引擎不设时的默认上限。 */
const ENGINE_DEFAULT = 256 * MIB;
/**
 * 贴图以外的东西（网格、地形、占位模型、摆设的矩阵、着色器……）一共搬多少。2026-12-22 四种新怪到货后在无界面浏览器里逐次数过
 *（把引擎算出来的每次字节数打印出来，展台 1、2、4 档共 6 遍）：从开局到全部加载完的那 8 秒一共搬 571～581 MiB，减去下面算出来的贴图 399 MiB，约 180 MiB。
 *（上一次数的是 145 MiB，那时少四个怪的网格，也没把换上套件以后补画的那些占位块算进来。）
 */
const NOT_TEXTURES = 180 * MIB;
/** 四个职业的装束：每个职业底色 / 法线 / ORM 各一张 1024 见方。战士文件里已经有它们时是 0（已经算在文件的贴图里了）。 */
const CLASS_TEXTURES = 'gear_metal_cleaver' in IMPORTED_MODELS['characters/hero_warrior.glb']!.materials ? 0 : 4 * 3 * 1024 * 1024 * 4;
/** 8 个人各一套职业的网格：标志件 2200 + 武器 900 + 头盔 900 + 铠甲 2500 个三角面（规格上限），带顶点色的蒙皮网格每个三角面约 0.9 个顶点 × 88 字节 + 索引，按 100 字节算。 */
const CLASS_MESHES = 8 * (2200 + 900 + 900 + 2500) * 100;
/** 职业技能的特效总图：不在模型文件里，单独算。宽和高写在 PNG 文件头第 16、20 字节。 */
const CLASS_FX_SHEET = ((png) => png.readUInt32BE(16) * png.readUInt32BE(20) * 4)(readFileSync('assets/fx/class-fx.png'));

/** 地表细节的四张贴图（代码现算的，不在任何文件里，单独算）：每张 512 见方的 RGBA。 */
const GROUND_DETAIL_TEXTURES = GROUND_LAYERS.length * GROUND_LOOK.textureSize ** 2 * 4;

interface GlbJson {
  images?: { bufferView: number; mimeType: string }[];
  bufferViews: { byteOffset?: number; byteLength: number }[];
}

/** 一个 glb 里全部贴图摊开成 RGBA 以后的字节数（宽 × 高 × 4；引擎搬的是没压缩的原图，不含逐级缩小的那几层，那是显卡上现算的）。 */
function rawTextureBytes(file: string): number {
  const bytes = new Uint8Array(readFileSync(`assets/models/${file}`));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const json = readGlbJson<GlbJson>(bytes);
  const bin = 20 + view.getUint32(12, true) + 8;
  return (json.images ?? []).reduce((sum, image) => {
    // 只认 PNG：宽和高写在文件头第 16、20 字节。换了格式这里会红，提醒来补读法，而不是悄悄少算。
    expect([file, image.mimeType]).toEqual([file, 'image/png']);
    const at = bin + (json.bufferViews[image.bufferView]!.byteOffset ?? 0);
    return sum + view.getUint32(at + 16) * view.getUint32(at + 20) * 4;
  }, 0);
}

describe('引擎启动设置：一次最多搬多少数据', () => {
  it('全部模型的贴图加上其余的东西一起搬也放得下；而引擎默认的上限放不下（所以这项设置不能删）', () => {
    const rows = Object.keys(IMPORTED_MODELS).map((file) => [file, rawTextureBytes(file)] as const);
    expect(rows.length).toBeGreaterThanOrEqual(11);
    for (const [file, bytes] of rows) expect(bytes, file).toBeGreaterThan(0);
    const textures = rows.reduce((sum, [, bytes]) => sum + bytes, 0);
    console.log(`[搬运] 全部模型的贴图 ${(textures / MIB).toFixed(1)} MiB（${rows.map(([file, bytes]) => `${file} ${(bytes / MIB).toFixed(1)}`).join('，')}）；上限 ${RENDER_TRANSFER_LIMIT_BYTES / MIB} MiB`);
    expect(textures).toBeGreaterThan(ENGINE_DEFAULT);
    // 这一条红了 = 又加了模型或者把贴图做大了：先想想能不能把贴图做小（2048 降到 1024 就只剩四分之一），实在不行再上调上限。
    expect(textures + NOT_TEXTURES).toBeLessThanOrEqual(RENDER_TRANSFER_LIMIT_BYTES);
    // 四个职业的装束和技能特效的总图也放得下。
    expect(CLASS_FX_SHEET).toBe(12 * MIB);
    expect(textures + CLASS_TEXTURES + CLASS_MESHES + CLASS_FX_SHEET + NOT_TEXTURES).toBeLessThanOrEqual(RENDER_TRANSFER_LIMIT_BYTES);
    // 地表细节的四张贴图（2026-12-28）再加 4 MiB，也放得下；地形网格每个顶点多带的 4 个数（25 块一共约 5.5 万个顶点，0.9 MiB）算在上面那笔“其余的东西”的余量里。
    expect(GROUND_DETAIL_TEXTURES).toBe(4 * MIB);
    expect(textures + CLASS_TEXTURES + CLASS_MESHES + CLASS_FX_SHEET + GROUND_DETAIL_TEXTURES + NOT_TEXTURES).toBeLessThanOrEqual(RENDER_TRANSFER_LIMIT_BYTES);
  });

  it('构建插件把它递给了引擎；引擎认这份设置，除了这一项和“体积雾、环境遮蔽各降一档”，别的都是默认值', () => {
    const provided: Record<string, unknown> = {};
    (build as { apply(ctx: unknown): void }).apply({ provide: (key: string, value: unknown) => void (provided[key] = value) });
    expect(provided).toEqual({ devkitAppOptions: { configuration: ENGINE_CONFIGURATION } });
    const facts = { platform: 'windows', runtime: 'browser' } as const;
    const plan = resolveEngineStartup(ENGINE_CONFIGURATION, facts), plain = resolveEngineStartup({}, facts);
    if (!plan.ok || !plain.ok) throw new Error('引擎不认这份设置');
    expect(plan.value.settings.execution).toEqual({ renderPublicationTransferBudgetBytes: 768 * MIB });
    // 体积雾降到省电档（画面分成 16 像素一格算）、环境遮蔽降到中档；影子、贴图、分辨率、反射这些照旧是最高档。云的两项跟着体积雾一起降，但我们没有用引擎的体积云。
    expect(plan.value.effectiveGroups).toEqual({ ...plain.value.effectiveGroups, volumetrics: 'low', ambientOcclusion: 'medium' });
    expect(plan.value.rendering.profile.volumetricFog).toEqual({ quality: 'low', depth: 48, tileSize: 16 });
    const same = ({ rendering, facts: seen, profileId, constraints }: typeof plan.value) => ({
      seen, profileId, constraints, textureMipSkip: rendering.textureMipSkip,
      profile: { ...rendering.profile, volumetricFog: null, ambientOcclusion: null, quality: { ...rendering.profile.quality, ambientOcclusion: null, cloudSampleScale: null, cloudShadowSamples: null } },
    });
    expect(same(plan.value)).toEqual(same(plain.value));
  });
});
