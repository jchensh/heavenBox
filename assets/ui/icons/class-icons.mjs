// 职业和技能图标的生成器（不进游戏）：把下面的矢量形状画成 WebP，写进 assets/ui/art/。
//   node assets/ui/icons/class-icons.mjs            重新生成全部图标
//   node assets/ui/icons/class-icons.mjs <输出目录>   写到别处（只想看一眼时用）
// 三种画法：
//   c-*  职业图标，e-* 负面状态：纯白剪影。界面里当遮罩用（mask），颜色由样式定，所以只要形状分得开；
//   i-*  技能图标：烧红的晶面，和美术画的 i-dash / i-whirl 是一路（逐风的空格、血契的 Q 直接用那两张）。
// 全部是自己画的几何形状：不用十字、纹章，也不要改成像任何知名作品的标志。
// 用全局装的 playwright-core 和它自带的 Chrome，无界面，不打开窗口。
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const mirror = (d) => `<g transform="translate(176 0) scale(-1 1)"><path d="${d}"/></g>`;
const p = (d, more = '') => `<path fill-rule="evenodd" d="${d}" ${more}/>`;
const line = (d, w) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const HOOD = 'M88 22C118 26 130 60 126 94L134 142C116 152 102 138 88 150C74 138 60 152 42 142L50 94C46 60 58 26 88 22Z';
const FACE = 'M88 56C106 56 112 76 107 96C101 108 94 112 88 112C82 112 75 108 69 96C64 76 70 56 88 56Z';

/** 名字 → 形状（176 × 176 的画布）。 */
const SHAPES = {
  // 职业：宽刃（带三道缺口）/ 血滴 / 两道卷风 / 兜帽。轮廓分别是 斜长条、水滴、横线、拱形。
  'c-cleaver': `<g transform="rotate(38 88 88)">${p('M46 6L122 30V54L104 60L122 66V80L104 86L122 92V116H46ZM66 124H98V168H66Z')}</g>`,
  'c-bloodpact': p('M88 6C88 6 146 76 146 112A58 58 0 0 1 30 112C30 76 88 6 88 6ZM88 50C76 68 52 96 52 114A36 36 0 0 0 124 114C124 96 100 68 88 50ZM88 84C94 94 108 108 108 119A20 20 0 0 1 68 119C68 108 82 94 88 84Z'),
  'c-gale': line('M14 66H104A25 25 0 1 0 79 38', 19) + line('M14 100H136A24 24 0 1 1 112 126', 19) + line('M34 134H76', 19),
  'c-mist': p(`${HOOD.replace('M88 22C118 26 130 60 126 94L134 142', 'M88 6C130 12 148 58 144 98L158 150').replace('C116 152 102 138 88 150C74 138 60 152 42 142L50 94C46 60 58 26 88 22Z', 'C136 166 112 146 88 164C64 146 40 166 18 150L32 98C28 58 46 12 88 6Z')}M88 46C114 46 124 76 116 104C108 120 98 126 88 126C78 126 68 120 60 104C52 76 62 46 88 46Z`)
    + p('M68 82L84 92L82 100L70 94ZM108 82L92 92L94 100L106 94Z'),
  // 负面状态：裂开的心（治疗减半）/ 往下压的两道箭头（减速）。
  'e-wound': p('M80 156L18 92C0 72 6 30 42 26C62 24 74 36 82 48L70 74L92 92L74 116Z') + p('M98 156L158 92C176 72 170 30 134 26C116 24 104 32 96 44L86 70L110 90L92 118Z'),
  'e-slow': line('M34 24L88 70L142 24', 24) + line('M34 78L88 124L142 78', 24) + line('M42 158H134', 20),
  // 裁锋：压步（贴身压上去的一刃）/ 裁决斩（一刃劈进地里）/ 终裁（一刃劈开一整圈）。
  'i-press-step': p('M42 62L112 52L166 88L112 124L42 114L66 88Z') + p('M14 36L104 28L94 40L14 44Z') + p('M14 140L94 136L104 148L14 140Z'),
  'i-verdict': p('M88 8L116 38L107 104L88 128L69 104L60 38Z') + p('M10 134L58 112L78 142L44 162Z') + mirror('M10 134L58 112L78 142L44 162Z'),
  'i-finale': p('M88 4L126 34L114 124L88 172L62 124L50 34Z') + p('M46 44C18 60 8 96 24 126C32 142 44 152 58 158L56 136C38 124 32 104 36 86C38 78 42 70 50 64Z') + mirror('M46 44C18 60 8 96 24 126C32 142 44 152 58 158L56 136C38 124 32 104 36 86C38 78 42 70 50 64Z'),
  // 血契：血影冲（拖着尾巴的血滴）/ 赤潮（血滴落进浪里）。
  'i-blood-dash': p('M12 88C62 84 82 42 120 42A46 46 0 1 1 120 134C82 134 62 92 12 88ZM126 66A22 22 0 1 1 112 106A28 28 0 0 0 126 66Z') + p('M22 48L80 32L66 50Z') + p('M22 128L66 126L80 144Z'),
  'i-crimson-tide': p('M88 6C88 6 118 42 118 60A30 30 0 0 1 58 60C58 42 88 6 88 6Z')
    + p('M8 118C28 82 54 84 66 104C76 120 100 120 110 104C122 84 148 82 168 118C146 104 130 108 120 122C104 144 72 144 56 122C46 108 30 104 8 118Z')
    + p('M22 150C38 130 54 132 64 144C76 158 100 158 112 144C122 132 138 130 154 150C138 146 130 150 122 158C106 174 70 174 54 158C46 150 38 146 22 150Z'),
  // 逐风：掠风斩（贴地掠过去的一道长弧）/ 长风（旋风）。
  'i-skim': p('M8 124C48 52 112 26 168 40C124 54 84 80 58 132C50 112 30 112 8 124Z') + p('M76 148C98 108 128 84 164 74C138 96 118 118 106 152C98 142 88 142 76 148Z'),
  'i-long-gale': p('M10 30C46 58 130 58 166 26C160 76 34 84 10 30Z') + p('M32 78C62 98 120 98 148 72C140 116 50 122 32 78Z') + p('M54 118C74 132 106 132 126 112C118 148 66 152 54 118Z') + p('M76 148C86 156 98 156 108 144C104 174 82 178 76 148Z'),
  // 雾影：雾步（从雾里钻出来）/ 雾刃（扇形三片薄刃）/ 千雾（一个真身，两边是残影）。
  'i-mist-step': p('M92 18L168 88L92 158L112 88Z') + p('M10 48C32 30 48 60 84 40C64 74 36 52 10 48Z') + p('M6 88C30 70 52 100 92 80C68 116 36 92 6 88Z') + p('M10 130C32 112 48 142 84 122C64 156 36 134 10 130Z'),
  'i-mist-blade': [-40, 0, 40].map((a) => `<g transform="rotate(${a} 88 152)">${p('M88 20L105 82L88 134L71 82Z')}</g>`).join(''),
  'i-thousand-mist': p(`${HOOD}${FACE}`) + p('M42 34C18 66 14 116 30 156C2 128 -2 66 42 34Z') + mirror('M42 34C18 66 14 116 30 156C2 128 -2 66 42 34Z'),
};
/** 输出的边长（像素）：按 1600 × 900 里的显示大小乘 2 左右。 */
const sizeOf = (name) => (name.startsWith('i-') ? 176 : name.startsWith('c-') ? 144 : 64);

function findPlaywright() {
  const root = join(process.env.APPDATA ?? '', 'npm', 'node_modules');
  for (const dir of [root, ...readdirSync(root).map((n) => join(root, n, 'node_modules'))]) {
    if (existsSync(join(dir, 'playwright-core'))) return join(dir, 'playwright-core');
  }
  throw new Error(`在 ${root} 下找不到 playwright-core`);
}
function findChrome() {
  const root = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright');
  const dirs = readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  if (dirs.length === 0) throw new Error(`在 ${root} 下找不到 Chrome for Testing`);
  return join(root, dirs[0], 'chrome-win64', 'chrome.exe');
}

/** 在页面里画一张，返回 WebP 的 base64。 */
async function draw({ name, body, size }) {
  const S = 704;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 176 176"><g fill="#fff">${body}</g></svg>`;
  const image = new Image();
  image.src = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  await image.decode();
  const layer = () => Object.assign(document.createElement('canvas'), { width: S, height: S });
  const out = Object.assign(document.createElement('canvas'), { width: size, height: size });
  const g = out.getContext('2d');
  g.imageSmoothingQuality = 'high';
  const hot = name.startsWith('i-');
  if (!hot) {
    g.drawImage(image, 0, 0, size, size);
    return out.toDataURL('image/webp', 1).split(',')[1];
  }
  // 往里缩一圈给外面的光晕留地方。
  const pad = 40;
  const shape = layer();
  shape.getContext('2d').drawImage(image, pad, pad, S - pad * 2, S - pad * 2);
  /** 只留形状里面的部分。 */
  const inside = (c) => { const x = c.getContext('2d'); x.globalCompositeOperation = 'destination-in'; x.drawImage(shape, 0, 0); return c; };
  // 晶面：随机撒点，每个像素归最近的点，一面一个亮度（固定种子，重跑结果一样）。
  let seed = 7;
  for (const ch of name) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const cells = Array.from({ length: 150 }, () => [rand() * S, rand() * S, rand()]);
  const facets = layer();
  const fx = facets.getContext('2d');
  const px = fx.createImageData(S, S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let a = 1e9, b = 1e9, v = 0;
    for (const [cx, cy, cv] of cells) {
      const d = (cx - x) ** 2 + (cy - y) ** 2;
      if (d < a) { b = a; a = d; v = cv; } else if (d < b) b = d;
    }
    // 靠近两面交界的地方是一道亮棱。
    const ridge = Math.max(0, 1 - (Math.sqrt(b) - Math.sqrt(a)) / 7);
    const t = Math.min(1, 0.2 + v * 0.45 + ridge * 0.45);
    const i = (y * S + x) * 4;
    px.data[i] = 255;
    px.data[i + 1] = 78 + t * 160;
    px.data[i + 2] = t * t * 112;
    px.data[i + 3] = 255;
  }
  fx.putImageData(px, 0, 0);
  // 离边多远 = 把形状往里模糊几遍叠起来：边上压成暗红，中间烧白，最外一圈细亮边。
  const edge = (blur, color, passes) => {
    const c = layer();
    const x = c.getContext('2d');
    x.fillStyle = color;
    x.fillRect(0, 0, S, S);
    x.globalCompositeOperation = 'destination-out';
    x.filter = `blur(${blur}px)`;
    for (let k = 0; k < passes; k++) x.drawImage(shape, 0, 0);
    return inside(c);
  };
  const core = layer();
  const cx2 = core.getContext('2d');
  cx2.fillStyle = 'rgb(255 228 118)';
  cx2.fillRect(0, 0, S, S);
  for (let k = 0; k < 3; k++) {
    cx2.globalCompositeOperation = 'destination-in';
    cx2.filter = 'blur(26px)';
    cx2.drawImage(shape, 0, 0);
  }
  fx.globalAlpha = 0.8;
  fx.drawImage(core, 0, 0);
  fx.globalAlpha = 1;
  fx.drawImage(edge(22, 'rgb(232 40 0)', 1), 0, 0);
  fx.drawImage(edge(5, 'rgb(255 206 120)', 1), 0, 0);
  inside(facets);
  const full = layer();
  const f = full.getContext('2d');
  f.filter = 'blur(13px)';
  f.globalAlpha = 1;
  const glow = layer();
  const gx = glow.getContext('2d');
  gx.fillStyle = 'rgb(255 84 8)';
  gx.fillRect(0, 0, S, S);
  f.drawImage(inside(glow), 0, 0);
  f.filter = 'none';
  f.globalAlpha = 1;
  f.drawImage(facets, 0, 0);
  g.drawImage(full, 0, 0, size, size);
  return out.toDataURL('image/webp', 0.86).split(',')[1];
}

const outDir = resolve(process.argv[2] ?? fileURLToPath(new URL('../art/', import.meta.url)));
mkdirSync(outDir, { recursive: true });
const { chromium } = createRequire(import.meta.url)(findPlaywright());
const browser = await chromium.launch({ executablePath: findChrome(), headless: true });
try {
  const page = await browser.newPage();
  for (const [name, body] of Object.entries(SHAPES)) {
    const data = Buffer.from(await page.evaluate(draw, { name, body, size: sizeOf(name) }), 'base64');
    writeFileSync(join(outDir, `${name}.webp`), data);
    console.log(`${name}.webp ${data.length} 字节`);
  }
} finally {
  await browser.close();
}
