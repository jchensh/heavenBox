/**
 * 右上角圆形小地图（canvas 2D）。canvas 由 JS 运行时创建（UI 校验不允许在 .ui.html 里写 <canvas>）。
 *
 * 坐标换算（纯函数，有单元测试）：
 *  - 模拟的朝向：yaw = 0 朝 +Z，前方向量 = (sin yaw, cos yaw)；引擎是右手系、+Y 朝上，
 *    所以面朝 +Z 时屏幕右边是 -X：右方向量 = (-cos yaw, sin yaw)。
 *  - 小地图“上方”对应 heading 这个朝向（默认 0 = +Z 朝上，固定不转；传 cameraYaw 就是跟着镜头转）。
 *    这样小地图上的左右和玩家在画面里看到的左右一致。
 *
 * 怎么让人一眼看清（第 7 轮重做，改前改后对比见 docs/camera-and-minimap.md）：
 *  - 尺寸跟着窗口走（hud.ui.css 的 .map），标记的大小跟着小地图走（markerScale），所以大屏上不会“图大了、标记还是芝麻点”；
 *  - 画布按屏幕的真实像素画（refit 每次重新读设备像素比），不发糊；
 *  - 只有重要的东西才亮：怪物点和风暴都压暗；自己、敌人、首领、稀有掉落、遗物各有自己的形状，外面都有一圈深色描边，压在什么底色上都看得见；
 *  - 两个圈靠颜色和线型分：当前安全区 = 淡紫色粗实线（和场景里的风暴同一家颜色），下一圈 = 白色虚线，两圈之间蒙一层薄紫 = “马上要被吞掉的地方”；
 *  - 自己周围的白框 = 镜头现在看得到的那一块；
 *  - 圈缩小以后自动放大（minimapFocus）：后期大半张图都是没人的风暴，不放大的话有用的东西全挤在正中间一小团。
 *
 * 王冠决战（只剩两人，data.showdown 不为空时才有；平时一笔都不多画，见 docs/endgame-showdown.md）：
 *  - 决战场的圈是金色粗虚线（代替白色的“下一圈”），预告期慢慢闪；
 *  - 唯一的对手画成大一号的“靶子”：红点 + 白边 + 外面再套一圈红环；
 *  - 风暴在收的时候（收拢 / 合拢），安全区那条淡紫边一亮一暗地发光；
 *  - 比平时多放大一些（SHOWDOWN_FOCUS_*），决战场占到小地图的一半。
 */
import { BOSS_TIER, MONSTER_TIERS, monsterTierSlot, NORMAL_MONSTER_TIER_COUNT, RAINBOW_RARITY, RARITY_COLORS } from '../sim/config.ts';
import type { HudState } from '../shared/royale-protocol.ts';
import type { MinimapTerrainImage } from '../shared/minimap-terrain-message.ts';
import { setStyle } from './dom-util.ts';
import { isNotableRarity, isRareDrop } from './rarity-style.ts';

export interface MinimapGeo {
  /** 画布边长（像素，正方形）。 */
  size: number;
  /** 地图半径（米）。 */
  mapRadius: number;
  /** 地图边缘离画布边缘留多少像素。 */
  pad: number;
  /** 小地图上方对应的朝向（弧度，同模拟 yaw）。 */
  heading: number;
  /** 小地图现在显示哪一块：中心和半径（米）。不放大时 = 整张地图。 */
  focus: MinimapFocus;
}

export interface MinimapFocus {
  x: number;
  z: number;
  radius: number;
}

export function createGeo(size: number, mapRadius: number, heading = 0, pad = 4, focus?: MinimapFocus): MinimapGeo {
  const radius = Math.max(1, mapRadius);
  return { size, mapRadius: radius, pad, heading, focus: focus ?? { x: 0, z: 0, radius } };
}

/** 显示半径 = 安全区半径的多少倍：圈外留一条边，看得到风暴和从圈外赶来的人。 */
const FOCUS_MARGIN = 1.3;
/** 最多放大到显示半径 = 地图半径的这个比例（5 倍）；再放大，走几步画面就晃，看不出方位。 */
const FOCUS_MIN_FRACTION = 0.2;
/** 王冠决战时放大得更多：显示半径最小可以到决战场半径的这么多倍（场子占小地图的一半）…… */
const SHOWDOWN_FOCUS_ARENAS = 2;
/** ……但不小于地图半径的这个比例（万一决战场特别小）。 */
const SHOWDOWN_FOCUS_MIN_FRACTION = 0.12;
/** 自己在圈外时，显示半径至少是自己离圈心距离的这么多倍，箭头不会贴到边上。 */
const FOCUS_SELF_MARGIN = 1.12;

/**
 * 小地图该显示哪一块：以安全区圆心为中心，半径跟着安全区缩。
 * 只由当前状态算出来，没有动画状态：缩圈是连续的，放大自然也是连续的。
 * 活着的自己永远在图里（跑到圈外就跟着缩小回去）；死了以后只看安全区。
 * 王冠决战只是把“最多放大多少”放宽，所以风暴收拢时也是一路连续放大，不会跳
 *（只有决战开始时安全区已经小于 46 米——要拖到 12 分钟以后——才会在开始那一下放大一截）。
 */
export function minimapFocus(data: Pick<MinimapData, 'mapRadius' | 'circle' | 'self' | 'showdown'>): MinimapFocus {
  const { circle, self } = data;
  const map = Math.max(1, data.mapRadius);
  const selfNeeds = self.alive ? Math.hypot(self.x - circle.cx, self.z - circle.cz) * FOCUS_SELF_MARGIN : 0;
  const showdown = data.showdown ?? null;
  const closest = showdown === null
    ? map * FOCUS_MIN_FRACTION
    : Math.min(map * FOCUS_MIN_FRACTION, Math.max(map * SHOWDOWN_FOCUS_MIN_FRACTION, showdown.arenaRadius * SHOWDOWN_FOCUS_ARENAS));
  const wanted = Math.max(circle.radius * FOCUS_MARGIN, closest, selfNeeds);
  // 不用放大时就是整张地图、居中，和以前一样。
  return wanted >= map ? { x: 0, z: 0, radius: map } : { x: circle.cx, z: circle.cz, radius: wanted };
}

/** 每米多少像素。 */
export function minimapScale(geo: MinimapGeo): number {
  return Math.max(0, geo.size / 2 - geo.pad) / geo.focus.radius;
}

/** 世界坐标 (x, z) → 画布像素 [px, py]（显示中心在画布正中）。 */
export function worldToMinimap(geo: MinimapGeo, x: number, z: number): [number, number] {
  const s = minimapScale(geo);
  const sin = Math.sin(geo.heading);
  const cos = Math.cos(geo.heading);
  const dx = x - geo.focus.x;
  const dz = z - geo.focus.z;
  const right = -dx * cos + dz * sin;
  const forward = dx * sin + dz * cos;
  const c = geo.size / 2;
  return [c + right * s, c - forward * s];
}

/** 同 worldToMinimap，但落在显示范围以外的点钉到圆盘边上（off = true），方向不变。inset = 离边留多少像素。 */
export function pinToMinimap(geo: MinimapGeo, x: number, z: number, inset: number): { px: number; py: number; off: boolean } {
  const [px, py] = worldToMinimap(geo, x, z);
  const c = geo.size / 2;
  const d = Math.hypot(px - c, py - c);
  const disc = Math.max(0, c - geo.pad);
  if (d <= disc) return { px, py, off: false };
  const k = Math.max(0, disc - inset) / d;
  return { px: c + (px - c) * k, py: c + (py - c) * k, off: true };
}

/** 把画布上的一个点收进圆盘里，离边至少 margin 像素；本来就在里面的不动。和 pinToMinimap 不同：走到边上是慢慢贴住，不会跳一下。 */
function keepInDisc(geo: MinimapGeo, [px, py]: [number, number], margin: number): [number, number] {
  const c = geo.size / 2;
  const d = Math.hypot(px - c, py - c);
  const max = Math.max(0, c - geo.pad - margin);
  return d <= max ? [px, py] : [c + ((px - c) * max) / d, c + ((py - c) * max) / d];
}

/** 模拟朝向 yaw → 小地图上的单位方向 [dx, dy]（画布 y 朝下）。 */
export function yawToMinimapDir(geo: MinimapGeo, yaw: number): [number, number] {
  const a = yaw - geo.heading;
  return [-Math.sin(a), -Math.cos(a)];
}

/** 标记（箭头、红点、圈线……）按多大的小地图设计的（CSS 像素）；比它小也不再缩，比它大就等比放大，最多 MARKER_SCALE_MAX 倍。 */
const MARKER_BASE_SIZE = 208;
const MARKER_SCALE_MAX = 1.8;

/** 小地图边长（CSS 像素）→ 标记放大多少倍。 */
export function markerScale(cssSize: number): number {
  return Math.min(MARKER_SCALE_MAX, Math.max(1, cssSize / MARKER_BASE_SIZE));
}

/** 自己的箭头：尖头朝 yaw 的三角形，返回 3 个顶点 [尖, 左后, 右后]。 */
export function arrowPoints(geo: MinimapGeo, x: number, z: number, yaw: number, length: number): [number, number][] {
  const [px, py] = worldToMinimap(geo, x, z);
  const [dx, dy] = yawToMinimapDir(geo, yaw);
  // 垂直方向
  const nx = -dy;
  const ny = dx;
  const back = length * 0.6;
  const half = length * 0.55;
  return [
    [px + dx * length, py + dy * length],
    [px - dx * back + nx * half, py - dy * back + ny * half],
    [px - dx * back - nx * half, py - dy * back - ny * half],
  ];
}

export interface MonsterDotStyle {
  /** 点的半径（像素，还要乘设备像素比）。 */
  radius: number;
  color: string;
  /** 不透明度：普通怪画淡一些，只表示“这一片有怪”；首领不透明。 */
  alpha: number;
}

/**
 * 怪物点的样式（下标 = 档位 - 1；最后一格是首领的菱形）。
 * 全图有一千六百只左右的普通怪（MONSTER_TIERS 的 count 之和，现在 1592 只），所以 1～5 档的点都很小、半透明，
 * 一个营地挤在一起正好是一小团；它们画在最底下，不挡风暴圈、玩家和首领。
 * 五档靠【颜色】分，不靠大小（大小只差一点点，最大的也不到最小的 1.4 倍，远小于玩家的红点）：
 *   棘妖 = 沙褐，荒牙狼 = 灰蓝，灰疤兽人 = 苔绿，烬鳞龙裔 = 余烬橙，烬冠禁卫 = 淡金；越往里越亮、越实。
 *   （烬鳞龙裔的橙和首领的橙是一家，但首领是大得多的白边菱形，不会混。）
 *   颜色是对着各自环带的地面色挑的（深绿 / 橄榄 / 灰 / 暗红褐 / 近黑），也避开了玩家的正红、自己的青色和风暴的紫。
 * 半径是按“每个环带里点的总面积不超过环带面积的四分之一”定的（有测试看着），改怪物数量或环带时要回来看一眼。
 * 第 7 轮：外面三档又调淡了一截（原来 0.6 / 0.7 / 0.8）：它们占了一千五百只，以前比掉落物和敌人还显眼；
 * 小地图放大时点只跟着放大一半（见 drawMinimap 的 dot），所以图越大、点之间越疏。
 */
export const MONSTER_DOT_STYLE: readonly MonsterDotStyle[] = [
  { radius: 0.9, color: '#c49a63', alpha: 0.4 },
  { radius: 0.95, color: '#9fb4c8', alpha: 0.42 },
  { radius: 1, color: '#8aa658', alpha: 0.55 },
  { radius: 1.1, color: '#ff9440', alpha: 0.75 },
  { radius: 1.2, color: '#f6e08a', alpha: 0.85 },
  { radius: 5.4, color: '#ff8a2a', alpha: 1 },
];

/** 这个档位及以上是首领：不画点，画一个盖在上层的菱形标记。 */
export const BOSS_MARKER_MIN_TIER = BOSS_TIER;

export function monsterDotStyle(tier: number): MonsterDotStyle {
  return MONSTER_DOT_STYLE[monsterTierSlot(tier, MONSTER_DOT_STYLE.length)]!;
}

export interface LootDotStyle {
  /** 小方块的半边长（像素，还要乘设备像素比）。 */
  half: number;
  color: string;
  /** 不透明度：不值钱的画淡一些，免得满地图都是点。 */
  alpha: number;
  /** 描边颜色；null = 不描边。只有值得注意的品质（辉金及以上）才描。 */
  ring: string | null;
}

/**
 * 地上散件的点（8 档品质）：粗铁～紫晶只是很小、偏淡的点；辉金 / 龙血大一圈带黑边；
 * 星陨 / 烬冠（稀有掉落）最大、带白边，而且不是方块，是四角星（rareStarPoints），一眼能看到。
 */
export function lootDotStyle(rarity: number): LootDotStyle {
  const r = Math.min(RARITY_COLORS.length - 1, Math.max(0, Math.round(Number.isFinite(rarity) ? rarity : 0)));
  const color = RARITY_COLORS[r]!;
  if (isRareDrop(r)) return { half: r === RAINBOW_RARITY ? 3.4 : 3, color, alpha: 1, ring: '#ffffff' };
  if (isNotableRarity(r)) return { half: 2.5, color, alpha: 1, ring: 'rgba(0, 0, 0, 0.85)' };
  return { half: r >= 2 ? 1.3 : 1, color, alpha: r >= 2 ? 0.8 : 0.55, ring: null };
}

/** 稀有掉落（星陨 / 烬冠）的标记：四角星，8 个顶点（尖、凹、尖、凹……，从正上方起顺时针）。 */
export function rareStarPoints(px: number, py: number, size: number): [number, number][] {
  return Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? size : size * 0.42;
    return [px + Math.sin(a) * r, py - Math.cos(a) * r] as [number, number];
  });
}

/** 遗物的标记：一个尖朝上的小三角（和怪物的圆点、首领的菱形、散件的方块都不一样），返回 3 个顶点。 */
export function bagMarkerPoints(px: number, py: number, size: number): [number, number][] {
  return [[px, py - size], [px + size * 0.95, py + size * 0.75], [px - size * 0.95, py + size * 0.75]];
}

/** showdown 平时没有这个字段（或为 null）= 没有决战，画法和以前完全一样。 */
export type MinimapData = Pick<HudState, 'mapRadius' | 'circle' | 'minimap' | 'showdown'> & {
  self: Pick<HudState['self'], 'x' | 'z' | 'yaw' | 'alive'>;
};

const TAU = Math.PI * 2;

/**
 * 小地图的地面环带（从外到内画，后画的盖住先画的）：一档普通怪一个环带，最里面是首领的王座。
 *   苍翠古林（棘妖）→ 荒风原野（荒牙狼）→ 残垣废堡（灰疤兽人）→ 余烬焦土（烬鳞龙裔）→ 禁卫内庭（烬冠禁卫）→ 龙眠王座（首领）。
 * 半径 = 各档普通怪环带的内沿（占地图半径的比例，直接读 MONSTER_TIERS，改环带不用改这里）。
 * 前三道线和场景地面的分环（terrain-mesh）是同一组数；里面两道（烬鳞龙裔 / 烬冠禁卫的地盘）场景地面还没有单独的颜色，
 * 小地图先画出来：让人一眼看出“再往里是更凶的怪”。颜色一圈比一圈暗，上面的点才看得清。
 */
const BAND_COLORS = ['#2c4b25', '#645c31', '#4b4a45', '#4a2f26', '#2e2622', '#1c1716'] as const;
export const GROUND_BANDS: readonly { outer: number; color: string }[] = BAND_COLORS.map((color, i) => ({
  // 第 0 圈画满整张图；第 i 圈的外沿 = 第 i 档普通怪环带的内沿。
  outer: i === 0 ? 1 : MONSTER_TIERS[Math.min(i, NORMAL_MONSTER_TIER_COUNT) - 1]!.ringInner,
  color,
}));

/** 标记外面那圈深色描边：让标记压在任何底色上都看得见。 */
const HALO = 'rgba(8, 6, 14, 0.85)';
/** 当前安全区的边（= 风暴墙现在的位置）：淡紫，和场景里的风暴同一家颜色。 */
export const SAFE_RING_COLOR = '#d3b4ff';
/** 下一圈：白色虚线（场景里的提示也是白色小圆点）。 */
export const NEXT_RING_COLOR = '#ffffff';
/** 风暴里（压得很暗，但还看得出地形）和“两圈之间、马上要被吞掉”的那一条（很薄的一层）。 */
const STORM_FILL = 'rgba(50, 26, 88, 0.68)';
const DOOMED_FILL = 'rgba(150, 100, 235, 0.2)';

/** 王冠决战的金圈：决战场的边。小地图上只有它是金色的【圈】（辉金掉落和遗物也是金色，但那是小方块 / 小三角）。 */
export const ARENA_RING_COLOR = '#ffc83d';
/**
 * 金圈最小画多大（半径，单位同标记）：预告期安全区还很大时，18 米的决战场在图上只有几个像素，
 * 而首领常常就趴在正中间，它的菱形会压住这个小圈的一大块，剩下几小段认不出是个圈。这时把圈画得比真实的大一点，正好套在菱形外面，先让人看见“往这儿走”；
 * 图放大以后自然就是真实大小。
 */
const ARENA_RING_MIN = 11.5;
/** 金圈和风暴边之间至少隔这么远（单位同标记）：风暴收到决战场以后两条线会重合，金圈往里让一点，两条都看得见。 */
const ARENA_RING_GAP = 3.6;
/** 金圈在预告期多久闪一次（毫秒）：慢闪，提示“看这里”，不催命。最暗的时候也还看得见。 */
export const ARENA_BLINK_MS = 1600;
const ARENA_BLINK_MIN_ALPHA = 0.35;
/** 风暴在收的时候，淡紫边外面那圈光多久亮一次（毫秒）、最宽多少、最亮多少。 */
export const STORM_FLASH_MS = 800;
const STORM_FLASH_WIDTH = 8;
const STORM_FLASH_ALPHA = 0.6;
/** 王冠决战的对手：红点半径、外面那圈红环的半径（平时的敌人半径 3.2，没有红环）。 */
const RIVAL_DOT = 4.6;
const RIVAL_RING = 8.6;

/** 一亮一暗的节奏：0（最暗）～ 1（最亮），平滑来回。nowMs = null（系统设了“减少动态效果”）恒为 1。 */
export function blink(nowMs: number | null, periodMs: number): number {
  return nowMs === null ? 1 : 0.5 - 0.5 * Math.cos(((nowMs % periodMs) / periodMs) * TAU);
}

/** 金圈在画布上的半径（像素）；不用画为 0。safeR = 安全区现在的半径（像素），s = 每米多少像素。 */
export function arenaRingRadius(showdown: HudState['showdown'], s: number, safeR: number, unit: number): number {
  // 开始合拢以后，决战场自己也在缩，只剩风暴边那一条线。
  if (!showdown || showdown.stage === 'close' || showdown.stage === 'closed') return 0;
  return Math.max(0, Math.min(Math.max(showdown.arenaRadius * s, ARENA_RING_MIN * unit), safeR - ARENA_RING_GAP * unit));
}

/** 自己的箭头从中心到尖有多长：要比视野框小一圈，不然默认镜头下整个框都被箭头盖住。 */
const SELF_ARROW = 5;

/** 把几个顶点连成一条闭合路径（只建路径，不填不描）。 */
function tracePolygon(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]): void {
  ctx.beginPath();
  points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
  ctx.closePath();
}

/** 把当前路径描两遍：先描一圈宽的深色，再描细的本色。 */
function strokeWithHalo(ctx: CanvasRenderingContext2D, color: string, width: number, halo: number): void {
  ctx.lineWidth = width + halo * 2;
  ctx.strokeStyle = HALO;
  ctx.stroke();
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

/**
 * 把一帧状态画到 canvas 上。dpr = 设备像素比（画布边长 ÷ dpr = 小地图在屏幕上的大小；线宽和标记按它们一起放大）。
 * nowMs = 现在的时间，只有王冠决战的闪动用它；null = 不闪，停在最亮的样子。
 * terrain = 地形底图（引擎发来的一张图：河、湖、桥、路、高低），盖在环带上面；null = 只画环带。
 */
export function drawMinimap(ctx: CanvasRenderingContext2D, geo: MinimapGeo, data: MinimapData, dpr = 1, nowMs: number | null = null, terrain: CanvasImageSource | null = null): void {
  const { size } = geo;
  const s = minimapScale(geo);
  const c = size / 2;
  const mapR = geo.mapRadius * s;
  // 圆盘在画布上的半径。不放大时正好等于 mapR；放大后地图比圆盘大，多出来的裁掉。
  const discR = geo.focus.radius * s;
  const [mx, my] = worldToMinimap(geo, 0, 0);
  const circle = data.circle;
  const showdown = data.showdown ?? null;
  const [ccx, ccy] = worldToMinimap(geo, circle.cx, circle.cz);
  // unit = 重要标记和线条的“1 像素”；dot = 怪物点的“1 像素”，只跟着小地图放大一半（图越大，点越疏）。
  const grow = markerScale(size / dpr);
  const unit = dpr * grow;
  const dot = dpr * (1 + (grow - 1) / 2);

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(c, c, discR, 0, TAU);
  ctx.clip();

  // 地面：六个环带（五档普通怪各一圈 + 王座；和场景地面同色系，压暗一档好让上面的点看得清）
  for (const band of GROUND_BANDS) {
    ctx.beginPath();
    ctx.arc(mx, my, mapR * band.outer, 0, TAU);
    ctx.fillStyle = band.color;
    ctx.fill();
  }
  // 地形底图：北朝上画好的一张图，贴到地图范围上（朝向转过的小地图贴不了，只有环带）。
  if (terrain !== null && geo.heading === 0) {
    const [left, top] = worldToMinimap(geo, geo.mapRadius, geo.mapRadius);
    ctx.drawImage(terrain, left, top, mapR * 2, mapR * 2);
  }

  // 普通怪（1～5 档）：垫在最底下，只表示“这一片有怪”。风暴、圈线、掉落、玩家、首领都画在它上面。
  // 每档只走一条路径、填一次色：一千六百来个点每秒重画约 15 次，不能逐个 fill；
  // 而且同一条路径里重叠的点只算一次透明度，挤在一起也不会叠成实心的一块。
  const monsters = data.minimap.monsters;
  const sinH = Math.sin(geo.heading);
  const cosH = Math.cos(geo.heading);
  for (let t = 1; t < BOSS_MARKER_MIN_TIER; t++) {
    const style = monsterDotStyle(t);
    const r = style.radius * dot;
    let any = false;
    for (let i = 0; i + 2 < monsters.length; i += 3) {
      const tier = Math.max(1, Math.round(monsters[i + 2]!));
      if (tier !== t) continue;
      // 和 worldToMinimap 同一个换算，展开写是为了不给每个点新建一个数组
      const x = monsters[i]! - geo.focus.x;
      const z = monsters[i + 1]! - geo.focus.z;
      // 放大后在圆盘外面的不用画
      if (Math.hypot(x, z) * s > discR + r) continue;
      if (!any) {
        ctx.beginPath();
        any = true;
      }
      const px = c + (-x * cosH + z * sinH) * s;
      const py = c - (x * sinH + z * cosH) * s;
      ctx.moveTo(px + r, py);
      ctx.arc(px, py, r, 0, TAU);
    }
    if (!any) continue;
    ctx.globalAlpha = style.alpha;
    ctx.fillStyle = style.color;
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 凋零风暴区域：地图圆减去安全区（evenodd 挖洞）。盖在怪物点上面：风暴里整片压暗，亮着的就是还能待的地方
  const safeR = Math.max(0, Math.min(geo.mapRadius, circle.radius)) * s;
  const nextR = circle.toRadius < circle.radius - 0.01 ? Math.max(0, circle.toRadius) * s : 0;
  ctx.beginPath();
  ctx.arc(mx, my, mapR, 0, TAU);
  if (safeR > 0.5) ctx.arc(ccx, ccy, safeR, 0, TAU);
  ctx.fillStyle = STORM_FILL;
  ctx.fill('evenodd');
  // 两圈之间：下一次缩圈会被吞掉的地方，蒙一层薄紫
  if (nextR > 0 && safeR > 0.5) {
    ctx.beginPath();
    ctx.arc(ccx, ccy, safeR, 0, TAU);
    ctx.arc(ccx, ccy, nextR, 0, TAU);
    ctx.fillStyle = DOOMED_FILL;
    ctx.fill('evenodd');
  }

  // 掉落物：品质色小方块，画在怪物点上面。先画不值钱的小点，值得注意的（辉金及以上）后画，不会被前者盖住；
  // 稀有的（星陨 / 烬冠）画成四角星，最后画。
  const loot = data.minimap.loot ?? [];
  const drawLoot = (level: 0 | 1 | 2) => {
    for (let i = 0; i + 2 < loot.length; i += 3) {
      const rarity = loot[i + 2]!;
      if ((isRareDrop(rarity) ? 2 : isNotableRarity(rarity) ? 1 : 0) !== level) continue;
      const [px, py] = worldToMinimap(geo, loot[i]!, loot[i + 1]!);
      const style = lootDotStyle(rarity);
      const h = style.half * unit;
      ctx.globalAlpha = style.alpha;
      ctx.fillStyle = style.color;
      if (level === 2) {
        tracePolygon(ctx, rareStarPoints(px, py, h * 2.1));
        strokeWithHalo(ctx, style.ring ?? '#ffffff', 1.6 * unit, unit);
        ctx.fill();
        continue;
      }
      ctx.fillRect(px - h, py - h, h * 2, h * 2);
      if (style.ring !== null) {
        ctx.lineWidth = unit;
        ctx.strokeStyle = style.ring;
        ctx.strokeRect(px - h, py - h, h * 2, h * 2);
      }
    }
    ctx.globalAlpha = 1;
  };
  drawLoot(0);
  drawLoot(1);
  drawLoot(2);

  // 遗物（玩家死后掉的包）：小三角，颜色 = 包里最高的品质，白边
  const bags = data.minimap.bags ?? [];
  for (let i = 0; i + 2 < bags.length; i += 3) {
    const [px, py] = worldToMinimap(geo, bags[i]!, bags[i + 1]!);
    tracePolygon(ctx, bagMarkerPoints(px, py, 4.4 * unit));
    strokeWithHalo(ctx, '#ffffff', 1.6 * unit, unit);
    ctx.fillStyle = RARITY_COLORS[bags[i + 2]!] ?? RARITY_COLORS[0];
    ctx.fill();
  }

  // 王冠决战：决战场的边（金色粗虚线），代替“下一圈”
  const arenaR = arenaRingRadius(showdown, s, safeR, unit);
  if (arenaR > 0) {
    ctx.beginPath();
    ctx.arc(ccx, ccy, arenaR, 0, TAU);
    ctx.setLineDash([6 * unit, 3 * unit]);
    ctx.globalAlpha = showdown?.stage === 'warning' ? ARENA_BLINK_MIN_ALPHA + (1 - ARENA_BLINK_MIN_ALPHA) * blink(nowMs, ARENA_BLINK_MS) : 1;
    strokeWithHalo(ctx, ARENA_RING_COLOR, 2.6 * unit, 0.8 * unit);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }
  // 下一圈（白色虚线）
  if (nextR > 0 && arenaR > 0) {
    // 下一圈就是决战场，上面已经画了金的
  } else if (nextR > 0) {
    ctx.beginPath();
    ctx.arc(ccx, ccy, nextR, 0, TAU);
    ctx.setLineDash([5 * unit, 3.5 * unit]);
    ctx.lineWidth = 1.5 * unit;
    ctx.strokeStyle = NEXT_RING_COLOR;
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (circle.toRadius <= 0 && circle.radius > 0.01) {
    // 最后一圈缩到 0：在圆心画个小叉
    const k = 3 * unit;
    ctx.beginPath();
    ctx.moveTo(ccx - k, ccy - k);
    ctx.lineTo(ccx + k, ccy + k);
    ctx.moveTo(ccx + k, ccy - k);
    ctx.lineTo(ccx - k, ccy + k);
    ctx.lineWidth = 1.5 * unit;
    ctx.strokeStyle = NEXT_RING_COLOR;
    ctx.stroke();
  }

  // 当前安全区（淡紫色粗实线）
  if (safeR > 0.5) {
    ctx.beginPath();
    ctx.arc(ccx, ccy, safeR, 0, TAU);
    if (showdown?.stage === 'shrink' || showdown?.stage === 'close') {
      // 王冠决战里风暴正在收：比平时缩圈快得多，边上加一圈一亮一暗的光
      ctx.globalAlpha = STORM_FLASH_ALPHA * blink(nowMs, STORM_FLASH_MS);
      ctx.lineWidth = STORM_FLASH_WIDTH * unit;
      ctx.strokeStyle = SAFE_RING_COLOR;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    strokeWithHalo(ctx, SAFE_RING_COLOR, 2 * unit, 0.8 * unit);
  }

  // 圆盘边（不放大时就是地图边界）
  ctx.restore();
  ctx.beginPath();
  ctx.arc(c, c, discR, 0, TAU);
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeStyle = 'rgba(20, 26, 40, 0.95)';
  ctx.stroke();

  // 镜头现在看得到的那一块：白色细框（上宽下窄的梯形）
  const view = data.minimap.view;
  if (view !== undefined && view.length >= 8) {
    tracePolygon(ctx, [0, 2, 4, 6].map((i) => worldToMinimap(geo, view[i]!, view[i + 1]!)));
    strokeWithHalo(ctx, '#ffffff', unit, 0.7 * unit);
  }

  // 首领：橙色菱形 + 白边。画在圈线之后（不会被圈线和怪物点压住），玩家之前（玩家永远在最上面）
  for (let i = 0; i + 2 < monsters.length; i += 3) {
    const tier = monsters[i + 2]!;
    if (Math.round(tier) < BOSS_MARKER_MIN_TIER) continue;
    const style = monsterDotStyle(tier);
    const { px, py } = pinToMinimap(geo, monsters[i]!, monsters[i + 1]!, style.radius * 1.3 * unit);
    const r = style.radius * unit;
    tracePolygon(ctx, [[px, py - r * 1.3], [px + r, py], [px, py + r * 1.3], [px - r, py]]);
    strokeWithHalo(ctx, '#ffffff', 2 * unit, unit);
    ctx.fillStyle = style.color;
    ctx.fill();
  }

  // 其他玩家：红点，白边 + 深色外圈。放大后不在图里的钉在边上，画小一号：知道“那个方向还有人”，也不会和图里的弄混
  const fighters = data.minimap.fighters;
  // 王冠决战、自己是决战者之一：剩下的那一个就是对手，画成大一号的“靶子”。跑出图外也不变小（只有这一个人，不会认错），整个标记都留在圆盘里
  const rival = showdown !== null && showdown.opponent !== null;
  for (let i = 0; i + 2 < fighters.length; i += 3) {
    if (rival) {
      const [px, py] = keepInDisc(geo, worldToMinimap(geo, fighters[i]!, fighters[i + 1]!), (RIVAL_RING + 1.8) * unit);
      ctx.beginPath();
      ctx.arc(px, py, RIVAL_RING * unit, 0, TAU);
      strokeWithHalo(ctx, '#ff3b3b', 1.6 * unit, unit);
      ctx.beginPath();
      ctx.arc(px, py, RIVAL_DOT * unit, 0, TAU);
      strokeWithHalo(ctx, '#ffffff', 2 * unit, unit);
      ctx.fillStyle = '#ff3b3b';
      ctx.fill();
      continue;
    }
    const { px, py, off } = pinToMinimap(geo, fighters[i]!, fighters[i + 1]!, 3 * unit);
    ctx.beginPath();
    ctx.arc(px, py, (off ? 2 : 3.2) * unit, 0, TAU);
    strokeWithHalo(ctx, '#ffffff', (off ? 0.8 : 1.6) * unit, unit);
    ctx.fillStyle = '#ff3b3b';
    ctx.fill();
  }

  // 自己：带朝向的箭头（死了画灰色）
  tracePolygon(ctx, arrowPoints(geo, data.self.x, data.self.z, data.self.yaw, SELF_ARROW * unit));
  // 只描深色边、不描白边：周围那个视野框是白的，两样都白就糊在一起了
  ctx.lineWidth = 2.4 * unit;
  ctx.strokeStyle = HALO;
  ctx.stroke();
  ctx.fillStyle = data.self.alive ? '#4de1ff' : '#8a93a6';
  ctx.fill();
}

export interface MinimapView {
  /** nowMs = 现在的时间（毫秒），王冠决战的闪动用；不给或 null = 不闪。 */
  draw(data: MinimapData, nowMs?: number | null): void;
  /** 窗口大小变了之后重新量画布。 */
  refit(): void;
  /** 还没有地形底图、而且画得了（真的浏览器里）：该向引擎要一张。 */
  readonly wantsTerrain: boolean;
  /** 收到引擎画好的地形底图。 */
  setTerrain(image: MinimapTerrainImage): void;
}

/** 设备像素比最多按 3 算（再高肉眼分不出，白白多画）。 */
const MAX_PIXEL_RATIO = 3;

/**
 * 在占位元素里创建 canvas 并返回绘制句柄；拿不到 2D 上下文时返回 null（小地图不画，其余 HUD 照常）。
 * 画布的像素数 = 屏幕上的真实像素数，所以不会被浏览器拉伸、不发糊：
 *  - 设备像素比每次 refit 都从窗口重新读（换显示器、按 Ctrl + 加减号缩放网页都会变），读不到才用传进来的 devicePixelRatio；
 *  - Windows 常见的 125% / 150% 缩放下，“边长 × 像素比”不是整数：取整以后反过来定 canvas 的 CSS 大小，保证一个画布像素正好对一个屏幕像素。
 */
export function createMinimapView(host: HTMLElement, devicePixelRatio = 1): MinimapView | null {
  const doc = host.ownerDocument;
  if (!doc) return null;
  const canvas = doc.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  host.replaceChildren(canvas);
  let dpr = 1;
  let size = 0;
  /** 地形底图。没收到之前只画环带。 */
  let terrain: HTMLCanvasElement | null = null;
  const currentRatio = () => Math.min(MAX_PIXEL_RATIO, Math.max(1, doc.defaultView?.devicePixelRatio || devicePixelRatio));
  const refit = () => {
    dpr = currentRatio();
    const css = Math.min(host.clientWidth, host.clientHeight) || 196;
    size = Math.round(css * dpr);
    if (canvas.width !== size) canvas.width = size;
    if (canvas.height !== size) canvas.height = size;
    setStyle(canvas, 'width', `${size / dpr}px`);
    setStyle(canvas, 'height', `${size / dpr}px`);
  };
  refit();
  /** 系统设了“减少动态效果”就不闪（和 hud.ui.css 末尾那条 @media 一个意思）。 */
  const calm = () => doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  return {
    refit,
    get wantsTerrain() {
      return terrain === null && (ctx.createImageData?.(1, 1) as ImageData | undefined)?.data !== undefined;
    },
    setTerrain(image) {
      const sheet = doc.createElement('canvas');
      sheet.width = sheet.height = image.size;
      const target = sheet.getContext('2d');
      const pixels = target?.createImageData(image.size, image.size) as ImageData | undefined;
      if (!target || pixels?.data === undefined) return;
      pixels.data.set(image.pixels);
      target.putImageData(pixels, 0, 0);
      terrain = sheet;
    },
    draw(data, nowMs = null) {
      // 窗口被拖到另一台缩放比例不同的显示器上时，不一定有 resize 事件，这里顺手核一下（只读一个数，很便宜）。
      if (size <= 0 || dpr !== currentRatio()) refit();
      drawMinimap(ctx, createGeo(size, data.mapRadius, 0, 3 * dpr, minimapFocus(data)), data, dpr, data.showdown && !calm() ? nowMs : null, terrain);
    },
  };
}
