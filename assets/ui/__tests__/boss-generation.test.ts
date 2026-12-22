/**
 * 首领（烬冠古龙）换代在 HUD 里的全部表现：
 *  - 文字（hud-format）：带代数的名字、降临 / 被击败的横幅和战报、“下一代多久后降临”；
 *  - 仓库（hud-store）：降临和被击败进击杀播报，“被击败”三个来源合并成一条；
 *  - 总控（hud-view，假 DOM）：降临横幅 + 声音、横幅不被普通横幅顶掉、自己打死首领的横幅、风暴状态行后面的倒计时；
 *  - 样式（hud.ui.css）：首领横幅只换颜色和时长，不动顶部那一摞的排版和层叠。
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BOSS_TIER, MONSTER_TIERS } from '../../sim/config.ts';
import type { HudEvent } from '../../shared/royale-protocol.ts';
import {
  bossKillBannerText, bossKillFeedText, bossName, bossReturnSuffix, bossReturnText, bossSpawnBannerText, bossSpawnFeedText, generationText,
} from '../hud-format.ts';
import { applyMessage, createHudStore, FEED_TTL_MS } from '../hud-store.ts';
import { BOSS_BANNER_HOLD_MS, BOSS_KILL_BANNER_HOLD_MS, installHud } from '../hud-view.ts';
import { feedRowClass } from '../killfeed.ts';
import type { SfxName } from '../sfx.ts';
import { SFX_TONES } from '../sfx.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeState } from './fixtures.ts';

const ev = (e: Record<string, unknown>) => ({ type: 'br-event', matchId: 1, ...e }) as HudEvent;
const spawn = (generation = 2, maxHp = 6300, atk = 234) => ev({ kind: 'boss-spawn', generation, maxHp, atk });
const bossKillEvent = (over: Record<string, unknown> = {}) =>
  ev({ kind: 'boss-kill', generation: 1, killer: '布兰德', selfInvolved: false, secondsToReturn: 75, ...over });
const selfBossKill = () => ev({ kind: 'monster-kill', tier: BOSS_TIER, hits: 40, sx: 0.5, sy: 0.4 });
const dead = (generation = 1, secondsToReturn = 75) => makeState({ boss: { alive: false, generation, hpFraction: 0, secondsToReturn } });

describe('首领换代：文字', () => {
  it('第几代：一代不写，二代起写“·二代”；超过十写数字；乱七八糟的当第 1 代', () => {
    expect(MONSTER_TIERS[BOSS_TIER - 1]!.name).toBe('烬冠古龙');
    expect(bossName(1)).toBe('烬冠古龙');
    expect(bossName(undefined)).toBe('烬冠古龙');
    expect(bossName(Number.NaN)).toBe('烬冠古龙');
    expect(bossName(0)).toBe('烬冠古龙');
    expect([2, 3, 4, 5, 6, 7].map((g) => bossName(g))).toEqual([
      '烬冠古龙·二代', '烬冠古龙·三代', '烬冠古龙·四代', '烬冠古龙·五代', '烬冠古龙·六代', '烬冠古龙·七代',
    ]);
    expect(bossName(10)).toBe('烬冠古龙·十代');
    expect(bossName(12)).toBe('烬冠古龙·12代');
    expect(bossName(2, '古龙')).toBe('古龙·二代');
    expect(generationText(3)).toBe('三代');
  });
  it('降临：横幅和战报（带这一代的生命和攻击）', () => {
    expect(bossSpawnBannerText(2)).toBe('烬冠古龙·二代 降临！');
    expect(bossSpawnFeedText(3, 9450, 304)).toBe('烬冠古龙·三代 降临王座（生命 9450 · 攻击 304），更强，掉落也更好');
  });
  it('被击败：谁打死的、下一代多久后来；最后一代之后不会再有', () => {
    expect(bossKillFeedText(1, '布兰德', 75)).toBe('布兰德 击败了 烬冠古龙 · 下一代 01:15 后降临');
    expect(bossKillFeedText(2, '', 0.4)).toBe('烬冠古龙·二代 被击败 · 下一代 00:01 后降临');
    expect(bossKillFeedText(7, '赛琳', -1)).toBe('赛琳 击败了 烬冠古龙·七代 · 不会再有下一代');
    expect(bossKillFeedText(2, '赛琳', null)).toBe('赛琳 击败了 烬冠古龙·二代');
    expect(bossReturnText(0)).toBe('下一代 00:00 后降临');
    expect(bossKillBannerText(3)).toBe('击败 烬冠古龙·三代！');
  });
  it('风暴状态行的后半句：只有“死着、还会来”时才有，写的是下一代', () => {
    expect(bossReturnSuffix({ alive: true, generation: 1, secondsToReturn: -1 })).toBe('');
    expect(bossReturnSuffix({ alive: false, generation: 1, secondsToReturn: 130 })).toBe('烬冠古龙·二代 02:10 后降临');
    expect(bossReturnSuffix({ alive: false, generation: 3, secondsToReturn: 0 })).toBe('烬冠古龙·四代 00:00 后降临');
    expect(bossReturnSuffix({ alive: false, generation: 7, secondsToReturn: -1 })).toBe('');
    expect(bossReturnSuffix(undefined)).toBe('');
  });
});

describe('首领换代：仓库里的战报', () => {
  it('降临：进击杀播报，带 boss 标记', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    const r = applyMessage(store, spawn(), 10);
    expect(r).toMatchObject({ kind: 'event', event: { kind: 'boss-spawn', generation: 2 } });
    expect(store.feed).toHaveLength(1);
    expect(store.feed[0]).toMatchObject({ text: '烬冠古龙·二代 降临王座（生命 6300 · 攻击 234），更强，掉落也更好', boss: true, self: false, circle: false });
    expect(feedRowClass(store.feed[0]!, 10)).toBe('feed-row boss');
    expect(feedRowClass(store.feed[0]!, FEED_TTL_MS - 1)).toBe('feed-row boss fade');
  });
  it('状态包里首领从活着变成死了：播报一条；之后一直是死的不再重复', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    expect(store.feed).toHaveLength(0);
    applyMessage(store, dead(1, 75), 10);
    expect(store.feed.map((e) => e.text)).toEqual(['烬冠古龙 被击败 · 下一代 01:15 后降临']);
    expect(store.feed[0]!.boss).toBe(true);
    applyMessage(store, dead(1, 74), 20);
    applyMessage(store, dead(1, 73), 30);
    expect(store.feed).toHaveLength(1);
  });
  it('一开局首领就是死的（中途接上）：不播报', () => {
    const store = createHudStore();
    applyMessage(store, dead(2, 30), 0);
    applyMessage(store, dead(2, 29), 10);
    expect(store.feed).toHaveLength(0);
  });
  it('事件先到、状态后到：合并成一条，谁打死的和倒计时都在', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    applyMessage(store, bossKillEvent({ secondsToReturn: 75 }), 10);
    applyMessage(store, dead(1, 75), 20);
    expect(store.feed.map((e) => e.text)).toEqual(['布兰德 击败了 烬冠古龙 · 下一代 01:15 后降临']);
  });
  it('状态先到、事件后到：原来那条补上是谁打死的，不出第二条', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    applyMessage(store, dead(1, 75), 10);
    const id = store.feed[0]!.id;
    applyMessage(store, bossKillEvent({ killer: '玩家1', selfInvolved: true, secondsToReturn: 75 }), 20);
    expect(store.feed).toHaveLength(1);
    expect(store.feed[0]).toMatchObject({ id, text: '玩家1 击败了 烬冠古龙 · 下一代 01:15 后降临', self: true, boss: true });
    expect(feedRowClass(store.feed[0]!, 20)).toBe('feed-row self boss');
  });
  it('自己打死首领（monster-kill，档位 = 首领）：先记“我 击败了”，状态到了再补倒计时', () => {
    const store = createHudStore();
    applyMessage(store, makeState({ boss: { generation: 2 } }), 0);
    applyMessage(store, selfBossKill(), 10);
    expect(store.feed.map((e) => [e.text, e.self])).toEqual([['玩家1 击败了 烬冠古龙·二代', true]]);
    applyMessage(store, dead(2, 40), 20);
    expect(store.feed.map((e) => [e.text, e.self])).toEqual([['玩家1 击败了 烬冠古龙·二代 · 下一代 00:40 后降临', true]]);
  });
  it('打普通怪（1～5 档）不进战报', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    for (const tier of [1, 2, 3, 4, 5]) applyMessage(store, ev({ kind: 'monster-kill', tier, hits: 1, sx: 0.5, sy: 0.5 }), 10);
    expect(store.feed).toHaveLength(0);
  });
  it('一代一代打下去：每一代各一条；新开一局清零', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    applyMessage(store, dead(1, 75), 10);
    applyMessage(store, spawn(2), 20);
    applyMessage(store, makeState({ boss: { generation: 2 } }), 30);
    applyMessage(store, dead(2, 100), 40);
    expect(store.feed.map((e) => e.text)).toEqual([
      '烬冠古龙 被击败 · 下一代 01:15 后降临',
      '烬冠古龙·二代 降临王座（生命 6300 · 攻击 234），更强，掉落也更好',
      '烬冠古龙·二代 被击败 · 下一代 01:40 后降临',
    ]);
    expect(store.bossKill?.generation).toBe(2);
    applyMessage(store, makeState({ matchId: 2, timeSec: 0 }), 50);
    expect(store.feed).toHaveLength(0);
    expect(store.bossKill).toBeNull();
    // 新一局的第 1 代被打死：照常播报（不会被上一局的记录挡住）
    applyMessage(store, { ...dead(1, 60), matchId: 2 }, 60);
    expect(store.feed).toHaveLength(1);
  });
  it('那条播报已经过期被清掉：后到的消息不把它翻出来', () => {
    const store = createHudStore();
    applyMessage(store, makeState(), 0);
    applyMessage(store, dead(1, 75), 10);
    store.feed = [];
    applyMessage(store, bossKillEvent(), 9000);
    expect(store.feed).toHaveLength(0);
    expect(store.bossKill).toMatchObject({ generation: 1, killer: '布兰德' });
  });
});

function setup() {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const clock = { t: 0 };
  const played: SfxName[] = [];
  const hud = installHud(dom.root, port as unknown as MessagePort, {
    keyTarget: new FakeWindow(),
    now: () => clock.t,
    sfx: { play: (n) => played.push(n), dispose() {} },
  });
  return { ...dom, port, clock, played, hud };
}

describe('首领换代：HUD 表现（假 DOM）', () => {
  it('新一代降临：顶部横幅（首领样式）+ 战报 + 一声低吼', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    port.deliver(spawn(2));
    expect(parts.banner!.textContent).toBe('烬冠古龙·二代 降临！');
    expect(parts.banner!.classList.contains('boss')).toBe(true);
    expect(parts.banner!.classList.contains('gold')).toBe(false);
    expect(parts.banner!.classList.contains('ba')).toBe(true);
    expect(parts.feed!.children).toHaveLength(1);
    expect(parts.feed!.children[0]!.className).toBe('feed-row boss');
    expect(parts.feed!.children[0]!.textContent).toBe('烬冠古龙·二代 降临王座（生命 6300 · 攻击 234），更强，掉落也更好');
    expect(played).toEqual(['boss']);
    expect(SFX_TONES.boss.length).toBeGreaterThan(0);
    for (const tone of SFX_TONES.boss) expect(tone.gain).toBeLessThanOrEqual(0.2);
  });
  it('降临横幅亮着的头几秒，普通横幅（击败玩家 / 稀有掉落 / 风暴）不顶掉它；它们的战报、提示条和声音照常', () => {
    const { port, parts, played, clock } = setup();
    port.deliver(makeState());
    port.deliver(spawn(3, 9450, 304));
    clock.t = BOSS_BANNER_HOLD_MS - 1;
    port.deliver(ev({ kind: 'kill', killer: '玩家1', victim: '赛琳', byCircle: false, byMonster: false, selfInvolved: true, aliveLeft: 5 }));
    port.deliver(ev({ kind: 'rare-drop', slot: 'weapon', rarity: 6, sx: 0.5, sy: 0.5 }));
    port.deliver(ev({ kind: 'circle', phase: 3, started: true }));
    expect(parts.banner!.textContent).toBe('烬冠古龙·三代 降临！');
    expect(parts.banner!.classList.contains('boss')).toBe(true);
    expect(parts.feed!.children.map((c) => c.textContent)).toContain('玩家1 击败了 赛琳');
    expect(parts.toasts!.children.map((c) => c.textContent)).toContain('稀有掉落！星陨 · 武器');
    expect(played).toEqual(['boss', 'kill', 'streak', 'circle']);
    // 过了保护时间，普通横幅恢复正常，首领样式摘掉
    clock.t = BOSS_BANNER_HOLD_MS;
    port.deliver(ev({ kind: 'circle', phase: 4, started: true }));
    expect(parts.banner!.textContent).toBe('第 4 轮风暴开始收拢！');
    expect(parts.banner!.classList.contains('boss')).toBe(false);
  });
  it('首领横幅之间互相可以顶（下一条首领消息更新）；新开一局不带着上一局的保护时间', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState());
    port.deliver(spawn(2));
    clock.t = 100;
    port.deliver(spawn(3, 9450, 304));
    expect(parts.banner!.textContent).toBe('烬冠古龙·三代 降临！');
    expect(parts.banner!.classList.contains('bb')).toBe(true);
    clock.t = 200;
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    port.deliver(ev({ matchId: 2, kind: 'circle', phase: 1, started: true }));
    expect(parts.banner!.textContent).toBe('第 1 轮风暴开始收拢！');
  });
  it('自己打死首领：横幅写第几代、战报高亮、响击杀声；紧跟着的稀有掉落不顶掉横幅', () => {
    const { port, parts, played, clock } = setup();
    port.deliver(makeState({ boss: { generation: 2 } }));
    port.deliver(selfBossKill());
    expect(parts.banner!.textContent).toBe('击败 烬冠古龙·二代！');
    expect(parts.banner!.classList.contains('boss')).toBe(true);
    expect(parts.feed!.children[0]!.className).toBe('feed-row self boss');
    expect(parts.feed!.children[0]!.textContent).toBe('玩家1 击败了 烬冠古龙·二代');
    expect(played).toEqual(['kill']);
    port.deliver(ev({ kind: 'rare-drop', slot: 'armor', rarity: 7, sx: 0.5, sy: 0.5 }));
    expect(parts.banner!.textContent).toBe('击败 烬冠古龙·二代！');
    port.deliver(dead(2, 40));
    expect(parts.feed!.children).toHaveLength(1);
    expect(parts.feed!.children[0]!.textContent).toBe('玩家1 击败了 烬冠古龙·二代 · 下一代 00:40 后降临');
    clock.t = BOSS_KILL_BANNER_HOLD_MS;
    port.deliver(ev({ kind: 'rare-drop', slot: 'armor', rarity: 7, sx: 0.5, sy: 0.5 }));
    expect(parts.banner!.textContent).toBe('稀有掉落！烬冠 · 铠甲');
  });
  it('别人打死首领：没有横幅，只有战报（状态包和事件合成一条）', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    port.deliver(dead(1, 75));
    port.deliver(bossKillEvent());
    expect(parts.banner!.textContent).toBe('');
    expect(parts.feed!.children).toHaveLength(1);
    expect(parts.feed!.children[0]!.className).toBe('feed-row boss');
    expect(parts.feed!.children[0]!.textContent).toBe('布兰德 击败了 烬冠古龙 · 下一代 01:15 后降临');
    expect(played).toEqual([]);
  });
  it('打普通怪（含新加的 4、5 档）：照常算连杀，不出首领横幅', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    for (const tier of [4, 5, 5]) port.deliver(ev({ kind: 'monster-kill', tier, hits: 2, sx: 0.5, sy: 0.5 }));
    expect(parts['streak-count']!.textContent).toBe('连杀 x3');
    expect(parts.banner!.textContent).toBe('');
    expect(parts.feed!.children).toHaveLength(0);
  });
  it('首领死着、还会来：风暴状态行后面接下一代的倒计时；活着 / 不会再来 / 比赛结束时不接', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    expect(parts['circle-line']!.textContent).toBe('第 1/7 轮  01:30 后风暴收拢');
    port.deliver(makeState({ timeSec: 40, boss: { alive: false, generation: 1, hpFraction: 0, secondsToReturn: 110 } }));
    expect(parts['circle-line']!.textContent).toBe('第 1/7 轮  01:30 后风暴收拢  ·  烬冠古龙·二代 01:50 后降临');
    port.deliver(makeState({ timeSec: 50, boss: { alive: false, generation: 7, hpFraction: 0, secondsToReturn: -1 } }));
    expect(parts['circle-line']!.textContent).toBe('第 1/7 轮  01:30 后风暴收拢');
    port.deliver(makeState({ timeSec: 60, phase: 'finished', boss: { alive: false, generation: 2, hpFraction: 0, secondsToReturn: 30 } }));
    expect(parts['circle-line']!.textContent).toBe('第 1/7 轮  01:30 后风暴收拢');
    port.deliver(makeState({ timeSec: 70, boss: { alive: true, generation: 3, hpFraction: 1, secondsToReturn: -1 } }));
    expect(parts['circle-line']!.textContent).toBe('第 1/7 轮  01:30 后风暴收拢');
  });
});

describe('首领换代：样式（hud.ui.css）', () => {
  const css = readFileSync(new URL('../hud.ui.css', import.meta.url), 'utf8');
  const rule = (selector: string) => {
    const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.,]/g, '\\$&')} \\{([^}]*)\\}`));
    expect(m, selector).not.toBeNull();
    return m![1]!;
  };
  const z = (selector: string) => Number(rule(selector).match(/z-index:\s*(-?\d+)/)?.[1] ?? Number.NaN);
  /** 尺寸都写成 calc(var(--fx-u) * N)：取 N（1600 × 900 窗口里的像素）。 */
  const units = (body: string, prop: string) => Number(body.match(new RegExp(`(?:^|[\\s;{])${prop}:[^;]*?var\\(--fx-u\\) \\* (-?[\\d.]+)`))?.[1] ?? Number.NaN);

  it('首领横幅只换颜色和时长：不改字号 / 内外边距 / 定位 / 层叠 / 裁切，顶部那一摞的高度不变', () => {
    const boss = rule('.banner.boss');
    expect(boss).toMatch(/color:/);
    expect(boss).not.toMatch(/font-size|padding|margin|position|z-index|overflow|top:|left:|transform|display|height|line-height|isolation/);
    for (const [cls, frames] of [['ba', 'banner-a'], ['bb', 'banner-b']] as const) {
      expect(rule(`.banner.boss.${cls}`).trim()).toBe(`animation: ${frames} 4s ease-out forwards;`);
      // 写在普通横幅那条后面（特异性也更高），才盖得住 2.8 秒的那条
      expect(css.indexOf(`.banner.boss.${cls} {`)).toBeGreaterThan(css.indexOf(`.banner.${cls} {`));
    }
    // 横幅显示的时间（4 秒的 80% 之前不透明）盖得住“不被顶掉”的保护时间
    expect(4000 * 0.8).toBeGreaterThanOrEqual(BOSS_BANNER_HOLD_MS);
    expect(BOSS_KILL_BANNER_HOLD_MS).toBeLessThan(BOSS_BANNER_HOLD_MS);
  });
  it('横幅自己不定位、不带 z-index：它是顶部那一摞（.top）里的一行，跟着那一摞排版', () => {
    const banner = rule('.banner');
    expect(banner).not.toMatch(/position|z-index|overflow|isolation/);
    const top = rule('.top');
    expect(top).toMatch(/position:\s*absolute/);
    expect(top).toMatch(/flex-direction:\s*column/);
    expect(top).not.toMatch(/overflow/);
    // .top 带 transform，自成层叠上下文：横幅盖不到别的层上面去
    expect(top).toMatch(/transform:/);
  });
  it('层叠：顶部那一摞（含首领横幅）在升级横幅下面一层、和连杀同层但不在同一块地方；都在结算界面下面', () => {
    expect(z('.top')).toBe(3);
    expect(z('.streak')).toBe(z('.top'));
    expect(z('.upgrade')).toBeGreaterThan(z('.top'));
    expect(z('.result')).toBeGreaterThan(z('.upgrade'));
    // 连杀贴在左边、宽度有限；顶部那一摞水平居中：位置上错开
    expect(units(rule('.streak'), 'left')).toBeLessThanOrEqual(26);
    expect(rule('.top')).toMatch(/left:\s*50%/);
    // 升级横幅在风暴牌和一行横幅的下面（牌子贴着上沿）；站在风暴里多一行警告时再往下让
    expect(rule('.top')).toMatch(/top:\s*0;/);
    expect(units(rule('.upgrade'), 'top')).toBeGreaterThanOrEqual(units(rule('.plate'), 'height') + 40);
    expect(units(css.match(/\.top:has\(\.warn\.on\) ~ \.upgrade \{([^}]*)\}/)![1]!, 'top')).toBeGreaterThanOrEqual(units(rule('.upgrade'), 'top') + 35);
    // 附注（首领几时回来 / 决战对手）那一行高 26：多了它也要往下让，两行都在就都让（1600×900 实测，不让会和“首领降临”叠 21 像素）。
    expect(units(css.match(/\.top:has\(\.storm-note\.on\) ~ \.upgrade \{([^}]*)\}/)![1]!, 'top')).toBeGreaterThanOrEqual(units(rule('.upgrade'), 'top') + 26);
    expect(units(css.match(/\.top:has\(\.storm-note\.on\):has\(\.warn\.on\) ~ \.upgrade \{([^}]*)\}/)![1]!, 'top')).toBeGreaterThanOrEqual(units(rule('.upgrade'), 'top') + 26 + 39);
  });
  it('首领的战报有自己的样式；头顶标签五档普通怪 + 首领各有血条样式', () => {
    expect(rule('.feed-row.boss')).toMatch(/border-right-color:/);
    for (const tier of [3, 4, 5]) expect(rule(`.label.monster.mini.tier-${tier} .label-bar`)).toMatch(/box-shadow:/);
    const widths = [rule('.label.monster.mini .label-bar'), ...[3, 4, 5].map((t) => rule(`.label.monster.mini.tier-${t} .label-bar`)), rule('.label.monster.boss .label-bar')]
      .map((r) => units(r, 'width'));
    // 血条一档比一档宽一点（小怪 40 → 兽人 → 龙裔 → 禁卫），首领的宽得多
    for (let i = 1; i < widths.length; i++) expect(widths[i]!).toBeGreaterThan(widths[i - 1]!);
    expect(widths[3]! - widths[0]!).toBeLessThanOrEqual(24);
    expect(widths[4]!).toBeGreaterThanOrEqual(widths[3]! * 2);
    expect(units(rule('.label.boss .label-name'), 'font-size')).toBeGreaterThan(units(rule('.label-name'), 'font-size'));
    // 旧写法（首领 = tier-4 的大血条）不能留着：tier-4 现在是烬鳞龙裔
    expect(css).not.toMatch(/\.label\.tier-4 \.label-bar \{[^}]*width:\s*120px/);
    // 选中的目标（亮框 + 光晕）写在各档样式后面，同特异性时盖得过去
    expect(css.indexOf('.label.monster.targeted .label-bar {')).toBeGreaterThan(css.indexOf('.label.monster.boss .label-bar {'));
  });
});
