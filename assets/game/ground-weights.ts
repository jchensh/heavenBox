/**
 * 地面每个顶点上“这里是什么地表”的五个数：草 / 土 / 碎石 / 岩面各占几成（加起来是 1），再加有多湿。
 * 地形网格把它们带在第 0～2 组贴图坐标里（terrain-mesh.ts），着色器（assets/materials/ground.wgsl）照它混合四层细节。
 *
 * 哪里是什么地貌不在这里判断：直接用 world-ground.ts 的 landformAt（地面颜色也是从它来的），
 * 盖的先后和每一层的浓度也照抄颜色那边，所以颜色在哪里变，质地就在哪里变。
 * 配方（每种地貌用哪几层）在 ground-look.ts 的 RECIPES。
 */
import { RECIPES, type GroundRecipe } from './ground-look.ts';
import { landformAt, type Landforms } from './world-ground.ts';

/** 写进顶点的五个数：uv0 = (草, 土)，uv1 = (碎石, 岩面)，uv2 = (湿, 0)。 */
export type GroundWeights = readonly [grass: number, soil: number, stone: number, rock: number, wet: number];

const KEYS = ['grass', 'soil', 'stone', 'rock', 'wet'] as const;

/** 按地貌的浓淡算配方（纯函数，方便单测）。 */
export function weightsOf(f: Landforms): GroundWeights {
  const out = [0, 0, 0, 0, 0];
  const over = (to: GroundRecipe, amount: number) => {
    if (amount <= 0) return;
    for (let i = 0; i < 5; i += 1) out[i] = out[i]! + (to[KEYS[i]!] - out[i]!) * amount;
  };
  // 四个环带打底，再一层层往上盖：次序和浓度同 worldGroundColor。
  over(RECIPES.forest, 1);
  over(RECIPES.plains, f.plains);
  over(RECIPES.ruins, f.ruins);
  over(RECIPES.burnt, f.burnt * 0.94);
  over(RECIPES.wet, f.wet * 0.9);
  over(RECIPES.lush, f.lush * 0.72);
  over(RECIPES.scree, f.rock * (1 - f.burnt * 0.5) * 0.9);
  over(f.lake ? RECIPES.sand : RECIPES.gravel, f.beach * 0.85);
  over(RECIPES.bed, f.bed);
  over(RECIPES.arena, f.arena);
  over(RECIPES.cliff, f.cliff);
  return out as unknown as GroundWeights;
}

/** (x, z) 处的五个数。 */
export function groundWeights(x: number, z: number): GroundWeights {
  return weightsOf(landformAt(x, z));
}
