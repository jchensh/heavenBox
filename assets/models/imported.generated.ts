/**
 * 自动生成，不要手改：由 `node tools/models-sync.mjs` 根据 assets/models/ 下各模型的 .meta.json 生成。
 * 内容：模型文件（相对 assets/models/）→ 场景 / 动画片段 / 材质的资产编号，和文件里的节点名。
 * 游戏代码（assets/game/model-registry.ts）按这里的编号加载模型；这里没有的文件 = 还没导入，对应槽位用占位模型。
 */
import type { ImportedIndex } from '../game/model-slots.ts';

export const IMPORTED_MODELS: ImportedIndex = {
  "_test/pipeline_probe.glb": {"importer":"gltf","scene":"01a2742e-dc37-7991-834c-47bbbbc42a09","clips":{"attack_1":"01a2742e-dc38-7553-beec-7e1147aaacd9","idle":"01a2742e-dc38-7553-beec-7e0f7ed1bd1e","run":"01a2742e-dc38-7553-beec-7e1084464cda"},"materials":{"body":"01a2742e-dc37-7991-834c-47b8995d1094","gear_metal":"01a2742e-dc37-7991-834c-47ba2d013963","gear_trim":"01a2748a-70e3-715e-a5ae-c52556f4eed6","team_cloth":"01a2742e-dc37-7991-834c-47b931bc8c95"},"nodes":["rig_probe","hips","spine","head","socket_weapon_r","leg_l","leg_r","body","team","helmet_a","weapon_a"]},
};
