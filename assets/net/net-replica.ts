/**
 * 局域网对战，浏览器端：照服务器发来的东西维护一份“复制品”——一个画面层可以直接读的 MatchState。
 *
 *  - createReplica(base)：用开局的底稿建出复制品（怪的表格还原成一条条记录）；
 *  - applyTick(replica, patch)：把一步的补丁打上去（原地改：按编号找到记录，把补丁里的格子写进去；设好 tick 和 events）；
 *  - replicaFocus(replica)：服务器说镜头该跟着几号（倒下以后观战用；服务器就是按这个人周围发细节的）。
 *
 * 复制品和服务器上的真实状态永远“同样的形状”：四个数组的长度和编号都一样，首领永远是最后一只怪。看不到的东西不是没有，而是填着中性值。
 * 复制品只读：画面层不要改它，也不要拿它去调 stepMatch（里面的种子、随机数状态都是假的）。
 *
 * 补丁先整条检查、全部合格才动手写；有一处不对就原样不动、返回一句说明（调用的人应该断开重连，重新要底稿）。
 * 写的时候只认字段表里的路径，绝不把补丁里的键当成属性名直接用。
 */
import type { Fighter, Loot, LootBag, MatchState, Monster } from '../sim/types.ts';
import { type Plan, cloneValue, neutralOf, plansOf, readCell, writeCell } from './net-mask.ts';
import type { NetBase, NetDelta, NetPatch } from './net-protocol.ts';
import { type ViewPolicy, VIEW_POLICY } from './net-view-policy.ts';

interface Meta {
  focus: number;
  policy: ViewPolicy;
}
const metas = new WeakMap<MatchState, Meta>();

// ───────────────────────── 每一格该是什么类型 ─────────────────────────

const NUM = 0;
const BOOL = 1;
const TEXT = 2;
const OBJ = 3;
/** 中性值是 null 的格子（职业、搜刮状态、前摇、决战）：可以是 null、字符串或对象。 */
const LOOSE = 4;

const cellTypes = new WeakMap<Plan, Uint8Array>();
function typesOf(plan: Plan): Uint8Array {
  let types = cellTypes.get(plan);
  if (types === undefined) {
    const sample = neutralOf(plan.kind);
    types = new Uint8Array(plan.cells.length);
    for (let j = 0; j < plan.cells.length; j++) {
      const v = readCell(sample, plan.cells[j]!);
      types[j] = v === null ? LOOSE : typeof v === 'number' ? NUM : typeof v === 'boolean' ? BOOL : typeof v === 'string' ? TEXT : OBJ;
    }
    cellTypes.set(plan, types);
  }
  return types;
}

function fits(type: number, v: unknown): boolean {
  switch (type) {
    case NUM: return typeof v === 'number' && v - v === 0;
    case BOOL: return typeof v === 'boolean';
    case TEXT: return typeof v === 'string';
    case OBJ: return typeof v === 'object' && v !== null;
    default: return v === null || typeof v === 'string' || typeof v === 'object';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** 检查一份“路径 → 值”：路径都认识、类型都对。complete = 必须每一格都带。返回说明，没问题返回 null。 */
function checkDelta(delta: unknown, plan: Plan, complete: boolean): string | null {
  if (!isRecord(delta)) return '不是对象';
  const types = typesOf(plan);
  let count = 0;
  for (const key in delta) {
    const j = plan.index.get(key);
    if (j === undefined) return `不认识的格子 ${key.slice(0, 40)}`;
    if (!fits(types[j]!, delta[key])) return `格子 ${key} 的类型不对`;
    count++;
  }
  if (complete && count !== plan.paths.length) return '新记录缺格子';
  return null;
}

/** 检查一种东西的补丁。length = 复制品里现在有几条；growable = 能不能往后加（散装备、遗物能，角色和怪不能）。 */
function checkEntries(entries: unknown, plan: Plan, length: number, growable: boolean): string | null {
  if (entries === undefined) return null;
  if (!Array.isArray(entries)) return '不是数组';
  let size = length;
  for (let k = 0; k < entries.length; k++) {
    const entry: unknown = entries[k];
    if (!Array.isArray(entry) || entry.length !== 2) return '条目不是 [编号, 变化]';
    const id: unknown = entry[0];
    if (!isIndex(id) || id > size || (id === size && !growable)) return `编号 ${String(id).slice(0, 20)} 不对`;
    const problem = checkDelta(entry[1], plan, id === size);
    if (problem !== null) return `${id} 号：${problem}`;
    if (id === size) size++;
  }
  return null;
}

function writeDelta(record: object, delta: NetDelta, plan: Plan): void {
  for (const key in delta) writeCell(record, plan.cells[plan.index.get(key)!]!, delta[key]);
}

function applyEntries(entries: NetPatch['f'], plan: Plan, list: object[]): void {
  if (entries === undefined) return;
  for (let k = 0; k < entries.length; k++) {
    const entry = entries[k]!;
    const id = entry[0];
    // 编号正好等于数量 = 新的一条：先垫一份中性记录，再把带来的格子（全套）写上。
    if (id === list.length) list.push(cloneValue(neutralOf(plan.kind)));
    writeDelta(list[id]!, entry[1], plan);
  }
}

// ───────────────────────── 对外 ─────────────────────────

/**
 * 用底稿建复制品。底稿里的对象直接拿来用（不再抄一份），所以传进来以后别再动它。
 * 底稿不合格会抛错（这只在刚连上时发生一次，调用的人接住、提示重连）。
 * policy 一般不用传：两边用的是同一版代码里的同一张表。
 */
export function createReplica(base: NetBase, policy: ViewPolicy = VIEW_POLICY): MatchState {
  const plan = plansOf(policy).monster;
  if (!isRecord(base) || !isRecord(base.monsters) || !Array.isArray(base.monsters.keys) || !Array.isArray(base.monsters.rows)) throw new Error('net-replica：底稿不完整');
  if (!Array.isArray(base.fighters) || !Array.isArray(base.loot) || !Array.isArray(base.bags) || !isRecord(base.map) || !isRecord(base.circle)) throw new Error('net-replica：底稿不完整');
  const keys = base.monsters.keys;
  const cells = keys.map((key) => {
    const j = typeof key === 'string' ? plan.index.get(key) : undefined;
    if (j === undefined) throw new Error('net-replica：底稿里怪的字段对不上（两边不是同一版？）');
    return plan.cells[j]!;
  });
  if (cells.length !== plan.cells.length) throw new Error('net-replica：底稿里怪的字段对不上（两边不是同一版？）');
  const types = typesOf(plan);
  const neutral = neutralOf('monster') as Monster;
  const monsters: Monster[] = [];
  for (const row of base.monsters.rows) {
    if (!Array.isArray(row) || row.length !== cells.length) throw new Error('net-replica：底稿里有一只怪的数据不完整');
    const m: Monster = { ...neutral };
    for (let j = 0; j < cells.length; j++) {
      if (!fits(types[plan.index.get(cells[j]!.path)!]!, row[j])) throw new Error('net-replica：底稿里有一只怪的数据类型不对');
      writeCell(m, cells[j]!, row[j]);
    }
    monsters.push(m);
  }
  const replica: MatchState = {
    seed: base.seed, tick: base.tick, phase: base.phase, winnerId: base.winnerId, map: base.map,
    fighters: base.fighters as Fighter[], monsters, loot: base.loot as Loot[], bags: base.bags as LootBag[],
    nextItemUid: base.nextItemUid, circle: base.circle, showdown: base.showdown, rngState: base.rngState, events: [],
  };
  const seats = replica.fighters.length;
  metas.set(replica, { focus: isIndex(base.focus) && base.focus < seats ? base.focus : 0, policy });
  return replica;
}

/** 服务器说镜头该跟着几号。活着的时候就是自己；倒下以后是观战对象。不是 createReplica 建出来的返回 -1。 */
export function replicaFocus(replica: MatchState): number {
  return metas.get(replica)?.focus ?? -1;
}

/**
 * 打一步的补丁。成功返回 null；补丁不合格返回一句说明，这时复制品一个字都没改。
 * 合格的补丁不会抛错。
 */
export function applyTick(replica: MatchState, patch: NetPatch): string | null {
  const meta = metas.get(replica);
  if (meta === undefined) return '这不是 createReplica 建的复制品';
  if (!isRecord(patch)) return '补丁不是对象';
  const tick: unknown = patch.tick;
  if (!isIndex(tick) || tick < replica.tick) return '补丁的步数不对（比现在还早）';
  const plans = plansOf(meta.policy);
  let problem = checkEntries(patch.f, plans.fighter, replica.fighters.length, false);
  if (problem !== null) return `角色 ${problem}`;
  problem = checkEntries(patch.m, plans.monster, replica.monsters.length, false);
  if (problem !== null) return `怪 ${problem}`;
  problem = checkEntries(patch.l, plans.loot, replica.loot.length, true);
  if (problem !== null) return `散装备 ${problem}`;
  problem = checkEntries(patch.b, plans.bag, replica.bags.length, true);
  if (problem !== null) return `遗物 ${problem}`;
  if (patch.g !== undefined) {
    problem = checkDelta(patch.g, plans.global, false);
    if (problem !== null) return `全局 ${problem}`;
  }
  const events: unknown = patch.e;
  if (events !== undefined) {
    if (!Array.isArray(events)) return '事件不是数组';
    for (let k = 0; k < events.length; k++) {
      const e: unknown = events[k];
      if (!isRecord(e) || typeof e.type !== 'string') return '事件的格式不对';
    }
  }
  const focus: unknown = patch.c;
  if (focus !== undefined && (!isIndex(focus) || focus >= replica.fighters.length)) return '镜头跟随的编号不对';

  // 全部合格，动手。
  applyEntries(patch.f, plans.fighter, replica.fighters);
  applyEntries(patch.m, plans.monster, replica.monsters);
  applyEntries(patch.l, plans.loot, replica.loot);
  applyEntries(patch.b, plans.bag, replica.bags);
  if (patch.g !== undefined) writeDelta(replica, patch.g, plans.global);
  if (focus !== undefined) meta.focus = focus;
  replica.tick = tick;
  if (patch.e !== undefined) replica.events = patch.e;
  else if (replica.events.length > 0) replica.events = [];
  return null;
}
