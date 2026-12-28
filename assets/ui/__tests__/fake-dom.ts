/**
 * 测试用的极简假 DOM（vitest 跑在 node 里，没有真 DOM 也没有 canvas）。
 * 只实现 HUD 用到的那几样：textContent、className / classList、style.setProperty、append / remove / replaceChildren、
 * addEventListener、blur、hidden、ownerDocument.createElement、按 data-ui-part 查询；canvas 的 2D 上下文只记录调用。
 */
import { HUD_PARTS } from '../hud-view.ts';

export class FakeClassList {
  constructor(private readonly owner: FakeElement) {}
  private get list(): string[] {
    return this.owner.className.split(/\s+/).filter(Boolean);
  }
  contains(c: string) {
    return this.list.includes(c);
  }
  add(...cs: string[]) {
    const set = new Set(this.list);
    for (const c of cs) set.add(c);
    this.owner.className = [...set].join(' ');
  }
  remove(...cs: string[]) {
    this.owner.className = this.list.filter((c) => !cs.includes(c)).join(' ');
  }
  toggle(c: string, force?: boolean) {
    const on = force ?? !this.contains(c);
    if (on) this.add(c);
    else this.remove(c);
    return on;
  }
}

export class FakeStyle {
  readonly props = new Map<string, string>();
  writes = 0;
  setProperty(name: string, value: string) {
    this.props.set(name, value);
    this.writes++;
  }
  getPropertyValue(name: string) {
    return this.props.get(name) ?? '';
  }
  removeProperty(name: string) {
    this.props.delete(name);
    this.writes++;
  }
}

export interface DrawCall {
  name: string;
  args: readonly unknown[];
}

/** 假的 2D 上下文：方法调用和属性赋值（'set:属性名'）都记下来。 */
export function createFakeContext(): { ctx: CanvasRenderingContext2D; calls: DrawCall[] } {
  const calls: DrawCall[] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      return (...args: unknown[]) => {
        calls.push({ name: prop, args });
      };
    },
    set(target, prop: string, value) {
      target[prop] = value;
      calls.push({ name: `set:${prop}`, args: [value] });
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

export class FakeElement {
  className = '';
  tagName: string;
  readonly classList = new FakeClassList(this);
  readonly style = new FakeStyle();
  readonly listeners = new Map<string, Set<(e: unknown) => void>>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  hidden = false;
  blurred = 0;
  clientWidth = 0;
  clientHeight = 0;
  width = 300;
  height = 150;
  textWrites = 0;
  readonly attrs = new Map<string, string>();
  readonly drawing = createFakeContext();
  ownerDocument = fakeDocument;
  private text = '';

  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
  }
  get textContent(): string {
    return this.text;
  }
  set textContent(value: string) {
    this.text = value;
    this.textWrites++;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  getContext(kind: string) {
    return this.tagName === 'CANVAS' && kind === '2d' ? this.drawing.ctx : null;
  }
  append(...nodes: FakeElement[]) {
    for (const n of nodes) {
      n.parentElement = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes: FakeElement[]) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.append(...nodes);
  }
  remove() {
    const p = this.parentElement;
    if (!p) return;
    p.children = p.children.filter((c) => c !== this);
    this.parentElement = null;
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, ...event });
  }
  get listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
  blur() {
    this.blurred++;
  }
  /** 自己和所有后代的文字（按顺序用 | 连接，跳过空的）。 */
  get allText(): string {
    const own = this.text ? [this.text] : [];
    return [...own, ...this.children.map((c) => c.allText).filter(Boolean)].join('|');
  }
  /** 第一个指定类名的后代。 */
  find(cls: string): FakeElement | undefined {
    for (const c of this.children) {
      if (c.classList.contains(cls)) return c;
      const deep = c.find(cls);
      if (deep) return deep;
    }
    return undefined;
  }
}

/** 假的 <video>：不解码，只记住放没放、地址还在不在。什么时候算“真的放出画面了”由测试发 'playing' 事件说了算。 */
export class FakeVideo extends FakeElement {
  /** 造出来过的全部视频（测试自己清空）。 */
  static readonly all: FakeVideo[] = [];
  /** 浏览器认不认 WebM / VP9。 */
  static supported = true;
  /** play() 要不要被拦下（自动播放策略）。 */
  static blocked = false;
  src = '';
  currentTime = 0;
  paused = true;
  muted = false;
  loop = false;
  playsInline = false;
  plays = 0;
  error: { message: string } | null = null;

  constructor() {
    super('video');
    FakeVideo.all.push(this);
  }
  canPlayType(type: string) {
    return FakeVideo.supported && type.includes('vp9') ? 'probably' : '';
  }
  play(): Promise<void> {
    if (FakeVideo.blocked) return Promise.reject(Object.assign(new Error('自动播放被拦'), { name: 'NotAllowedError' }));
    this.plays++;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  load() {}
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
    this.attrs.delete(name);
  }
  /** 还占着解码器：有地址就算。 */
  get alive() {
    return this.src !== '';
  }
}

export const fakeDocument = {
  createElement(tag: string): FakeElement {
    return tag === 'video' ? new FakeVideo() : new FakeElement(tag);
  },
};

export const asEl = (el: FakeElement) => el as unknown as HTMLElement;

export interface FakeHudRoot {
  root: ParentNode;
  parts: Record<string, FakeElement>;
  /** 假 ShadowRoot 的 activeElement。 */
  focus(el: FakeElement | null): void;
}

/** 造一个包含全部 data-ui-part 的假根节点（每个部件都有一个父节点）；omit 里的故意不给。 */
export function createFakeHudRoot(omit: string[] = []): FakeHudRoot {
  const parts: Record<string, FakeElement> = {};
  for (const name of HUD_PARTS) {
    if (omit.includes(name)) continue;
    const el = new FakeElement();
    const parent = new FakeElement();
    const grand = new FakeElement();
    grand.append(parent);
    parent.append(el);
    parts[name] = el;
  }
  for (const name of ['labels', 'floaters']) if (parts[name]) Object.assign(parts[name]!, { clientWidth: 1000, clientHeight: 500 });
  if (parts.minimap) Object.assign(parts.minimap, { clientWidth: 200, clientHeight: 200 });
  if (parts.result) {
    parts.result.hidden = true;
    parts.result.className = 'result off';
  }
  const root = {
    activeElement: null as FakeElement | null,
    querySelector(selector: string) {
      const name = /^\[data-ui-part="([^"]+)"\]$/.exec(selector)?.[1];
      return name ? (parts[name] ?? null) : null;
    },
  };
  return {
    root: root as unknown as ParentNode,
    parts,
    focus(el) {
      root.activeElement = el;
    },
  };
}

/** 假端口：记录发出去的命令；deliver 模拟引擎发来一条消息。 */
export class FakePort {
  readonly sent: unknown[] = [];
  readonly listeners = new Set<(e: { data: unknown }) => void>();
  started = 0;
  closed = 0;
  onmessage: unknown = null;
  addEventListener(type: string, fn: (e: { data: unknown }) => void) {
    if (type === 'message') this.listeners.add(fn);
  }
  removeEventListener(type: string, fn: (e: { data: unknown }) => void) {
    if (type === 'message') this.listeners.delete(fn);
  }
  start() {
    this.started++;
  }
  close() {
    this.closed++;
  }
  postMessage(data: unknown) {
    this.sent.push(data);
  }
  deliver(data: unknown) {
    for (const fn of [...this.listeners]) fn({ data });
  }
}

/** 假 window：只管事件监听。 */
export class FakeWindow {
  readonly listeners = new Map<string, Set<(e: unknown) => void>>();
  addEventListener(type: string, fn: (e: never) => void) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(fn as (e: unknown) => void);
  }
  removeEventListener(type: string, fn: (e: never) => void) {
    this.listeners.get(type)?.delete(fn as (e: unknown) => void);
  }
  dispatch(type: string, event: Record<string, unknown> = {}) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(event);
  }
  get listenerCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}
