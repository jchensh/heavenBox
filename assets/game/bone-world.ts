/**
 * 骨骼上的一点现在在世界的哪里：从这根骨头一路乘到最上面的父级（位置 / 旋转 / 缩放）。
 * 画面系统排在引擎的动画之前，所以读到的是上一帧的姿势（晚 1/60 秒，看不出来）。只给少数几根骨头用（现在是古龙的嘴），别拿去逐顶点算。
 */
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import type { Vec3 } from './mesh-kit.ts';

export function boneWorldPoint(world: World, bone: EntityHandle, local: Vec3): Vec3 {
  let [x, y, z] = local;
  let entity = bone;
  for (;;) {
    const t = world.get(entity, Transform).unwrap();
    const [qx, qy, qz, qw] = [t.quat[0]!, t.quat[1]!, t.quat[2]!, t.quat[3]!];
    const sx = x * t.scale[0]!, sy = y * t.scale[1]!, sz = z * t.scale[2]!;
    // v + 2q × (q × v + w v)
    const cx = qy * sz - qz * sy + qw * sx, cy = qz * sx - qx * sz + qw * sy, cz = qx * sy - qy * sx + qw * sz;
    x = sx + 2 * (qy * cz - qz * cy) + t.pos[0]!;
    y = sy + 2 * (qz * cx - qx * cz) + t.pos[1]!;
    z = sz + 2 * (qx * cy - qy * cx) + t.pos[2]!;
    const up = world.get(entity, ChildOf);
    if (!up.ok) return [x, y, z];
    entity = (up.value as { parent: EntityHandle }).parent;
  }
}
