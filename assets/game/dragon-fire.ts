/**
 * 古龙喷的火：从嘴里往前的一股火焰。
 * 做法是“翻页动画”：开场做好 FIRE_FRAMES 张网格（同一股火在 8 个时刻的样子，首尾相接），喷的时候每秒换 FIRE_FPS 张——
 * 全程只有 1 个实体、借用公共的半透明发光材质，不占新的材质；也没有粒子系统。
 * 一张网格 = 几十个顺着火势拉长的小火团：靠嘴的是亮橙黄色、往外变深橙、变暗红、散开、淡没。颜色超过 1 的部分会泛光。
 * 只是画面：伤害早在出手那一步就由规则层结算了，火的长度按规则的出手距离（中心到中心 5.1 米）定，不会看着烧到了却没掉血太多。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { EntityHandle, World } from '@forgeax/engine/ecs';
import { MeshFilter, MeshRenderer, ShadowParticipation, Visibility, VisibilityStateValue } from '@forgeax/engine/render';
import { Transform } from '@forgeax/engine/scene';
import type { AssetHandle } from '@forgeax/engine/types';
import type { MaterialHandle } from './materials.ts';
import { mix, MeshKit, type Rgb } from './mesh-kit.ts';
import { BREATH_FADE, BREATH_FROM, BREATH_TO, type BossBreath } from './model-monster-layer.ts';

export const FIRE_FRAMES = 8;
export const FIRE_FPS = 18;
/** 第 1 代喷多远、最远处多宽（米，半径）；跟着首领的个头放大。 */
export const FIRE_LENGTH = 4.6;
export const FIRE_WIDTH = 1.15;
const TONGUES = 84;

const HOT: Rgb = [1.7, 0.78, 0.14];
const MID: Rgb = [1.5, 0.4, 0.045];
const EDGE: Rgb = [0.75, 0.1, 0.015];
const ASH: Rgb = [0.16, 0.05, 0.03];

/** 0～1 的伪随机数（固定的，不碰规则层的随机数）。 */
const rand = (i: number, salt: number): number => {
  const v = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

/** 第 frame 张：火朝 +Z，嘴在原点，长 1 份 = FIRE_LENGTH 米。每个火团从嘴边出发、一圈（8 张）走完全程，错开着走，所以首尾相接。 */
export function fireKit(frame: number): MeshKit {
  const kit = new MeshKit();
  for (let i = 0; i < TONGUES; i += 1) {
    const s = (rand(i, 1) + frame / FIRE_FRAMES) % 1;
    const angle = rand(i, 2) * Math.PI * 2 + s * 1.6;
    const spread = (0.05 + FIRE_WIDTH * s ** 1.15) * Math.sqrt(rand(i, 3)) * 0.85;
    const size = (0.09 + 0.30 * s ** 0.8) * (0.55 + 0.9 * rand(i, 4) ** 1.5);
    const color = s < 0.3 ? mix(HOT, MID, s / 0.3) : s < 0.7 ? mix(MID, EDGE, (s - 0.3) / 0.4) : mix(EDGE, ASH, (s - 0.7) / 0.3);
    const alpha = Math.min(1, s / 0.05) * (s < 0.4 ? 0.55 : 0.55 * (1 - (s - 0.4) / 0.6) ** 1.6);
    const first = kit.colors.length;
    // 越往外越往上飘（热气）。
    kit.ball(Math.cos(angle) * spread, Math.sin(angle) * spread * 0.8 + s * s * 0.5, s * FIRE_LENGTH, size * 0.7, size * 0.64, size * (2.6 - 0.7 * s), color, mix(color, HOT, 0.25 * (1 - s)), 6, 4);
    for (let k = first + 3; k < kit.colors.length; k += 4) kit.colors[k] = alpha;
  }
  return kit;
}

const smooth = (a: number, b: number, t: number): number => {
  const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return k * k * (3 - 2 * k);
};

export class DragonFire {
  readonly meshEntityCount = 1;
  private readonly entity: EntityHandle;
  private readonly meshes: AssetHandle<'mesh'>[];
  private frame = 0;
  private shown = false;

  constructor(private readonly world: World, private readonly assets: AssetRegistry, material: MaterialHandle) {
    this.meshes = Array.from({ length: FIRE_FRAMES }, (_, i) => assets.createOwned(fireKit(i).toMeshAsset()).unwrap());
    this.entity = world
      .spawn(
        { component: Transform, data: { pos: [0, -500, 0] } },
        { component: MeshFilter, data: { assetHandle: this.meshes[0]! } },
        { component: MeshRenderer, data: { materials: [material] } },
        { component: Visibility, data: { state: VisibilityStateValue.hidden } },
        { component: ShadowParticipation, data: { cast: false, receive: false } },
      )
      .unwrap();
  }

  /** 现在看得见吗（测试 / 状态摘要用）。 */
  get visible(): boolean {
    return this.shown;
  }

  /** 每帧调一次；breath = 首领这一帧喷不喷（MonsterView.breath）。 */
  update(breath: BossBreath | null): void {
    const show = breath !== null;
    if (show !== this.shown) {
      this.shown = show;
      this.world.set(this.entity, Visibility, { state: show ? VisibilityStateValue.inherited : VisibilityStateValue.hidden }).unwrap();
    }
    if (breath === null) return;
    const frame = Math.floor(breath.age * FIRE_FPS) % FIRE_FRAMES;
    if (frame !== this.frame) {
      this.frame = frame;
      this.world.set(this.entity, MeshFilter, { assetHandle: this.meshes[frame]! }).unwrap();
    }
    // 一张嘴就冲出去（0.1 秒到全长）；收的时候往嘴里缩短、变细（不离开嘴，离开了看着像一根掉下来的火把）。
    const out = 0.25 + 0.75 * smooth(BREATH_FROM, BREATH_FROM + 0.1, breath.age);
    const gone = smooth(BREATH_TO - 0.05, BREATH_TO + BREATH_FADE, breath.age);
    const size = breath.scale;
    const thin = size * (1 - 0.8 * gone) * (0.55 + 0.45 * out);
    const [dx, dy, dz] = breath.dir;
    const yaw = Math.atan2(dx, dz), pitch = -Math.asin(Math.max(-1, Math.min(1, dy)));
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cx = Math.cos(pitch / 2), sx = Math.sin(pitch / 2);
    this.world
      .set(this.entity, Transform, {
        pos: [breath.at[0], breath.at[1], breath.at[2]],
        quat: [cy * sx, sy * cx, -sy * sx, cy * cx],
        scale: [thin, thin, size * out * (1 - 0.95 * gone)],
      })
      .unwrap();
  }

  dispose(): void {
    this.world.despawn(this.entity).unwrap();
    for (const mesh of this.meshes.splice(0)) this.assets.release(mesh).unwrap();
  }
}
