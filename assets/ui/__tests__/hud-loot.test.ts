/**
 * 搜刮这一整套在 HUD 里串起来的表现（假 DOM）：
 * 对比窗口的开 / 关 / 换一件、两个按钮发的命令、防误触、挨打闪红但不关、被别人先拿走、
 * “按 F”提示条、指针进出通知、自动分解设置的保存与每局重发。
 */
import { describe, expect, it } from 'vitest';
import type { HudCommand, HudEvent } from '../../shared/royale-protocol.ts';
import { AUTO_DISMANTLE_STORAGE_KEY, type StorageLike } from '../auto-dismantle-setting.ts';
import { installHud } from '../hud-view.ts';
import { LOOT_NOTICE_MS } from '../loot-panel-view.ts';
import { createFakeHudRoot, FakePort, FakeWindow } from './fake-dom.ts';
import { makeItem, makeLooting, makePrompt, makeState, zeroDelta } from './fixtures.ts';

function memoryStorage(initial: Record<string, string> = {}): StorageLike & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k]! : null), setItem: (k, v) => { data[k] = v; } };
}

function setup(storage: StorageLike | null = null) {
  const dom = createFakeHudRoot();
  const port = new FakePort();
  const clock = { t: 0 };
  const hud = installHud(dom.root, port as unknown as MessagePort, { keyTarget: new FakeWindow(), now: () => clock.t, storage });
  const sent = () => port.sent as HudCommand[];
  const of = (kind: HudCommand['kind']) => sent().filter((c) => c.kind === kind);
  return { ...dom, port, clock, hud, sent, of };
}

const ev = (e: Record<string, unknown>) => ({ type: 'br-event', matchId: 1, ...e }) as HudEvent;

describe('对比窗口：显示', () => {
  it('looting 不为 null 就显示，内容逐项填好；为 null 就关', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    expect(parts.loot!.classList.contains('on')).toBe(false);
    port.deliver(makeState({ self: { looting: makeLooting({ remaining: 2 }) } }));
    expect(parts.loot!.classList.contains('on')).toBe(true);
    expect(parts.loot!.hidden).toBe(false);
    expect(parts['loot-title']!.textContent).toBe('地上的装备');
    expect(parts['loot-count']!.textContent).toBe('还有 2 件');
    // 左栏：空部位
    expect(parts['loot-old']!.classList.contains('empty')).toBe(true);
    expect(parts['loot-old']!.allText).toBe('身上|空|武器|这个部位还没有装备');
    // 右栏：品质色的名字框 + 一张表，每项写“原来 › 现在 ↑ 变化”（身上没穿，原来都是“—”）
    expect(parts['loot-new']!.allText).toBe('地上|紫晶|武器|评分 177|攻击|—|›|+110|↑ +110|暴击|—|›|+4.5%|↑ +4.5%');
    expect(parts['loot-new']!.find('loot-icon')!.className).toBe('loot-icon ic-weapon');
    const frame = parts['loot-new']!.find('loot-name')!;
    expect(frame.style.getPropertyValue('--fx-q')).toBe('#b455ff');
    expect(parts['loot-new']!.find('loot-row')!.className).toBe('loot-row up');
    expect(parts['loot-power']!.textContent).toBe('战力 +132 ↑');
    expect(parts['loot-power']!.classList.contains('up')).toBe(true);
    expect(parts['loot-replace']!.allText).toBe('替换 [1]');
    expect(parts['loot-dismantle']!.allText).toBe('分解 [2]|+42 余烬');
    port.deliver(makeState());
    expect(parts.loot!.classList.contains('on')).toBe(false);
    expect(parts.loot!.hidden).toBe(true);
  });
  it('战力会跌：红字；身上有旧装备：替换按钮写旧装备能分解出多少余烬', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { looting: makeLooting({
      equipped: makeItem('weapon', 4), delta: zeroDelta({ atk: -30 }), powerDelta: -40, powerAfter: 260, replaceExp: 68,
    }) } }));
    expect(parts['loot-power']!.textContent).toBe('战力 −40 ↓');
    expect(parts['loot-power']!.classList.contains('down')).toBe(true);
    expect(parts['loot-power']!.classList.contains('up')).toBe(false);
    expect(parts['loot-replace']!.allText).toBe('替换 [1]|旧装备分解 +68 余烬');
    expect(parts['loot-old']!.classList.contains('empty')).toBe(false);
    expect(parts['loot-new']!.find('loot-row')!.className).toBe('loot-row down');
  });
  it('按钮上写着按下去的完整结果；换到下一件不晋升时，晋升那行清空、浅红也摘掉', () => {
    const { port, parts } = setup();
    const outcomes = {
      replace: { exp: 68, realmLevel: 3, realmUps: 1, power: 290, powerDelta: -10 },
      dismantle: { exp: 42, realmLevel: 3, realmUps: 1, power: 355, powerDelta: 55 },
    };
    port.deliver(makeState({ self: { looting: makeLooting({ replaceExp: 68, outcomes }) } }));
    expect(parts['loot-replace']!.allText).toBe('替换 [1]|战力 −10 ↓|旧装备分解 +68 余烬|晋升 骑士·初阶');
    expect(parts['loot-dismantle']!.allText).toBe('分解 [2]|战力 +55 ↑|+42 余烬|晋升 骑士·初阶');
    expect(parts['loot-replace']!.find('loot-btn-power')!.classList.contains('down')).toBe(true);
    expect(parts['loot-dismantle']!.find('loot-btn-power')!.classList.contains('down')).toBe(false);
    const plain = { exp: 42, realmLevel: 2, realmUps: 0, power: 432, powerDelta: 132 };
    port.deliver(makeState({ self: { looting: makeLooting({
      item: makeItem('weapon', 3, { uid: 502 }), outcomes: { replace: plain, dismantle: { ...plain, power: 300, powerDelta: 0 } },
    }) } }));
    expect(parts['loot-replace']!.allText).toBe('替换 [1]|战力 +132 ↑');
    expect(parts['loot-dismantle']!.allText).toBe('分解 [2]|战力 不变|+42 余烬');
    expect(parts['loot-replace']!.find('loot-btn-power')!.classList.contains('down')).toBe(false);
  });
  it('换了一件（uid 变了）重播入场动画；同一件反复刷新不重播、不重建内容', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    expect(parts.loot!.classList.contains('la')).toBe(true);
    const firstRow = parts['loot-new']!.children[0];
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    expect(parts.loot!.classList.contains('la')).toBe(true);
    expect(parts['loot-new']!.children[0]).toBe(firstRow);
    port.deliver(makeState({ self: { looting: makeLooting({ item: makeItem('helmet', 7, { uid: 502 }), handled: 1 }) } }));
    expect(parts.loot!.classList.contains('lb')).toBe(true);
    expect(parts.loot!.classList.contains('la')).toBe(false);
    expect(parts['loot-new']!.find('loot-name')!.classList.contains('q-rainbow')).toBe(true);
  });
  it('遗物：标题是“某某的遗物”', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { looting: makeLooting({ sourceKind: 'bag', bagOwner: '布兰德', remaining: 3 }) } }));
    expect(parts['loot-title']!.textContent).toBe('布兰德的遗物');
    expect(parts['loot-count']!.textContent).toBe('还有 3 件');
  });
  it('开着窗口时不显示“按 F”提示，也把左下角的操作说明让开', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ timeSec: 2, self: { lootPrompt: makePrompt() } }));
    expect(parts.prompt!.classList.contains('on')).toBe(true);
    expect(parts.hint!.classList.contains('on')).toBe(true);
    port.deliver(makeState({ timeSec: 2, self: { looting: makeLooting(), lootPrompt: makePrompt() } }));
    expect(parts.prompt!.classList.contains('on')).toBe(false);
    expect(parts.hint!.classList.contains('on')).toBe(false);
    // 连杀计数也在左边：一起让开，关窗后恢复
    expect(parts.streak!.classList.contains('under')).toBe(true);
    port.deliver(makeState({ timeSec: 2 }));
    expect(parts.streak!.classList.contains('under')).toBe(false);
  });
});

describe('对比窗口：按钮', () => {
  it('点“替换”/“分解”发 loot-choice（带当前这件的 uid），点完失焦', () => {
    const { port, parts, of } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    parts['loot-replace']!.dispatch('click');
    expect(of('loot-choice')).toEqual([{ type: 'br-command', kind: 'loot-choice', choice: 'replace', itemUid: 501 }]);
    expect(parts['loot-replace']!.blurred).toBe(1);
    port.deliver(makeState({ self: { looting: makeLooting({ item: makeItem('boots', 1, { uid: 502 }) }) } }));
    parts['loot-dismantle']!.dispatch('click');
    expect(of('loot-choice')[1]).toEqual({ type: 'br-command', kind: 'loot-choice', choice: 'dismantle', itemUid: 502 });
    expect(parts['loot-dismantle']!.blurred).toBe(1);
  });
  it('防误触时间里（ready = false）按钮是灰的，点了不发命令（仍然失焦）', () => {
    const { port, parts, of } = setup();
    port.deliver(makeState({ self: { looting: makeLooting({ ready: false }) } }));
    expect(parts['loot-replace']!.classList.contains('wait')).toBe(true);
    expect(parts['loot-replace']!.attrs.get('aria-disabled')).toBe('true');
    parts['loot-replace']!.dispatch('click');
    parts['loot-dismantle']!.dispatch('click');
    expect(of('loot-choice')).toEqual([]);
    expect(parts['loot-replace']!.blurred).toBe(1);
    port.deliver(makeState({ self: { looting: makeLooting({ ready: true }) } }));
    expect(parts['loot-replace']!.classList.contains('wait')).toBe(false);
    parts['loot-replace']!.dispatch('click');
    expect(of('loot-choice')).toHaveLength(1);
  });
  it('窗口关了以后（比如迟到的点击）不发命令', () => {
    const { port, parts, of } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    port.deliver(makeState());
    parts['loot-replace']!.dispatch('click');
    expect(of('loot-choice')).toEqual([]);
  });
  it('dispose 后按钮上的监听摘干净', () => {
    const { parts, hud } = setup();
    hud.dispose();
    for (const name of ['loot-replace', 'loot-dismantle', 'prompt', 'settings-btn', 'settings', 'result-restart']) {
      expect({ name, n: parts[name]!.listenerCount }).toEqual({ name, n: 0 });
    }
  });
});

describe('对比窗口：风险提示', () => {
  it('挨打：边框闪红，但窗口不关、内容不变；过了就不闪', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    expect(parts.loot!.classList.contains('hit')).toBe(false);
    port.deliver(makeState({ self: { hp: 700, looting: makeLooting({ underAttack: true }) } }));
    expect(parts.loot!.classList.contains('hit')).toBe(true);
    expect(parts.loot!.classList.contains('on')).toBe(true);
    expect(parts.loot!.hidden).toBe(false);
    expect(parts['loot-power']!.textContent).toBe('战力 +132 ↑');
    // 挨打的伤害事件本身也不会关窗
    port.deliver(ev({ kind: 'damage', amount: 300, dealtBySelf: false, sx: 0.5, sy: 0.5, skill: false, crit: false, dodged: false, combo: false, counter: false, stun: false, heal: 0 }));
    expect(parts.loot!.classList.contains('on')).toBe(true);
    port.deliver(makeState({ self: { hp: 700, looting: makeLooting({ underAttack: false }) } }));
    expect(parts.loot!.classList.contains('hit')).toBe(false);
    expect(parts.loot!.classList.contains('on')).toBe(true);
  });
  it('被别人先拿走：显示“已被 某某 拿走”，窗口跳到下一件；过一会儿提示消失', () => {
    const { port, parts, clock } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    port.deliver(ev({ kind: 'loot-taken', byName: '赛琳', slot: 'weapon', rarity: 3 }));
    expect(parts['loot-notice']!.textContent).toBe('已被 赛琳 拿走');
    expect(parts['loot-notice']!.classList.contains('on')).toBe(true);
    expect(parts['loot-notice']!.classList.contains('na')).toBe(true);
    port.deliver(makeState({ self: { looting: makeLooting({ item: makeItem('armor', 2, { uid: 600 }) }) } }));
    expect(parts.loot!.classList.contains('on')).toBe(true);
    expect(parts['loot-new']!.allText).toContain('霜银');
    clock.t = LOOT_NOTICE_MS - 1;
    port.deliver(makeState({ self: { looting: makeLooting({ item: makeItem('armor', 2, { uid: 600 }) }) } }));
    expect(parts['loot-notice']!.classList.contains('on')).toBe(true);
    clock.t = LOOT_NOTICE_MS;
    port.deliver(makeState());
    expect(parts['loot-notice']!.classList.contains('on')).toBe(false);
  });
  it('被拿走后没有下一件：窗口关了，提示照样留一会儿', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    port.deliver(ev({ kind: 'loot-taken', byName: '托尔格', slot: 'weapon', rarity: 3 }));
    port.deliver(makeState());
    expect(parts.loot!.classList.contains('on')).toBe(false);
    expect(parts['loot-notice']!.classList.contains('on')).toBe(true);
    expect(parts['loot-notice']!.textContent).toBe('已被 托尔格 拿走');
  });
  it('结算界面出来时窗口还开着（比如搜刮时最后一个对手死在凋零风暴里）：窗口收起，按钮不再发命令', () => {
    const { port, parts, of } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    expect(parts.loot!.classList.contains('on')).toBe(true);
    const result = { won: true, place: 1, kills: 3, power: 900, realmLevel: 2, timeSec: 200 };
    port.deliver(makeState({ phase: 'finished', result, self: { looting: makeLooting() } }));
    expect(parts.loot!.classList.contains('on')).toBe(false);
    expect(parts.loot!.hidden).toBe(true);
    parts['loot-replace']!.dispatch('click');
    expect(of('loot-choice')).toEqual([]);
  });
  it('阵亡 / 新的一局：窗口和提示都收起', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    port.deliver(makeState({ self: { alive: false, looting: makeLooting() } }));
    expect(parts.loot!.classList.contains('on')).toBe(false);
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    port.deliver(ev({ kind: 'loot-taken', byName: '托尔格', slot: 'weapon', rarity: 3 }));
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(parts.loot!.classList.contains('on')).toBe(false);
    expect(parts['loot-notice']!.classList.contains('on')).toBe(false);
  });
});

describe('“按 F”提示条', () => {
  it('够得着东西时显示，按品质上色；点它等于按 F；走开就消失', () => {
    const { port, parts, of } = setup();
    port.deliver(makeState({ self: { lootPrompt: makePrompt({ bestRarity: 4 }) } }));
    expect(parts.prompt!.classList.contains('on')).toBe(true);
    expect(parts['prompt-key']!.textContent).toBe('F');
    expect(parts['prompt-text']!.textContent).toBe('拾取 紫晶 · 武器');
    expect(parts.prompt!.attrs.get('aria-label')).toBe('按 F 拾取 紫晶 · 武器');
    expect(parts.prompt!.style.getPropertyValue('--fx-q')).toBe('#ffc530');
    parts.prompt!.dispatch('click');
    expect(of('loot-interact')).toEqual([{ type: 'br-command', kind: 'loot-interact' }]);
    expect(parts.prompt!.blurred).toBe(1);
    port.deliver(makeState());
    expect(parts.prompt!.classList.contains('on')).toBe(false);
    expect(parts.prompt!.hidden).toBe(true);
    parts.prompt!.dispatch('click');
    expect(of('loot-interact')).toHaveLength(1);
  });
  it('遗物和自动分解各有各的说法', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { lootPrompt: makePrompt({ sourceKind: 'bag', bagOwner: '艾薇拉', count: 4, bestRarity: 7 }) } }));
    expect(parts['prompt-text']!.textContent).toBe('搜刮遗物（4 件）');
    expect(parts['prompt-sub']!.textContent).toBe('艾薇拉的遗物');
    expect(parts.prompt!.classList.contains('bag')).toBe(true);
    expect(parts.prompt!.classList.contains('q-rainbow')).toBe(true);
    port.deliver(makeState({ self: { lootPrompt: makePrompt({ rarity: 0, bestRarity: 0, willAutoDismantle: true }) } }));
    expect(parts['prompt-text']!.textContent).toBe('自动分解 粗铁 · 武器');
    expect(parts.prompt!.classList.contains('auto')).toBe(true);
    expect(parts.prompt!.classList.contains('bag')).toBe(false);
  });
  it('淘汰后不显示', () => {
    const { port, parts } = setup();
    port.deliver(makeState({ self: { alive: false, lootPrompt: makePrompt() } }));
    expect(parts.prompt!.classList.contains('on')).toBe(false);
  });
});

describe('指针在界面上的通知（ui-pointer）', () => {
  it('指针进出按钮各发一次；按钮跟着窗口消失时补发 0', () => {
    const { port, parts, of } = setup();
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    parts['loot-replace']!.dispatch('pointerenter');
    expect(of('ui-pointer')).toEqual([{ type: 'br-command', kind: 'ui-pointer', over: 1 }]);
    parts['loot-replace']!.dispatch('pointerleave');
    parts['loot-dismantle']!.dispatch('pointerenter');
    expect(of('ui-pointer').map((c) => (c as { over: number }).over)).toEqual([1, 0, 1]);
    // 点了“分解”，窗口处理完关了：没有 pointerleave，也要告诉引擎指针已经不在按钮上
    port.deliver(makeState());
    expect(of('ui-pointer').map((c) => (c as { over: number }).over)).toEqual([1, 0, 1, 0]);
  });
  it('提示条消失、结算界面收起时同样补发 0', () => {
    const { port, parts, of } = setup();
    port.deliver(makeState({ self: { lootPrompt: makePrompt() } }));
    parts.prompt!.dispatch('pointerenter');
    port.deliver(makeState());
    expect(of('ui-pointer').map((c) => (c as { over: number }).over)).toEqual([1, 0]);
    parts['result-restart']!.dispatch('pointerenter');
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(of('ui-pointer').map((c) => (c as { over: number }).over)).toEqual([1, 0, 1, 0]);
  });
});

describe('设置：自动分解', () => {
  it('齿轮按钮开 / 关小面板；面板显示引擎确认的当前值', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    expect(parts.settings!.classList.contains('on')).toBe(false);
    expect(parts['settings-now']!.textContent).toBe('自动分解：关');
    expect(parts['settings-options']!.children.map((c) => c.textContent)).toEqual([
      '关', '低于 翠铜', '低于 霜银', '低于 紫晶', '低于 辉金', '低于 龙血', '低于 星陨', '低于 烬冠',
    ]);
    for (const option of parts['settings-options']!.children) {
      expect(option.tagName).toBe('BUTTON');
      expect(option.attrs.get('tabindex')).toBe('-1');
    }
    parts['settings-btn']!.dispatch('click');
    expect(parts.settings!.classList.contains('on')).toBe(true);
    expect(parts['settings-btn']!.blurred).toBe(1);
    parts['settings-btn']!.dispatch('click');
    expect(parts.settings!.classList.contains('on')).toBe(false);
    port.deliver(makeState({ self: { autoDismantleBelow: 3 } }));
    expect(parts['settings-now']!.textContent).toBe('自动分解：低于 紫晶');
    expect(parts['settings-options']!.children[3]!.classList.contains('active')).toBe(true);
    expect(parts['settings-options']!.children[0]!.classList.contains('active')).toBe(false);
  });
  it('设置面板开着时打开对比窗口 / 新开一局：面板自动收起（两者在同一个角上，不能互相盖住）', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    parts['settings-btn']!.dispatch('click');
    expect(parts.settings!.classList.contains('on')).toBe(true);
    port.deliver(makeState({ self: { looting: makeLooting() } }));
    expect(parts.settings!.classList.contains('on')).toBe(false);
    expect(parts.settings!.hidden).toBe(true);
    expect(parts['settings-btn']!.attrs.get('aria-expanded')).toBe('false');
    expect(parts.loot!.classList.contains('on')).toBe(true);
    // 窗口关了以后还能再点开
    port.deliver(makeState());
    parts['settings-btn']!.dispatch('click');
    expect(parts.settings!.classList.contains('on')).toBe(true);
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(parts.settings!.classList.contains('on')).toBe(false);
  });
  it('选一个门槛：发 auto-dismantle 命令、记进本地存储、面板收起、按钮失焦', () => {
    const storage = memoryStorage();
    const { port, parts, of } = setup(storage);
    port.deliver(makeState());
    expect(of('auto-dismantle')).toEqual([]);
    parts['settings-btn']!.dispatch('click');
    const option = parts['settings-options']!.children[2]!;
    option.dispatch('click');
    expect(of('auto-dismantle')).toEqual([{ type: 'br-command', kind: 'auto-dismantle', below: 2 }]);
    expect(storage.data[AUTO_DISMANTLE_STORAGE_KEY]).toBe('2');
    expect(parts.settings!.classList.contains('on')).toBe(false);
    expect(option.blurred).toBe(1);
  });
  it('上次存的门槛：每一局收到第一条状态后重发一次（刷新页面、再来一局都不丢）', () => {
    const { port, of } = setup(memoryStorage({ [AUTO_DISMANTLE_STORAGE_KEY]: '4' }));
    expect(of('auto-dismantle')).toEqual([]);
    port.deliver(makeState({ matchId: 1 }));
    expect(of('auto-dismantle')).toEqual([{ type: 'br-command', kind: 'auto-dismantle', below: 4 }]);
    port.deliver(makeState({ matchId: 1, timeSec: 31 }));
    expect(of('auto-dismantle')).toHaveLength(1);
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(of('auto-dismantle')).toHaveLength(2);
    expect(of('auto-dismantle')[1]).toEqual({ type: 'br-command', kind: 'auto-dismantle', below: 4 });
  });
  it('这一局里改过：下一局重发的是新值', () => {
    const { port, parts, of } = setup(memoryStorage({ [AUTO_DISMANTLE_STORAGE_KEY]: '4' }));
    port.deliver(makeState());
    parts['settings-options']!.children[0]!.dispatch('click');
    port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(of('auto-dismantle').map((c) => (c as { below: number }).below)).toEqual([4, 0, 0]);
  });
  it('从没设置过：不主动发命令（用引擎的默认值）；存储坏了也能改，只是不记', () => {
    const a = setup(null);
    a.port.deliver(makeState());
    expect(a.of('auto-dismantle')).toEqual([]);
    const broken: StorageLike = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    const b = setup(broken);
    b.port.deliver(makeState());
    expect(() => b.parts['settings-options']!.children[5]!.dispatch('click')).not.toThrow();
    expect(b.of('auto-dismantle')).toEqual([{ type: 'br-command', kind: 'auto-dismantle', below: 5 }]);
    b.port.deliver(makeState({ matchId: 2, timeSec: 0 }));
    expect(b.of('auto-dismantle')).toHaveLength(2);
  });
});

describe('稀有掉落', () => {
  it('顶部横幅 + 右侧高亮提示', () => {
    const { port, parts } = setup();
    port.deliver(makeState());
    port.deliver(ev({ kind: 'rare-drop', slot: 'weapon', rarity: 7, sx: 0.4, sy: 0.4 }));
    expect(parts.banner!.textContent).toBe('稀有掉落！烬冠 · 武器');
    expect(parts.toasts!.children[0]!.className).toContain('q-rainbow');
  });
});
