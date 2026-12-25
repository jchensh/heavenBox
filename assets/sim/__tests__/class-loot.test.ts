/** 定向掉落、自动分解保护、流派事件（CONTRACT-CLASSES.md 第 6 节），和有职业的整局：确定、不出坏数、能存档。 */
import { describe, expect, it } from 'vitest';
import { AFFIX_KINDS, CLASS_IDS, CLASS_SYSTEM, CLASSES } from '../config.ts';
import { rollItem } from '../items.ts';
import { dropMonsterLoot } from '../loot.ts';
import { createMatch, stepMatch } from '../match.ts';
import { setMonsterGridEnabled } from '../monster-grid.ts';
import { previewChoice, settleChoice } from '../settle.ts';
import type { AffixKind, ClassId, MatchState, SimEvent } from '../types.ts';
import { classArena, kinds, of, run } from './class-arena.ts';
import { findBadNumber, makeItem, placeLoot } from './helpers.ts';

/** 每种词条占全部词条的比例。 */
function shares(state: MatchState): Record<AffixKind, number> {
  const n = Object.fromEntries(AFFIX_KINDS.map((k) => [k, 0])) as Record<AffixKind, number>;
  let total = 0;
  for (const l of state.loot) for (const a of l.item.affixes) { n[a.kind]++; total++; }
  for (const k of AFFIX_KINDS) n[k] /= total;
  return n;
}

describe('定向掉落', () => {
  it('只有一条词条时，偏向的那种占 3 ÷ 8，其余五种各 1 ÷ 8；不偏向时六种一样多；掷几次随机数都一样', () => {
    const W = CLASS_SYSTEM.favourWeight;
    for (const favour of [null, 'crit', 'dodge'] as const) {
      const s = classArena([]);
      const plain = classArena([]);
      const n = new Map<AffixKind, number>();
      for (let i = 0; i < 20_000; i++) {
        const kind = rollItem(s, 'helmet', 2, favour).affixes[0]!.kind;
        rollItem(plain, 'helmet', 2);
        n.set(kind, (n.get(kind) ?? 0) + 1);
      }
      expect(s.rngState).toBe(plain.rngState);
      for (const k of AFFIX_KINDS) {
        const want = favour === null ? 1 / 6 : (k === favour ? W : 1) / (W + 5);
        expect(Math.abs(n.get(k)! / 20_000 - want), `${favour} ${k}`).toBeLessThan(0.012);
      }
    }
  });

  it('按打死它的人的职业：主词条明显变多；没有职业的人和以前逐件相同，而且件数、品质、随机数都不受职业影响', () => {
    const drop = (classId: ClassId | null): MatchState => {
      const s = classArena([], 5);
      s.fighters[0]!.classId = classId;
      const m = s.monsters.find((x) => x.tier === 5)!;
      for (let i = 0; i < 6000; i++) dropMonsterLoot(s, m, 0);
      return s;
    };
    const plain = drop(null);
    for (const k of AFFIX_KINDS) expect(shares(plain)[k]).toBeCloseTo(1 / 6, 1);
    for (const id of CLASS_IDS) {
      const s = drop(id);
      const main = CLASSES[id].mainAffix;
      expect(shares(s)[main]).toBeGreaterThan(shares(plain)[main] * 1.4);
      expect(s.rngState).toBe(plain.rngState);
      expect(s.loot.map((l) => [l.item.slot, l.item.rarity, l.item.affixes.length])).toEqual(plain.loot.map((l) => [l.item.slot, l.item.rarity, l.item.affixes.length]));
    }
    // 不认识的 id（没有这个人）当作没有职业。
    const s = classArena([], 5);
    dropMonsterLoot(s, s.monsters.find((x) => x.tier === 5)!, -1);
    expect(s.loot.every((l) => l.alive)).toBe(true);
  });
});

describe('自动分解保护', () => {
  /** 地上三件低档装备（粗铁、带暴击、带闪避），门槛开到 3，按一下 F。 */
  function open(classId: ClassId | null, keep?: boolean) {
    const s = classArena(['cleaver']);
    const f = s.fighters[0]!;
    f.classId = classId;
    const items = [makeItem('helmet', 0, [], 1), makeItem('armor', 2, [{ kind: 'crit', value: 0.03 }], 2), makeItem('boots', 2, [{ kind: 'dodge', value: 0.03 }], 3)];
    items.forEach((it, i) => placeLoot(s, 20, 0.5 + i * 0.3, it));
    const events = run(s, 1, { 0: { interact: true, autoDismantleBelow: 3, autoKeepMain: keep } });
    return { s, f, auto: of(events, 'loot-dismantle').map((e) => e.item.uid), looking: f.looting?.itemUid ?? -1 };
  }

  it('带本职业主词条的留下来开窗口，别的照样自动分解', () => {
    expect(open('cleaver')).toMatchObject({ auto: [1], looking: 2 });
    expect(open('mist')).toMatchObject({ auto: [1, 2], looking: 3 });
  });

  it('没有职业、职业用不上、或者关掉开关：全部自动分解', () => {
    for (const [id, keep] of [[null, undefined], ['gale', undefined], ['cleaver', false]] as const) expect(open(id, keep)).toMatchObject({ auto: [1, 2, 3], looking: -1 });
  });

  it('开关是设置：给了才改，不给不动', () => {
    const { s, f } = open('cleaver', false);
    expect(f.autoKeepMain).toBe(false);
    run(s, 3);
    expect(f.autoKeepMain).toBe(false);
    run(s, 1, { 0: { autoKeepMain: true } });
    expect(f.autoKeepMain).toBe(true);
  });
});

describe('流派等级变了', () => {
  it('换装备过门槛 / 掉门槛各发一次 style-tier，紧跟在 loot-replace 后面；没变不发；预演不发也不改自己', () => {
    const s = classArena(['cleaver']);
    const f = s.fighters[0]!;
    const sword = makeItem('weapon', 4, [{ kind: 'crit', value: 0.12 }]);
    const cls = structuredClone(f.cls);
    expect(previewChoice(f, sword, 'replace').powerAfter).toBeGreaterThan(f.power);
    expect(f.cls).toEqual(cls);
    const settle = (item: typeof sword): SimEvent[] => {
      const out = { events: [] as SimEvent[] };
      settleChoice(out, f, item, 'replace', 'loot', 0);
      return out.events;
    };
    const up = settle(sword);
    expect(kinds(up)).toEqual(['loot-replace', 'style-tier']);
    expect(up[1]).toEqual({ type: 'style-tier', fighterId: 0, from: 0, to: 1 });
    expect(f.cls.tier).toBe(1);
    expect(kinds(settle(makeItem('helmet', 4)))).toEqual(['loot-replace']);
    const down = settle(makeItem('weapon', 4));
    expect(kinds(down).slice(0, 3)).toEqual(['loot-replace', 'style-tier', 'exp-gain']);
    expect(down[1]).toMatchObject({ from: 1, to: 0 });
  });
});

describe('有职业的整局', () => {
  it('同一个种子两次完全一样，中途存成 JSON 读回来接着跑也一样；没有坏数；四个职业的机制和技能都真的用上了', () => {
    const make = () => createMatch({ seed: 77, humanCount: 0, classes: 'auto' });
    const a = make();
    let b = make();
    const seen = new Set<string>();
    while (a.phase === 'running' && a.tick < 60 * 60 * 16) {
      stepMatch(a, []);
      stepMatch(b, []);
      for (const e of a.events) {
        if (e.type === 'class-proc') seen.add(e.proc);
        else if (e.type === 'cast-release') seen.add(e.skill);
        else seen.add(e.type);
      }
      if (a.tick % 1801 === 0) {
        expect(JSON.stringify(a) === JSON.stringify(b), `第 ${a.tick} 步`).toBe(true);
        expect(findBadNumber(a)).toBe('');
        b = JSON.parse(JSON.stringify(b)) as MatchState;
      }
    }
    expect(a.phase).toBe('finished');
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(findBadNumber(a)).toBe('');
    expect(JSON.parse(JSON.stringify(a))).toEqual(a);
    for (const name of ['opening', 'gust', 'riposte', 'evade', 'verdict', 'whirl', 'skim', 'mist-blade', 'cast-start', 'ult-ready', 'style-tier']) expect(seen, name).toContain(name);
    for (const f of a.fighters) {
      expect(f.cls.dashCharges).toBeLessThanOrEqual(CLASSES[f.classId!].dash.charges);
      expect(f.cls.fury).toBeLessThanOrEqual(CLASS_SYSTEM.furyMax);
    }
  }, 60_000);

  it('怪物网格开着和关着结果一样（技能和血影冲找附近的怪也走网格）', () => {
    const go = (grid: boolean): string => {
      setMonsterGridEnabled(grid);
      try {
        const s = createMatch({ seed: 5011, humanCount: 0, classes: 'auto' });
        while (s.phase === 'running' && s.tick < 9000) stepMatch(s, []);
        return JSON.stringify(s);
      } finally {
        setMonsterGridEnabled(true);
      }
    };
    expect(go(true) === go(false)).toBe(true);
  }, 60_000);
});
