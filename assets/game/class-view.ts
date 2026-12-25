/**
 * 职业的画面：地面预警（前摇）、Q / 大招 / 机制触发的特效、持续状态（赤潮 / 长风 / 千雾）的地面圈、每个职业的背饰。
 * 只读模拟状态和事件，不写规则。根插件 royale.pack.ts 只和 ClassView 打交道。
 */
import type { AssetRegistry } from '@forgeax/engine/assets-runtime';
import type { World } from '@forgeax/engine/ecs';
import type { MatchState, SimEvent } from '../sim/types.ts';
import type { FxAnchor } from './fx.ts';
import type { RoyaleMaterials } from './materials.ts';
import type { HeightField } from './terrain-mesh.ts';

export class ClassView {
  /** 一共占几个带网格的实体（算进 royale.pack.ts 的预算）。 */
  readonly meshEntityCount: number = 0;

  constructor(
    protected readonly world: World,
    protected readonly assets: AssetRegistry,
    protected readonly materials: RoyaleMaterials,
    protected readonly field: HeightField,
  ) {}

  /** 新的一局：收起所有预警和特效，按这局的职业摆好背饰。 */
  beginMatch(_state: MatchState): void {}

  /** 模拟事件（cast-start / cast-release / cast-cancel / class-proc / dash / ult-ready / style-tier / fighter-death）。now = 画面时间（秒）。 */
  onEvent(_event: SimEvent, _now: number, _state: MatchState): void {}

  /** 每帧。anchors = 每个角色这一帧画在哪（下标 = 玩家 id，y 是脚底）；simTime = 规则时间（秒，带插值）。 */
  update(_state: MatchState, _anchors: readonly (FxAnchor & { readonly yaw: number; readonly shown: boolean })[], _now: number, _simTime: number): void {}

  dispose(): void {}
}
