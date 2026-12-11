/**
 * 头顶标签：名字 + 战力（玩家）+ 细血条。位置由引擎投影好发过来（sx / sy 为 0～1 的屏幕比例）。
 *  - 节点放在池里反复用（label-pool.ts），不拼 innerHTML；位置用 transform 更新。
 *  - 玩家的战力数字按和我的对比上色：红 = 比我强，绿 = 比我弱，白 = 差不多（10% 以内）；
 *    差距超过 30% 再加一块醒目的牌子：“☠ 危险”（红）或“可击杀”（绿）。
 *  - 俯视镜头下怪很多：小怪只画一条细血条（类名 mini），精英 / 首领 / 当前目标才带名字；
 *    画哪些、最多画几个由 label-priority.ts 决定。
 *  - 离得越远越小、越淡；近的盖在远的上面。
 */
import type { HudLabel } from '../shared/royale-protocol.ts';
import { setStyle, setText } from './dom-util.ts';
import { clamp01, comparePower, formatPower, labelAlpha, labelScale, monsterTierName, truncateName, type PowerRelation } from './hud-format.ts';
import { LabelPool } from './label-pool.ts';
import { monsterShowsName, selectLabels, THREAT_TEXT, threatOf } from './label-priority.ts';

interface LabelNode {
  root: HTMLElement;
  /** “危险 / 可击杀”牌子（只有玩家标签用）。 */
  tag: HTMLElement;
  name: HTMLElement;
  power: HTMLElement;
  fill: HTMLElement;
  /** 上一次写进去的类名（没变就不写）。 */
  cls: string;
}

export function labelKey(label: Pick<HudLabel, 'kind' | 'id'>): string {
  return `${label.kind}:${label.id}`;
}

/** 这个标签该用的类名（纯函数）。 */
export function labelClassName(label: HudLabel, ownPower: number, fresh: boolean): string {
  let cls = 'label';
  if (label.kind === 'monster') {
    cls += ` monster tier-${Math.min(4, Math.max(1, Math.round(label.power)))}`;
    if (!monsterShowsName(label)) cls += ' mini';
  } else {
    cls += ` fighter ${comparePower(ownPower, label.power) satisfies PowerRelation}`;
    const threat = threatOf(ownPower, label.power);
    if (threat) cls += ` ${threat}`;
  }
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
      const power = make('span', 'label-power');
      const bar = make('div', 'label-bar');
      const fill = make('div', 'label-fill');
      bar.append(fill);
      inner.append(tag, name, power, bar);
      root.append(inner);
      layer.append(root);
      return { root, tag, name, power, fill, cls: 'label off' };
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
          setText(node.name, label.name || monsterTierName(label.power));
          setText(node.tag, '');
        } else {
          const threat = threatOf(ownPower, label.power);
          setText(node.tag, threat ? THREAT_TEXT[threat] : '');
          setText(node.name, truncateName(label.name));
          setText(node.power, formatPower(label.power));
        }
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
