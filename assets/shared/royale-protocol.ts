/**
 * 天宫大逃杀：引擎（游戏逻辑 Worker）和前端（HUD 页面）之间的消息格式（契约文件）。
 * 走 GameHost.port（双向）。两边都只认 type 以 'br-' 开头的消息，其余忽略。
 * 这个文件只放类型和很小的纯函数，引擎和前端都会引入它，所以不能 import 引擎运行时或 DOM。
 */

import type { EquippedRarity, Rarity, Slot } from '../sim/types.ts';

/** 头顶标签：引擎把世界坐标投影成屏幕坐标后发给 HUD，HUD 用 DOM 画名字 / 战力 / 血条。 */
export interface HudLabel {
  kind: 'fighter' | 'monster';
  id: number;
  name: string;
  /** 屏幕位置，0～1（左上角为原点）。只发在镜头前、距离内的。 */
  sx: number;
  sy: number;
  /** 离镜头的距离（米），HUD 用来缩放和排序。 */
  dist: number;
  hpFraction: number;
  /** 玩家的战力；怪物为它的档位（1～4）。 */
  power: number;
  /** 是否是自己当前的普攻目标。 */
  targeted: boolean;
}

/** 小地图上的点：扁平数组，每 3 个数一组 [x, z, 类型]；类型 0 = 其他玩家，1 = 怪物（按档位另算），2 = 掉落物。 */
export type MinimapDots = number[];

export interface HudState {
  type: 'br-hud';
  /** 每开一局加 1，HUD 用来丢掉上一局的过期消息。 */
  matchId: number;
  phase: 'running' | 'finished';
  /** 已进行的秒数。 */
  timeSec: number;
  alive: number;
  total: number;
  mapRadius: number;
  self: {
    alive: boolean;
    name: string;
    hp: number;
    maxHp: number;
    atk: number;
    def: number;
    speed: number;
    power: number;
    /** 顺序同 SLOTS：武器、头盔、铠甲、靴子；-1 = 没穿。 */
    gear: [EquippedRarity, EquippedRarity, EquippedRarity, EquippedRarity];
    /** 技能冷却剩余秒数 [冲刺, 旋风斩]；0 = 可用。 */
    skillCd: [number, number];
    kills: number;
    monsterKills: number;
    x: number;
    z: number;
    /** 面向（弧度，同模拟的 yaw）。 */
    yaw: number;
    /** 镜头水平朝向（弧度），小地图可以用它旋转。 */
    cameraYaw: number;
    outsideCircle: boolean;
    /** 淘汰后的名次；活着为 0。 */
    rank: number;
    killedBy: string;
  };
  circle: {
    cx: number;
    cz: number;
    radius: number;
    toRadius: number;
    /** 已开始的缩圈轮数 0～7。 */
    phase: number;
    totalPhases: number;
    shrinking: boolean;
    /** 距离下一次变化（开始缩 / 缩完）的秒数。 */
    secondsToNextChange: number;
    damagePercentPerSecond: number;
  };
  labels: HudLabel[];
  minimap: {
    /** 其他存活玩家：[x, z, 战力, ...]（每 3 个一组）。 */
    fighters: number[];
    /** 存活怪物：[x, z, 档位, ...]。 */
    monsters: number[];
    /** 地上的掉落物：[x, z, 品质, ...]。 */
    loot: number[];
  };
  /** 结算信息；比赛进行中且自己还活着时为 null。 */
  result: null | {
    rank: number;
    won: boolean;
    winnerName: string;
    kills: number;
    monsterKills: number;
    power: number;
    survivedSec: number;
  };
}

/** 即时事件（击杀播报、拾取提示、飘字）。 */
export type HudEvent =
  | { type: 'br-event'; matchId: number; kind: 'kill'; killer: string; victim: string; byCircle: boolean; byMonster: boolean; selfInvolved: boolean; aliveLeft: number }
  | { type: 'br-event'; matchId: number; kind: 'loot'; slot: Slot; rarity: Rarity; equipped: boolean;
      /** 换装前后的战力和属性变化（没换上时前后相同），HUD 用来做“变强了”的表现。 */
      replaced: EquippedRarity; powerBefore: number; powerAfter: number;
      atkDelta: number; defDelta: number; maxHpDelta: number; speedDelta: number }
  /** 自己击杀了怪物：HUD 做连杀计数和“一刀秒”提示。hits = 这只怪吃了自己几次伤害才死。 */
  | { type: 'br-event'; matchId: number; kind: 'monster-kill'; tier: number; hits: number; sx: number; sy: number }
  | { type: 'br-event'; matchId: number; kind: 'damage'; amount: number; dealtBySelf: boolean; sx: number; sy: number; skill: boolean }
  | { type: 'br-event'; matchId: number; kind: 'circle'; phase: number; started: boolean }
  | { type: 'br-event'; matchId: number; kind: 'skill'; skill: 0 | 1 };

/** 前端 → 引擎的命令。 */
export type HudCommand =
  | { type: 'br-command'; kind: 'restart' }
  /** 观战 / 调试：让 AI 接管 0 号玩家（1 开 0 关）。无界面测试和截图用。 */
  | { type: 'br-command'; kind: 'autopilot'; value: 0 | 1 }
  /** 调试：时间加速倍数（1～16），截图和验收用，正式玩法不显示这个入口。 */
  | { type: 'br-command'; kind: 'timescale'; value: number };

export type HudMessage = HudState | HudEvent;

export function isHudMessage(data: unknown): data is HudMessage {
  if (typeof data !== 'object' || data === null) return false;
  const type = (data as { type?: unknown }).type;
  return type === 'br-hud' || type === 'br-event';
}

export function isHudCommand(data: unknown): data is HudCommand {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'br-command';
}
