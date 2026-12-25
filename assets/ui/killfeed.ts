/**
 * 右侧的击杀播报（最新 5 条；首领出现 / 被打死也在这里，类名 boss）和装备提示（换上 / 自动分解 / 拾取中断 / 稀有掉落）。
 * 数据在 hud-store.ts（纯逻辑）里；这里只负责把列表同步成 DOM：
 * 每条播报一个节点（按 id 对应），新来的追加在下面，过期的移除，快过期的加 fade 类淡出；
 * 文字每次都对一遍（没变不写）：自动分解的提示会原地累加。
 * 有职业的人名字前面画职业图标：这种播报拆成几段，建的时候填一次（内容不会再变）。
 * 播报一局也就十几条，所以不用池。
 */
import { makeEl, setStyle, setText } from './dom-util.ts';
import { RAINBOW_CLASS } from './rarity-style.ts';
import { FEED_TTL_MS, isFading, TOAST_TTL_MS, type FeedEntry, type HudStore, type ToastEntry } from './hud-store.ts';

interface Row {
  el: HTMLElement;
  cls: string;
}

/** 把 entries 同步到 container：返回新增了几条。 */
function syncRows<E extends { id: number }>(
  container: HTMLElement,
  rows: Map<number, Row>,
  entries: readonly E[],
  fill: (el: HTMLElement, entry: E) => void,
  className: (entry: E) => string,
): number {
  const doc = container.ownerDocument!;
  const alive = new Set<number>();
  let added = 0;
  for (const entry of entries) {
    alive.add(entry.id);
    let row = rows.get(entry.id);
    if (!row) {
      row = { el: doc.createElement('div'), cls: '' };
      rows.set(entry.id, row);
      container.append(row.el);
      added++;
    }
    fill(row.el, entry);
    const cls = className(entry);
    if (row.cls !== cls) {
      row.cls = cls;
      row.el.className = cls;
    }
  }
  for (const [id, row] of rows) {
    if (alive.has(id)) continue;
    row.el.remove();
    rows.delete(id);
  }
  return added;
}

export function feedRowClass(entry: FeedEntry, nowMs: number): string {
  return `feed-row${entry.self ? ' self' : ''}${entry.circle ? ' circle' : ''}${entry.boss ? ' boss' : ''}${isFading(entry.bornMs, FEED_TTL_MS, nowMs) ? ' fade' : ''}`;
}

export function toastClass(entry: ToastEntry, nowMs: number): string {
  return `toast${entry.equipped ? '' : ' plain'}${entry.rainbow ? ` ${RAINBOW_CLASS}` : ''}${isFading(entry.bornMs, TOAST_TTL_MS, nowMs) ? ' fade' : ''}`;
}

export interface KillfeedView {
  /** 按仓库里的列表刷新 DOM。 */
  render(store: Pick<HudStore, 'feed' | 'toasts'>, nowMs: number): void;
}

function fillFeed(el: HTMLElement, entry: FeedEntry): void {
  if (entry.parts === undefined) setText(el, entry.text);
  else if (el.children.length === 0) {
    el.append(...entry.parts.map((p) => makeEl(el, 'span', p.classId === undefined ? 'feed-text' : `feed-name c-${p.classId}`, p.text)));
  }
}

export function createKillfeedView(feedEl: HTMLElement, toastsEl: HTMLElement): KillfeedView {
  const feedRows = new Map<number, Row>();
  const toastRows = new Map<number, Row>();
  return {
    render(store, nowMs) {
      syncRows(feedEl, feedRows, store.feed, fillFeed, (e) => feedRowClass(e, nowMs));
      syncRows(
        toastsEl,
        toastRows,
        store.toasts,
        (el, e) => {
          setText(el, e.text);
          setStyle(el, '--fx-q', e.equipped ? e.color : null);
        },
        (e) => toastClass(e, nowMs),
      );
    },
  };
}
