/**
 * 怪物空间网格：只是加速用的“草稿”，不是对局状态（不进存档，不影响任何结果）。
 *
 * 为什么要有：怪物有一千六百只左右，“每个玩家把全部怪扫一遍”的循环（单位挤开、选普攻目标）
 * 和“每只待机的怪把全部玩家扫一遍”的循环每步都要跑，是模拟里最花时间的三处。
 * 有了网格，它们只看自己附近几格里的怪。
 *
 * 怎么保证结果和“全部扫一遍”一模一样（确定性的前提）：
 *  - 每一步在 stepMatch 开头用怪物当前的位置整张重建（rebuildMonsterGrid），一步结束就作废，不依赖上一步留下的任何东西，
 *    所以测试里直接改怪物坐标、读档、两局交替推进都没问题；
 *  - 一步之内怪物位置只会在 stepMonsters 里变，变了就调 moveMonsterInGrid 改登记（重生在一步的最后，之后没人再查）；
 *  - 查询返回的是“可能在范围内”的怪（按格子取，只多不少），而且按 id 从小到大排好——
 *    调用方照旧逐只做原来的距离判断，顺序和原来的全表循环一致，所以算出来的每一位小数都相同；
 *  - 网格只对“重建它的那个 state 的那一步”有效（isMonsterGridFresh）；不是的话调用方走原来的全表循环。
 */
import { MAP_RADIUS } from './config.ts';
import type { MatchState } from './types.ts';

/** 格子边长（米）。查询半径一般 3～11 米，一次查询碰到 1～4 格。 */
const CELL = 12;
const ORIGIN = -MAP_RADIUS - CELL;
const SIZE = Math.ceil((MAP_RADIUS * 2 + CELL * 2) / CELL);

/**
 * 每格一条链表：cellHead[格] 是这一格里第一只怪的 id（-1 = 空），nextInCell / prevInCell 串起同一格的其他怪。
 * 全用定长的数字数组，重建时不产生垃圾。格子里的顺序不重要：查询时会统一按 id 排好。
 */
const cellHead = new Int32Array(SIZE * SIZE).fill(-1);
let nextInCell = new Int32Array(0);
let prevInCell = new Int32Array(0);
/** 每只怪登记在哪一格（-1 = 没登记：重建时已经死了）。 */
let cellOfMonster = new Int32Array(0);

/** 这一步里，哪些格子在某个活人的“警戒距离方框”里（1 = 是）。 */
const fighterMask = new Uint8Array(SIZE * SIZE);
const maskedCells: number[] = [];

/** 测试用开关：关掉以后所有调用方都走原来的全表循环（用来核对两条路的结果完全一样）。 */
let gridEnabled = true;
export function setMonsterGridEnabled(enabled: boolean): void {
  gridEnabled = enabled;
  gridState = null;
  gridTick = -1;
}

let gridState: MatchState | null = null;
let gridTick = -1;
let gridMaxRadius = 0;

function coord(v: number): number {
  let c = Math.floor((v - ORIGIN) / CELL);
  // 写成“不在范围内就夹住”，NaN 也会落到 0，不会算出非法下标。
  if (!(c >= 0)) c = 0;
  else if (c >= SIZE) c = SIZE - 1;
  return c;
}

/** 让网格失效（之后的查询方会走全表循环，直到下一次重建）。 */
export function invalidateMonsterGrid(): void {
  gridState = null;
  gridTick = -1;
}

/** 网格是不是刚为这个 state 的这一步重建过。 */
export function isMonsterGridFresh(state: MatchState): boolean {
  return gridState === state && gridTick === state.tick;
}

/** 重建时活着的怪里最大的碰撞半径（查询方用它决定要看多远）。 */
export function monsterGridMaxRadius(): number {
  return gridMaxRadius;
}

/**
 * 按怪物当前位置整张重建。
 * 只登记活着的怪：这一步里怪只会死、不会活过来（重生在一步的最后）。
 */
export function rebuildMonsterGrid(state: MatchState): void {
  if (!gridEnabled) return;
  cellHead.fill(-1);

  const monsters = state.monsters;
  if (cellOfMonster.length < monsters.length) {
    cellOfMonster = new Int32Array(monsters.length);
    nextInCell = new Int32Array(monsters.length);
    prevInCell = new Int32Array(monsters.length);
  }
  let maxRadius = 0;
  // 从大到小登记（每次插到链表头），这样每格里正好是 id 从小到大，查询时几乎不用再排。
  for (let i = monsters.length - 1; i >= 0; i--) {
    const m = monsters[i]!;
    if (!m.alive) {
      cellOfMonster[i] = -1;
      continue;
    }
    const c = coord(m.z) * SIZE + coord(m.x);
    const head = cellHead[c]!;
    nextInCell[i] = head;
    prevInCell[i] = -1;
    if (head >= 0) prevInCell[head] = i;
    cellHead[c] = i;
    cellOfMonster[i] = c;
    if (m.radius > maxRadius) maxRadius = m.radius;
  }
  gridMaxRadius = maxRadius;
  gridState = state;
  gridTick = state.tick;
}

/**
 * 标出离活人不超过 reach 米（按方框算，只多不少）的格子，给 monsterMayBeNearFighter 用。
 * 要在玩家这一步移动完之后、怪物行动之前调。
 */
export function markFightersInMonsterGrid(state: MatchState, reach: number): void {
  if (!gridEnabled) return;
  for (let i = 0; i < maskedCells.length; i++) fighterMask[maskedCells[i]!] = 0;
  maskedCells.length = 0;
  const fighters = state.fighters;
  for (let i = 0; i < fighters.length; i++) {
    const f = fighters[i]!;
    if (!f.alive) continue;
    const x0 = coord(f.x - reach);
    const x1 = coord(f.x + reach);
    const z0 = coord(f.z - reach);
    const z1 = coord(f.z + reach);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const c = cz * SIZE + cx;
        if (fighterMask[c] === 0) {
          fighterMask[c] = 1;
          maskedCells.push(c);
        }
      }
    }
  }
}

/**
 * 这只怪（重建之后没挪过位置的）附近可能有活人吗？
 * false = markFightersInMonsterGrid 那一刻 reach 米以内肯定没有活人；true = 可能有，要自己再量一遍。
 */
export function monsterMayBeNearFighter(monsterId: number): boolean {
  if (!gridEnabled) return true;
  const c = cellOfMonster[monsterId]!;
  return c < 0 || fighterMask[c] === 1;
}

/** 怪物挪到了 (x, z)：换格子的话改登记。 */
export function moveMonsterInGrid(monsterId: number, x: number, z: number): void {
  if (!gridEnabled) return;
  const old = cellOfMonster[monsterId]!;
  const c = coord(z) * SIZE + coord(x);
  if (c === old) return;
  if (old >= 0) {
    const prev = prevInCell[monsterId]!;
    const next = nextInCell[monsterId]!;
    if (prev >= 0) nextInCell[prev] = next;
    else cellHead[old] = next;
    if (next >= 0) prevInCell[next] = prev;
  }
  const head = cellHead[c]!;
  nextInCell[monsterId] = head;
  prevInCell[monsterId] = -1;
  if (head >= 0) prevInCell[head] = monsterId;
  cellHead[c] = monsterId;
  cellOfMonster[monsterId] = c;
}

/** 查询结果：怪物 id，从小到大。只有前 n 个有效（n = queryMonstersNear 的返回值）。 */
export const monsterQuery: number[] = [];

/**
 * 把“位置的 x、z 都在 (x ± reach, z ± reach) 方框里”的怪全部找出来（按格子取，可能多带一些方框外的），
 * id 从小到大写进 monsterQuery，返回个数。重建时已经死了的怪不在里面；这一步里才死的还在，调用方要自己看 alive。
 */
export function queryMonstersNear(x: number, z: number, reach: number): number {
  const x0 = coord(x - reach);
  const x1 = coord(x + reach);
  const z0 = coord(z - reach);
  const z1 = coord(z + reach);
  const out = monsterQuery;
  let n = 0;
  for (let cz = z0; cz <= z1; cz++) {
    for (let cx = x0; cx <= x1; cx++) {
      for (let id = cellHead[cz * SIZE + cx]!; id >= 0; id = nextInCell[id]!) {
        // 插入排序：每格里基本有序，几格拼起来也只有几十个。
        let at = n;
        while (at > 0 && out[at - 1]! > id) {
          out[at] = out[at - 1]!;
          at--;
        }
        out[at] = id;
        n++;
      }
    }
  }
  return n;
}
