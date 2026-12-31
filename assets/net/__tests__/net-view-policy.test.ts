/**
 * 字段表（net-view-policy.ts）自己的检查：
 *  - 真实对局里出现的每一个字段，表里都有一行（规则层以后加了字段而没登记，这里会红）；表里也没有多余的行；
 *  - 视野半径、观战换人、搜刮闪红这三处“照画面层再写一遍”的东西，和画面层的原版逐个对过。
 */
import { describe, expect, it } from 'vitest';
import { lootingUnderAttack, LOOT_HIT_FLASH_TICKS as HUD_FLASH_TICKS } from '../../game/hud-loot.ts';
import { MAX_DISTANCE, SPECTATE_DELAY_TICKS as CAMERA_DELAY_TICKS, chooseCameraTarget, visibleGroundRadius } from '../../game/royale-camera.ts';
import { setSelfId } from '../../game/self-id.ts';
import { BOT_NAMES, LOOT_INTERACT_RADIUS, LOOT_KEEP_RADIUS } from '../../sim/config.ts';
import type { MatchState } from '../../sim/types.ts';
import { focusOf, formOf, plansOf, projectFighter, readCell, tierOf } from '../net-mask.ts';
import { cleanName, reservedNames } from '../net-protocol.ts';
import {
  type PolicyKind,
  ASPECT_DEFAULT, FAR_REFRESH_TICKS, GLOBAL_NOT_SYNCED, LOOT_HIT_FLASH_TICKS, NEAR_LOOT_DETAIL, SPECTATE_DELAY_TICKS, VIEW_EXTRA_MARGIN, VIEW_LEAVE_MARGIN, VIEW_POLICY,
  clampAspect, viewRadius, viewRange,
} from '../net-view-policy.ts';
import { ITEM_SHAPE, shapeOf } from './event-expect.ts';
import { newMatch, runTo, stepScripted, wire } from './net-fixtures.ts';

/** 走到第 5 分钟的一局：有掉落、有遗物（没有就继续走到有为止）、有人在搜刮 / 前摇过。 */
function busyState(): MatchState {
  const state = newMatch(4401);
  runTo(state, 18000);
  while (state.bags.length === 0 && state.phase === 'running' && state.tick < 40000) stepScripted(state);
  return state;
}

/** 真实记录里每一个“表里该有一行”的路径：表里有同名的行就到此为止，否则是对象就往里走一层。 */
function leafPaths(record: object, rows: ReadonlySet<string>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (rows.has(path)) out.push(path);
    else if (value !== null && typeof value === 'object' && !Array.isArray(value)) out.push(...leafPaths(value, rows, path));
    else out.push(path);
  }
  return out;
}

describe('字段表和真实状态对得上', () => {
  const state = busyState();
  const samples: Record<PolicyKind, object[]> = { fighter: state.fighters, monster: state.monsters, loot: state.loot, bag: state.bags, global: [state] };

  it('这一局里四种东西都有', () => {
    expect(state.loot.length).toBeGreaterThan(0);
    expect(state.bags.length).toBeGreaterThan(0);
  });

  for (const kind of Object.keys(VIEW_POLICY) as PolicyKind[]) {
    it(`${kind}：真实状态里的每个字段表里都有一行，表里的每一行真实状态里都有`, () => {
      const rows = VIEW_POLICY[kind];
      const names = new Set(rows.map((r) => r.path));
      expect(names.size).toBe(rows.length);
      const seen = new Set<string>();
      for (const record of samples[kind]) for (const path of leafPaths(record, names)) seen.add(path);
      // map.terrain 是可选字段，世界地图才有；这一局用的就是世界地图。
      expect([...seen].filter((p) => !names.has(p))).toEqual([]);
      expect([...names].filter((p) => !seen.has(p))).toEqual([]);
    });

    it(`${kind}：每一行都写了为什么；标了 lazy 的行在远处确实给了东西`, () => {
      for (const row of VIEW_POLICY[kind]) {
        expect(row.why.length).toBeGreaterThan(1);
        if (row.lazy) expect(formOf(row, 'far')).not.toBeNull();
        if (row.tier === 'never' && row.coarse === undefined && row.boss === undefined) {
          for (const tier of ['far', 'near', 'self'] as const) expect(formOf(row, tier)).toBeNull();
        }
      }
    });
  }

  it('全局里不按格子同步的那几行，名字都对得上', () => {
    const names = new Set(VIEW_POLICY.global.map((r) => r.path));
    for (const path of GLOBAL_NOT_SYNCED) expect(names.has(path)).toBe(true);
    expect(plansOf().global.paths.some((p) => GLOBAL_NOT_SYNCED.includes(p))).toBe(false);
  });

  it('从不发的那几样确实是 never：种子、随机数、装备编号、出生点、电脑的打算', () => {
    const tierOfRow = (kind: PolicyKind, path: string) => VIEW_POLICY[kind].find((r) => r.path === path)?.tier;
    for (const path of ['seed', 'rngState', 'nextItemUid', 'map.seed', 'map.spawnPoints']) expect(tierOfRow('global', path)).toBe('never');
    for (const path of ['isBot', 'goal', 'brain']) expect(tierOfRow('fighter', path)).toBe('never');
    for (const path of ['atk', 'returning', 'attackCdTicks', 'stunImmuneTicks']) expect(tierOfRow('monster', path)).toBe('never');
  });
});

/**
 * 表里一格装的是对象 / 数组的（整格发）：格子里面有哪些字段，钉在这里。
 * 规则层往这些对象里加一个字段，它会跟着那一格自动发出去，而“每个字段表里都有一行”查不到格子里面；
 * 所以这里先红，逼着回来看新字段该不该跟着发（不该，就把那一格拆开一行行登记）。
 * 写法：对象的字段展开到叶子，数组写成 []。
 */
const WHOLE_CELLS: Readonly<Record<string, readonly string[]>> = {
  // 前摇：技能、是不是大招、锁死的方向、倒数——都是画预警要用的。近处原样发。
  'fighter cls.cast': ['skill', 'ult', 'dirX', 'dirZ', 'ticks', 'totalTicks'],
  // 这一次冲刺碰过谁（只给本人）。
  'fighter cls.dashTouched': ['[]'],
  // 装备：本人是整件；别人是标准件（同样这些字段，值是固定的）。
  'fighter gear': ITEM_SHAPE.map((k) => `[].${k}`),
  // 搜刮窗口：本人原样；别人是空壳（同样这些字段，除了“刚挨打的那一步”都是固定值）。
  'fighter looting': ['sourceKind', 'sourceId', 'itemUid', 'windowOpenTick', 'itemTick', 'decideTick', 'moveArmed', 'lastHitTick', 'handled'],
  // 两个技能的冷却（只给本人）。
  'fighter skillCdTicks': ['[]'],
  'loot item': [...ITEM_SHAPE],
  'bag items': ITEM_SHAPE.map((k) => `[].${k}`),
  // 决战：全场原样发。
  'global showdown': ['startTick', 'fighterIds[]', 'stage', 'fromRadius', 'arenaRadius', 'shrinkTick', 'holdTick', 'closeTick', 'closedTick'],
  // 障碍物：开局随底稿发一次。
  'global map.obstacles': ['[].kind', '[].x', '[].z', '[].r', '[].variant'],
};

describe('整格发的对象：格子里面的字段钉死', () => {
  /** 走完一整局，沿路把每个“值是对象 / 数组”的格子里出现过的字段收起来。从不发的格子（电脑的记忆、出生点）不算。 */
  function collect(): Map<string, Set<string>> {
    const seen = new Map<string, Set<string>>();
    const state = newMatch(4401);
    const note = (kind: PolicyKind, records: readonly object[]): void => {
      const plan = plansOf()[kind];
      for (const cell of plan.cells) {
        if ((['far', 'near', 'self'] as const).every((tier) => formOf(cell.row, tier) === null && formOf(cell.row, tier, true) === null)) continue;
        for (const record of records) {
          const value = readCell(record, cell);
          if (value === null || typeof value !== 'object') continue;
          const key = `${kind} ${cell.path}`;
          let shape = seen.get(key);
          if (shape === undefined) seen.set(key, (shape = new Set<string>()));
          shapeOf(value, '', shape);
        }
      }
    };
    while (state.phase === 'running' && state.tick < 54000) {
      stepScripted(state);
      note('fighter', state.fighters);
      note('global', [state]);
    }
    note('monster', state.monsters);
    note('loot', state.loot);
    note('bag', state.bags);
    // 地图不在按格子同步的那几样里（开局发一次），单独看。
    seen.set('global map.obstacles', shapeOf(state.map.obstacles));
    return seen;
  }

  it('每个整格发的对象，里面的字段和登记的一样', { timeout: 60_000 }, () => {
    const seen = collect();
    expect([...seen.keys()].sort()).toEqual(Object.keys(WHOLE_CELLS).sort());
    for (const [key, shape] of seen) expect([...shape].sort(), key).toEqual([...WHOLE_CELLS[key]!].sort());
  });
});

describe('表里的理由要照实写：这两样“不发”，但不是秘密', () => {
  it('下一件装备的编号恒等于散装备的件数加 1（件数是公开的）；电脑的名字都在固定名单里，而且真人取不了这些名字', () => {
    const state = newMatch(777);
    let checked = 0;
    while (state.phase === 'running' && state.tick < 12000) {
      stepScripted(state);
      if (state.nextItemUid !== state.loot.length + 1) throw new Error(`第 ${state.tick} 步：nextItemUid ${state.nextItemUid}，散装备 ${state.loot.length} 件`);
      checked++;
    }
    expect(checked).toBeGreaterThan(10000);
    expect(state.loot.length).toBeGreaterThan(50);
    for (const f of state.fighters) {
      expect((BOT_NAMES as readonly string[]).includes(f.name)).toBe(f.isBot);
      expect(f.isBot).toBe(f.id >= 3);
      if (f.isBot) expect(cleanName(f.name, reservedNames())).not.toBe(f.name);
    }
    // 所以表里这两行的理由不能写成“保密”。
    for (const [kind, path] of [['fighter', 'isBot'], ['global', 'nextItemUid']] as const) {
      const why = VIEW_POLICY[kind].find((r) => r.path === path)!.why;
      expect(why).toContain('不是秘密');
    }
  });
});

describe('视野半径', () => {
  it('和画面层的公式一致：镜头拉到最远时看得到的最远地面（已含画面层自己的 6 米）再加 8 米', () => {
    for (let aspect = 1; aspect <= 2.4001; aspect += 0.05) {
      expect(viewRadius(aspect)).toBeCloseTo(visibleGroundRadius(MAX_DISTANCE, aspect) + VIEW_EXTRA_MARGIN, 9);
    }
    // 16:9 看得到 34.5 米；带鱼屏 3440×1440（2.39）看得到 42.9 米；上限 2.4 是 43.1 米（加上 14 米约 57 米）。
    expect(viewRadius(16 / 9)).toBeCloseTo(34.5 + 14, 1);
    expect(viewRadius(3440 / 1440)).toBeCloseTo(42.9 + 14, 1);
    expect(viewRadius(2.4)).toBeCloseTo(57.06, 1);
  });

  it('宽高比收进 1～2.4；坏数按 16:9', () => {
    expect(viewRadius(0.3)).toBe(viewRadius(1));
    expect(viewRadius(5)).toBe(viewRadius(2.4));
    expect(viewRadius(32 / 9)).toBeCloseTo(visibleGroundRadius(MAX_DISTANCE, 2.4) + VIEW_EXTRA_MARGIN, 9);
    for (const bad of [NaN, Infinity, -Infinity, undefined, null, '2', {}]) expect(clampAspect(bad)).toBe(ASPECT_DEFAULT);
    expect(viewRadius(NaN)).toBe(viewRadius(16 / 9));
  });

  it('进出有 4 米缓冲：已经在近处的要出了外圈才算远', () => {
    const { enter, leave } = viewRange(16 / 9);
    expect(leave - enter).toBe(VIEW_LEAVE_MARGIN);
    const mid = (enter + 1) ** 2;
    expect(tierOf(mid, 'far', enter, leave)).toBe('far');
    expect(tierOf(mid, 'absent', enter, leave)).toBe('far');
    expect(tierOf(mid, 'near', enter, leave)).toBe('near');
    expect(tierOf(mid, 'self', enter, leave)).toBe('near');
    expect(tierOf(enter ** 2, 'far', enter, leave)).toBe('near');
    expect(tierOf((leave + 0.01) ** 2, 'near', enter, leave)).toBe('far');
  });

  it('看得到整件装备的距离 = 够得着的距离加一点，而且比“窗口还开着”的距离小', () => {
    expect(NEAR_LOOT_DETAIL).toBeGreaterThan(LOOT_INTERACT_RADIUS);
    expect(NEAR_LOOT_DETAIL).toBeLessThanOrEqual(LOOT_KEEP_RADIUS);
    expect(FAR_REFRESH_TICKS.monster).toBe(30);
    expect(FAR_REFRESH_TICKS.fighter).toBeGreaterThanOrEqual(1);
  });
});

describe('和画面层再写一遍的地方，两边一致', () => {
  it('常数一样', () => {
    expect(SPECTATE_DELAY_TICKS).toBe(CAMERA_DELAY_TICKS);
    expect(LOOT_HIT_FLASH_TICKS).toBe(HUD_FLASH_TICKS);
  });

  it('镜头跟谁：一整局里每一步、每个座位，focusOf 和画面层的 chooseCameraTarget 选的是同一个人', { timeout: 60_000 }, () => {
    const state = newMatch(909);
    const mine = [0, 1, 2, 3, 4, 5, 6, 7];
    const theirs = [0, 1, 2, 3, 4, 5, 6, 7];
    let switches = 0;
    const check = (afterEndTicks: number) => {
      for (let seat = 0; seat < 8; seat++) {
        setSelfId(seat);
        const want = chooseCameraTarget(state, theirs[seat]!, afterEndTicks / 60);
        const got = focusOf(state, seat, mine[seat]!, afterEndTicks);
        if (got !== want) throw new Error(`第 ${state.tick} 步（结束后 ${afterEndTicks} 步）${seat} 号：应该跟 ${want}，算出来是 ${got}`);
        if (want !== theirs[seat] && want !== seat) switches++;
        theirs[seat] = want;
        mine[seat] = got;
      }
    };
    try {
      while (state.phase === 'running' && state.tick < 54000) {
        stepScripted(state);
        check(0);
      }
      expect(state.phase).toBe('finished');
      // 结束以后规则不再走，镜头靠“结束后过了多少步”接着算：刚倒下的先停一会儿，再去冠军身上。
      for (let after = 1; after <= SPECTATE_DELAY_TICKS + 30; after++) check(after);
      for (let seat = 0; seat < 8; seat++) expect(mine[seat]).toBe(state.winnerId);
      // 这一局里确实发生过“倒下以后换人看”。
      expect(switches).toBeGreaterThan(3);
    } finally {
      setSelfId(0);
    }
  });

  it('搜刮时刚挨打的闪红：别人看到的空壳，和画面层用真实状态判断的结果一样', () => {
    const state = newMatch(31);
    const f = state.fighters[1]!;
    const base = { sourceKind: 'loot' as const, sourceId: 3, itemUid: 9, windowOpenTick: 5, itemTick: 5, decideTick: 17, moveArmed: true, handled: 2 };
    state.tick = 1000;
    for (const lastHitTick of [-1, 0, 1000 - HUD_FLASH_TICKS - 1, 1000 - HUD_FLASH_TICKS, 999, 1000]) {
      f.looting = { ...base, lastHitTick };
      const seen = wire(state);
      seen.fighters[1] = projectFighter(f, 'near', state.tick);
      expect(lootingUnderAttack(seen, seen.fighters[1]!)).toBe(lootingUnderAttack(state, f));
      // 除了“挨打的那一步”，别的什么都不带。
      expect(seen.fighters[1]!.looting).toMatchObject({ sourceId: -1, itemUid: 0, windowOpenTick: 0, itemTick: 0, decideTick: 0, moveArmed: false, handled: 0 });
    }
    f.looting = null;
    expect(projectFighter(f, 'near', state.tick).looting).toBeNull();
  });
});
