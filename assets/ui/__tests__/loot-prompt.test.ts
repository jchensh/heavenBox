/** “按 F 拾取 / 搜刮”提示条和掉落物小标签上的字。 */
import { describe, expect, it } from 'vitest';
import { createLootLabelsView, LOOT_LABEL_MAX, lootLabelClassName, lootLabelScreenY, TOP_HUD_BOTTOM } from '../loot-labels-view.ts';
import { lootLabelText, lootPromptTexts } from '../loot-prompt.ts';
import { asEl, FakeElement } from './fake-dom.ts';
import { makePrompt } from './fixtures.ts';
import type { HudLootLabel } from '../../shared/royale-protocol.ts';

describe('拾取提示的文字', () => {
  it('散件：按 F 拾取 + 品质名和部位，颜色跟最高品质', () => {
    expect(lootPromptTexts(makePrompt())).toEqual({ key: 'F', text: '按 F 拾取 紫晶 · 武器', action: '拾取 紫晶 · 武器', sub: '', rarity: 3 });
  });
  it('附近不止一件：加上总件数；颜色取够得着的里面最高的', () => {
    const t = lootPromptTexts(makePrompt({ rarity: 0, slot: 'boots', count: 4, bestRarity: 6 }));
    expect(t.text).toBe('按 F 拾取 粗铁 · 靴子（附近共 4 件）');
    expect(t.rarity).toBe(6);
  });
  it('遗物：换一种说法——“按 F 搜刮遗物（N 件）”，第二行写是谁的遗物', () => {
    const t = lootPromptTexts(makePrompt({ sourceKind: 'bag', bagOwner: '布兰德', count: 3, bestRarity: 5 }));
    expect(t.text).toBe('按 F 搜刮遗物（3 件）');
    expect(t.sub).toBe('布兰德的遗物');
    expect(t.rarity).toBe(5);
  });
  it('低于自动分解门槛：写明按下去是自动分解', () => {
    const t = lootPromptTexts(makePrompt({ rarity: 0, slot: 'helmet', bestRarity: 0, willAutoDismantle: true, count: 2 }));
    expect(t.text).toBe('按 F 自动分解 粗铁 · 头盔');
    expect(t.sub).toBe('附近共 2 件');
  });
});

describe('掉落物小标签', () => {
  const label = (over: Partial<HudLootLabel> = {}): HudLootLabel => ({
    kind: 'loot', id: 1, sx: 0.5, sy: 0.4, dist: 20, rarity: 4, slot: 'armor', count: 1, ownerName: '', inReach: false, ...over,
  });
  it('文字：散件 = 品质名 · 部位；遗物 = 谁的遗物 ×几件', () => {
    expect(lootLabelText(label())).toBe('辉金 · 铠甲');
    expect(lootLabelText(label({ kind: 'bag', slot: null, count: 3, ownerName: '赛琳' }))).toBe('赛琳的遗物 ×3');
    expect(lootLabelClassName(label({ kind: 'bag', inReach: true }))).toBe('loot-label bag reach');
  });
  it('节点复用；够得着的那个带键帽；品质色（烬冠档循环变色）；少了的藏起来', () => {
    const layer = new FakeElement();
    Object.assign(layer, { clientWidth: 1000, clientHeight: 500 });
    const view = createLootLabelsView(asEl(layer));
    view.update([label({ inReach: true }), label({ id: 2, rarity: 7, sx: 0.25, sy: 0.5 })]);
    expect(layer.children).toHaveLength(2);
    expect(layer.children[0]!.className).toBe('loot-label reach');
    expect(layer.children[0]!.allText).toBe('F|辉金 · 铠甲');
    expect(layer.children[0]!.style.getPropertyValue('--fx-q')).toBe('#ffc530');
    expect(layer.children[1]!.classList.contains('q-rainbow')).toBe(true);
    expect(layer.children[1]!.style.getPropertyValue('transform')).toBe('translate(250px, 250px)');
    view.update([label({ id: 3, rarity: 1 })]);
    expect(layer.children).toHaveLength(2);
    expect(layer.children[0]!.className).toBe('loot-label');
    expect(layer.children[1]!.className).toBe('loot-label off');
    expect(view.activeCount).toBe(1);
    view.update(Array.from({ length: 12 }, (_, i) => label({ id: i })));
    expect(view.activeCount).toBe(LOOT_LABEL_MAX);
    view.update(undefined);
    expect(view.activeCount).toBe(0);
  });

describe('掉落物标签不躲到顶上的 HUD 后面', () => {
  it('落在计时器那一排后面的标签往下挪到 HUD 下沿；别处的不动', () => {
    expect(lootLabelScreenY(0.5, 0.12)).toBe(TOP_HUD_BOTTOM);
    expect(lootLabelScreenY(0.38, 0.05)).toBe(TOP_HUD_BOTTOM);
    expect(lootLabelScreenY(0.5, 0.4)).toBe(0.4);
    expect(lootLabelScreenY(0.1, 0.12)).toBe(0.12);
    expect(lootLabelScreenY(0.85, 0.05)).toBe(0.05);
  });
});
});
