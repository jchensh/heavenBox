/**
 * 复制品不变量：服务器“只发变了的”（net-sync.ts）+ 浏览器“打补丁”（net-replica.ts），
 * 每一步的结果都必须等于定义——net-view.ts 的 projectView 把真实状态整份遮一遍得到的东西。
 * 逐步核对的办法写在 replica-harness.ts 开头。这个文件：一整局（远处每步都更新，逐字段相等）、电脑座位和跳着发、
 * 中途连进来、每步重建 share、“怪变了没有”的名单有没有漏、坏补丁和坏底稿。用默认间隔的那一局在 net-replica-lazy.test.ts。
 */
import { describe, expect, it } from 'vitest';
import { BOSS_TIER } from '../../sim/config.ts';
import type { Monster } from '../../sim/types.ts';
import { formOf, plansOf, projectMonster } from '../net-mask.ts';
import type { NetPatch } from '../net-protocol.ts';
import { applyTick, createReplica, replicaFocus } from '../net-replica.ts';
import { MONSTER_STAMP_FIELDS, createTickShare, createViewerSync } from '../net-sync.ts';
import { NEAR, SELF, createBaseline, createTiers, eyeOf, projectView, updateTiers } from '../net-view.ts';
import { VIEW_POLICY } from '../net-view-policy.ts';
import { firstDiff, newMatch, runTo, same, stepScripted, wire } from './net-fixtures.ts';
import { harness } from './replica-harness.ts';

describe('复制品每一步都等于“照字段表遮一遍”的结果', () => {
  it('一整局（三个真人按脚本走到第 8 分钟），远处每步都更新：逐字段相等', { timeout: 120_000 }, () => {
    const h = harness(20261231, { fighter: 1, monster: 1 });
    for (const w of h.watchers) h.checkFull(w);
    const started = performance.now();
    while (h.state.phase === 'running' && h.state.tick < 28800) h.advance(h.state.tick < 300);
    for (const w of h.watchers) h.checkFull(w);
    const seconds = (performance.now() - started) / 1000;
    process.stdout.write(
      `[net-replica] 整局核对：${h.counts.ticks} 步 × 3 人，整份核对 ${h.counts.fullChecks} 次，单只怪核对 ${h.counts.monsterChecks} 次，` +
      `补丁平均 ${Math.round(h.counts.patchBytes / h.counts.ticks / 3)} 字节 / 人 / 步（远处每步都更新），用时 ${seconds.toFixed(1)} 秒\n`,
    );
    // 这一局确实覆盖到了：有人倒下以后换人看、有掉落、有遗物。
    expect(h.state.tick).toBe(28800);
    expect(h.state.fighters.slice(0, 3).filter((f) => !f.alive).length).toBe(3);
    expect(h.counts.focusMoves).toBeGreaterThanOrEqual(3);
    expect(h.state.loot.length).toBeGreaterThan(100);
    expect(h.state.bags.length).toBeGreaterThan(2);
  });

  it('电脑的座位也能当观看者；跳着发（三步才发一次）也追得上', { timeout: 60_000 }, () => {
    const state = newMatch(4401);
    const baseline = createBaseline(state, 9);
    let share = createTickShare(state, baseline);
    const seats = [5, 0];
    const syncs = seats.map((seat) => createViewerSync({ seat, aspect: 16 / 9, baseline, farRefreshTicks: { fighter: 1, monster: 1 } }));
    const replicas = syncs.map((s) => createReplica(wire(s.begin(state, share))));
    const tiers = seats.map((seat) => createTiers(state, seat));
    seats.forEach((seat, k) => updateTiers(tiers[k]!, state, eyeOf(seat, 16 / 9)));
    for (let t = 1; t <= 1500; t++) {
      stepScripted(state);
      share = createTickShare(state, baseline, share);
      if (t % 3 !== 0) continue;
      seats.forEach((seat, k) => {
        expect(applyTick(replicas[k]!, wire(syncs[k]!.tick(state, share)))).toBeNull();
        updateTiers(tiers[k]!, state, eyeOf(seat, 16 / 9));
        // 跳过的那两步的事件当然没有了（事件只属于当步）；状态必须追平。
        const want = projectView(state, tiers[k]!, seat, baseline);
        if (!same(replicas[k], want)) throw new Error(`第 ${state.tick} 步 ${seat} 号：${firstDiff(replicas[k], want)}`);
      });
    }
  });

  it('中途连进来：拿到的底稿就是那一刻的整份；不传 share 也一样；之后照常跟', () => {
    const state = newMatch(20261231);
    const baseline = createBaseline(state, 31);
    let share = createTickShare(state, baseline);
    for (let t = 0; t < 4000; t++) {
      stepScripted(state);
      share = createTickShare(state, baseline, share);
    }
    for (const seat of [1, 6]) {
      const eye = eyeOf(seat, 2);
      const tiers = createTiers(state, seat);
      updateTiers(tiers, state, eye);
      const want = projectView(state, tiers, seat, baseline);
      want.events = [];
      const a = createViewerSync({ seat, aspect: 2, baseline, farRefreshTicks: { fighter: 1, monster: 1 } });
      const b = createViewerSync({ seat, aspect: 2, baseline });
      const baseA = a.begin(state, share);
      const baseB = b.begin(state);
      expect(JSON.stringify(baseB)).toBe(JSON.stringify(baseA));
      const replica = createReplica(wire(baseA));
      expect(firstDiff(replica, want)).toBe('');
      expect(replicaFocus(replica)).toBe(seat);
      for (let t = 0; t < 120; t++) {
        stepScripted(state);
        share = createTickShare(state, baseline, share);
        expect(applyTick(replica, wire(a.tick(state, share)))).toBeNull();
        updateTiers(tiers, state, eye);
      }
      expect(firstDiff(replica, projectView(state, tiers, seat, baseline))).toBe('');
    }
  });

  it('窗口变了形状（setAspect）：下一步就按新的视野半径发；复制品仍然等于“照新半径遮一遍”的结果', () => {
    const state = newMatch(20261231);
    const baseline = createBaseline(state, 32);
    let share = createTickShare(state, baseline);
    for (let t = 0; t < 4000; t++) {
      stepScripted(state);
      share = createTickShare(state, baseline, share);
    }
    const seat = 1;
    const count = (tiers: { fighters: Uint8Array; monsters: Uint8Array }) => tiers.monsters.reduce((n, t) => n + (t >= NEAR ? 1 : 0), 0) + tiers.fighters.reduce((n, t) => n + (t >= NEAR ? 1 : 0), 0);
    // 半屏窗口（接近方形）进的房间。
    const sync = createViewerSync({ seat, aspect: 1, baseline, farRefreshTicks: { fighter: 1, monster: 1 } });
    const replica = createReplica(wire(sync.begin(state, share)));
    let eye = eyeOf(seat, 1);
    const tiers = createTiers(state, seat);
    updateTiers(tiers, state, eye);
    const narrow = count(tiers);
    const step = (): void => {
      stepScripted(state);
      share = createTickShare(state, baseline, share);
      expect(applyTick(replica, wire(sync.tick(state, share)))).toBeNull();
      updateTiers(tiers, state, eye);
      const diff = firstDiff(replica, projectView(state, tiers, seat, baseline));
      if (diff !== '') throw new Error(`第 ${state.tick} 步：${diff}`);
    };
    for (let t = 0; t < 30; t++) step();
    // 最大化到带鱼屏：从下一步起，视野半径是 2.4 的（不调 setAspect 的话，这里的复制品会和“照新半径遮一遍”对不上）。
    sync.setAspect(2.4);
    eye = eyeOf(seat, 2.4);
    step();
    const wide = count(tiers);
    expect(wide).toBeGreaterThan(narrow);
    expect(sync.tiers.monsters).toEqual(tiers.monsters);
    // 和“一进门就是带鱼屏”的人看到的近处是同一批（变宽时，原来近的还在新半径里，新进来的按进视野的半径算）。
    const fresh = createTiers(state, seat);
    updateTiers(fresh, state, eye);
    const extra = tiers.monsters.reduce((n, t, i) => n + (t !== fresh.monsters[i] ? 1 : 0), 0);
    expect(extra).toBe(0);
    for (let t = 0; t < 30; t++) step();
    // 再拉回窄的：已经在近处的要出了新的外圈才收回，之后数量回落。
    sync.setAspect(1);
    eye = eyeOf(seat, 1);
    for (let t = 0; t < 30; t++) step();
    expect(count(tiers)).toBeLessThan(wide);
    // 坏数按 16:9。
    sync.setAspect(Number.NaN);
    eye = eyeOf(seat, 16 / 9);
    for (let t = 0; t < 5; t++) step();
  });

  it('每一步都重新建 share（不传上一步的）也对，只是慢', () => {
    const state = newMatch(55);
    const baseline = createBaseline(state, 1);
    const sync = createViewerSync({ seat: 0, aspect: 16 / 9, baseline });
    const replica = createReplica(wire(sync.begin(state)));
    const tiers = createTiers(state, 0);
    const eye = eyeOf(0, 16 / 9);
    updateTiers(tiers, state, eye);
    for (let t = 0; t < 90; t++) {
      stepScripted(state);
      expect(applyTick(replica, wire(sync.tick(state, createTickShare(state, baseline))))).toBeNull();
      updateTiers(tiers, state, eye);
    }
    // 不传上一步 = 所有怪都当成“刚变过”，所以远处的位置也是当步的：整份相等。
    expect(firstDiff(replica, projectView(state, tiers, 0, baseline))).toBe('');
  });

  it('没先 begin 就 tick、拿别的局的 share：直接报错，不会发出半截东西', () => {
    const state = newMatch(56);
    const baseline = createBaseline(state, 1);
    const other = createBaseline(state, 2);
    const sync = createViewerSync({ seat: 0, aspect: 16 / 9, baseline });
    expect(() => sync.tick(state, createTickShare(state, baseline))).toThrow();
    sync.begin(state);
    expect(() => sync.tick(state, createTickShare(state, other))).toThrow();
    expect(() => sync.begin(state, createTickShare(state, other))).toThrow();
  });
});

describe('“怪这一步变了没有”的名单没有漏', () => {
  it('字段表里会发出去的每一格，真实值一变，下一步的补丁就把它带上（照字段表逐格试）', () => {
    const state = newMatch(20261231);
    runTo(state, 600);
    const baseline = createBaseline(newMatch(20261231), 5);
    const seat = 0;
    const eye = eyeOf(seat, 16 / 9);
    const own = state.fighters[seat]!;
    // 找一只在视野里的普通怪、一只很远的普通怪，再加首领。
    const dist = (m: Monster) => Math.hypot(m.x - own.x, m.z - own.z);
    const nearOne = state.monsters.find((m) => m.tier !== BOSS_TIER && m.alive && dist(m) < eye.enter - 5)!;
    const farOne = state.monsters.find((m) => m.tier !== BOSS_TIER && m.alive && dist(m) > eye.leave + 50)!;
    const boss = state.monsters[state.monsters.length - 1]!;
    expect(nearOne).toBeDefined();
    expect(farOne).toBeDefined();
    const plan = plansOf().monster;
    let tried = 0;
    for (const m of [nearOne, farOne, boss]) {
      for (const cell of plan.cells) {
        const tier = m === nearOne || m === boss ? 'near' : 'far';
        if (formOf(cell.row, tier, m === boss) === null || cell.path === 'id' || cell.path === 'tier') continue;
        // 每一格单独试：同一份状态的拷贝上，开局 → 改这一格 → 下一步。
        const copy = wire(state);
        const target = copy.monsters[m.id]! as unknown as Record<string, number | boolean>;
        const sync = createViewerSync({ seat, aspect: 16 / 9, baseline, farRefreshTicks: { fighter: 1, monster: 1 } });
        let share = createTickShare(copy, baseline);
        const replica = createReplica(wire(sync.begin(copy, share)));
        const value = target[cell.path]!;
        // 挑一个“发出去的样子也会变”的新值。
        target[cell.path] = typeof value === 'boolean' ? !value
          : cell.path === 'hp' ? (value as number) * 0.4
          : cell.path === 'targetFighterId' ? ((value as number) >= 0 ? -1 : 3)
          : cell.path === 'stunTicks' ? ((value as number) > 0 ? 0 : 9)
          : (value as number) + 2;
        copy.tick += 1;
        copy.events.length = 0;
        share = createTickShare(copy, baseline, share);
        const patch = wire(sync.tick(copy, share));
        expect(applyTick(replica, patch)).toBeNull();
        const want = projectMonster(copy.monsters[m.id]!, tier, baseline.monsters[m.id]!);
        const before = projectMonster(state.monsters[m.id]!, tier, baseline.monsters[m.id]!);
        // 最大生命是“配合血量百分比”的：只有百分比跟着变了才算数（满血的怪会从 100 变 99）。
        if (same(want, before)) {
          expect(cell.path).toBe('maxHp');
          continue;
        }
        expect(firstDiff(replica.monsters[m.id], want), `怪 ${m.id}（${tier}）的 ${cell.path} 变了，补丁没带上`).toBe('');
        expect((patch.m ?? []).some((entry) => entry[0] === m.id)).toBe(true);
        tried++;
      }
    }
    expect(tried).toBeGreaterThan(25);
    // 名单里没有“表里从不发”的字段（它们变不变都不该触发重算）。
    for (const name of MONSTER_STAMP_FIELDS) {
      const row = VIEW_POLICY.monster.find((r) => r.path === name)!;
      expect(row.tier !== 'never' || row.coarse !== undefined || row.boss !== undefined).toBe(true);
    }
  });
});

describe('坏补丁：整条拒收，复制品一个字不改', () => {
  const state = newMatch(60);
  runTo(state, 1500);
  const baseline = createBaseline(newMatch(60), 3);
  const sync = createViewerSync({ seat: 0, aspect: 16 / 9, baseline });
  const base = wire(sync.begin(state));
  const tick = state.tick + 1;
  const fullLoot = { id: state.loot.length, alive: true, x: 1, z: 2, item: base.loot[0]?.item ?? { uid: 0, slot: 'weapon', rarity: 0, main: { maxHp: 0, atk: 1, def: 0, speed: 0 }, affixes: [], score: 2 } };
  const bad: [string, unknown][] = [
    ['不是对象', null],
    ['是数组', []],
    ['没有步数', { f: [] }],
    ['步数不是整数', { tick: 1.5 }],
    ['步数倒退', { tick: state.tick - 1 }],
    ['f 不是数组', { tick, f: {} }],
    ['条目不是两项', { tick, f: [[0]] }],
    ['编号不是数', { tick, f: [['0', { x: 1 }]] }],
    ['编号是负的', { tick, m: [[-1, { x: 1 }]] }],
    ['角色编号越界', { tick, f: [[8, { x: 1 }]] }],
    ['怪不能往后加', { tick, m: [[state.monsters.length, { x: 1 }]] }],
    ['变化不是对象', { tick, f: [[0, 5]] }],
    ['变化是数组', { tick, f: [[0, [1]]] }],
    ['不认识的格子', { tick, f: [[0, { evil: 1 }]] }],
    ['想改原型', JSON.parse(`{"tick":${tick},"f":[[0,{"__proto__":{"x":1}}]]}`)],
    ['想改构造器', { tick, f: [[0, { constructor: 1 }]] }],
    ['数字格子给了字符串', { tick, f: [[0, { x: '5' }]] }],
    ['数字格子给了 null', { tick, m: [[3, { hp: null }]] }],
    ['数字格子给了无穷大', JSON.parse(`{"tick":${tick},"f":[[0,{"x":1e999}]]}`)],
    ['布尔格子给了数', { tick, f: [[0, { alive: 1 }]] }],
    ['文字格子给了数', { tick, f: [[0, { name: 5 }]] }],
    ['对象格子给了数', { tick, f: [[0, { gear: 5 }]] }],
    ['对象格子给了 null', { tick, f: [[0, { gear: null }]] }],
    ['嵌套格子写成了整块', { tick, f: [[0, { cls: { fury: 1 } }]] }],
    ['散装备编号跳号', { tick, l: [[state.loot.length + 1, fullLoot]] }],
    ['新散装备缺格子', { tick, l: [[state.loot.length, { alive: true, x: 1, z: 2 }]] }],
    ['前面合格后面不合格', { tick, f: [[0, { x: 123 }]], m: [[2, { nope: 1 }]] }],
    ['全局里不认识的格子', { tick, g: { seed2: 1 } }],
    ['全局不能改地图', { tick, g: { 'map.radius': 5 } }],
    ['全局类型不对', { tick, g: { 'circle.radius': 'big' } }],
    ['事件不是数组', { tick, e: {} }],
    ['事件没有 type', { tick, e: [{}] }],
    ['镜头编号越界', { tick, c: 8 }],
    ['镜头编号不是整数', { tick, c: 1.5 }],
  ];

  for (const [name, patch] of bad) {
    it(name, () => {
      const replica = createReplica(wire(base));
      const before = JSON.stringify(replica);
      const focus = replicaFocus(replica);
      let result: string | null = null;
      expect(() => { result = applyTick(replica, patch as NetPatch); }).not.toThrow();
      expect(typeof result).toBe('string');
      expect(JSON.stringify(replica)).toBe(before);
      expect(replicaFocus(replica)).toBe(focus);
      expect(({} as Record<string, unknown>).x).toBeUndefined();
    });
  }

  it('对照：合格的补丁照常生效（含新掉的一件散装备、嵌套的格子、事件、镜头）', () => {
    const replica = createReplica(wire(base));
    const good: NetPatch = {
      tick, f: [[0, { x: 123, 'cls.fury': 55, 'stats.atk': 77 }]], m: [[2, { hp: 40 }]], l: [[state.loot.length, fullLoot]],
      g: { 'circle.radius': 99.5, phase: 'finished', winnerId: 4 }, e: [{ type: 'match-end', winnerId: 4 }], c: 4,
    };
    expect(applyTick(replica, wire(good))).toBeNull();
    expect(replica.tick).toBe(tick);
    expect(replica.fighters[0]).toMatchObject({ x: 123, cls: { fury: 55 }, stats: { atk: 77 } });
    expect(replica.monsters[2]!.hp).toBe(40);
    expect(replica.loot.length).toBe(state.loot.length + 1);
    expect(replica.loot[state.loot.length]).toEqual(fullLoot);
    expect(replica.circle.radius).toBe(99.5);
    expect(replica.phase).toBe('finished');
    expect(replica.events).toEqual([{ type: 'match-end', winnerId: 4 }]);
    expect(replicaFocus(replica)).toBe(4);
    // 下一步没带事件：上一步的事件清掉。
    expect(applyTick(replica, { tick: tick + 1 })).toBeNull();
    expect(replica.events).toEqual([]);
  });

  it('坏底稿：建复制品时报错；不是复制品的东西拒收补丁', () => {
    expect(() => createReplica(null as never)).toThrow();
    expect(() => createReplica({ ...wire(base), monsters: { keys: ['id', 'evil'], rows: [] } })).toThrow();
    expect(() => createReplica({ ...wire(base), monsters: { keys: base.monsters.keys, rows: [[1, 2]] } })).toThrow();
    const rows = wire(base).monsters.rows;
    rows[0]![base.monsters.keys.indexOf('x')] = 'left';
    expect(() => createReplica({ ...wire(base), monsters: { keys: base.monsters.keys, rows } })).toThrow();
    expect(applyTick(wire(state), { tick })).toMatch(/复制品/);
  });

  it('底稿和补丁里看得见 NEAR / SELF 的东西，看不见真实的种子', () => {
    expect(base.seed).toBe(3);
    expect(base.map.seed).toBe(3);
    expect(base.rngState).toBe(0);
    expect(base.nextItemUid).toBe(0);
    expect(base.map.spawnPoints).toEqual([]);
    expect(sync.tiers.fighters[0]).toBe(SELF);
    expect(Array.from(sync.tiers.monsters).some((t) => t === NEAR)).toBe(true);
  });
});
