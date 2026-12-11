/**
 * 怪物的“一体式”模型：把 actor-models.ts 里分件的怪物模型拼成一个网格。
 * 这一版场上有三百多只怪，成群出现、一两刀就死，所以每只怪只用 1 个网格实体（首领多 1 个发光的光环）：
 * 不再单独转手脚，动作全靠整体的位移 / 倾斜 / 压扁拉长来做（见 monster-view.ts）。
 */
import { buildMonsterModels, type ActorModel, type RigKind } from './actor-models.ts';
import { MeshKit, type Vec3 } from './mesh-kit.ts';

export interface MonsterModel {
  readonly rig: RigKind;
  /** 头顶标签的高度（米）。 */
  readonly height: number;
  /** 身体：所有受光部件拼成的一个网格（用白色受光材质 × 顶点色）。 */
  readonly body: MeshKit;
  /** 发光部件（只有首领的光环）：单独一个实体，因为要用不受光的发光材质，还要自己转。 */
  readonly glow?: { readonly kit: MeshKit; readonly pivot: Vec3 };
}

/** 把分件模型拼成一体：每个部件按“关节相对根的位置”平移后并进同一个网格。 */
export function mergeModel(model: ActorModel): MonsterModel {
  const body = new MeshKit();
  const origin = new Map<string, Vec3>();
  let glow: MonsterModel['glow'];
  for (const def of model.parts) {
    const parent = def.parent === '' ? ([0, 0, 0] as const) : origin.get(def.parent) ?? ([0, 0, 0] as const);
    const at: Vec3 = [parent[0] + def.pivot[0], parent[1] + def.pivot[1], parent[2] + def.pivot[2]];
    origin.set(def.name, at);
    if (def.material === 'glow') glow = { kit: def.kit, pivot: at };
    else body.append(def.kit, { x: at[0], y: at[1], z: at[2] });
  }
  return glow === undefined ? { rig: model.rig, height: model.height, body } : { rig: model.rig, height: model.height, body, glow };
}

/** 怪物档位（1～4）→ 一体式模型。 */
export function buildMergedMonsterModels(): MonsterModel[] {
  return buildMonsterModels().map(mergeModel);
}
