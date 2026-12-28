/**
 * 全场共用的材质（一共 35 个，其中 17 个只给占位战士用、战士换成美术模型后会还掉，剩 18 个；上限 60；数量由 loot-views.test 守着）。
 * 第 5 轮（西方史诗奇幻 / 手绘写实）：个数和名字不变，只把参数从“玩具”改成“写实”——
 * 石头、树皮、布和皮都是哑光的；金属是磨旧的钢（钢灰和品质色混合，不再是整块品质色的亮塑料）；
 * 镶边是不发光的旧金；队伍色是不发光的染布。发光只留给品质光、风暴墙、符文和特效。
 * 四个方向（角色 / 场景 / 掉落与特效 / HUD）都从这里取，不要各自再建材质。
 * 颜色全部来自 palette.ts（品质色来自规则层的 RARITY_COLORS），说明见 docs/art-direction.md 第 3 节。
 *
 * 思路不变：大部分东西的颜色写在网格顶点色里，只用白色受光材质；
 * 需要“换装变色”的部件（武器 / 头盔 / 铠甲 / 靴子）按品质各有一个材质，换装 = 换材质句柄。
 * 最高档（烬冠）不另建材质：光柱和散件图标用顶点色做成“余烬红 → 金”的网格（配白色的 lootRainbow / glowSoft），
 * 身上穿的烬冠装备是“每个部件各取一个品质色、一起轮换”（一身同时有好几种颜色，见 actor-view.ts），光环在品质色之间轮换。
 *
 * 品质光（散件光柱、遗物光环、战力光环、升级光柱 / 光环 / 冲击环、带色的刀光、变红的搜刮圈）只有 1 个材质 beam（白色半透明）：
 * 品质色和 0.46 的透明度烘在网格的顶点色里（beam-tint.ts），每种形状按 7 档颜色各有一张网格，换色 = 换网格。
 * 以前是 lootBeam 8 个材质、换色 = 换材质；乘出来的颜色逐位相同（look-parity.test 守着），省 7 个材质。
 *
 * 一览（名字 → 个数）：
 *   ground 1 · scenery 1 · actor 1                            受光（ground / scenery 另乘一张手绘笔触贴图，见 paint-texture.ts）
 *   toy 0（有人用到才建，建了 +1；现在没有任何部件在用）
 *   gear 8 · weapon 8 · identity 1                           受光，按品质 / 队伍布。只有占位战士（actor-view.ts 的木偶）在用：
 *                                                            8 个战士全部换成美术模型以后这 17 个会被还掉（setFighterMaterials(false)），总数变成 18；
 *                                                            要退回占位木偶时再建回来。这样美术模型自带的材质和染色材质才装得进 60 的上限。
 *                                                            identity 原来是每队 1 个、共 8 个；2026-12-22 四种新怪到货后，战士模型失效、木偶全建回来的那种情况会到 62 个，
 *                                                            所以队伍色也搬进网格的顶点色（每队一张披风网格，见 actor-view.ts），乘出来的颜色逐位相同，省 7 个。
 *   flash 1 · glow 1 · glowSoft 1 · glowAdd 1 · blobShadow 1  不受光
 *   lootGem 7（受光的金属 + 微光；没有烬冠那一个）· beam 1 · lootRainbow 1 · wall 1      其余不受光，发光
 *
 * 建的先后不能随便调换：半透明的东西叠在同一个位置（世界 Z 完全相等）时，引擎按材质句柄的大小决定谁先画，
 * 而句柄是按建的先后发号的。现在的先后是 glowSoft < glowAdd < blobShadow < beam < wall——
 * 脚下的软阴影先画、光环盖在上面；风暴的压暗带先画、品质光其次、雾墙最后（loot-views.test 守着这个顺序）。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import { Materials } from '@forgeax/engine/render';
import type { AssetHandle, MaterialRootAsset } from '@forgeax/engine/types';
import { RenderQueue } from '@forgeax/engine/types';
import { RAINBOW_RARITY, RARITY_COLORS } from '../sim/config.ts';
import { hex, mix, shade, type Rgb } from './mesh-kit.ts';
import { buildPaintTexture, PAINT_GROUND_METERS, PAINT_PROP_METERS, PAINT_SAMPLER } from './paint-texture.ts';
import { CIRCLE, HERO, INK, TEAM_COLORS } from './palette.ts';

export type MaterialHandle = AssetHandle<'material'>;

/** 普通半透明混合（不写深度、双面）。 */
const ALPHA_BLEND = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
} as const;

/** 8 个战士各自的识别色（罩袍 / 披风 / 盔缨 / 盾面的染布）：0 号（自己）是王室金。定义在 palette.ts，这里保留原来的导出名。 */
export const FIGHTER_COLORS = TEAM_COLORS;

/** 品质色（线性）。 */
export const RARITY_LINEAR: readonly Rgb[] = RARITY_COLORS.map((c) => hex(c));

/**
 * 防具 / 武器的自发光强度（下标 = 品质 0～7）：一档比一档亮，但都很克制。
 * 写实风格下金属靠受光和高光显亮，自发光只是“好装备的刃口和镶边带一点微光”：
 * 防具封顶 0.12（大面积，再亮人就糊成一团色块），武器封顶 0.5（只有高档才明显），都不到泛光阈值。
 */
export const GEAR_GLOW = [0, 0.01, 0.02, 0.04, 0.06, 0.08, 0.1, 0.12] as const;
export const WEAPON_GLOW = [0, 0.03, 0.07, 0.12, 0.2, 0.3, 0.4, 0.5] as const;

/** 磨旧的钢灰（sRGB #8a8f96）：盔甲和武器的金属底色，品质色往它里面掺。 */
export const STEEL: Rgb = hex('#8a8f96');
/** 盔甲底色里品质色占几成（0.26 = 钢约 74 : 品质色 26）；武器的刃更“钢”一点（82 : 18）。 */
export const GEAR_RARITY_MIX = 0.26;
export const WEAPON_RARITY_MIX = 0.18;
/**
 * 金属度。第 5 轮没有环境图时取了保守的 0.6（高金属度的表面几乎只靠反射环境发亮，环境是纯色就会发闷）。
 * 第 6 轮天光绑了环境天空图（sky-env.ts），盔甲能照出蓝天和地平线的暗线，可以往上提：试过 art-direction 第 3 节原定的 0.85 / 0.9，
 * 王座的石地上很好看，但在古林的云影里整件盔甲发黑（金属的亮度几乎全靠反射，而天空比太阳照亮的地面暗得多），所以取中间的 0.75 / 0.8。
 */
export const GEAR_METALLIC = 0.75;
/** 地上散件的钢里掺几成品质色；品质光的亮度倍数（第 4 轮 2.5，第 5 轮初版 2.1，返修后 1.25）。 */
export const LOOT_RARITY_MIX = 0.14;
export const LOOT_BEAM_GAIN = 1.25;
/** 品质光的透明度（以前写在 8 个 lootBeam 材质的底色里，现在和品质色一起烘进网格的顶点色，见 beam-tint.ts）。 */
export const LOOT_BEAM_ALPHA = 0.46;
export const WEAPON_METALLIC = 0.8;

/**
 * 粗铁散件图标的色调：品质色是灰白，直接用的话在浅色石板 / 干草地上会“化”进地面，所以图标压成偏蓝的钢灰（仍然是八档里唯一的无彩色）。
 * 只影响地上的图标和遗物上的宝石；HUD 上的粗铁色不变。
 */
export const STEEL_TINT: Rgb = [0.5, 0.56, 0.7];
const mulRgb = (a: Rgb, b: Rgb): Rgb => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];

/** 发光体的亮度倍数：画面是 HDR 的，超过泛光阈值的部分才会有光晕。 */
export const GLOW = 5;

export interface RoyaleMaterials {
  /**
   * 白色受光材质 × 顶点色：地形和王庭的石板地。
   * 地面细节材质（ground-material-view.ts）加载好以后，这两样都换过去，这一个就还掉（retireGround）——还掉以后这个句柄作废，不要再挂到新东西上。
   * 每次读到的是“现在的那一个”：还掉再建回来（reviveGround）以后是新的句柄。
   */
  readonly ground: MaterialHandle;
  /** 白色受光材质 × 顶点色：树 / 石头 / 废墟。 */
  readonly scenery: MaterialHandle;
  /** 白色受光材质 × 顶点色：角色和怪物的身体（布、皮、毛，哑光）。 */
  readonly actor: MaterialHandle;
  /**
   * 白色受光材质 × 顶点色、半光滑（键名是旧的）：湿润的 / 带鳞的东西——龙鳞、眼睛、宝石、水晶。
   * 现在没有任何部件声明用它，所以不预先建：第一次读到这个成员时才建（之后算进 count，拆除时一起还）。
   * 也就是说，谁要是启用了它，材质总数会 +1——用之前先看材质预算（assets/models/README.md 第 6 节）。
   */
  readonly toy: MaterialHandle;
  /**
   * 装备材质（头盔 / 铠甲 / 靴子）：下标 = 品质 + 1（0 = 没穿，亚麻衬甲色；1～7 = 粗铁～星陨）。底色是钢灰掺品质色，品质越高越光滑、略带微光。
   * 没有“烬冠”这一个：烬冠装备是每个部件各取 1～7 里的一个颜色、一起轮换（rarity-look.ts 的 wornRarity），不用单独的材质。
   */
  readonly gear: readonly MaterialHandle[];
  /** 武器材质：下标 = 品质 + 1（0 = 木棍；同样没有烬冠那一个）。比同品质的防具更亮。 */
  readonly weapon: readonly MaterialHandle[];
  /** 队伍布（占位战士的披风）：白色受光 × 顶点色，只有 1 个；各队的颜色在各自的网格里（actor-view.ts）。退役时是空的。 */
  readonly identity: readonly MaterialHandle[];
  /** 受击闪白。 */
  readonly flash: MaterialHandle;
  /** 不受光 × 顶点色的发光体（地面裂缝、符文、浮环）。 */
  readonly glow: MaterialHandle;
  /** 半透明 × 顶点色（中心光柱、特效）。 */
  readonly glowSoft: MaterialHandle;
  /** 叠加发光 × 顶点色（火花、刀光、星芒这类“越叠越亮”的特效）。在很亮的地面上会发白，光柱 / 光环还是用 glowSoft。 */
  readonly glowAdd: MaterialHandle;
  /** 脚下的软阴影圆片：暗褐（INK）半透明 × 顶点色的透明度（网格中心不透明、边缘透明）。只给玩家和 Boss 用，小怪靠真实阴影。 */
  readonly blobShadow: MaterialHandle;
  /**
   * 掉落物图标 / 遗物上的小宝石：下标 = 品质 0～6（7 个）。没有烬冠那一个：烬冠档的图标和宝石一律用 lootRainbow。
   */
  readonly lootGem: readonly MaterialHandle[];
  /**
   * 品质光：白色半透明 × 顶点色（参数和 glowSoft 完全一样，但必须是单独的一个材质，见文件开头“建的先后”）。
   * 颜色和透明度在网格里（beam-tint.ts 的 beamTintKits），所以散件光柱、遗物光环、战力光环、升级光柱 / 光环 / 冲击环、带色的刀光共用这 1 个。
   * 规矩：以前挂 lootBeam[r] 的地方现在挂它 + 第 r 档颜色的网格；以前挂 glowSoft 的地方仍然挂 glowSoft。
   */
  readonly beam: MaterialHandle;
  /**
   * 烬冠档“余烬红 → 金”的图标 / 宝石（键名是旧的）：白色不受光 × 顶点色，单面（和 lootGem 一样）。
   * 不能用 glow：glow 是双面的，“鼓出一圈翻面”的描边壳会把里面的图标整个盖成黑的。
   */
  readonly lootRainbow: MaterialHandle;
  /** 凋零风暴的雾墙（墙外压暗的地面和下一圈的提示用 glowSoft，不另建材质）。 */
  readonly wall: MaterialHandle;
  /** 现在一共建着多少个材质（占位战士专用的那 17 个退役后少 17）。 */
  readonly count: number;
  /** 手绘笔触贴图和它的采样器（地面细节材质也要乘这一张，直接借用，不另建一份）。句柄归这里管，借的人不要还。 */
  readonly paint: { readonly texture: AssetHandle<'texture'>; readonly sampler: AssetHandle<'sampler'> };
  /** 旧的地面材质还在不在（没被 retireGround 还掉）。 */
  readonly groundLive: boolean;
  /** 把旧的地面材质还掉（只在地形和石板地都已经换成地面细节材质以后调；调第二次什么也不做）。总数少 1，正好让给地面细节材质。 */
  retireGround(): void;
  /** 把旧的地面材质照原样再建回来（调试对比“旧画法”用，?ground=old）；本来就在就直接给。返回现在的那一个。 */
  reviveGround(): MaterialHandle;
  /** 占位战士专用的 17 个材质（gear / weapon / identity）现在在不在。不在时这三个数组是空的。 */
  readonly fighterMaterialsLive: boolean;
  /**
   * 退役 / 恢复占位战士专用的 17 个材质。只有 actor-view.ts 调：8 个战士全部由美术模型画了就退役（false），
   * 要重新画占位木偶之前先恢复（true）。恢复出来的是新建的材质，句柄和退役前的不一样。重复调用没有副作用。
   */
  setFighterMaterials(live: boolean): void;
  dispose(): void;
}

export function createMaterials(assets: AssetRegistry): RoyaleMaterials {
  const all: MaterialHandle[] = [];
  const make = (asset: MaterialRootAsset): MaterialHandle => {
    const handle = assets.create(asset).unwrap() as MaterialHandle;
    all.push(handle);
    return handle;
  };
  const lit = (color: Rgb, roughness: number, metallic = 0, glow = 0) =>
    make(
      Materials.standard({
        baseColor: [color[0], color[1], color[2], 1],
        roughness,
        metallic,
        ...(glow > 0 ? { emissive: color, emissiveIntensity: glow } : {}),
      }),
    );
  const soft = (color: Rgb, alpha: number) =>
    make(
      Materials.unlit([color[0], color[1], color[2], alpha], {
        renderState: { blend: ALPHA_BLEND, depthWriteEnabled: false, cullMode: 'none' },
        queue: RenderQueue.Transparent,
      }),
    );
  const white: Rgb = [1, 1, 1];
  const ink = hex(INK);
  // 手绘笔触贴图（paint-texture.ts）：按世界坐标三向投影乘在顶点色上，地面和摆设各用一个铺贴尺寸。贴图和采样器不算材质。
  const paintTexture = assets.createOwned(buildPaintTexture()).unwrap();
  const paintSampler = assets.create(PAINT_SAMPLER).unwrap();
  const painted = (roughness: number, meters: number) =>
    make(
      Materials.standard({
        baseColor: [1, 1, 1, 1],
        roughness,
        metallic: 0,
        baseColorTexture: { texture: paintTexture, sampler: paintSampler },
        triplanar: { space: 'world', scale: 1 / meters, sharpness: 4 },
      }),
    );
  // 占位战士专用的三组（见文件开头的说明）：单独记账，可以整组还掉再建回来。
  const fighterOnly: MaterialHandle[] = [];
  let gear: MaterialHandle[] = [];
  let weapon: MaterialHandle[] = [];
  let identity: MaterialHandle[] = [];
  const buildFighterMaterials = (): void => {
    const start = all.length;
    // 防具：钢灰掺 GEAR_RARITY_MIX 品质色的磨旧金属，品质越高越光滑；粗铁再压暗一点（生铁）。
    gear = [
      lit(hex(HERO.cloth[1]), 0.85),
      lit(shade(mix(STEEL, RARITY_LINEAR[0]!, GEAR_RARITY_MIX), 0.8), 0.5, GEAR_METALLIC),
      ...RARITY_LINEAR.slice(1, RAINBOW_RARITY).map((c, i) => lit(mix(STEEL, c, GEAR_RARITY_MIX), 0.46 - i * 0.015, GEAR_METALLIC, GEAR_GLOW[i + 1]!)),
    ];
    // 武器：钢色的刃，品质色只染 WEAPON_RARITY_MIX；比防具更光滑。
    weapon = [
      lit(hex(HERO.wood[1]), 0.8),
      ...RARITY_LINEAR.slice(0, RAINBOW_RARITY).map((c, i) => lit(mix(STEEL, c, WEAPON_RARITY_MIX), 0.34 - i * 0.012, WEAPON_METALLIC, WEAPON_GLOW[i]!)),
    ];
    // 队伍布：染布，哑光，不发光。颜色在网格的顶点色里。
    identity = [lit(white, 0.85)];
    // lit() 把新建的句柄记在 all 里：挪到这一组自己的账上。
    fighterOnly.push(...all.splice(start));
  };
  const releaseFighterMaterials = (): void => {
    for (const handle of fighterOnly.splice(0).reverse()) assets.release(handle).unwrap();
    gear = [];
    weapon = [];
    identity = [];
  };
  // toy 不在这里建（见接口上的说明）：访问器写在最后返回的那个对象上——写在这个字面量里的话，下面的 ...materials 展开时就会读它一次，等于马上建了。
  let toy: MaterialHandle | null = null;
  // 下面这一串的先后不能调换（见文件开头“建的先后”）。
  const materials: Omit<RoyaleMaterials, 'toy' | 'gear' | 'weapon' | 'identity' | 'count' | 'paint' | 'groundLive' | 'retireGround' | 'reviveGround' | 'fighterMaterialsLive' | 'setFighterMaterials' | 'dispose'> = {
    ground: painted(0.95, PAINT_GROUND_METERS),
    scenery: painted(0.9, PAINT_PROP_METERS),
    actor: lit(white, 0.75),
    flash: make(Materials.unlit([3, 3, 3, 1])),
    glow: make(Materials.unlit([1, 1, 1, 1], { renderState: { cullMode: 'none' } })),
    glowSoft: soft(white, 1),
    glowAdd: make(Materials.unlit([1, 1, 1, 1], { blendMode: 'additive', renderState: { cullMode: 'none' } })),
    blobShadow: soft(ink, 0.5),
    // 地上的散件和遗物上的小宝石：不透明的磨旧钢，只掺 LOOT_RARITY_MIX 的品质色、几乎不自发光——像一件真东西摆在地上；
    // “这是哪一档”交给身后的细光柱、脚下的细环和 HUD 标签（第 5 轮返修：原来掺 34% + 罩在前面的光柱，看着是一块品质色的果冻）。
    // 只建 0～6 档：烬冠档的图标 / 宝石用 lootRainbow，轮不到这里。
    lootGem: RARITY_LINEAR.slice(0, RAINBOW_RARITY).map((c, i) => (i === 0 ? mulRgb(c, STEEL_TINT) : c)).map((c) =>
      make(Materials.standard({ baseColor: [...mix(STEEL, c, LOOT_RARITY_MIX), 1], roughness: 0.42, metallic: GEAR_METALLIC, emissive: c, emissiveIntensity: 0.03 })),
    ),
    // 品质光（光柱、脚下的环、战力光环、换装光柱共用）：1 个白色半透明材质，颜色（品质色 × LOOT_BEAM_GAIN，刚到泛光阈值 1.1 上下）和透明度在网格里。
    // 必须建在这个位置（原来 8 个 lootBeam 的位置：blobShadow 之后、wall 之前），不能直接借用 glowSoft——见文件开头“建的先后”。
    beam: soft(white, 1),
    lootRainbow: make(Materials.unlit([1, 1, 1, 1])),
    // 风暴的雾墙：灰紫色的雾，不超过泛光阈值（原来 ×1.5 的冷紫会被色调映射成一条霓虹带）。
    wall: soft(hex(CIRCLE.wall), 0.55),
  };
  buildFighterMaterials();
  let ground = materials.ground;
  let groundLive = true;
  return {
    ...materials,
    get ground() {
      return ground;
    },
    paint: { texture: paintTexture, sampler: paintSampler },
    get groundLive() {
      return groundLive;
    },
    retireGround() {
      if (!groundLive) return;
      groundLive = false;
      all.splice(all.indexOf(ground), 1);
      assets.release(ground).unwrap();
    },
    reviveGround() {
      if (groundLive) return ground;
      // 和开头建的那一个一模一样；地面是不透明的，句柄的大小（建的先后）对它没有影响。
      ground = painted(0.95, PAINT_GROUND_METERS);
      groundLive = true;
      return ground;
    },
    get toy() {
      toy ??= lit(white, 0.45);
      return toy;
    },
    get gear() {
      return gear;
    },
    get weapon() {
      return weapon;
    },
    get identity() {
      return identity;
    },
    get count() {
      return all.length + fighterOnly.length;
    },
    get fighterMaterialsLive() {
      return fighterOnly.length > 0;
    },
    setFighterMaterials(live) {
      if (live === fighterOnly.length > 0) return;
      if (live) buildFighterMaterials();
      else releaseFighterMaterials();
    },
    dispose() {
      releaseFighterMaterials();
      for (const handle of all.splice(0).reverse()) assets.release(handle).unwrap();
      toy = null;
      assets.release(paintSampler).unwrap();
      assets.release(paintTexture).unwrap();
    },
  };
}
