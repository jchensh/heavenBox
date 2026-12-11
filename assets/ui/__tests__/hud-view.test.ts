import { describe, expect, it } from 'vitest';
import type { HudEvent } from '../../shared/royale-protocol.ts';
import { HINT_SECONDS, installHud } from '../hud-view.ts';
import type { SfxName } from '../sfx.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeLabel, makeState } from './fixtures.ts';

function setup(search = '') {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const win = new FakeWindow();
  const clock = { t: 0 };
  const played: SfxName[] = [];
  const hud = installHud(dom.root, port as unknown as MessagePort, {
    search,
    keyTarget: win,
    now: () => clock.t,
    sfx: { play: (n) => played.push(n), dispose() {} },
  });
  return { ...dom, port, win, clock, played, hud };
}

const result = { rank: 3, won: false, winnerName: '', kills: 2, monsterKills: 11, power: 1540, survivedSec: 372 };

describe('HUD：端口用法', () => {
  it('用 addEventListener + start()，不覆盖 onmessage，不关闭端口；dispose 后摘干净', () => {
    const { port, win, hud, parts } = setup();
    expect(port.listeners.size).toBe(1);
    expect(port.started).toBe(1);
    expect(port.onmessage).toBeNull();
    hud.dispose();
    expect(port.listeners.size).toBe(0);
    expect(port.closed).toBe(0);
    expect(win.listenerCount).toBe(0);
    expect(parts['result-restart']!.listenerCount).toBe(0);
  });
  it('不认识的消息直接忽略', () => {
    const { port, parts } = setup();
    port.deliver({ channel: 'something-else' });
    port.deliver(null);
    port.deliver({ type: 'br-command', kind: 'restart' });
    expect(parts.timer!.textContent).toBe('');
  });
  it('缺部件时报错（HTML 和代码对不上要立刻暴露）', () => {
    const dom = createFakeHudRoot(['power']);
    expect(() => installHud(dom.root, new FakePort() as unknown as MessagePort)).toThrow(/data-ui-part="power"/);
  });
});

describe('HUD：状态显示', () => {
  it('顶部：存活、计时、缩圈状态行、圈外伤害', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ alive: 6, timeSec: 95 }));
    expect(parts.alive!.textContent).toBe('6/8');
    expect(parts.timer!.textContent).toBe('01:35');
    expect(parts['circle-line']!.textContent).toBe('第 1/7 圈  01:30 后缩圈');
    expect(parts['circle-dmg']!.textContent).toBe('1%/秒');
    port.deliver(makeState({ circle: { phase: 2, shrinking: true, secondsToNextChange: 20, damagePercentPerSecond: 2 } }));
    expect(parts['circle-line']!.textContent).toBe('第 2/7 圈  正在缩圈 00:20');
    expect(parts['circle-line']!.classList.contains('shrinking')).toBe(true);
  });
  it('在毒圈外：红色暗角 + 警告；回到圈内 / 死亡后消失', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { outsideCircle: true }, circle: { damagePercentPerSecond: 5 } }));
    expect(parts.vignette!.classList.contains('on')).toBe(true);
    expect(parts.warn!.classList.contains('on')).toBe(true);
    expect(parts.warn!.textContent).toBe('你在毒圈外！每秒 -5% 生命');
    port.deliver(makeState({ self: { outsideCircle: false } }));
    expect(parts.vignette!.classList.contains('on')).toBe(false);
    port.deliver(makeState({ self: { outsideCircle: true, alive: false }, result }));
    expect(parts.warn!.classList.contains('on')).toBe(false);
  });
  it('血条、属性、装备格（品质色 / 空）', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { hp: 250, maxHp: 1000, atk: 95, def: 12, speed: 7.6, power: 512, gear: [1, -1, 3, -1] } }));
    expect(parts['hp-text']!.textContent).toBe('250 / 1000');
    expect(parts['hp-fill']!.style.getPropertyValue('transform')).toBe('scaleX(0.25)');
    expect(parts['hp-fill']!.parentElement!.classList.contains('low')).toBe(true);
    expect(parts.power!.textContent).toBe('512');
    expect([parts['stat-atk']!.textContent, parts['stat-def']!.textContent, parts['stat-spd']!.textContent]).toEqual(['95', '12', '7.6']);
    expect(parts['slot-0-q']!.textContent).toBe('绿');
    expect(parts['slot-0']!.style.getPropertyValue('--fx-q')).toBe('#3ddc5a');
    expect(parts['slot-0']!.classList.contains('has')).toBe(true);
    expect(parts['slot-1-q']!.textContent).toBe('空');
    expect(parts['slot-1']!.style.getPropertyValue('--fx-q')).toBe('');
    expect(parts['slot-2']!.style.getPropertyValue('--fx-q')).toBe('#b455ff');
  });
  it('数字滚到一半战力又变低：直接显示新值，滚动高亮不会卡住', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState({ self: { power: 300 } }));
    port.deliver(makeState({ self: { power: 390 } }));
    expect(parts.power!.classList.contains('rolling')).toBe(true);
    clock.t = 100;
    port.deliver(makeState({ self: { power: 350 } }));
    expect(parts.power!.textContent).toBe('350');
    expect(parts.power!.classList.contains('rolling')).toBe(false);
  });
  it('战力上涨：数字滚上去、闪一下并显示 +N；装备升级的格子也闪', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState({ self: { power: 300 } }));
    expect(parts.power!.className).toBe('');
    port.deliver(makeState({ self: { power: 390, gear: [1, -1, -1, -1] } }));
    // 数字不是直接跳过去，而是从 300 滚上去
    expect(parts.power!.textContent).toBe('300');
    expect(parts.power!.classList.contains('rolling')).toBe(true);
    expect(parts.power!.classList.contains('pa')).toBe(true);
    expect(parts['power-delta']!.textContent).toBe('+90');
    expect(parts['slot-0']!.classList.contains('sa')).toBe(true);
    clock.t = 300;
    port.deliver(makeState({ self: { power: 390, gear: [1, -1, -1, -1] } }));
    const mid = Number(parts.power!.textContent);
    expect(mid).toBeGreaterThan(300);
    expect(mid).toBeLessThan(390);
    clock.t = 5000;
    port.deliver(makeState({ self: { power: 390, gear: [1, -1, -1, -1] } }));
    expect(parts.power!.textContent).toBe('390');
    expect(parts.power!.classList.contains('rolling')).toBe(false);
    port.deliver(makeState({ self: { power: 480, gear: [2, -1, -1, -1] } }));
    expect(parts.power!.classList.contains('pb')).toBe(true);
    expect(parts.power!.classList.contains('pa')).toBe(false);
    expect(parts['slot-0']!.classList.contains('sb')).toBe(true);
  });
  it('技能冷却：遮罩比例 + 秒数；转好时闪一下', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { skillCd: [3, 12] } }));
    expect(parts['skill-0-sweep']!.style.getPropertyValue('transform')).toBe('scaleY(0.5)');
    expect(parts['skill-0-cd']!.textContent).toBe('3');
    expect(parts['skill-1-sweep']!.style.getPropertyValue('transform')).toBe('scaleY(1)');
    expect(parts['skill-1']!.classList.contains('cooling')).toBe(true);
    port.deliver(makeState({ self: { skillCd: [0, 6.2] } }));
    expect(parts['skill-0-cd']!.textContent).toBe('');
    expect(parts['skill-0']!.classList.contains('cooling')).toBe(false);
    expect(parts['skill-0']!.classList.contains('ready-a')).toBe(true);
    expect(parts['skill-1-cd']!.textContent).toBe('7');
  });
  it(`操作说明只在开局前 ${HINT_SECONDS} 秒显示`, () => {
    const { port, parts } = setup();
    port.deliver(makeState({ timeSec: 2 }));
    expect(parts.hint!.classList.contains('on')).toBe(true);
    port.deliver(makeState({ timeSec: HINT_SECONDS }));
    expect(parts.hint!.classList.contains('on')).toBe(false);
  });
  it('小地图 canvas 是运行时建的，每条状态重画；头顶标签进标签层', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ labels: [makeLabel({ id: 4, name: '朱雀', power: 900 })] }));
    const canvas = parts.minimap!.children[0]!;
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas.drawing.calls.length).toBeGreaterThan(5);
    expect(parts.labels!.children).toHaveLength(1);
    expect(parts.labels!.children[0]!.allText).toBe('☠ 危险|朱雀|900');
    expect(parts.labels!.children[0]!.className).toContain('stronger');
  });
});

describe('HUD：事件', () => {
  const ev = (e: Record<string, unknown>) => ({ type: 'br-event', matchId: 1, ...e }) as HudEvent;
  it('伤害飘字：我打的黄色，我挨的红色，技能更大；位置按屏幕比例', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    port.deliver(ev({ kind: 'damage', amount: 54.6, dealtBySelf: true, sx: 0.5, sy: 0.4, skill: false }));
    port.deliver(ev({ kind: 'damage', amount: 120, dealtBySelf: false, sx: 0.25, sy: 0.6, skill: true }));
    const [a, b] = parts.floaters!.children;
    expect(a!.textContent).toBe('55');
    expect(a!.className).toBe('floater fa');
    expect(a!.style.getPropertyValue('left')).toBe('calc(50.00% + -28px)');
    expect(a!.style.getPropertyValue('top')).toBe('40.00%');
    expect(b!.className).toBe('floater taken skill fa');
    expect(played).toEqual(['hit', 'hurt']);
  });
  it('飘字节点轮流复用，不会无限增加', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    for (let i = 0; i < 100; i++) port.deliver(ev({ kind: 'damage', amount: i + 1, dealtBySelf: true, sx: 0.5, sy: 0.5, skill: false }));
    expect(parts.floaters!.children).toHaveLength(24);
    // 第 25 次用回第 1 个节点，动画类换成 b 以便重播
    expect(parts.floaters!.children[0]!.className).toMatch(/floater f[ab]$/);
  });
  it('击杀播报：最多 5 条，和自己有关的高亮；我击败别人时出横幅', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    for (let i = 0; i < 6; i++) {
      port.deliver(ev({ kind: 'kill', killer: '青龙', victim: `敌${i}`, byCircle: false, byMonster: false, selfInvolved: false, aliveLeft: 7 - i }));
    }
    expect(parts.feed!.children).toHaveLength(5);
    expect(parts.feed!.children[0]!.textContent).toBe('青龙 击败了 敌1');
    port.deliver(ev({ kind: 'kill', killer: '玩家1', victim: '白虎', byCircle: false, byMonster: false, selfInvolved: true, aliveLeft: 1 }));
    expect(parts.feed!.children.at(-1)!.className).toBe('feed-row self');
    expect(parts.banner!.textContent).toBe('击败 白虎！');
    expect(played).toContain('kill');
  });
  it('播报到时间后淡出再移除', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState());
    port.deliver(ev({ kind: 'kill', killer: '青龙', victim: '白虎', byCircle: true, byMonster: false, selfInvolved: false, aliveLeft: 6 }));
    expect(parts.feed!.children[0]!.className).toBe('feed-row circle');
    clock.t = 6500;
    port.deliver(makeState());
    expect(parts.feed!.children[0]!.className).toBe('feed-row circle fade');
    clock.t = 7100;
    port.deliver(makeState());
    expect(parts.feed!.children).toHaveLength(0);
  });
  it('拾取提示带品质色；缩圈开始出横幅和警报', () => {
    const { port, parts, played } = setup();
    port.deliver(makeState());
    port.deliver(ev({ kind: 'loot', slot: 'weapon', rarity: 2, equipped: true, replaced: -1, powerBefore: 300, powerAfter: 460, atkDelta: 80, defDelta: 0, maxHpDelta: 0, speedDelta: 0 }));
    const toast = parts.toasts!.children[0]!;
    expect(toast.textContent).toBe('获得 蓝 · 武器，已装备');
    expect(toast.style.getPropertyValue('--fx-q')).toBe('#3d8bff');
    port.deliver(ev({ kind: 'circle', phase: 2, started: true }));
    expect(parts.banner!.textContent).toBe('第 2 圈开始缩小！');
    port.deliver(ev({ kind: 'skill', skill: 1 }));
    expect(played).toEqual(['upgrade', 'circle', 'whirlwind']);
  });
});

describe('HUD：换局与过期消息', () => {
  it('上一局的消息被丢弃', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ matchId: 2, timeSec: 10 }));
    port.deliver(makeState({ matchId: 1, timeSec: 600 }));
    port.deliver({ type: 'br-event', matchId: 1, kind: 'kill', killer: 'a', victim: 'b', byCircle: false, byMonster: false, selfInvolved: false, aliveLeft: 3 });
    expect(parts.timer!.textContent).toBe('00:10');
    expect(parts.feed!.children).toHaveLength(0);
  });
  it('新一局：结算界面收起，播报和标签清空', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ matchId: 1, labels: [makeLabel()], self: { alive: false, rank: 3, killedBy: '青龙' }, result }));
    port.deliver({ type: 'br-event', matchId: 1, kind: 'kill', killer: '青龙', victim: '玩家1', byCircle: false, byMonster: false, selfInvolved: true, aliveLeft: 2 });
    expect(parts.result!.hidden).toBe(false);
    port.deliver(makeState({ matchId: 2 }));
    expect(parts.result!.hidden).toBe(true);
    expect(parts.result!.classList.contains('off')).toBe(true);
    expect(parts.feed!.children).toHaveLength(0);
    expect(parts.labels!.children.every((c) => c.className === 'label off')).toBe(true);
  });
});

describe('HUD：引擎重建后局号倒退', () => {
  it('局号从 3 回到 1：不卡死，按新一局处理（收起结算、重发调试命令）', () => {
    const { port, parts } = setup('?auto=1');
    port.deliver(makeState({ matchId: 3, timeSec: 400, self: { alive: false }, result }));
    expect(parts.result!.hidden).toBe(false);
    expect(port.sent).toHaveLength(1);
    port.deliver(makeState({ matchId: 1, timeSec: 0.1, alive: 8 }));
    expect(parts.timer!.textContent).toBe('00:00');
    expect(parts.result!.hidden).toBe(true);
    expect(port.sent).toHaveLength(2);
    port.deliver(makeState({ matchId: 1, timeSec: 30 }));
    expect(parts.timer!.textContent).toBe('00:30');
  });
  it('局号没变但比赛时间倒退：同样按新一局处理', () => {
    const { port, parts } = setup('?auto=1');
    port.deliver(makeState({ matchId: 1, timeSec: 400, self: { alive: false }, result }));
    port.deliver(makeState({ matchId: 1, timeSec: 0.2 }));
    expect(parts.result!.hidden).toBe(true);
    expect(port.sent).toHaveLength(2);
  });
});

describe('HUD：结算界面与再来一局', () => {
  it('被淘汰：第 N 名 + 被谁击败 + 各项数据', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { alive: false, rank: 3, killedBy: '青龙' }, result }));
    expect(parts.result!.hidden).toBe(false);
    expect(parts.result!.classList.contains('off')).toBe(false);
    expect(parts['result-title']!.textContent).toBe('第 3 名');
    expect(parts['result-sub']!.textContent).toBe('你被 青龙 击败 · 比赛还在继续');
    expect(parts['result-kills']!.textContent).toBe('2');
    expect(parts['result-monsters']!.textContent).toBe('11');
    expect(parts['result-power']!.textContent).toBe('1540');
    expect(parts['result-time']!.textContent).toBe('06:12');
    expect(parts.result!.classList.contains('won')).toBe(false);
  });
  it('第 1 名：大吉大利，天宫称王！（只播一次胜利音效）', () => {
    const { port, parts, played } = setup();
    const won = makeState({ phase: 'finished', result: { ...result, rank: 1, won: true, winnerName: '玩家1' } });
    port.deliver(won);
    port.deliver(won);
    expect(parts['result-title']!.textContent).toBe('大吉大利，天宫称王！');
    expect(parts['result-sub']!.textContent).toBe('你是最后的幸存者');
    expect(parts.result!.classList.contains('won')).toBe(true);
    expect(played.filter((p) => p === 'win')).toHaveLength(1);
  });
  it('点按钮：发 restart 命令，并让按钮和界面里的焦点失焦', () => {
    const { port, parts, focus } = setup();
    port.deliver(makeState({ self: { alive: false }, result }));
    const button = parts['result-restart']!;
    focus(button);
    button.dispatch('click');
    expect(port.sent).toEqual([{ type: 'br-command', kind: 'restart' }]);
    expect(button.blurred).toBeGreaterThanOrEqual(1);
  });
  it('R 键归引擎侧管：HUD 不监听键盘，按 R 不发命令（否则一次按键会重开两次）', () => {
    const { port, win } = setup();
    expect(win.listeners.has('keydown')).toBe(false);
    port.deliver(makeState({ self: { alive: false }, result }));
    win.dispatch('keydown', { code: 'KeyR' });
    expect(port.sent).toEqual([]);
  });
  it('连点按钮不重复发：1 秒内只发一次', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState({ self: { alive: false }, result }));
    const button = parts['result-restart']!;
    button.dispatch('click');
    clock.t = 300;
    button.dispatch('click');
    expect(port.sent).toEqual([{ type: 'br-command', kind: 'restart' }]);
    clock.t = 1500;
    button.dispatch('click');
    expect(port.sent).toHaveLength(2);
  });
});

describe('HUD：网址调试参数', () => {
  it('没有参数时不发任何命令', () => {
    const { port } = setup();
    port.deliver(makeState());
    expect(port.sent).toEqual([]);
  });
  it('?auto=1&speed=8：收到第一条状态后各发一次；同一局不重复', () => {
    const { port } = setup('?auto=1&speed=8');
    expect(port.sent).toEqual([]);
    port.deliver({ type: 'br-event', matchId: 1, kind: 'skill', skill: 0 });
    expect(port.sent).toEqual([]);
    port.deliver(makeState());
    port.deliver(makeState());
    expect(port.sent).toEqual([
      { type: 'br-command', kind: 'autopilot', value: 1 },
      { type: 'br-command', kind: 'timescale', value: 8 },
    ]);
  });
  it('speed 限制在 1～16；重开后的新一局再发一次', () => {
    const { port } = setup('?speed=99');
    port.deliver(makeState({ matchId: 1 }));
    expect(port.sent).toEqual([{ type: 'br-command', kind: 'timescale', value: 16 }]);
    port.deliver(makeState({ matchId: 2 }));
    expect(port.sent).toHaveLength(2);
  });
});
