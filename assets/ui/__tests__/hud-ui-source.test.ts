/**
 * 检查 HUD 的 UI 源文件（hud.ui.html + hud.ui.css）：
 * 1) 能通过引擎 UI 导入器的同一套校验（否则构建时 UI 资产导入失败，HUD 挂不上）；
 * 2) 不含校验禁止的写法（<canvas> / <svg> / <script> / 内联事件 / text-overflow 等）；
 * 3) 代码要用的每个 data-ui-part 都在 HTML 里且只出现一次；
 * 4) 旁边的 .meta.json 保留 importSettings，GUID 和 ui.pack.ts 里引用的一致。
 */
import { readFileSync } from 'node:fs';
import { classifyUiAuthoring } from '@forgeax/engine/ui/authoring';
import { describe, expect, it } from 'vitest';
import { HUD_PARTS } from '../hud-view.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const html = read('hud.ui.html');
const css = read('hud.ui.css');
const meta = JSON.parse(read('hud.ui.html.meta.json')) as {
  source: string;
  importer: string;
  importSettings?: { browserExtensions?: string[] };
  subAssets: { guid: string; kind: string }[];
};

describe('HUD UI 源文件', () => {
  it('通过引擎 UI 导入器的校验', () => {
    const result = classifyUiAuthoring({
      sourcePath: 'hud.ui.html',
      html,
      css,
      browserExtensions: (meta.importSettings?.browserExtensions ?? []) as never,
    });
    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(result.blocking).toBe(false);
  });

  it('HTML 里没有被禁止的写法：canvas / svg / script / style 标签、内联事件、自定义元素', () => {
    expect(html).not.toMatch(/<\s*(canvas|svg|script|style|slot|iframe|video|audio|link)\b/i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<[a-z]+-[a-z-]+[\s>]/i);
    expect(html).not.toMatch(/javascript:/i);
    // data-ui-* 只用引擎认识的那几个
    const dataUi = new Set([...html.matchAll(/data-ui-([a-z-]+)=/g)].map((m) => m[1]));
    for (const name of dataUi) expect(['part', 'action', 'template', 'slot', 'setting']).toContain(name);
  });

  it('CSS 里没有被禁止的属性和值', () => {
    expect(css).not.toMatch(/text-overflow\s*:/);
    expect(css).not.toMatch(/backdrop-filter\s*:/);
    expect(css).not.toMatch(/will-change\s*:/);
    expect(css).not.toMatch(/outline-offset\s*:/);
    expect(css).not.toMatch(/position\s*:\s*sticky/);
    expect(css).not.toMatch(/display\s*:\s*contents/);
    expect(css).not.toMatch(/@import|url\(/);
    expect(css).not.toMatch(/:focus-within|perspective|translate3d|rotate[XY]\(|translateZ/);
    // 自定义属性必须是 --fx-*
    for (const m of css.matchAll(/(?<![\w-])--([a-z][\w-]*)/g)) expect(m[1]).toMatch(/^fx-/);
  });

  it('每个 data-ui-part 都在 HTML 里且只出现一次', () => {
    for (const part of HUD_PARTS) {
      const count = html.split(`data-ui-part="${part}"`).length - 1;
      expect({ part, count }).toEqual({ part, count: 1 });
    }
    expect(new Set(HUD_PARTS).size).toBe(HUD_PARTS.length);
  });

  it('整层不接收鼠标，只有“再来一局”按钮能点；按钮不抢键盘焦点', () => {
    expect(css).toMatch(/:host \{[^}]*pointer-events: none/);
    expect([...css.matchAll(/pointer-events:\s*auto/g)]).toHaveLength(1);
    expect(css).toMatch(/\.restart \{[^}]*pointer-events: auto/);
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toContain('type="button"');
    expect(buttons[0]).toContain('tabindex="-1"');
    expect(html).toContain('再来一局 (R)');
  });

  it('层叠：标签层 / 飘字层自成层叠上下文，面板在它们上面，结算界面在最上面', () => {
    const rule = (selector: string) => {
      const m = css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.,]/g, '\\$&')} \\{([^}]*)\\}`));
      expect(m, selector).not.toBeNull();
      return m![1]!;
    };
    const z = (selector: string) => Number(rule(selector).match(/z-index:\s*(-?\d+)/)?.[1] ?? Number.NaN);
    // 标签节点上有按距离写的内联 z-index（1～1000）：父层必须定位 + 有 z-index，才能把它们关在层内。
    const layers = rule('.labels, .floaters');
    expect(layers).toMatch(/position:\s*absolute/);
    expect(layers).toMatch(/overflow:\s*hidden/);
    expect(z('.labels, .floaters')).toBe(1);
    expect(z('.floaters')).toBe(2);
    for (const panel of ['.top', '.side', '.hint', '.status']) {
      expect(rule(panel)).toMatch(/position:\s*absolute/);
      expect(z(panel)).toBeGreaterThan(z('.floaters'));
    }
    expect(z('.vignette')).toBeLessThan(z('.labels, .floaters'));
    for (const panel of ['.top', '.side', '.hint', '.status']) expect(z('.result')).toBeGreaterThan(z(panel));
    // 升级横幅盖在各面板上面、结算界面下面；连杀和面板同层
    expect(rule('.upgrade')).toMatch(/position:\s*absolute/);
    expect(z('.upgrade')).toBeGreaterThan(z('.status'));
    expect(z('.upgrade')).toBeLessThan(z('.result'));
    expect(rule('.streak')).toMatch(/position:\s*absolute/);
    expect(z('.streak')).toBeGreaterThan(z('.floaters'));
    expect(z('.streak')).toBeLessThan(z('.result'));
  });

  it('文案：操作说明、装备格、技能按键提示；模板自带的英文说明已删掉', () => {
    for (const text of ['移动', '按住<kbd>鼠标左键</kbd>朝光标移动', '冲刺', '旋风斩', '靠近敌人自动攻击', '滚轮', '生命', '凡人', '武器', '头盔', '铠甲', '靴子', '闪避冲刺', '<kbd>空格</kbd>', '<kbd>Q</kbd>', '战力', '存活']) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/3C starter|checkpoint|Click to lock|touch-controls/i);
    // 镜头改成固定俯视角、鼠标不锁定之后，旧提示必须删干净
    expect(html).not.toMatch(/转视角|锁定鼠标|Esc/);
  });

  it('meta：保留 importSettings，指向 hud.ui.html，GUID 和 Pack 里引用的一致', async () => {
    expect(meta.importSettings).toEqual({});
    expect(meta.source).toBe('hud.ui.html');
    expect(meta.importer).toBe('ui');
    expect(meta.subAssets).toHaveLength(1);
    const { HUD_UI_GUID } = await import('../ui.pack.ts');
    expect(meta.subAssets[0]).toMatchObject({ guid: HUD_UI_GUID, kind: 'ui' });
  });
});
