/**
 * 量画面用的调试报告（?probe=1，默认关，见 shared/probe-message.ts）：这一帧画面里的角色、怪、掉落物各在屏幕的哪里。
 * 纯函数，只读模拟状态和画面层已经算好的位置（和头顶标签用的是同一份锚点、同一个镜头投影），不改任何东西。
 * 量数工具 tools/readability.mjs 拿它在截图上圈出“身体”和“脚下一圈地面”。
 */
import { BOSS_TIER, FIGHTER_RADIUS } from '../sim/config.ts';
import type { MatchState } from '../sim/types.ts';
import type { ProbeItem, ProbeKind } from '../shared/probe-message.ts';
import type { LabelSources } from './hud-bridge.ts';
import type { Projector, ScreenPoint } from './screen-projection.ts';
import { selfId } from './self-id.ts';

/** 一帧最多报这么多个（离镜头跟着的人近的优先）。量数用不着更多，消息也不至于太大。 */
export const PROBE_LIMIT = 60;
/** 掉落物当成多高、多宽来量（米）：散件浮在离地半米多的地方，连光柱根部一起算“它”。 */
export const PROBE_LOOT_HEIGHT = 1.2;
export const PROBE_LOOT_RADIUS = 0.45;

export interface ProbeView {
  readonly project: Projector;
  /** 人、怪、散件踩的那一层的高度（field.sample）。 */
  readonly groundAt: (x: number, z: number) => number;
  /** 这一点在哪个环带（0 古林 / 1 原野 / 2 废堡 / 3 王座）。 */
  readonly ringAt: (x: number, z: number) => number;
  /** 镜头跟着的人在哪（按离他远近排先后、粗筛）和粗筛的距离（米）。 */
  readonly focusX: number;
  readonly focusZ: number;
  readonly range: number;
  /** 某个战士画出来比规则里大多少倍（主角 1.4，见 self-look.ts）。 */
  readonly bodyScale: (fighterId: number) => number;
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;
const inside = (p: ScreenPoint) => p.front && p.sx >= 0 && p.sx <= 1 && p.sy >= 0 && p.sy <= 1;

export function buildProbeItems(state: MatchState, anchors: LabelSources, view: ProbeView): ProbeItem[] {
  const { project, groundAt, ringAt } = view;
  const found: { item: ProbeItem; away: number }[] = [];
  const add = (kind: ProbeKind, id: number, tier: number, boss: boolean, x: number, y: number, z: number, height: number, radius: number) => {
    const away = Math.hypot(x - view.focusX, z - view.focusZ);
    if (away > view.range) return;
    const foot = project(x, y, z), head = project(x, y + height, z);
    // 脚和头都要在画面里：只露半个身子的量出来不准。
    if (!inside(foot) || !inside(head)) return;
    // 镜头固定朝北：屏幕右边是世界的 -X，屏幕上方是 +Z（royale-camera.ts 的 SCREEN_RIGHT / SCREEN_UP）。
    const side = project(x - 1, y, z), north = project(x, y, z + 1);
    found.push({
      away,
      item: {
        kind, id, tier, boss, ring: ringAt(x, z),
        fx: round4(foot.sx), fy: round4(foot.sy), hx: round4(head.sx), hy: round4(head.sy),
        mx: round4(Math.abs(side.sx - foot.sx)), mz: round4(Math.abs(north.sy - foot.sy)),
        radius: Math.round(radius * 100) / 100, dist: Math.round(foot.dist * 10) / 10,
      },
    });
  };
  for (const f of state.fighters) {
    const a = anchors.fighters[f.id];
    if (!f.alive || a === undefined) continue;
    const scale = view.bodyScale(f.id);
    add(f.id === selfId() ? 'self' : 'fighter', f.id, 0, false, a.x, a.y, a.z, a.model.height * scale, FIGHTER_RADIUS * scale);
  }
  for (const m of state.monsters) {
    const a = anchors.monsters[m.id];
    // 没画出来的怪（身体池满了）不报：画面上没有它。
    if (!m.alive || a === undefined || a.drawn === false) continue;
    add('monster', m.id, m.tier, m.tier >= BOSS_TIER, a.x, a.y, a.z, a.model.height, m.radius);
  }
  for (const l of state.loot) if (l.alive) add('loot', l.id, l.item.rarity, false, l.x, groundAt(l.x, l.z), l.z, PROBE_LOOT_HEIGHT, PROBE_LOOT_RADIUS);
  for (const b of state.bags) {
    if (!b.alive) continue;
    let best = 0;
    for (const item of b.items) best = Math.max(best, item.rarity);
    add('bag', b.id, best, false, b.x, groundAt(b.x, b.z), b.z, PROBE_LOOT_HEIGHT, PROBE_LOOT_RADIUS);
  }
  // 自己永远排第一，其余按离镜头跟着的人由近到远。
  found.sort((p, q) => (p.item.kind === 'self' ? -1 : q.item.kind === 'self' ? 1 : p.away - q.away));
  return found.slice(0, PROBE_LIMIT).map((p) => p.item);
}
