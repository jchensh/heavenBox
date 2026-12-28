/**
 * 检查 HUD 的 UI 源文件（hud.ui.html + hud.ui.css）：
 * 1) 能通过引擎 UI 导入器的同一套校验（否则构建时 UI 资产导入失败，HUD 挂不上）；
 * 2) 不含校验禁止的写法（<canvas> / <svg> / <script> / 内联事件 / text-overflow 等）；
 * 3) 代码要用的每个 data-ui-part 都在 HTML 里且只出现一次；
 * 4) 旁边的 .meta.json 保留 importSettings，GUID 和 ui.pack.ts 里引用的一致。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { classifyUiAuthoring } from '@forgeax/engine/ui/authoring';
import { describe, expect, it } from 'vitest';
import { CLASS_IDS } from '../../sim/config.ts';
import { pvFile } from '../class-pv-source.ts';
import { HUD_PARTS } from '../hud-view.ts';

const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const html = read('hud.ui.html');
const css = read('hud.ui.css');
const meta = JSON.parse(read('hud.ui.html.meta.json')) as {
  source: string;
  importer: string;
  importSettings?: { browserExtensions?: string[]; resources?: string[] };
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
    expect(css).not.toMatch(/@import/);
    // 九宫格边框引擎的校验不认，要用 art/ 里切好的小图拼
    expect(css).not.toMatch(/border-image[\w-]*\s*:/);
    expect(css).not.toMatch(/:focus-within|perspective|translate3d|rotate[XY]\(|translateZ/);
    // 自定义属性必须是 --fx-*
    for (const m of css.matchAll(/(?<![\w-])--([a-z][\w-]*)/g)) expect(m[1]).toMatch(/^fx-/);
  });

  it('图片：只用 art/ 里的 WebP；引用到的都在，在的都有人用；加起来不超过 1.5 MB（选职业的短片另算，见下一条）', () => {
    const dir = new URL('../art/', import.meta.url);
    const used = new Set([...`${css}\n${html}`.matchAll(/(?:url\("|src=")([^"]+)"/g)].map((m) => m[1]!));
    for (const path of used) expect(path).toMatch(/^art\/[a-z0-9-]+\.(webp|woff2)$/);
    const files = readdirSync(dir).filter((f) => !f.endsWith('.md') && !f.endsWith('.webm'));
    expect([...used].map((path) => path.slice(4)).sort()).toEqual(files.sort());
    const bytes = files.reduce((sum, f) => sum + statSync(new URL(f, dir)).size, 0);
    expect(bytes).toBeLessThan(1.5 * 1024 * 1024);
  });

  it('选职业的短片：四个职业各一段，在 meta 里登记过才会进游戏包；VP9、没有声音；单段和合计都有上限', () => {
    // 单独一本账：图片是开局就要全部下载的，越小越好；短片只在选职业界面开着时才取，取一段放一段，开打就扔掉，
    // 所以给得宽一些，但仍要封顶，免得第一次打开时要等。单段 1.5 MB、合计 5 MB：20 兆的网一段不到一秒。
    const dir = new URL('../art/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.webm')).map((f) => `art/${f}`);
    expect(files.sort()).toEqual(CLASS_IDS.map(pvFile).sort());
    expect(meta.importSettings?.resources).toEqual(CLASS_IDS.map(pvFile));
    let total = 0;
    for (const path of files) {
      const data = readFileSync(new URL(`../${path}`, import.meta.url));
      total += data.length;
      expect(data.length, path).toBeLessThanOrEqual(1.5 * 1024 * 1024);
      const head = data.toString('latin1', 0, 4096);
      expect(data.readUInt32BE(0), path).toBe(0x1a45dfa3); // WebM 的文件头
      expect(head, path).toContain('V_VP9');
      expect(head, path).not.toMatch(/A_(OPUS|VORBIS|AAC)/);
    }
    expect(total).toBeLessThanOrEqual(5 * 1024 * 1024);
  });

  it('字号都有 12 像素的下限（小窗口也看得清）；尺寸跟着窗口缩放', () => {
    const sizes = [...css.matchAll(/font-size:\s*([^;]+);/g)].map((m) => m[1]!);
    // 例外：骷髅图标把字藏起来（0），以及本来就很大的几个数字和按钮图标（写死倍数）
    for (const size of sizes) {
      if (size === '0' || /^\d{2}px$/.test(size)) continue;
      const big = size.match(/^calc\(var\(--fx-u\) \* (\d+)\)$/);
      if (big) expect(Number(big[1])).toBeGreaterThanOrEqual(20);
      else expect(size).toMatch(/^max\(12px, calc\(var\(--fx-u\) \* [\d.]+\)\)$/);
    }
    expect(css).toMatch(/--fx-u: max\(0\.8px, min\(calc\(100vw \/ 1600\), calc\(100vh \/ 900\), 2\.4px\)\);/);
  });

  it('每个 data-ui-part 都在 HTML 里且只出现一次', () => {
    for (const part of HUD_PARTS) {
      const count = html.split(`data-ui-part="${part}"`).length - 1;
      expect({ part, count }).toEqual({ part, count: 1 });
    }
    expect(new Set(HUD_PARTS).size).toBe(HUD_PARTS.length);
  });

  it('整层不接收鼠标；能点的只有：再来一局、换职业、对比窗口的两个按钮、拾取提示条、设置齿轮和设置面板、选职业界面；按钮都不抢键盘焦点', () => {
    expect(css).toMatch(/:host \{[^}]*pointer-events: none/);
    const clickable = [...css.matchAll(/(?:^|\n)([^\n{}]+) \{[^}]*pointer-events:\s*auto/g)].map((m) => m[1]!.trim()).sort();
    expect(clickable).toEqual(['.change', '.loot-btn', '.pick', '.prompt', '.restart', '.settings', '.settings-btn', '.settings-option']);
    // 对比窗口本身不拦鼠标（只有里面的两个按钮能点）
    expect(css).toMatch(/(?:^|\n)\.loot \{/);
    expect(css.match(/(?:^|\n)\.loot \{([^}]*)\}/)![1]).not.toMatch(/pointer-events/);
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(8);
    for (const b of buttons) {
      expect(b).toContain('type="button"');
      expect(b).toContain('tabindex="-1"');
    }
    expect(html).toContain('再来一局 (R)');
  });

  it('对比窗口贴在屏幕一侧、上下居中、宽度不大：不挡正中的主角', () => {
    // 位置由外面的 .loot-wrap 决定：贴左边，占“设置按钮以下、底部状态面板以上”那一段，窗口在里面上下居中
    const rule = css.match(/(?:^|\n)\.loot-wrap \{([^}]*)\}/)![1]!;
    expect(rule).toMatch(/position:\s*absolute/);
    const units = (prop: string) => Number(rule.match(new RegExp(`(?:^|\\s)${prop}:[^;]*?var\\(--fx-u\\) \\* ([\\d.]+)`))![1]);
    expect(units('left')).toBe(14);
    expect(rule).toMatch(/justify-content:\s*center/);
    expect(rule).toMatch(/max-width:\s*34%/);
    expect(units('width')).toBeLessThanOrEqual(400);
    expect(units('bottom')).toBeGreaterThanOrEqual(200);
    expect(Number(rule.match(/z-index:\s*(\d+)/)![1])).toBeLessThan(10);
    expect(rule).not.toMatch(/pointer-events/);
    expect(html).toMatch(/<div class="loot-wrap">\s*<div class="loot-stack">\s*<section class="loot"/);
    // 挨打闪红只改边框和阴影，不隐藏窗口
    expect(css.match(/(?:^|\n)\.loot\.hit \{([^}]*)\}/)![1]).not.toMatch(/display|opacity/);
  });

  it('挨打闪红不顶掉入场动画：闪完不会再播一遍入场（窗口不抖）', () => {
    // .loot.hit 自己不写 animation；闪红和入场写在同一条里一起挂，摘掉 hit 时入场动画不算新动画
    expect(css.match(/(?:^|\n)\.loot\.hit \{([^}]*)\}/)![1]).not.toMatch(/animation/);
    for (const [cls, frames] of [['la', 'loot-a'], ['lb', 'loot-b']] as const) {
      const m = css.match(new RegExp(`(?:^|\\n)\\.loot\\.hit\\.${cls} \\{ animation: ([^;]*); \\}`));
      expect(m, cls).not.toBeNull();
      expect(m![1]).toMatch(new RegExp(`^${frames} [^,]*, hit-flash `));
    }
  });

  it('“已被拿走”只盖住窗口的标题行，不挡属性对比', () => {
    expect(html).toMatch(/<\/section>\s*<div class="loot-notice"[^>]*><\/div>\s*<\/div>\s*<\/div>/);
    expect(css).toMatch(/(?:^|\n)\.loot-stack \{[^}]*position: relative/);
    const rule = css.match(/(?:^|\n)\.loot-notice \{([^}]*)\}/)![1]!;
    expect(rule).toMatch(/position:\s*absolute/);
    expect(rule).toMatch(/top:\s*0;/);
    expect(rule).not.toMatch(/top:\s*50%|transform/);
    // 高度不超过“窗口上内边距 + 标题行 + 行距”
    expect(Number(rule.match(/(?:^|\s)height:\s*(\d+)px/)![1])).toBeLessThanOrEqual(40);
    for (const name of ['notice-a', 'notice-b']) {
      expect(css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))![1]).not.toMatch(/translate/);
    }
  });

  it('彩色档不会被别的动画顶掉：会带 q-rainbow 的元素上，每条 animation 规则都有“一起挂循环变色”的配套', () => {
    // animation 是整条覆盖的：.slot.sa / .toast / .upgrade-card.ua 这类规则会把 .q-rainbow 的循环变色顶掉。
    const rules = [...css.matchAll(/(?:^|\n)([^\n{}@]+) \{([^}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((x) => x.trim()), body: m[2]! }));
    const animated = (selector: string) => rules.filter((r) => r.selectors.includes(selector) && /animation:/.test(r.body));
    // 会被加上 q-rainbow 的元素（applyRarity / RAINBOW_CLASS 的全部用处）和它们各自会挂的动画类
    const carriers: Record<string, string[]> = {
      '.slot': ['.sa', '.sb'],
      '.toast': [''],
      '.upgrade-card': ['.ua', '.ub', '.ma', '.mb'],
      '.loot-name': [], '.loot-label': [], '.prompt': [], '.settings-option': [],
    };
    for (const [base, states] of Object.entries(carriers)) {
      for (const state of states) {
        expect(animated(`${base}${state}`), `${base}${state}`).toHaveLength(1);
        const combined = animated(`${base}.q-rainbow${state}`);
        expect(combined, `${base}.q-rainbow${state}`).toHaveLength(1);
        expect(combined[0]!.body).toMatch(/animation: [^;]*, rainbow 2\.8s linear infinite;/);
        // 配套规则必须写在被它盖过的那条后面（.toast 那条特异性只高一级，顺序也要对）
        expect(css.indexOf(`${base}.q-rainbow${state} {`)).toBeGreaterThan(css.indexOf(`${base}${state} {`));
      }
      // 除了上面列的，这个元素上没有别的带动画的规则
      // （::before / ::after 是另外的盒子，它们的动画不影响元素自己的循环变色）
      const itself = (x: string) => (x === base || x.startsWith(`${base}.`)) && !/[ :]/.test(x);
      const others = rules.filter((r) => /animation:/.test(r.body) && r.selectors.some(itself));
      expect(others.flatMap((r) => r.selectors).filter(itself).sort(), base)
        .toEqual(states.flatMap((x) => (x === '' ? [base, `${base}.q-rainbow`] : [`${base}${x}`, `${base}.q-rainbow${x}`])).sort());
    }
  });

  it('彩色档（烬冠）：关键帧用的就是 config.RAINBOW_COLORS', async () => {
    const { RAINBOW_COLORS } = await import('../../sim/config.ts');
    const frames = css.match(/@keyframes rainbow \{([\s\S]*?)\n\}/)![1]!;
    for (const color of RAINBOW_COLORS) expect(frames).toContain(color);
    expect(css).toMatch(/\.q-rainbow \{[^}]*animation: rainbow/);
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

  it('窄窗口（宽不到 1476）：属性排四列，不伸到空格圆盘底下；左下角因此高出一行，说明框和对比窗口的底跟着抬', () => {
    const block = css.match(/@media \(max-width: 1476px\) \{([\s\S]*?)\n\}/)![1]!;
    expect(block).toMatch(/\.stats \{ grid-template-columns: repeat\(4, auto\); \}/);
    const [, px, u] = block.match(/\.loot-wrap, \.hint \{ bottom: calc\((\d+)px \+ var\(--fx-u\) \* (\d+)\); \}/)!.map(Number) as [number, number, number];
    // 左下角那一块有多高：固定像素的部分（字号到了 12 像素下限）+ 跟着窗口缩放的部分，照样式里的数从下往上加。
    const text = 12;
    const fixed = 20 + text * 1.3 + 3 * text * 1.4 + text * 1.2 + text * 1.1;
    for (const unit of [0.8, 0.854, 0.9225]) {
      const height = fixed + unit * (2 + 2 + 78 - 1 + 2 + 50);
      expect(px + u * unit, `缩放 ${unit}`).toBeGreaterThan(height);
      expect(px + u * unit, `缩放 ${unit}`).toBeLessThan(height + 8);
    }
    // 宽一点的窗口排两行：少一行的高度，说明框和对比窗口平时的下限也按同一笔账算。
    for (const rule of ['.loot-wrap', '.hint']) {
      const [, two, k] = css.match(new RegExp(`\\n\\${rule} \\{[^}]*bottom: max\\([^;]*, calc\\((\\d+)px \\+ var\\(--fx-u\\) \\* (\\d+)\\)\\);`))!.map(Number) as [number, number, number];
      expect([px - two, k], rule).toEqual([Math.round(text * 1.4), u]);
    }
    // 同样特异性靠先后赢：这一段必须写在它要盖过的几条后面。
    for (const rule of ['.stats {', '.loot-wrap {', '.hint {']) expect(css.indexOf('@media (max-width: 1476px) {')).toBeGreaterThan(css.indexOf(`\n${rule}`));
  });

  it('最长的对比窗口：矮窗口、以及左下角多一行的中等窗口里，收掉流派说明、行距收紧，不顶到上面的设置按钮', () => {
    // 1280×720、1366×768 归第一个条件；1440×810 这种（不宽、又不够高）归第二个。
    const block = css.match(/@media \(max-height: 800px\), \(max-width: 1476px\) and \(max-height: 860px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(block).toMatch(/\.loot\.tight \.loot-style-detail \{ display: none; \}/);
    expect(block).toMatch(/\.loot\.tight \.loot-row \{ line-height: 1\.45; \}/);
    // 行距确实比平时紧，而且写在平时那条后面。
    const normal = css.match(/\n\.loot-row \{[^}]*line-height: ([\d.]+)/);
    expect(Number(normal?.[1])).toBeGreaterThan(1.45);
    expect(css.indexOf('.loot.tight .loot-row {')).toBeGreaterThan(normal!.index!);
  });

  it('大招好了的那颗金盘罩灰时换成暗铁色：只去掉颜色会变成发亮的白盘', () => {
    const face = css.match(/\.status\.stunned \.skill\.ult \.skill-face, \.status\.looting \.skill\.ult \.skill-face \{ background: radial-gradient\(circle at 50% 42%, (#[0-9a-f]{6}), (#[0-9a-f]{6})\); \}/);
    expect(face).not.toBeNull();
    // 两头都不能比中灰亮。
    for (const color of face!.slice(1)) expect(Number.parseInt(color.slice(1, 3), 16), color).toBeLessThan(0x80);
    expect(css).toMatch(/\.status\.stunned \.skill\.ult \.skill-arc, \.status\.looting \.skill\.ult \.skill-arc \{ background: #6b6e76; \}/);
    expect(face!.index!).toBeGreaterThan(css.indexOf('\n.skill.ult .skill-face {'));
  });

  it('结算：自己倒下 1 秒以后才盖上来，那 1 秒里按钮点不到；赢了不等', () => {
    const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
    // backwards = 还没开始淡入的那 1 秒里就用第一帧的样子：透明，而且藏着（只透明的话按钮照样能点，打架时按着鼠标会误点重开）。
    expect(rule('.result')).toMatch(/animation: result-in 0\.3s ease-out 1s backwards;/);
    expect(rule('.result-card')).toMatch(/animation: card-in [\d.]+s ease-out 1s backwards;/);
    expect(css).toMatch(/@keyframes result-in \{ from \{ opacity: 0; visibility: hidden; \} to \{ opacity: 1; visibility: visible; \} \}/);
    expect(rule('.result.won, .result.won .result-card')).toMatch(/animation-delay: 0s;/);
    // 按钮自己不能再写 visibility，不然会从藏着的父层里冒出来。
    for (const button of ['.restart', '.change']) expect(rule(button), button).not.toMatch(/visibility/);
    // 引擎的界面校验认关键帧里的 visibility；真有它不认的写法时，这个函数是会报的。
    const check = (text: string) => classifyUiAuthoring({ sourcePath: 'hud.ui.html', html, css: text, browserExtensions: [] as never }).diagnostics.map((d) => d.severity);
    expect(check('@keyframes result-in { from { opacity: 0; visibility: hidden; } to { opacity: 1; visibility: visible; } } .result { animation: result-in 0.3s ease-out 1s backwards; }')).toEqual([]);
    expect(check('.result { border-image: none; }')).toContain('error');
  });

  it('选职业的立绘：四张都是 640 × 960、带透明、不超过 110 KB；关在卡片里、垫在字下面；减少动态效果时不动', () => {
    const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
    for (const id of CLASS_IDS) {
      const file = readFileSync(new URL(`../art/p-${id}.webp`, import.meta.url));
      expect(file.length, id).toBeLessThanOrEqual(110 * 1024);
      // WebP 扩展头：第 20 字节的 0x10 = 带透明；宽、高各三个字节，存的是减一以后的数
      expect(file.toString('latin1', 12, 16), id).toBe('VP8X');
      expect(file[20]! & 0x10, id).toBe(0x10);
      expect([file.readUIntLE(24, 3) + 1, file.readUIntLE(27, 3) + 1], id).toEqual([640, 960]);
      expect(rule(`.p-${id} .pick-figure`)).toContain(`url("art/p-${id}.webp")`);
      expect(rule(`.result-classed.c-${id}::before`)).toContain(`url("art/p-${id}.webp")`);
    }
    const z = (selector: string) => Number(rule(selector).match(/z-index:\s*(\d+)/)?.[1] ?? Number.NaN);
    expect(rule('.pick-card')).toMatch(/position: relative; z-index: 0;/); // 卡片自成一层，里面的先后不影响外面
    expect(rule('.pick-art')).toMatch(/overflow: hidden/);
    for (const text of ['.pick-key', '.pick-head', '.pick-tagline', '.pick-skills', '.pick-facts']) {
      expect(z(text), text).toBeGreaterThan(z('.pick-art'));
      expect(rule(text), text).toMatch(/position: (relative|absolute)/); // 不定位的话 z-index 不起作用
    }
    const still = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(still).toMatch(/\.pick-card\.on \.pick-figure \{ animation: none; \}/);
    expect(still).toMatch(/\.pick-card\.on \.pick-motes \{ display: none; \}/);
  });

  it('选职业的短片：盖在立绘上、没画面时看不见、放起来立绘让开；只有正在演的那张最亮；减少动态效果时不显示、不入场', () => {
    const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule('.pick-video')).toMatch(/position: absolute;.*opacity: 0;.*mask-image: linear-gradient\(180deg, #000 60%.*rgb\(0 0 0 \/ 0%\) 99%\)/);
    expect(rule('.pick-art.live .pick-video')).toMatch(/opacity: 1/);
    expect(rule('.pick-art.live .pick-figure, .pick-art.live .pick-motes')).toMatch(/opacity: 0/);
    const bright = (selector: string) => Number(rule(selector).match(/opacity: ([\d.]+)/)?.[1] ?? Number.NaN);
    expect(bright('.pick-art')).toBeLessThan(bright('.pick-card.on .pick-art'));
    expect(bright('.pick-card.on .pick-art')).toBeLessThan(bright('.pick-card.look .pick-art'));
    // 后写的盖过先写的：又选中又在演的那张要按“在演”算
    expect(css.indexOf('.pick-card.look .pick-art {')).toBeGreaterThan(css.indexOf('.pick-card.on .pick-art {'));
    for (const id of CLASS_IDS) expect(rule(`.pick-cards.at-${id}`), id).toMatch(/--fx-aura: rgb/);
    // 加载画面还盖着时，每一段入场动画都停在开头
    const enters = [...css.matchAll(/(?:^|\n)\.pick\.on ([^{\n]+) \{ animation: /g)].flatMap((m) => m[1]!.split(', ').map((x) => x.replace(/^\.pick\.on /, '')));
    expect(enters.length).toBeGreaterThanOrEqual(5);
    for (const x of enters) expect(css.match(/\n([^\n{]+) \{ animation-play-state: paused; \}/)![1]!.split(', '), x).toContain(`.pick.wait ${x}`);
    const still = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(still).toMatch(/\.pick-video \{ display: none; \}/);
    expect(still).toMatch(/\.pick\.on \.pick-card, [^{]*\{ animation: none; \}/);
  });

  it('文案：操作说明、装备格、技能按键提示；模板自带的英文说明已删掉', () => {
    for (const text of ['移动', '按住<kbd>鼠标左键</kbd>朝光标移动', '突进', '回旋斩', '钢刃回旋', '靠近敌人自动攻击', '滚轮', '生命', '新兵', '武器', '头盔', '铠甲', '靴子', '迅捷突进', '<kbd>空格</kbd>', '<kbd>Q</kbd>', '战力', '存活',
      '按 <kbd>F</kbd> 搜刮', '<kbd>1</kbd> 替换', '<kbd>2</kbd> 分解', '移动即关闭', '暴击', '连击', '闪避', '眩晕', '吸血', '反击', '扈从·初阶', '自动分解']) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/3C starter|checkpoint|Click to lock|touch-controls/i);
    // 镜头改成固定俯视角、鼠标不锁定之后，旧提示必须删干净
    expect(html).not.toMatch(/转视角|锁定鼠标|Esc/);
  });

  it('meta：保留 importSettings，指向 hud.ui.html，GUID 和 Pack 里引用的一致', async () => {
    expect(Object.keys(meta.importSettings ?? {})).toEqual(['resources']);
    expect(meta.source).toBe('hud.ui.html');
    expect(meta.importer).toBe('ui');
    expect(meta.subAssets).toHaveLength(1);
    const { HUD_UI_GUID } = await import('../ui.pack.ts');
    expect(meta.subAssets[0]).toMatchObject({ guid: HUD_UI_GUID, kind: 'ui' });
  });
});
