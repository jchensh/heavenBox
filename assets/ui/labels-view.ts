/**
 * 头顶标签：名字 + 战力（玩家）+ 细血条。位置由引擎投影好发过来（sx / sy 为 0～1 的屏幕比例）。
 *  - 节点放在池里反复用（label-pool.ts），不拼 innerHTML；位置用 transform 更新。
 *  - 玩家的战力数字按和我的对比上色：红 = 比我强，绿 = 比我弱，白 = 差不多（10% 以内）；
 *    差距超过 30% 再加一块醒目的牌子：“☠ 危险”（红）或“可击杀”（绿）。
 *  - 俯视镜头下怪很多：五档普通怪都只画一条细血条（类名 mini），首领 / 当前目标才带名字；
 *    档位写在类名里（tier-1 ～ tier-5，首领是 boss），血条的样子随档位一点点升级（见 hud.ui.css）；
 *    首领的名字带代数（“烬冠古龙·二代”）。画哪些、最多画几个由 label-priority.ts 决定。
 *  - 离得越远越小、越淡；近的盖在远的上面。
 *  - 玩家名字下面多一行小字：阶位（颜色跟大阶走）；正在搜刮的加“搜刮中”（站着不动、不还手 = 下手的好机会），
 *    被晕住的加“眩晕”。怪物被晕只是血条变色。
 */
import { BOSS_TIER, NORMAL_MONSTER_TIER_COUNT } from '../sim/config.ts';
import type { HudLabel } from '../shared/royale-protocol.ts';
import { setStyle, setText } from './dom-util.ts';
import { bossName, clamp01, comparePower, formatPower, labelAlpha, labelScale, monsterTierName, truncateName, type PowerRelation } from './hud-format.ts';
import { LabelPool } from './label-pool.ts';
import { monsterShowsName, selectLabels, THREAT_TEXT, threatOf } from './label-priority.ts';
import { realmInfo } from './realm-format.ts';

interface LabelNode {
  root: HTMLElement;
  /** “危险 / 可击杀”牌子（只有玩家标签用）。 */
  tag: HTMLElement;
  name: HTMLElement;
  /** 阶位 + 状态（搜刮中 / 眩晕）那一行小字。 */
  state: HTMLElement;
  power: HTMLElement;
  fill: HTMLElement;
  /** 上一次写进去的类名（没变就不写）。 */
  cls: string;
}

export function labelKey(label: Pick<HudLabel, 'kind' | 'id'>): string {
  return `${label.kind}:${label.id}`;
}

/** 怪物标签的档位类名：首领 = "boss"；普通怪 = "tier-1" ～ "tier-5"（越界的档位取边界）。 */
export function monsterTierClass(tier: number): string {
  const t = Number.isFinite(tier) ? Math.round(tier) : 1;
  if (t >= BOSS_TIER) return 'boss';
  return `tier-${Math.min(NORMAL_MONSTER_TIER_COUNT, Math.max(1, t))}`;
}

/** 怪物标签上写的名字：首领带代数（“烬冠古龙·二代”）；名字为空时按档位补。 */
export function monsterLabelName(label: Pick<HudLabel, 'name' | 'power' | 'generation'>): string {
  const name = label.name || monsterTierName(label.power);
  return label.power >= BOSS_TIER ? bossName(label.generation, name) : name;
}

/** 这个标签该用的类名（纯函数）。 */
export function labelClassName(label: HudLabel, ownPower: number, fresh: boolean): string {
  let cls = 'label';
  if (label.kind === 'monster') {
    cls += ` monster ${monsterTierClass(label.power)}`;
    if (!monsterShowsName(label)) cls += ' mini';
  } else {
    cls += ` fighter ${comparePower(ownPower, label.power) satisfies PowerRelation}`;
    const threat = threatOf(ownPower, label.power);
    if (threat) cls += ` ${threat}`;
  }
  if (label.looting) cls += ' looting';
  if (label.stunned) cls += ' stunned';
  if (label.targeted) cls += ' targeted';
  if (fresh) cls += ' snap';
  return cls;
}

/** 标签的 transform（纯函数）：左上角为原点的像素位置 + 按距离缩放。 */
export function labelTransform(label: Pick<HudLabel, 'sx' | 'sy' | 'dist'>, width: number, height: number): string {
  const x = Math.round(label.sx * width * 10) / 10;
  const y = Math.round(label.sy * height * 10) / 10;
  return `translate(${x}px, ${y}px) scale(${labelScale(label.dist)})`;
}

export const LOOTING_TEXT = '搜刮中';
export const STUNNED_TEXT = '眩晕';

/** 玩家名字下面那行小字：“骑士·中阶 · 搜刮中”。 */
export function labelStateText(label: Pick<HudLabel, 'kind' | 'realmLevel' | 'looting' | 'stunned'>): string {
  const parts: string[] = [];
  if (label.kind === 'fighter') parts.push(realmInfo(label.realmLevel ?? 0).name);
  if (label.stunned) parts.push(STUNNED_TEXT);
  if (label.looting) parts.push(LOOTING_TEXT);
  return parts.join(' · ');
}

export interface LabelsView {
  update(labels: readonly HudLabel[], ownPower: number): void;
  clear(): void;
  /** 当前显示 / 池里一共建过的节点数（调试和测试用）。 */
  readonly activeCount: number;
  readonly createdCount: number;
}

export function createLabelsView(layer: HTMLElement): LabelsView {
  const doc = layer.ownerDocument!;
  const make = (tag: string, cls: string) => {
    const el = doc.createElement(tag);
    el.className = cls;
    return el;
  };
  const pool = new LabelPool<LabelNode>({
    create() {
      const root = make('div', 'label off');
      const inner = make('div', 'label-in');
      const tag = make('span', 'label-tag');
      const name = make('span', 'label-name');
      const state = make('span', 'label-state');
      const power = make('span', 'label-power');
      const bar = make('div', 'label-bar');
      const fill = make('div', 'label-fill');
      bar.append(fill);
      inner.append(tag, name, state, power, bar);
      root.append(inner);
      layer.append(root);
      return { root, tag, name, state, power, fill, cls: 'label off' };
    },
    release(node) {
      node.cls = 'label off';
      node.root.className = node.cls;
    },
  });

  const keys = new Set<string>();
  return {
    update(incoming, ownPower) {
      const labels = selectLabels(incoming);
      const width = layer.clientWidth;
      const height = layer.clientHeight;
      keys.clear();
      for (const label of labels) keys.add(labelKey(label));
      pool.retainOnly(keys);
      for (const label of labels) {
        const { node, fresh } = pool.acquire(labelKey(label));
        const cls = labelClassName(label, ownPower, fresh);
        if (node.cls !== cls) {
          node.cls = cls;
          node.root.className = cls;
        }
        if (label.kind === 'monster') {
          setText(node.name, monsterLabelName(label));
          setText(node.tag, '');
        } else {
          const threat = threatOf(ownPower, label.power);
          setText(node.tag, threat ? THREAT_TEXT[threat] : '');
          setText(node.name, truncateName(label.name));
          setText(node.power, formatPower(label.power));
        }
        setText(node.state, labelStateText(label));
        setStyle(node.state, '--fx-q', label.kind === 'fighter' ? realmInfo(label.realmLevel ?? 0).color : null);
        setStyle(node.fill, 'transform', `scaleX(${Math.round(clamp01(label.hpFraction) * 100) / 100})`);
        setStyle(node.root, 'transform', labelTransform(label, width, height));
        setStyle(node.root, 'opacity', String(labelAlpha(label.dist)));
        setStyle(node.root, 'z-index', String(Math.max(1, 1000 - Math.round(label.dist))));
      }
      pool.endFrame();
    },
    clear() {
      pool.clear();
    },
    get activeCount() {
      return pool.activeCount;
    },
    get createdCount() {
      return pool.createdCount;
    },
  };
}
