/**
 * 局域网对战在 hud.ui.html / hud.ui.css 里加的那几样：平时都藏着、不接收鼠标、不引入新图；
 * 掉线横幅盖在所有界面上面；倒下以后的结算收成一条窄带、不压暗画面。
 * （整份源文件的通用检查在 hud-ui-source.test.ts：部件都在且只出现一次、过引擎的界面校验、能点的只有那几样。）
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PICK_PARTS } from '../class-select-view.ts';
import { NET_PARTS } from '../net-status-view.ts';
import { RESULT_PARTS } from '../result-view.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const html = read('hud.ui.html');
const css = read('hud.ui.css');
/** 这个选择器自己那一条规则的内容。 */
const rule = (selector: string) => {
  const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')} \\{([^}]*)\\}`));
  expect(m, selector).not.toBeNull();
  return m![1]!;
};
const z = (selector: string) => Number(rule(selector).match(/z-index:\s*(\d+)/)?.[1] ?? Number.NaN);
/** 对战加的那一段样式。 */
const section = css.slice(css.indexOf('局域网对战（docs/lan-versus.md'), css.indexOf('/* ---------- 动画（a / b 两份一样的'));

describe('对战的界面源文件', () => {
  it('新加的五个部件都登记了，在 HTML 里一开始都是藏着的，没有新按钮', () => {
    expect(PICK_PARTS).toEqual(expect.arrayContaining(['pick-room', 'pick-note']));
    expect(RESULT_PARTS).toContain('result-wait');
    expect(NET_PARTS).toEqual(['net-ping', 'net-lost']);
    for (const part of ['pick-room', 'pick-note', 'result-wait', 'net-ping', 'net-lost']) {
      expect(html, part).toMatch(new RegExp(`<(?:div|p|span) [^>]*data-ui-part="${part}"[^>]* hidden>`));
    }
    // 名单和说明在选职业界面里，“等房主”在结算卡片里，延迟在顶部那一块里，掉线横幅单独放在最外层。
    expect(html).toMatch(/<section class="pick"[\s\S]*data-ui-part="pick-room"[\s\S]*data-ui-part="pick-cards"[\s\S]*data-ui-part="pick-start"[\s\S]*data-ui-part="pick-note"[\s\S]*?<\/section>/);
    expect(html).toMatch(/<section class="top"[\s\S]*data-ui-part="net-ping"[\s\S]*?<\/section>/);
    expect(html).toMatch(/class="result-btns">[\s\S]*<\/div>\s*<p class="result-wait"/);
    expect(html).toMatch(/<\/section>\s*<div class="net-lost"[^>]*><\/div>\s*$/);
  });

  it('平时都不显示：要有对战的类名才出来', () => {
    for (const selector of ['.pick-room', '.pick-note', '.net-ping', '.net-lost', '.result-wait']) expect(rule(selector), selector).toMatch(/display: none;/);
    expect(rule('.pick.net .pick-room')).toMatch(/display: flex/);
    expect(rule('.pick.net .pick-note')).toMatch(/display: block/);
    // 对战里说明那一行顶替平时的按键提示（上面写着“空格开战”，对战里不对）。
    expect(rule('.pick.net .pick-tip')).toMatch(/display: none/);
    for (const selector of ['.net-ping.on', '.net-lost.on', '.result-wait.on']) expect(rule(selector), selector).toMatch(/display: block/);
  });

  it('不引入新图，不多拦一处鼠标，尺寸跟着窗口缩放', () => {
    expect(section.length).toBeGreaterThan(500);
    expect(section).not.toMatch(/url\(/);
    expect(section).not.toMatch(/pointer-events/);
    // 除了 1px 这种细线，长度都写成 calc(var(--fx-u) * N)。
    const lengths = [...section.replace(/max\(12px,/g, 'max(').matchAll(/(?<![\w.#-])(\d+(?:\.\d+)?)px/g)].map((m) => m[1]);
    expect(lengths).toEqual([]);
  });

  it('掉线横幅盖在所有界面上面（选职业 11、结算 10）', () => {
    expect(rule('.net-lost')).toMatch(/position: absolute/);
    expect(z('.net-lost')).toBeGreaterThan(z('.pick'));
    expect(z('.pick')).toBeGreaterThan(z('.result'));
    // 选职业界面开着时会把顶部那一块藏起来，横幅不在被藏的名单里。
    expect(css.match(/\n(\.pick\.on ~ [^{]+) \{ visibility: hidden; \}/)![1]).not.toMatch(/net-lost/);
  });

  it('什么都不能点时卡片和按钮是暗的；房主能开战时按钮重新烧亮，写在“已确认变灰”那条后面', () => {
    expect(rule('.pick.locked .pick-card, .pick.locked .pick-card.on')).toMatch(/filter: brightness\(0\.\d+\)/);
    expect(rule('.pick.locked .restart, .pick.net.sent .restart')).toMatch(/opacity: 0\.6/);
    expect(rule('.pick.net.go .restart')).toMatch(/opacity: 1;/);
    expect(css.indexOf('.pick.net.go .restart {')).toBeGreaterThan(css.indexOf('.pick.locked .restart, .pick.net.sent .restart {'));
    expect(css.indexOf('.pick.locked .pick-card, .pick.locked .pick-card.on {')).toBeGreaterThan(css.indexOf('.pick.sent .pick-card.on {'));
  });

  it('进不去：标题、名单、卡片、按钮都收掉，只剩那句原因', () => {
    const gone = css.match(/\n(\.pick\.refused [^{]+) \{ display: none; \}/)![1]!.split(', ');
    expect(gone).toEqual(['.pick.refused .pick-h', '.pick.refused .pick-room', '.pick.refused .pick-cards', '.pick.refused > .restart']);
    // 要盖过“对战里名单显示”那一条：写在它后面。
    expect(css.indexOf('.pick.refused .pick-h,')).toBeGreaterThan(css.indexOf('.pick.net .pick-room {'));
    expect(rule('.pick.refused .pick-note')).toMatch(/font-size: max\(12px, calc\(var\(--fx-u\) \* 2\d\)\)/);
  });

  it('倒下以后的窄带：不压暗画面、不占满屏幕、在顶部那一摞下面；王冠、数据格、按钮都收掉', () => {
    const slim = rule('.result.slim');
    expect(slim).toMatch(/background: none;/);
    expect(slim).toMatch(/height: auto;/);
    const top = Number(slim.match(/top: calc\(var\(--fx-u\) \* (\d+)\)/)![1]);
    // 风暴牌高 118，下面还有附注和横幅：窄带在它们下面，又远在屏幕正中（450）的主角上面。
    expect(top).toBeGreaterThanOrEqual(180);
    expect(top).toBeLessThanOrEqual(260);
    const gone = css.match(/\n(\.result\.slim [^{]+) \{ display: none; \}/)![1]!.split(', ');
    expect(gone).toEqual(expect.arrayContaining(['.result.slim .result-crown', '.result.slim .result-grid', '.result.slim .result-btns']));
    // 提 R 键的那行字在对战里一律不出现（窄带和整张结算都是）。
    expect(rule('.result.net .result-tip')).toMatch(/display: none/);
    expect(Number(rule('.result.slim h1').match(/var\(--fx-u\) \* (\d+)/)![1])).toBeLessThan(40);
  });

  it('这一局没上场的人的简版结算：王冠和数据格收掉，按钮和“等房主”那一行留着', () => {
    const gone = css.match(/\n(\.result\.bare [^{]+) \{ display: none; \}/)![1]!.split(', ');
    expect(gone).toEqual(['.result.bare .result-crown', '.result.bare .result-grid']);
    expect(css.indexOf('.result.bare .result-crown,')).toBeGreaterThan(css.indexOf('.result-grid {'));
  });

  it('服务器给的字（名字、原因、说明）只走 textContent：对战这几个文件里没有任何拼 HTML 的写法', () => {
    for (const file of ['net-room-view.ts', 'net-status-view.ts', 'net-lobby.ts', 'net-join.ts', 'net-setting.ts', 'class-select-view.ts', 'result-view.ts', 'dom-util.ts']) {
      // 只看代码，注释里提到这些词不算。
      const code = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*/g, '');
      expect(code, file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/);
    }
    // 名单的每一格都是 makeEl 建的（里面写的是 textContent）。
    expect(read('net-room-view.ts').match(/makeEl\(/g)!.length).toBeGreaterThanOrEqual(5);
    expect(read('dom-util.ts')).toMatch(/el\.textContent = text/);
  });

  it('新加的两处入场动画：加载画面盖着时一样停着，减少动态效果时一样不演', () => {
    const paused = css.match(/\n([^\n{]+) \{ animation-play-state: paused; \}/)![1]!.split(', ');
    for (const x of ['> .pick-room', '> .pick-note']) {
      expect(css).toMatch(new RegExp(`\\.pick\\.on ${x.replace(/[.>]/g, '\\$&')}[,{ ][^\\n]*animation: fade-in`));
      expect(paused).toContain(`.pick.wait ${x}`);
    }
    const still = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(still).toMatch(/\.pick\.on > \.pick-room, \.pick\.on > \.pick-note, [^{]*\{ animation: none; \}/);
  });
});
