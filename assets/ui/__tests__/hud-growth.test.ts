/**
 * “变强了看得见”和“割草爽快感”这两块在整个 HUD 里串起来的表现（假 DOM）：
 * 升级横幅、属性 +x、威名徽章、战力排名、连杀、一击必杀、伤害数字大小、逐帧动画的调度。
 */
import { describe, expect, it } from 'vitest';
import type { HudEvent } from '../../shared/royale-protocol.ts';
import { DAMAGE_BIG_SCALE, DAMAGE_SCALE_MAX, DAMAGE_SCALE_MIN, damageScale, floaterClassName } from '../damage-view.ts';
import { installHud } from '../hud-view.ts';
import { KILL_POP_COUNT } from '../kill-pop-view.ts';
import { STREAK_WINDOW_MS } from '../kill-streak.ts';
import { POWER_TIER_THRESHOLDS } from '../power-tier.ts';
import type { SfxName } from '../sfx.ts';
import { SFX_TONES } from '../sfx.ts';
import { BANNER_MAJOR_SHOW_MS, BANNER_SHOW_MS } from '../upgrade-banner.ts';
import { REALM_MAJOR_COLORS } from '../../sim/config.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeItem, makeState, zeroDelta } from './fixtures.ts';

function setup(withFrames = false) {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const clock = { t: 0 };
  const played: SfxName[] = [];
  const frames: (() => void)[] = [];
  const hud = installHud(dom.root, port as unknown as MessagePort, {
    keyTarget: new FakeWindow(),
    now: () => clock.t,
    sfx: { play: (n) => played.push(n), dispose() {} },
    requestFrame: withFrames ? (cb) => frames.push(cb) : undefined,
  });
  /** 跑掉当前排着的那一帧（如果有）。 */
  const runFrame = () => {
    const cb = frames.shift();
    cb?.();
    return cb !== undefined;
  };
  return { ...dom, port, clock, played, frames, runFrame, hud };
}

const ev = (e: Record<string, unknown>) => ({ type: 'br-event', matchId: 1, ...e }) as HudEvent;
/** 一条“选了替换”的事件；atkDelta 等简写会折进 delta 里。 */
const loot = (over: Record<string, unknown> = {}) => {
  const { atkDelta = 60, defDelta = 0, maxHpDelta = 0, speedDelta = 0, ...rest } = over as Record<string, number>;
  return ev({
    kind: 'loot-replace', slot: 'weapon', rarity: 2, replaced: 0, item: makeItem('weapon', 2), old: null,
    powerBefore: 340, powerAfter: 460, delta: zeroDelta({ atk: atkDelta, def: defDelta, maxHp: maxHpDelta, speed: speedDelta }), expGained: 0, ...rest,
  });
};
const realmUp = (over: Record<string, unknown> = {}) => ev({
  kind: 'realm-up', level: 1, name: '扈从·中阶', major: false, powerBefore: 460, powerAfter: 480, delta: zeroDelta({ atk: 4, maxHp: 40 }), ...over,
});
const kill = (over: Record<string, unknown> = {}) => ev({ kind: 'monster-kill', tier: 1, hits: 2, sx: 0.4, sy: 0.6, ...over });

describe('HUD：换上好装备的表现', () => {
  it('正中弹出「战力 +N ↑」横幅：当前战力、属性变化、换下换上的品质，按品质上色', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    expect(parts.upgrade!.classList.contains('on')).toBe(false);
    port.deliver(loot());
    expect(parts.upgrade!.classList.contains('on')).toBe(true);
    expect(parts['upgrade-title']!.textContent).toBe('战力 +120 ↑');
    expect(parts['upgrade-total']!.textContent).toBe('当前战力 460');
    expect(parts['upgrade-stats']!.textContent).toBe('攻击 +60');
    expect(parts['upgrade-items']!.textContent).toBe('武器 粗铁 → 霜银');
    expect(parts['upgrade-card']!.style.getPropertyValue('--fx-q')).toBe('#3d8bff');
    expect(parts['upgrade-card']!.classList.contains('ua')).toBe(true);
    expect(played).toEqual(['upgrade']);
  });
  it('一秒内连着换几件：合并成一条，显示加起来的涨幅，动画重播', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState());
    port.deliver(loot());
    clock.t = 600;
    port.deliver(loot({ slot: 'helmet', rarity: 3, replaced: -1, powerBefore: 460, powerAfter: 720, atkDelta: 0, maxHpDelta: 1300 }));
    expect(parts['upgrade-title']!.textContent).toBe('战力 +380 ↑');
    expect(parts['upgrade-stats']!.textContent).toBe('攻击 +60   生命 +1300');
    expect(parts['upgrade-items']!.textContent).toBe('武器 粗铁 → 霜银   头盔 空 → 紫晶');
    expect(parts['upgrade-card']!.style.getPropertyValue('--fx-q')).toBe('#b455ff');
    expect(parts['upgrade-card']!.classList.contains('ub')).toBe(true);
    expect(parts['upgrade-card']!.classList.contains('ua')).toBe(false);
  });
  it('到时间自动收起；之后再来的是新的一条', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState());
    port.deliver(loot());
    clock.t = BANNER_SHOW_MS - 1;
    port.deliver(makeState());
    expect(parts.upgrade!.classList.contains('on')).toBe(true);
    clock.t = BANNER_SHOW_MS;
    port.deliver(makeState());
    expect(parts.upgrade!.classList.contains('on')).toBe(false);
    port.deliver(loot({ slot: 'boots', rarity: 1, powerBefore: 460, powerAfter: 500, atkDelta: 0, speedDelta: 0.3, maxHpDelta: 100 }));
    expect(parts['upgrade-title']!.textContent).toBe('战力 +40 ↑');
    expect(parts['upgrade-stats']!.textContent).toBe('生命 +100   移速 +0.3');
  });
  it('换上的装备战力没涨（玩家自己愿意换）：不弹横幅、不响，只有一条普通提示', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    port.deliver(loot({ powerAfter: 320, atkDelta: -10 }));
    expect(parts.upgrade!.classList.contains('on')).toBe(false);
    expect(played).toEqual([]);
    expect(parts.toasts!.children).toHaveLength(1);
  });
  it('属性旁边冒绿色 +x：只有变了的属性才冒', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(loot({ slot: 'armor', atkDelta: 0, defDelta: 26, maxHpDelta: 200 }));
    expect(parts['stat-def-d']!.textContent).toBe('+26');
    expect(parts['stat-def-d']!.classList.contains('da')).toBe(true);
    expect(parts['stat-hp-d']!.textContent).toBe('+200');
    expect(parts['stat-atk-d']!.className).toBe('');
    expect(parts['stat-spd-d']!.className).toBe('');
    port.deliver(loot({ slot: 'boots', atkDelta: 0, speedDelta: 0.3, maxHpDelta: 100 }));
    expect(parts['stat-spd-d']!.textContent).toBe('+0.3');
    expect(parts['stat-hp-d']!.classList.contains('db')).toBe(true);
  });
  it('新的一局：横幅收起', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(loot());
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(parts.upgrade!.classList.contains('on')).toBe(false);
  });
});

describe('HUD：阶位和余烬', () => {
  it('徽章显示阶位名（颜色跟大阶走）、余烬条和“余烬 30/130”', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { realmLevel: 4, exp: 340, realmExpInto: 30, realmExpSpan: 130, realmProgress: 30 / 130 } }));
    expect(parts.realm!.textContent).toBe('骑士·中阶');
    expect(parts.realm!.style.getPropertyValue('--fx-q')).toBe(REALM_MAJOR_COLORS[1]);
    expect(parts.realm!.classList.contains('major-1')).toBe(true);
    expect(parts['realm-fill']!.style.getPropertyValue('transform')).toBe('scaleX(0.231)');
    expect(parts['realm-exp']!.textContent).toBe('余烬 30/130');
    port.deliver(makeState({ self: { realmLevel: 8, exp: 1600, realmExpInto: 100, realmExpSpan: 0, realmProgress: 1 } }));
    expect(parts.realm!.textContent).toBe('领主·高阶');
    expect(parts['realm-fill']!.style.getPropertyValue('transform')).toBe('scaleX(1)');
    expect(parts['realm-exp']!.textContent).toBe('余烬已满');
  });
  it('升一个小阶段：小庆祝——徽章闪、横幅合进“战力 +N”、属性冒 +x', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    port.deliver(realmUp());
    expect(parts.realm!.classList.contains('ra')).toBe(true);
    expect(parts.upgrade!.classList.contains('on')).toBe(true);
    expect(parts.upgrade!.classList.contains('major')).toBe(false);
    expect(parts['upgrade-title']!.textContent).toBe('战力 +20 ↑');
    expect(parts['upgrade-items']!.textContent).toBe('扈从·初阶 → 扈从·中阶');
    expect(parts['upgrade-card']!.style.getPropertyValue('--fx-q')).toBe(REALM_MAJOR_COLORS[0]);
    expect(parts['stat-atk-d']!.textContent).toBe('+4');
    expect(parts['stat-hp-d']!.textContent).toBe('+40');
    expect(played).toEqual(['upgrade']);
  });
  it('跨大阶：隆重的“晋封！骑士”横幅，列出属性涨幅，停留更久，号角', () => {
    const { port, parts, played, clock } = setup();
    port.deliver(makeState());
    port.deliver(realmUp({ level: 3, name: '骑士·初阶', major: true, powerBefore: 500, powerAfter: 580, delta: zeroDelta({ atk: 12, def: 3, maxHp: 150 }) }));
    expect(parts.upgrade!.classList.contains('major')).toBe(true);
    expect(parts['upgrade-title']!.textContent).toBe('晋封！骑士');
    expect(parts['upgrade-total']!.textContent).toBe('战力 +80 ↑   当前战力 580');
    expect(parts['upgrade-stats']!.textContent).toBe('攻击 +12   防御 +3   生命 +150');
    expect(parts['upgrade-items']!.textContent).toBe('扈从·高阶 → 骑士·初阶');
    expect(parts['upgrade-card']!.classList.contains('ma')).toBe(true);
    expect(parts['upgrade-card']!.classList.contains('ua')).toBe(false);
    expect(parts['upgrade-card']!.style.getPropertyValue('--fx-q')).toBe(REALM_MAJOR_COLORS[1]);
    expect(played).toEqual(['tierup']);
    clock.t = BANNER_SHOW_MS + 1;
    port.deliver(makeState());
    expect(parts.upgrade!.classList.contains('on')).toBe(true);
    clock.t = BANNER_MAJOR_SHOW_MS;
    port.deliver(makeState());
    expect(parts.upgrade!.classList.contains('on')).toBe(false);
    // 之后的普通升级换回普通样式
    port.deliver(loot());
    expect(parts.upgrade!.classList.contains('major')).toBe(false);
    expect(parts['upgrade-card']!.classList.contains('ma')).toBe(false);
    expect(parts['upgrade-card']!.classList.contains('ua')).toBe(true);
  });
  it('替换紧跟着升阶位（同一步的两条事件）：合进同一条横幅', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(loot());
    port.deliver(realmUp());
    expect(parts['upgrade-title']!.textContent).toBe('战力 +140 ↑');
    expect(parts['upgrade-stats']!.textContent).toBe('攻击 +64   生命 +40');
    expect(parts['upgrade-items']!.textContent).toBe('武器 粗铁 → 霜银   扈从·初阶 → 扈从·中阶');
  });
  it('替换紧跟着升阶位：属性旁边的 +x 是两条加起来的（和横幅一致），不是只剩后一条', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(loot({ atkDelta: 60, defDelta: 5 }));
    port.deliver(realmUp());
    expect(parts['stat-atk-d']!.textContent).toBe('+64');
    expect(parts['stat-hp-d']!.textContent).toBe('+40');
    expect(parts['stat-def-d']!.textContent).toBe('+5');
    // 一次分解连升两级：两条 realm-up 也加起来
    port.deliver(realmUp({ level: 2, name: '扈从·高阶', powerBefore: 480, powerAfter: 500 }));
    expect(parts['stat-atk-d']!.textContent).toBe('+68');
    expect(parts['stat-hp-d']!.textContent).toBe('+80');
  });
  it('分解得到余烬：余烬条上方冒“余烬 +N”，连着得到的合并；替换时旧装备的余烬也算', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState());
    port.deliver(ev({ kind: 'loot-dismantle', slot: 'helmet', rarity: 2, exp: 26, auto: false }));
    expect(parts['exp-gain']!.textContent).toBe('余烬 +26');
    expect(parts['exp-gain']!.classList.contains('ea')).toBe(true);
    clock.t = 300;
    port.deliver(ev({ kind: 'loot-dismantle', slot: 'boots', rarity: 0, exp: 10, auto: true }));
    expect(parts['exp-gain']!.textContent).toBe('余烬 +36');
    expect(parts['exp-gain']!.classList.contains('eb')).toBe(true);
    clock.t = 5000;
    port.deliver(loot({ expGained: 16 }));
    expect(parts['exp-gain']!.textContent).toBe('余烬 +16');
  });
});

describe('HUD：威名徽章和战力排名', () => {
  const [base, warrior, elite] = POWER_TIER_THRESHOLDS as [number, number, number];
  it('一直显示威名、到下一段的进度条和还差多少；最大生命也显示在属性行里', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { power: base, maxHp: 1000 } }));
    expect(parts.tier!.textContent).toBe('新兵');
    expect(parts.tier!.classList.contains('tier-0')).toBe(true);
    expect(parts['tier-fill']!.style.getPropertyValue('transform')).toBe('scaleX(0)');
    expect(parts['tier-next']!.textContent).toBe(`距「老兵」还差 ${warrior - base}`);
    expect(parts['stat-hp']!.textContent).toBe('1000');
  });
  it('升段：徽章换色并闪光，顶部出横幅，响号角；开局第一帧不算升段', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState({ self: { power: elite + 5 } }));
    expect(parts.tier!.textContent).toBe('勇将');
    expect(parts.tier!.classList.contains('ta')).toBe(false);
    expect(played).toEqual([]);

    const b = setup();
    b.port.deliver(makeState({ self: { power: base } }));
    b.port.deliver(makeState({ self: { power: warrior } }));
    expect(b.parts.tier!.textContent).toBe('老兵');
    expect(b.parts.tier!.classList.contains('tier-1')).toBe(true);
    expect(b.parts.tier!.classList.contains('tier-0')).toBe(false);
    expect(b.parts.tier!.classList.contains('ta')).toBe(true);
    expect(b.parts.banner!.textContent).toBe('威名晋升「老兵」！');
    expect(b.played).toEqual(['tierup']);
    // 同一段里再涨不重复庆祝
    b.port.deliver(makeState({ self: { power: warrior + 10 } }));
    expect(b.played).toEqual(['tierup']);
  });
  it('新的一局从头算：不会因为上一局威名高而漏掉这一局的升段', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState({ matchId: 1, self: { power: elite } }));
    port.deliver(makeState({ matchId: 2, timeSec: 0, self: { power: base } }));
    expect(parts.tier!.textContent).toBe('新兵');
    expect(parts.power!.textContent).toBe(String(base));
    port.deliver(makeState({ matchId: 2, timeSec: 1, self: { power: warrior } }));
    expect(played).toEqual(['tierup']);
  });
  it('战力排名：在还活着的人里排第几（数据来自小地图里别人的战力）；自己死了不显示', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { power: 400 }, minimap: { fighters: [10, 20, 500, -30, 40, 200, 0, 0, 900] } }));
    expect(parts['power-rank']!.textContent).toBe('战力排名 3/4');
    port.deliver(makeState({ self: { power: 950 }, minimap: { fighters: [10, 20, 500, -30, 40, 200] } }));
    expect(parts['power-rank']!.textContent).toBe('战力排名 1/3');
    port.deliver(makeState({ self: { power: 950, alive: false }, minimap: { fighters: [10, 20, 500] } }));
    expect(parts['power-rank']!.textContent).toBe('');
  });
});

describe('HUD：割草的表现', () => {
  it('连杀：第 2 只开始显示「连杀 xN」，带倒计时条；断了就收起', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState());
    port.deliver(kill());
    expect(parts.streak!.classList.contains('on')).toBe(false);
    clock.t = 500;
    port.deliver(kill());
    expect(parts.streak!.classList.contains('on')).toBe(true);
    expect(parts['streak-count']!.textContent).toBe('连杀 x2');
    expect(parts['streak-bar']!.style.getPropertyValue('transform')).toBe('scaleX(1)');
    clock.t = 500 + STREAK_WINDOW_MS / 2;
    port.deliver(makeState());
    expect(parts['streak-bar']!.style.getPropertyValue('transform')).toBe('scaleX(0.5)');
    clock.t = 500 + STREAK_WINDOW_MS;
    port.deliver(makeState());
    expect(parts.streak!.classList.contains('on')).toBe(false);
    // 断了以后重新数
    port.deliver(kill());
    port.deliver(kill());
    expect(parts['streak-count']!.textContent).toBe('连杀 x2');
  });
  it('连杀到 5 / 10：字变大（lv-1 / lv-2），各响一声', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    for (let i = 0; i < 5; i++) port.deliver(kill());
    expect(parts['streak-count']!.textContent).toBe('连杀 x5');
    expect(parts.streak!.classList.contains('lv-1')).toBe(true);
    for (let i = 0; i < 5; i++) port.deliver(kill());
    expect(parts.streak!.classList.contains('lv-2')).toBe(true);
    expect(parts.streak!.classList.contains('lv-1')).toBe(false);
    expect(played.filter((n) => n !== 'slay')).toEqual(['streak', 'streak']);
  });
  it('一刀秒掉：在怪物位置冒“一击必杀!”；两刀以上不冒；节点轮流复用', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(kill({ hits: 2 }));
    expect(parts.floaters!.children).toHaveLength(0);
    port.deliver(kill({ hits: 1, sx: 0.25, sy: 0.75 }));
    const pop = parts.floaters!.children[0]!;
    expect(pop.textContent).toBe('一击必杀!');
    expect(pop.className).toBe('kill-pop oa');
    expect(pop.style.getPropertyValue('left')).toBe('25.00%');
    expect(pop.style.getPropertyValue('top')).toBe('75.00%');
    for (let i = 0; i < 50; i++) port.deliver(kill({ hits: 1 }));
    expect(parts.floaters!.children).toHaveLength(KILL_POP_COUNT);
  });
  it('新的一局：连杀清零', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(kill());
    port.deliver(kill());
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(parts.streak!.classList.contains('on')).toBe(false);
    port.deliver(ev({ matchId: 2, kind: 'monster-kill', tier: 1, hits: 2, sx: 0.5, sy: 0.5 }));
    expect(parts.streak!.classList.contains('on')).toBe(false);
  });
});

describe('伤害数字的大小', () => {
  it('我打出去的：和光身一刀比，装备越好数字越大', () => {
    const base = damageScale({ amount: 50, dealtBySelf: true });
    const geared = damageScale({ amount: 180, dealtBySelf: true });
    const whirl = damageScale({ amount: 450, dealtBySelf: true });
    expect(base).toBe(0.9);
    expect(geared).toBeGreaterThan(base);
    expect(whirl).toBeGreaterThan(geared);
    expect(geared).toBeLessThan(DAMAGE_BIG_SCALE);
    expect(whirl).toBeGreaterThanOrEqual(DAMAGE_BIG_SCALE);
  });
  it('我受到的：和自己的最大生命比，同样的伤害血越厚字越小', () => {
    expect(damageScale({ amount: 50, dealtBySelf: false }, 1000)).toBe(0.9);
    expect(damageScale({ amount: 200, dealtBySelf: false }, 1000)).toBeGreaterThan(damageScale({ amount: 200, dealtBySelf: false }, 3400));
    expect(damageScale({ amount: 200, dealtBySelf: false }, 0)).toBe(damageScale({ amount: 200, dealtBySelf: false }, 1000));
  });
  it('有上下限，坏数据不出错', () => {
    expect(damageScale({ amount: 1, dealtBySelf: true })).toBe(DAMAGE_SCALE_MIN);
    expect(damageScale({ amount: 1e9, dealtBySelf: true })).toBe(DAMAGE_SCALE_MAX);
    expect(damageScale({ amount: Number.NaN, dealtBySelf: false })).toBe(DAMAGE_SCALE_MIN);
  });
  it('大数字加 big 类；字号写在节点上', () => {
    expect(floaterClassName({ dealtBySelf: true, skill: true }, 1.9)).toBe('floater skill big');
    expect(floaterClassName({ dealtBySelf: false, skill: false }, 1)).toBe('floater taken');
    const { port, parts } = setup();
    port.deliver(makeState({ self: { maxHp: 1000 } }));
    port.deliver(ev({ kind: 'damage', amount: 50, dealtBySelf: true, sx: 0.5, sy: 0.5, skill: false }));
    port.deliver(ev({ kind: 'damage', amount: 450, dealtBySelf: true, sx: 0.5, sy: 0.5, skill: true }));
    const [small, big] = parts.floaters!.children;
    // 字号跟着窗口缩放：写成 calc(var(--fx-u) * N)
    expect(small!.style.getPropertyValue('font-size')).toBe('calc(var(--fx-u) * 18)');
    expect(Number(/\* (\d+)\)$/.exec(big!.style.getPropertyValue('font-size'))![1])).toBeGreaterThanOrEqual(30);
    expect(big!.className).toBe('floater skill big fa');
  });
});

describe('HUD：逐帧动画的调度', () => {
  it('没有东西在动时不要帧', () => {
    const { port, frames } = setup(true);
    port.deliver(makeState());
    port.deliver(makeState());
    expect(frames).toHaveLength(0);
  });
  it('战力在滚：每帧推进数字，滚完就停；同一时间只排一帧', () => {
    const { port, parts, clock, frames, runFrame } = setup(true);
    port.deliver(makeState({ self: { power: 300 } }));
    port.deliver(makeState({ self: { power: 400 } }));
    port.deliver(makeState({ self: { power: 400 } }));
    expect(frames).toHaveLength(1);
    clock.t = 200;
    runFrame();
    const mid = Number(parts.power!.textContent);
    expect(mid).toBeGreaterThan(300);
    expect(mid).toBeLessThan(400);
    expect(frames).toHaveLength(1);
    clock.t = 5000;
    runFrame();
    expect(parts.power!.textContent).toBe('400');
    expect(frames).toHaveLength(0);
  });
  it('滚到一半又涨：从屏幕上现在的数接着往上滚，不往回跳', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState({ self: { power: 300 } }));
    port.deliver(makeState({ self: { power: 400 } }));
    clock.t = 200;
    port.deliver(makeState({ self: { power: 400 } }));
    const mid = Number(parts.power!.textContent);
    port.deliver(makeState({ self: { power: 600 } }));
    expect(Number(parts.power!.textContent)).toBe(mid);
    clock.t = 10000;
    port.deliver(makeState({ self: { power: 600 } }));
    expect(parts.power!.textContent).toBe('600');
  });
  it('连杀倒计时和横幅也靠帧推进；dispose 之后不再要帧', () => {
    const { port, parts, clock, frames, runFrame, hud } = setup(true);
    port.deliver(makeState());
    port.deliver(kill());
    port.deliver(kill());
    expect(frames).toHaveLength(1);
    clock.t = STREAK_WINDOW_MS / 4;
    runFrame();
    expect(parts['streak-bar']!.style.getPropertyValue('transform')).toBe('scaleX(0.75)');
    expect(frames).toHaveLength(1);
    hud.dispose();
    runFrame();
    expect(frames).toHaveLength(0);
  });
});

describe('音效表', () => {
  it('新增的三种（换装 / 升段 / 连杀）都有定义，音量不大', () => {
    for (const name of ['upgrade', 'tierup', 'streak'] as const) {
      expect(SFX_TONES[name].length).toBeGreaterThan(0);
      for (const tone of SFX_TONES[name]) expect(tone.gain).toBeLessThanOrEqual(0.2);
    }
  });
});
