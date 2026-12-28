/**
 * 背饰挂在身体的哪里：挂在谁下面、在它的坐标里摆在哪。
 * 有战士模型时是骨骼 socket_back，跟着上半身动；没有（占位木偶）就跟着根。
 */
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { ChildOf, Transform } from '@forgeax/engine/scene';
import type { Vec3 } from './mesh-kit.ts';

export type Quat = readonly [number, number, number, number];

export interface BackMount {
  readonly parent: EntityHandle;
  readonly pos: Vec3;
  readonly quat: Quat;
  readonly scale: number;
}

/** 四元数相乘：先做 b，再做 a。 */
export function mulQuat(a: Quat, b: Quat): [number, number, number, number] {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/**
 * 挂到骨骼 bone 上、但摆得和模型的根 root 一样正（+Y 朝上、+Z 朝脸）的那个姿势：骨骼自己的朝向是乱的，这里取它的反转抵掉。
 * 必须在模型刚建好、动画还没动过骨骼的时候调（那时才是初始姿势）。
 */
export function restMount(world: World, bone: EntityHandle, root: EntityHandle): BackMount {
  let turn: Quat = [0, 0, 0, 1], size = 1;
  for (let e = bone; e !== root; ) {
    const t = world.get(e, Transform).unwrap();
    turn = mulQuat([t.quat[0]!, t.quat[1]!, t.quat[2]!, t.quat[3]!], turn);
    size *= t.scale[1]!;
    const up = world.get(e, ChildOf);
    if (!up.ok) break;
    e = (up.value as { parent: EntityHandle }).parent;
  }
  const long = Math.hypot(...turn);
  return { parent: bone, pos: [0, 0, 0], quat: [-turn[0] / long, -turn[1] / long, -turn[2] / long, turn[3] / long], scale: 1 / size };
}
