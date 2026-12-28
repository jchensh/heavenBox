/** 有职业时战斗界面多出来的东西：技能格、脚下、持续状态、头顶标签、对比窗口、属性、设置、战报、结算、声音；没有职业时和原来一样。 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HudEvent, HudLabel } from '../../shared/royale-protocol.ts';
import { CLASS_IDS, CLASS_MECHANICS, CLASS_SYSTEM, CLASSES, POWER_WEIGHTS } from '../../sim/config.ts';
import { computePower } from '../../sim/gear.ts';
import type { ClassId, Stats } from '../../sim/types.ts';
import { baseBonusText, dashIconClass, skillIconClass, styleChange, styleLine, styleTierText } from '../class-format.ts';
import { KEEP_MAIN_STORAGE_KEY } from '../class-setting.ts';
import { shieldSpan } from '../class-status-view.ts';
import { killFeedParts, killFeedText } from '../hud-format.ts';
import { BOSS_BANNER_HOLD_MS, installHud, STYLE_BANNER_KEEP_MS } from '../hud-view.ts';
import { monsterPriority, selectLabels } from '../label-priority.ts';
import { labelClassName } from '../labels-view.ts';
import { lootPanelModel } from '../loot-panel.ts';
import { classPowerTierThresholds, POWER_TIER_THRESHOLDS, powerTierInfo, tierUpText } from '../power-tier.ts';
import { CLASS_CAST_SFX, CLASS_DASH_SFX, CLASS_PROC_SFX, SFX_NOISES, SFX_TONES, type SfxName } from '../sfx.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeClass, makeItem, makeLabel, makeLooting, makeState, zeroDelta } from './fixtures.ts';

function setup(stored: Record<string, string> = {}) {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const played: [SfxName, number | undefined][] = [];
  /** 赤潮低鸣的开关，只记变化。 */
  const hums: boolean[] = [];
  const clock = { t: 0 };
  const storage = { data: { ...stored }, getItem: (k: string) => storage.data[k] ?? null, setItem: (k: string, v: string) => { storage.data[k] = v; } };
  installHud(dom.root, port as unknown as MessagePort, { keyTarget: new FakeWindow(), now: () => clock.t, storage, sfx: { play: (n, s) => played.push([n, s]), hum: (on) => { if (on !== (hums.at(-1) ?? false)) hums.push(on); }, dispose() {} } });
  const has = (name: string, cls: string) => dom.parts[name]!.classList.contains(cls);
  const text = (name: string) => dom.parts[name]!.textContent;
  const style = (name: string, prop: string) => dom.parts[name]!.style.getPropertyValue(prop);
  return { parts: dom.parts, port, played, hums, clock, storage, has, text, style };
}
const ev = (e: Record<string, unknown>) => ({ type: 'br-event', matchId: 1, ...e }) as HudEvent;

describe('没有职业：和职业系统之前一样', () => {
  it('技能格还是迅捷突进 / 钢刃回旋和原来的冷却；多出来的部件全部收着；操作说明、标签、战报不变', () => {
    const { port, parts, has, text, style } = setup();
    port.deliver(makeState({ self: { skillCd: [3, 6], screen: { sx: 0.5, sy: 0.5 } }, labels: [makeLabel({ id: 4 })] }));
    expect([text('skill-0-name'), text('skill-1-name'), text('hint-dash'), text('hint-q')]).toEqual(['迅捷突进', '钢刃回旋', '突进', '回旋斩']);
    expect([style('skill-0-sweep', 'transform'), style('skill-1-sweep', 'transform')]).toEqual(['scaleY(0.5)', 'scaleY(0.5)']);
    for (const name of ['skill-0-icon', 'skill-1-icon', 'skill-0-arc', 'skill-1-arc', 'skill-0-stock', 'foot-cells', 'foot-cast', 'style-line', 'hp-shield']) expect(parts[name]!.className, name).toBe('');
    for (const cls of ['ult', 'locked', 'casting']) expect(has('skill-1', cls), cls).toBe(false);
    expect(text('skill-1-note')).toBe('');
    expect(parts.effects!.children.some((c) => c.classList.contains('on'))).toBe(false);
    expect(parts.labels!.children[0]!.className).toBe('label fighter equal snap');
    expect(has('settings-keep', 'on')).toBe(false);
    port.deliver(ev({ kind: 'kill', killer: '布兰德', victim: '赛琳', byCircle: false, byMonster: false, selfInvolved: false, aliveLeft: 6 }));
    expect(parts.feed!.children[0]!.textContent).toBe('布兰德 击败了 赛琳');
    expect(parts.feed!.children[0]!.children).toHaveLength(0);
  });
  it('结算：没有职业那一格，也没有“换职业”', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ result: { rank: 3, won: false, winnerName: '', kills: 0, monsterKills: 0, power: 300, realmLevel: 0, survivedSec: 9 } }));
    expect(parts['result-class']!.parentElement!.classList.contains('on')).toBe(false);
    expect(parts['result-change']!.hidden).toBe(true);
  });
  it('声音照旧：突进、回旋', () => {
    const { port, played } = setup();
    port.deliver(makeState());
    port.deliver(ev({ kind: 'skill', skill: 0 }));
    port.deliver(ev({ kind: 'skill', skill: 1 }));
    expect(played.map(([n]) => n)).toEqual(['dash', 'whirlwind']);
  });
});

describe('技能格', () => {
  it('四个职业各换自己的图标、名字和冷却总时长；换职业时旧图标摘掉', () => {
    const { port, parts, text, style } = setup();
    for (const id of CLASS_IDS) {
      const c = CLASSES[id];
      port.deliver(makeState({ self: { cls: makeClass({ id }), skillCd: [c.dash.cooldownSeconds / 2, c.q.cooldownSeconds / 4] } }));
      expect([text('skill-0-name'), text('skill-1-name')]).toEqual([c.dash.name, c.q.name]);
      expect([style('skill-0-sweep', 'transform'), style('skill-1-sweep', 'transform')]).toEqual(['scaleY(0.5)', 'scaleY(0.25)']);
      expect(parts['skill-1-icon']!.className).toBe(`k-${c.q.id}`);
      expect(parts['skill-0-icon']!.className).toMatch(/^k-[a-z-]+$/);
      expect(text('hint-dash')).toBe(c.dash.name);
      expect(text('hint-q')).toBe(`${c.q.name}，晋封骑士后战意攒满变成${c.ult.name}`);
    }
  });
  it('空格能存 2 次：写还存着几次，外圈走下一次的进度；存满不走；用光了照常冷却', () => {
    const { port, has, text, style } = setup();
    const gale = (dashCharges: number, nextChargeSec: number, cd = 0) => makeState({ self: { cls: makeClass({ id: 'gale', dashMax: 2, dashCharges, nextChargeSec }), skillCd: [cd, 0] } });
    port.deliver(gale(2, 0));
    expect([text('skill-0-stock'), has('skill-0-stock', 'on'), has('skill-0-arc', 'on')]).toEqual(['2', true, false]);
    port.deliver(gale(1, 1.75));
    expect([text('skill-0-stock'), has('skill-0-arc', 'on'), style('skill-0-arc', '--fx-p')]).toEqual(['1', true, '0.75']);
    expect(has('skill-0', 'cooling')).toBe(false);
    port.deliver(gale(0, 3.5, 3.5));
    expect([has('skill-0-stock', 'none'), has('skill-0', 'cooling'), text('skill-0-cd')]).toEqual([true, true, '4']);
    port.deliver(makeState({ self: { cls: makeClass() } }));
    expect(has('skill-0-stock', 'on')).toBe(false);
  });
  it('战意：没解锁写“骑士解锁”，解锁后外圈和小字走进度', () => {
    const { port, has, text, style } = setup();
    port.deliver(makeState({ self: { cls: makeClass({ ultUnlocked: false, fury: 0 }) } }));
    expect(text('skill-1-note')).toBe('终裁 · 骑士解锁');
    expect(has('skill-1', 'locked')).toBe(true);
    port.deliver(makeState({ self: { cls: makeClass({ fury: 0.629 }) } }));
    expect(text('skill-1-note')).toBe('终裁 62%');
    expect([has('skill-1', 'locked'), style('skill-1-arc', '--fx-p')]).toEqual([false, '0.63']);
  });
  it('满战意：变金、换成大招的图标和名字、不画 Q 的冷却，脚下那盏灯也亮；放完还原', () => {
    const { port, parts, has, text } = setup();
    const at = (over: object, cd: number) => makeState({ self: { cls: makeClass(over), skillCd: [0, cd], screen: { sx: 0.5, sy: 0.5 } } });
    port.deliver(at({ fury: 0.9 }, 6));
    expect(has('foot-s1', 'ready')).toBe(false);
    port.deliver(at({ fury: 1, ultReady: true }, 6));
    expect([has('skill-1', 'ult'), has('skill-1', 'cooling'), text('skill-1-cd'), text('skill-1-name'), text('skill-1-note')]).toEqual([true, false, '', '终裁', '']);
    expect(parts['skill-1-icon']!.className).toBe('k-finale');
    expect(has('foot-s1', 'ready')).toBe(true);
    port.deliver(at({ fury: 0 }, 5));
    expect([has('skill-1', 'ult'), text('skill-1-name'), text('skill-1-cd')]).toEqual([false, '裁决斩', '5']);
  });
  it('前摇：格子按进度烧满，这时不画冷却；脚下的计数格换成进度条；放出来 / 打断后收掉', () => {
    const { port, has, style, text } = setup();
    const at = (casting: ReturnType<typeof makeClass>['casting']) => makeState({ self: { cls: makeClass({ casting }), skillCd: [0, 11.8], screen: { sx: 0.5, sy: 0.5 } } });
    port.deliver(at({ skill: 'verdict', ult: false, progress: 0.4 }));
    expect([has('skill-1', 'casting'), style('skill-1-cast', 'transform'), text('skill-1-cd')]).toEqual([true, 'scaleY(0.4)', '']);
    expect([has('foot-cast', 'on'), has('foot-cast', 'ult'), style('foot-cast', '--fx-p'), has('foot-cells', 'on')]).toEqual([true, false, '0.4', false]);
    port.deliver(at({ skill: 'finale', ult: true, progress: 0.5 }));
    expect([has('skill-1', 'ult'), has('foot-cast', 'ult'), text('skill-1-name')]).toEqual([true, true, '终裁']);
    port.deliver(at(null));
    expect([has('skill-1', 'casting'), style('skill-1-cast', 'transform'), text('skill-1-cd'), has('foot-cells', 'on')]).toEqual([false, '', '12', true]);
  });
  it('搜刮窗口开着时空格和 Q 按了没用：两个技能格罩灰，脚下的灯也灭；眩晕时一样；关了窗口、醒了就还原', () => {
    const { port, parts, has } = setup();
    const status = parts.power!.parentElement!.parentElement!;
    const at = (self: object) => port.deliver(makeState({ self: { cls: makeClass(), screen: { sx: 0.5, sy: 0.5 }, ...self } }));
    const look = () => [status.classList.contains('looting'), status.classList.contains('stunned'), has('foot', 'off')];
    at({});
    expect(look()).toEqual([false, false, false]);
    at({ looting: makeLooting() });
    expect(look()).toEqual([true, false, true]);
    at({});
    expect(look()).toEqual([false, false, false]);
    at({ stunned: true });
    expect(look()).toEqual([false, true, true]);
    at({ alive: false, looting: makeLooting() });
    expect(look().slice(0, 2)).toEqual([false, false]);
    // 样式认这几个类名；脚下的灯好没好照旧由 ready 说，罩灰只是盖过去。
    const css = readFileSync(new URL('../hud.ui.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.status\.stunned \.skill, \.status\.looting \.skill \{ filter: grayscale\(1\)/);
    // 大招好了时整颗是亮金的：罩灰以后不能剩下一个发光的白盘。
    expect(css).toMatch(/\.status\.stunned \.skill\.ult::before, \.status\.looting \.skill\.ult::before \{ display: none; \}/);
    expect(css).toMatch(/\.foot\.off \.foot-pip\.ready \{ background: #3a3d44;/);
    // “骑士解锁”是对局里唯一说明大招为什么还不能用的字：不能用次要字的暗灰，压在草地上看不清。
    expect(css).toMatch(/\.skill\.locked \.skill-note \{ color: var\(--fx-bone\); \}/);
  });
  it('ult-ready：响一声、Q 那一格闪一下', () => {
    const { port, has, played } = setup();
    port.deliver(makeState({ self: { cls: makeClass({ fury: 1, ultReady: true }) } }));
    port.deliver(ev({ kind: 'ult-ready', classId: 'cleaver' }));
    expect(has('skill-1', 'ready-a')).toBe(true);
    expect(played).toEqual([['ult-ready', undefined]]);
  });
});

describe('脚下、护盾、持续状态、流派', () => {
  it('计数格：几格、每格多满（能画半格）、能触发时烧亮', () => {
    const { port, parts, has } = setup();
    const at = (pips: ReturnType<typeof makeClass>['pips']) => makeState({ self: { cls: makeClass({ pips }), screen: { sx: 0.5, sy: 0.5 } } });
    const cells = () => parts['foot-cells']!.children.filter((c) => c.classList.contains('on')).map((c) => c.children[0]!.style.getPropertyValue('transform'));
    port.deliver(at({ value: 1.6, max: 3, ready: false }));
    expect(cells()).toEqual(['scaleX(1)', 'scaleX(0.6)', 'scaleX(0)']);
    expect(has('foot-cells', 'ready')).toBe(false);
    port.deliver(at({ value: 1, max: 1, ready: true }));
    expect(cells()).toEqual(['scaleX(1)']);
    expect(has('foot-cells', 'ready')).toBe(true);
  });
  it('护盾接在血后面；血满了往回压，不画出去；没有护盾就清掉', () => {
    expect(shieldSpan(0.4, 0.12)).toEqual({ left: 0.4, width: 0.12 });
    expect(shieldSpan(1, 0.12)).toEqual({ left: 0.88, width: 0.12 });
    expect(shieldSpan(0.5, 0).width).toBe(0);
    const { port, style } = setup();
    port.deliver(makeState({ self: { hp: 400, cls: makeClass({ id: 'bloodpact', shield: 0.07 }), screen: { sx: 0.5, sy: 0.5 } } }));
    for (const name of ['hp-shield', 'foot-shield']) expect([style(name, 'left'), style(name, 'width')], name).toEqual(['40%', '7%']);
    port.deliver(makeState({ self: { hp: 400, cls: makeClass({ id: 'bloodpact' }), screen: { sx: 0.5, sy: 0.5 } } }));
    expect(style('hp-shield', 'width')).toBe('');
  });
  it('持续状态：只显示正在生效的，负面的写上名字；秒数一位小数', () => {
    const { port, parts } = setup();
    const shown = () => parts.effects!.children.filter((c) => c.classList.contains('on')).map((c) => c.allText);
    port.deliver(makeState({ self: { cls: makeClass({ effects: [{ kind: 'step-crit', secondsLeft: 1.1 }, { kind: 'wound', secondsLeft: 3 }] }) } }));
    expect(shown()).toEqual(['重创 3.0', '1.1']);
    port.deliver(makeState({ self: { cls: makeClass() } }));
    expect(shown()).toEqual([]);
  });
  it('流派那一行：到几级、还差多少（往上取整，不会写“再 +0%”）；到顶', () => {
    expect(styleLine({ id: 'cleaver', tier: 1, mainValue: 0.238, nextTierAt: 0.3 })).toEqual({ name: '暴击流 一级', rest: '暴击再 +6.2% 到二级' });
    expect(styleLine({ id: 'gale', tier: 0, mainValue: 0.15996, nextTierAt: 0.16 })).toEqual({ name: '速度流', rest: '连击再 +0.1% 到一级' });
    expect(styleLine({ id: 'mist', tier: 2, mainValue: 0.25, nextTierAt: null }).rest).toBe('已经到顶');
    const { port, parts, has } = setup();
    port.deliver(makeState({ self: { cls: makeClass() } }));
    expect(has('style-line', 'on')).toBe(true);
    expect([parts['attr-crit']!, parts['attr-combo']!].map((el) => el.parentElement!.classList.contains('main'))).toEqual([true, false]);
  });
  it('升级出金色横幅，写明给了什么，再留一条金色提示；掉级只出一条普通提示', () => {
    expect(styleTierText('cleaver', 0, 1)).toBe('暴击流 一级成型：暴击伤害 1.8 倍变 2 倍');
    const { port, parts, text, has, played } = setup();
    port.deliver(makeState({ self: { cls: makeClass() } }));
    port.deliver(ev({ kind: 'style-tier', classId: 'cleaver', from: 1, to: 2 }));
    expect(text('banner')).toBe(`暴击流 二级成型：${CLASSES.cleaver.tierText[1]}`);
    expect(has('banner', 'gold')).toBe(true);
    expect(parts.toasts!.children.map((c) => [c.textContent, c.className, c.style.getPropertyValue('--fx-q')])).toEqual([[text('banner'), 'toast', '#ffc530']]);
    port.deliver(ev({ kind: 'style-tier', classId: 'cleaver', from: 2, to: 1 }));
    port.deliver(ev({ kind: 'style-tier', classId: 'cleaver', from: 1, to: 0 }));
    expect(parts.toasts!.children.slice(1).map((c) => [c.textContent, c.className])).toEqual([['暴击流 降到一级', 'toast plain'], ['暴击流 不成型了', 'toast plain']]);
    expect(played.map(([n]) => n)).toEqual(['style-up']);
  });
  describe('成型的同一步战力也跨了威名', () => {
    // 威名的门槛按自己的职业算（makeClass 默认是裁锋）。
    const thresholds = classPowerTierThresholds('cleaver');
    const [, second, third] = thresholds as [number, number, number];
    const at = (power: number) => makeState({ self: { cls: makeClass(), power } });
    const promoted = (power: number) => tierUpText(powerTierInfo(power, thresholds));
    const styleUp = ev({ kind: 'style-tier', classId: 'cleaver', from: 0, to: 1 });
    const gift = styleTierText('cleaver', 0, 1);

    it('横幅还是流派的说明；威名只响一声、闪徽章；过了这一阵再升威名照常出横幅', () => {
      const { port, text, has, played, clock } = setup();
      port.deliver(at(second - 1));
      port.deliver(styleUp);
      port.deliver(at(second));
      expect(text('banner')).toBe(gift);
      expect(has('tier', 'ta')).toBe(true);
      expect(played.map(([n]) => n)).toEqual(['style-up', 'tierup']);
      clock.t = STYLE_BANNER_KEEP_MS;
      port.deliver(at(third));
      expect(text('banner')).toBe(promoted(third));
    });
    it('只让威名：别的横幅照样顶掉它，顶掉以后威名也不用再让', () => {
      const { port, text } = setup();
      port.deliver(at(second - 1));
      port.deliver(styleUp);
      port.deliver(ev({ kind: 'circle', phase: 0, started: true }));
      expect(text('banner')).not.toBe(gift);
      port.deliver(at(second));
      expect(text('banner')).toBe(promoted(second));
    });
    it('首领的横幅还亮着：流派的横幅顶不掉它，但右边留着一条提示；首领那段过了，威名照常出', () => {
      const { port, parts, text, clock } = setup();
      port.deliver(at(second - 1));
      port.deliver(ev({ kind: 'boss-spawn', generation: 2, maxHp: 9000, atk: 300 }));
      const boss = text('banner');
      clock.t = BOSS_BANNER_HOLD_MS - 1;
      port.deliver(styleUp);
      expect(text('banner')).toBe(boss);
      expect(parts.toasts!.children.map((c) => c.textContent)).toEqual([gift]);
      clock.t = BOSS_BANNER_HOLD_MS;
      port.deliver(at(second));
      expect(text('banner')).toBe(promoted(second));
    });
    it('新开一局：上一局的流派横幅不再压着威名', () => {
      const { port, text } = setup();
      port.deliver(at(second - 1));
      port.deliver(styleUp);
      port.deliver(makeState({ matchId: 2, self: { cls: makeClass(), power: second - 1 } }));
      port.deliver(makeState({ matchId: 2, self: { cls: makeClass(), power: second } }));
      expect(text('banner')).toBe(promoted(second));
    });
  });
  it('初始加成的写法', () => {
    expect(CLASS_IDS.map(baseBonusText)).toEqual(['暴击 +10%，攻击 +6%，生命 +9%', '吸血 +6%，生命 +7%', '连击 +6%，攻击 +12%，移速 +4%', '闪避 +6%，攻击 +3%']);
  });
});

describe('威名按职业算', () => {
  it('光身是新兵、进度从 0 走；穿满粗铁才升老兵；没有职业还是原来的门槛', () => {
    for (const id of CLASS_IDS) {
      const [bare, veteran] = classPowerTierThresholds(id) as [number, number];
      const { port, text, style, played } = setup();
      const at = (power: number) => makeState({ self: { cls: makeClass({ id }), power } });
      port.deliver(at(bare));
      expect([text('tier'), style('tier-fill', 'transform'), text('tier-next')], id).toEqual(['新兵', 'scaleX(0)', `距「老兵」还差 ${veteran - bare}`]);
      port.deliver(at(veteran - 1));
      expect([text('tier'), played], id).toEqual(['新兵', []]);
      port.deliver(at(veteran));
      expect([text('tier'), played.map(([n]) => n)], id).toEqual(['老兵', ['tierup']]);
    }
    const { port, text } = setup();
    port.deliver(makeState({ self: { power: POWER_TIER_THRESHOLDS[1]! } }));
    expect(text('tier')).toBe('老兵');
  });
});

describe('头顶标签', () => {
  const cls = (over: Partial<HudLabel>) => labelClassName(makeLabel(over), 300, false);
  it('各种标记都只是加类名：职业、前摇（大招另有一档）、破绽、重创 / 减速 / 千雾', () => {
    expect(cls({ classId: 'gale' })).toBe('label fighter equal c-gale');
    expect(cls({ classId: 'gale', casting: 'q' })).toBe('label fighter equal c-gale casting');
    expect(cls({ casting: 'ult' })).toBe('label fighter equal casting ult');
    expect(cls({ wounded: true, slowed: true, misted: true })).toBe('label fighter equal wounded slowed misted');
    expect(cls({ kind: 'monster', power: 1, openings: 2 })).toBe('label monster tier-1 mini cuts');
    expect(cls({ openings: 9 })).toBe('label fighter equal cuts cuts-hot');
  });
  it('破绽刻痕跟着“第几下必暴”走：道数 = 那个数 - 1，攒几下亮几道，亮满才烧红', () => {
    const opening = CLASS_MECHANICS.opening as { hits: number };
    const original = opening.hits;
    try {
      for (const hits of [3, original, 6]) {
        opening.hits = hits;
        const { port, parts } = setup();
        for (let openings = 1; openings < hits; openings++) {
          port.deliver(makeState({ labels: [makeLabel({ openings })] }));
          const node = parts.labels!.children[0]!;
          const cuts = node.find('label-cuts')!.children;
          expect(cuts.map((c) => c.classList.contains('on')), `第 ${hits} 下必暴，攒了 ${openings} 下`).toEqual(cuts.map((_, i) => i < openings));
          expect(cuts).toHaveLength(hits - 1);
          expect([node.classList.contains('cuts'), node.classList.contains('cuts-hot')]).toEqual([true, openings === hits - 1]);
        }
        port.deliver(makeState({ labels: [makeLabel()] }));
        expect(parts.labels!.children[0]!.className).toBe('label fighter equal');
      }
    } finally {
      opening.hits = original;
    }
    // 样式认的就是这几个类名，不写死道数。
    const css = readFileSync(new URL('../hud.ui.css', import.meta.url), 'utf8');
    for (const rule of ['.label.cuts .label-cuts {', '.label-cut.on {', '.label.cuts-hot .label-cut {']) expect(css).toContain(rule);
    expect(css).not.toMatch(/\.cuts-\d/);
  });
  it('牌子写技能名；护盾画在血条上；标记没了就收掉', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ labels: [makeLabel({ classId: 'cleaver', casting: 'ult', hpFraction: 0.5, shield: 0.1 })] }));
    const node = parts.labels!.children[0]!;
    expect(node.find('label-cast')!.textContent).toBe('终裁');
    expect(node.find('shield')!.style.getPropertyValue('left')).toBe('50%');
    expect(node.find('label-cuts')!.children).toHaveLength(CLASS_MECHANICS.opening.hits - 1);
    port.deliver(makeState({ labels: [makeLabel({ classId: 'cleaver', casting: 'q' })] }));
    expect(node.find('label-cast')!.textContent).toBe('裁决斩');
    port.deliver(makeState({ labels: [makeLabel({ classId: 'cleaver' })] }));
    expect(node.find('label-cast')!.textContent).toBe('');
    expect(node.find('shield')!.style.getPropertyValue('width')).toBe('');
  });
  it('正在数破绽的目标不会被裁掉（怪和玩家都是）', () => {
    expect(monsterPriority({ power: 1, targeted: false, hpFraction: 1, openings: 1 })).toBe(0);
    const crowd = Array.from({ length: 40 }, (_, i) => makeLabel({ kind: 'monster', id: i, power: 5, sx: 0.5 }));
    crowd.push(makeLabel({ kind: 'monster', id: 99, power: 1, sx: 0.99, sy: 0.99, openings: 2 }));
    expect(selectLabels(crowd).map((l) => l.id)).toContain(99);
    const men = Array.from({ length: 12 }, (_, i) => makeLabel({ id: i }));
    men.push(makeLabel({ id: 50, sx: 0.99, openings: 1 }));
    expect(selectLabels(men).map((l) => l.id)).toContain(50);
  });
});

describe('对比窗口', () => {
  const crit = (now: 0 | 1 | 2, replace: 0 | 1 | 2) => makeLooting({ equipped: makeItem('weapon', 2, {}, [{ kind: 'combo', value: 0.03 }]), delta: zeroDelta({ crit: 0.045, combo: -0.03 }), styleTier: { now, replace } });
  it('流派升级 / 掉级写明；没变、没有职业不写', () => {
    expect(styleChange('cleaver', 1, 0)).toEqual({ dir: 'down', title: '失去 暴击流一级', detail: `少了：${CLASSES.cleaver.tierText[0]}` });
    expect(styleChange('cleaver', 1, 2)).toEqual({ dir: 'up', title: '达成 暴击流二级', detail: `多了：${CLASSES.cleaver.tierText[1]}` });
    expect(styleChange('cleaver', 2, 0)!.title).toBe('失去 暴击流一级和二级');
    expect(styleChange('mist', 1, 1)).toBeNull();
    expect(lootPanelModel(crit(1, 2)).style).toBeNull();
    expect(lootPanelModel(makeLooting(), 'cleaver').style).toBeNull();
  });
  it('主词条那一行带标记；界面上掉级红、升级金', () => {
    const rows = lootPanelModel(crit(1, 1), 'cleaver').next.rows;
    expect(rows.filter((r) => r.main).map((r) => r.key)).toEqual(['crit']);
    expect(lootPanelModel(crit(1, 1)).next.rows.some((r) => r.main)).toBe(false);
    const { port, parts, has, text } = setup();
    const show = (looting: ReturnType<typeof crit>) => port.deliver(makeState({ self: { cls: makeClass(), looting } }));
    show(crit(1, 0));
    expect([has('loot-style', 'on'), has('loot-style', 'down'), text('loot-style-title')]).toEqual([true, true, '失去 暴击流一级']);
    expect(parts['loot-new']!.children.filter((c) => c.classList.contains('main'))).toHaveLength(1);
    show(crit(1, 2));
    expect([has('loot-style', 'up'), has('loot-style', 'down')]).toEqual([true, false]);
    show(crit(1, 1));
    expect(has('loot-style', 'on')).toBe(false);
  });
});

describe('对比窗口的评分认职业', () => {
  const plain = makeItem('weapon', 3, { score: 350 }, [{ kind: 'combo', value: 0.05 }]);
  const mine = makeItem('weapon', 3, { score: 330 }, [{ kind: 'crit', value: 0.06 }, { kind: 'stun', value: 0.02 }]);
  const looting = makeLooting({ equipped: plain, item: mine });
  it('本职业的主词条按战力的算法多算一份：和“把这件的主词条拿掉，战力少多少”对得上', () => {
    const { old, next } = lootPanelModel(looting, 'cleaver');
    const extra = 0.06 * POWER_WEIGHTS.crit * (CLASS_SYSTEM.mainPowerFactor - 1);
    expect(extra).toBeGreaterThan(10);
    expect([old.score, next.score]).toEqual(['评分 350', `评分 ${Math.round(330 + extra)}`]);
    const bare: Stats = { maxHp: 0, atk: 0, def: 0, speed: 0, crit: 0, combo: 0, dodge: 0, stun: 0, lifesteal: 0, counter: 0 };
    const worth = (id: ClassId | null) => computePower({ ...bare, crit: 0.06 }, id) - computePower(bare, id);
    expect(worth('cleaver') - worth(null)).toBeCloseTo(extra, -1);
    // 换个职业，算的就是另一条。
    expect(lootPanelModel(looting, 'gale').next.score).toBe('评分 330');
    expect(lootPanelModel(looting, 'gale').old.score).toBe(`评分 ${Math.round(350 + 0.05 * POWER_WEIGHTS.combo * (CLASS_SYSTEM.mainPowerFactor - 1))}`);
  });
  it('没有职业：还是装备自己的评分', () => {
    const { old, next } = lootPanelModel(looting);
    expect([old.score, next.score]).toEqual(['评分 350', '评分 330']);
  });
});

describe('设置：本职业词条不自动分解', () => {
  const keeps = (port: FakePort) => port.sent.filter((m) => (m as { kind: string }).kind === 'auto-keep-main');
  const state = (autoKeepMain: boolean, matchId = 1) => makeState({ matchId, self: { cls: makeClass(), autoKeepMain } });
  it('显示引擎确认的值；点一下发反过来的值并记住；下一局开头重发', () => {
    const { port, parts, text, has, storage } = setup();
    port.deliver(state(true));
    expect(parts['settings-keep']!.hidden).toBe(false);
    expect([text('settings-keep'), has('settings-keep', 'active')]).toEqual(['本职业词条不自动分解：开', true]);
    expect(keeps(port)).toEqual([]);
    parts['settings-keep']!.dispatch('click');
    expect(keeps(port)).toEqual([{ type: 'br-command', kind: 'auto-keep-main', on: 0 }]);
    expect(storage.data[KEEP_MAIN_STORAGE_KEY]).toBe('0');
    expect(parts['settings-keep']!.blurred).toBe(1);
    port.deliver(state(false));
    expect(text('settings-keep')).toBe('本职业词条不自动分解：关');
    port.deliver(state(false, 2));
    port.deliver(state(false, 2));
    expect(keeps(port)).toHaveLength(2);
  });
  it('存过的值：等引擎带着这个设置来了才发，没有职业的局不发', () => {
    const { port } = setup({ [KEEP_MAIN_STORAGE_KEY]: '0' });
    port.deliver(makeState());
    expect(keeps(port)).toEqual([]);
    port.deliver(state(true, 2));
    expect(keeps(port)).toEqual([{ type: 'br-command', kind: 'auto-keep-main', on: 0 }]);
  });
});

describe('战报、结算', () => {
  const kill = { killer: '布兰德', victim: '赛琳', byCircle: false, byMonster: false };
  it('战报拆成几段，合起来还是原来那句话；名字前画各自的职业图标', () => {
    const cases = [{ ...kill, killerClass: 'gale' as const, victimClass: 'mist' as const }, { ...kill, byCircle: true, victimClass: 'mist' as const }, { ...kill, killer: '棘妖', byMonster: true, victimClass: 'mist' as const }];
    for (const c of cases) expect(killFeedParts(c)!.map((p) => p.text).join('')).toBe(killFeedText(c));
    expect(killFeedParts(kill)).toBeNull();
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(ev({ kind: 'kill', ...cases[0]!, selfInvolved: false, aliveLeft: 5 }));
    port.deliver(makeState());
    expect(parts.feed!.children[0]!.children.map((c) => [c.className, c.textContent])).toEqual([['feed-name c-gale', '布兰德'], ['feed-text', ' 击败了 '], ['feed-name c-mist', '赛琳']]);
  });
  it('结算写自己的职业和流派；“换职业”发 change-class，和“再来一局”共用防连点', () => {
    const { port, parts, text, clock } = setup();
    port.deliver(makeState({ self: { alive: false }, result: { rank: 3, won: false, winnerName: '', kills: 0, monsterKills: 0, power: 300, realmLevel: 0, survivedSec: 9, classId: 'bloodpact', styleTier: 2 } }));
    expect([text('result-class'), text('result-style')]).toEqual(['血契', '吸血流 二级']);
    expect(parts['result-class']!.classList.contains('c-bloodpact')).toBe(true);
    // 小头像跟着这一格的职业类名走
    expect(parts['result-class']!.parentElement!.classList.contains('c-bloodpact')).toBe(true);
    expect(parts['result-change']!.hidden).toBe(false);
    clock.t = 5000;
    parts['result-change']!.dispatch('click');
    parts['result-restart']!.dispatch('click');
    expect(port.sent).toEqual([{ type: 'br-command', kind: 'change-class' }]);
    expect(parts['result-change']!.blurred).toBe(1);
  });
});

describe('声音', () => {
  const total = (name: SfxName) => [...SFX_TONES[name], ...(SFX_NOISES[name] ?? [])].reduce((sum, l) => sum + l.gain, 0);
  it('12 个技能、四种机制各有各的声音；空格最轻，大招比自己的 Q 重', () => {
    const dashes = CLASS_IDS.map((id) => CLASS_DASH_SFX[id]);
    const casts = Object.values(CLASS_CAST_SFX);
    expect(new Set([...dashes, ...casts]).size).toBe(12);
    expect(new Set(Object.values(CLASS_PROC_SFX)).size).toBe(4);
    for (const id of CLASS_IDS) {
      const c = CLASSES[id];
      expect(total(CLASS_DASH_SFX[id]), id).toBeLessThan(total(CLASS_CAST_SFX[c.ult.id]));
      expect(total(CLASS_CAST_SFX[c.q.id]), id).toBeLessThan(total(CLASS_CAST_SFX[c.ult.id]));
    }
  });
  it('放技能、前摇、机制触发：按事件选声音；朝自己来的是警示音，别人之间的压低', () => {
    const { port, played } = setup();
    port.deliver(makeState({ self: { cls: makeClass() } }));
    port.deliver(ev({ kind: 'skill', skill: 0, classId: 'mist' }));
    port.deliver(ev({ kind: 'skill', skill: 1, classId: 'cleaver', cast: 'finale', ult: true }));
    port.deliver(ev({ kind: 'cast', bySelf: true, cast: 'verdict', ult: false, threat: false }));
    port.deliver(ev({ kind: 'cast', bySelf: false, cast: 'finale', ult: true, threat: true }));
    port.deliver(ev({ kind: 'cast', bySelf: false, cast: 'skim', ult: false, threat: false }));
    port.deliver(ev({ kind: 'class-proc', proc: 'riposte' }));
    expect(played).toEqual([['mist-step', undefined], ['finale', undefined], ['windup', 1], ['threat-ult', undefined], ['windup', 0.4], ['riposte', undefined]]);
  });
  it('赤潮每跳用最轻的命中声，别的技能照旧', () => {
    const { port, played } = setup();
    const hit = ev({ kind: 'damage', amount: 30, dealtBySelf: true, sx: 0.5, sy: 0.5, skill: true, crit: false, dodged: false, combo: false, counter: false, stun: false, heal: 0 });
    port.deliver(makeState({ self: { cls: makeClass({ id: 'bloodpact' }) } }));
    port.deliver(hit);
    port.deliver(makeState({ self: { cls: makeClass({ id: 'bloodpact', effects: [{ kind: 'crimson-tide', secondsLeft: 3 }] }) } }));
    port.deliver(hit);
    expect(played.map(([n]) => n)).toEqual(['whirl-hit', 'hit']);
  });
  it('赤潮期间又放回旋打中人：响回旋的命中声；下一跳又回到最轻的', () => {
    const { port, played, clock } = setup();
    const hit = ev({ kind: 'damage', amount: 30, dealtBySelf: true, sx: 0.5, sy: 0.5, skill: true, crit: false, dodged: false, combo: false, counter: false, stun: false, heal: 0 });
    clock.t = 5000;
    port.deliver(makeState({ self: { cls: makeClass({ id: 'bloodpact', effects: [{ kind: 'crimson-tide', secondsLeft: 3 }] }) } }));
    port.deliver(ev({ kind: 'skill', skill: 1, classId: 'bloodpact', cast: 'whirl', ult: false }));
    port.deliver(hit);
    port.deliver(hit);
    clock.t += 300;
    port.deliver(hit);
    // 空格不算放技能。
    port.deliver(ev({ kind: 'skill', skill: 0, classId: 'bloodpact' }));
    port.deliver(hit);
    expect(played.map(([n]) => n)).toEqual(['blood-whirl', 'whirl-hit', 'whirl-hit', 'hit', 'blood-dash', 'hit']);
  });
  it('附近别人放出来的：同一个声音，越近越响，但比自己放的轻', () => {
    const { port, played } = setup();
    port.deliver(makeState({ self: { cls: makeClass() } }));
    for (const near of [1, 0.5, 0]) port.deliver(ev({ kind: 'other-cast', cast: 'finale', ult: true, near }));
    port.deliver(ev({ kind: 'other-cast', cast: 'whirl', ult: false, near: 1 }));
    expect(played.map(([n]) => n)).toEqual(['finale', 'finale', 'finale', 'blood-whirl']);
    const [close, mid, far] = played.map(([, s]) => s!);
    expect(close).toBeCloseTo(0.7);
    expect(mid).toBeLessThan(close!);
    expect(far).toBeLessThan(mid!);
    expect(far).toBeGreaterThan(0.2);
  });
  it('雾影躲开一下就响闪避声，不管靠的是哪种闪避；打别人被闪、别的职业躲开都不响', () => {
    const { port, played } = setup();
    const dodge = (dealtBySelf: boolean) => ev({ kind: 'damage', amount: 0, dealtBySelf, sx: 0.5, sy: 0.5, skill: false, crit: false, dodged: true, combo: false, counter: false, stun: false, heal: 0 });
    port.deliver(makeState({ self: { cls: makeClass({ id: 'mist' }) } }));
    port.deliver(dodge(true));
    expect(played).toEqual([]);
    port.deliver(dodge(false));
    expect(played).toEqual([['evade', undefined]]);
    port.deliver(makeState({ self: { cls: makeClass({ id: 'gale' }) } }));
    port.deliver(dodge(false));
    port.deliver(makeState());
    port.deliver(dodge(false));
    expect(played).toHaveLength(1);
  });
  it('赤潮期间一直低鸣；赤潮过了、人倒下、比赛结束、重开一局都收', () => {
    const { port, hums } = setup();
    const cls = makeClass({ id: 'bloodpact', effects: [{ kind: 'crimson-tide', secondsLeft: 3 }] });
    const on = () => port.deliver(makeState({ self: { cls } }));
    port.deliver(makeState({ self: { cls: makeClass({ id: 'bloodpact' }) } }));
    expect(hums).toEqual([]);
    const ends = [
      () => port.deliver(makeState({ self: { cls: makeClass({ id: 'bloodpact' }) } })),
      () => port.deliver(makeState({ self: { cls, alive: false } })),
      () => port.deliver(makeState({ self: { cls }, phase: 'finished' })),
      // 新的一局第一条来的是事件而不是状态包，也要立刻停。
      () => port.deliver({ ...ev({ kind: 'circle', phase: 1, started: false }), matchId: 2 }),
    ];
    for (const [i, end] of ends.entries()) {
      on();
      on();
      end();
      expect(hums, String(i)).toEqual(Array.from({ length: (i + 1) * 2 }, (_, k) => k % 2 === 0));
    }
  });
});

it('样式里每个职业、每个技能都有图（类名是拼出来的，写错了不会报错，只会不显示）；默认藏着的部件在 HTML 里就藏着', () => {
  const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  const css = read('hud.ui.css'), html = read('hud.ui.html');
  for (const id of CLASS_IDS) {
    for (const cls of [dashIconClass(id), skillIconClass(CLASSES[id].q.id), skillIconClass(CLASSES[id].ult.id)]) expect(css, cls).toContain(`\n.${cls}, .skill .skill-icon.${cls} { background-image: url("art/i-${cls.slice(2)}.webp"); }`);
    expect(css).toContain(`.label.c-${id} .label-name::before, .feed-name.c-${id}::before { background-image: url("art/c-${id}.webp"); }`);
    expect(css).toContain(`{ mask-image: url("art/c-${id}.webp"); }`);
  }
  for (const part of ['pick', 'settings-keep', 'result-change']) expect(html).toMatch(new RegExp(`data-ui-part="${part}"[^>]* hidden>`));
});
