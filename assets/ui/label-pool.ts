/**
 * 头顶标签的节点池（纯逻辑，和 DOM 无关，方便测试）。
 * 每帧：对每个要显示的 key 调 acquire，最后调 endFrame；这一帧没被用到的节点会被收回，下次给别的 key 复用。
 * 同一个 key 连续两帧拿到的是同一个节点，所以标签不会闪。
 */
export interface PoolHooks<T> {
  /** 池里没有空闲节点时新建一个。 */
  create(): T;
  /** 节点被收回（这一帧没人用）：应把它藏起来。 */
  release(node: T): void;
}

export interface Acquired<T> {
  node: T;
  /** true = 这个 key 上一帧没有节点（新建的或从空闲里拿的），调用方应该直接跳到新位置而不是滑过去。 */
  fresh: boolean;
}

export class LabelPool<T> {
  private readonly active = new Map<string, T>();
  private readonly seen = new Set<string>();
  private readonly free: T[] = [];
  private created = 0;

  constructor(private readonly hooks: PoolHooks<T>) {}

  acquire(key: string): Acquired<T> {
    this.seen.add(key);
    const existing = this.active.get(key);
    if (existing !== undefined) return { node: existing, fresh: false };
    let node = this.free.pop();
    if (node === undefined) {
      node = this.hooks.create();
      this.created++;
    }
    this.active.set(key, node);
    return { node, fresh: true };
  }

  /**
   * 一帧开始时调用（可选）：先把不在 keys 里的节点收回，这样这一帧新出现的 key 能直接用上刚空出来的节点，
   * 而不是先新建一个（否则一次全换时池子会涨到两倍）。
   */
  retainOnly(keys: ReadonlySet<string>): number {
    let released = 0;
    for (const [key, node] of this.active) {
      if (keys.has(key)) continue;
      this.active.delete(key);
      this.hooks.release(node);
      this.free.push(node);
      released++;
    }
    return released;
  }

  /** 收回这一帧没用到的节点；返回收回了几个。 */
  endFrame(): number {
    let released = 0;
    for (const [key, node] of this.active) {
      if (this.seen.has(key)) continue;
      this.active.delete(key);
      this.hooks.release(node);
      this.free.push(node);
      released++;
    }
    this.seen.clear();
    return released;
  }

  /** 全部收回（换局时用）。 */
  clear(): void {
    this.seen.clear();
    this.endFrame();
  }

  get activeCount(): number {
    return this.active.size;
  }
  get freeCount(): number {
    return this.free.length;
  }
  /** 一共新建过多少个节点（测试用：确认在复用而不是一直新建）。 */
  get createdCount(): number {
    return this.created;
  }
}
