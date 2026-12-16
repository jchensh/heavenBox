/**
 * 右上角圆形小地图（canvas 2D）。canvas 由 JS 运行时创建（UI 校验不允许在 .ui.html 里写 <canvas>）。
 *
 * 坐标换算（纯函数，有单元测试）：
 *  - 模拟的朝向：yaw = 0 朝 +Z，前方向量 = (sin yaw, cos yaw)；引擎是右手系、+Y 朝上，
 *    所以面朝 +Z 时屏幕右边是 -X：右方向量 = (-cos yaw, sin yaw)。
 *  - 小地图“上方”对应 heading 这个朝向（默认 0 = +Z 朝上，固定不转；传 cameraYaw 就是跟着镜头转）。
 *    这样小地图上的左右和玩家在画面里看到的左右一致。
 */
import { BOSS_TIER, MONSTER_TIERS, monsterTierSlot, NORMAL_MONSTER_TIER_COUNT, RAINBOW_RARITY, RARITY_COLORS } from '../sim/config.ts';
import type { HudState } from '../shared/royale-protocol.ts';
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
}

export function createGeo(size: number, mapRadius: number, heading = 0, pad = 4): MinimapGeo {
  return { size, mapRadius: Math.max(1, mapRadius), pad, heading };
}

/** 每米多少像素。 */
export function minimapScale(geo: MinimapGeo): number {
  return Math.max(0, geo.size / 2 - geo.pad) / geo.mapRadius;
}

/** 世界坐标 (x, z) → 画布像素 [px, py]（地图中心 (0,0) 在画布正中）。 */
export function worldToMinimap(geo: MinimapGeo, x: number, z: number): [number, number] {
  const s = minimapScale(geo);
  const sin = Math.sin(geo.heading);
  const cos = Math.cos(geo.heading);
  const right = -x * cos + z * sin;
  const forward = x * sin + z * cos;
  const c = geo.size / 2;
  return [c + right * s, c - forward * s];
}

/** 模拟朝向 yaw → 小地图上的单位方向 [dx, dy]（画布 y 朝下）。 */
export function yawToMinimapDir(geo: MinimapGeo, yaw: number): [number, number] {
  const a = yaw - geo.heading;
  return [-Math.sin(a), -Math.cos(a)];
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
 */
export const MONSTER_DOT_STYLE: readonly MonsterDotStyle[] = [
  { radius: 0.9, color: '#c49a63', alpha: 0.6 },
  { radius: 0.95, color: '#9fb4c8', alpha: 0.7 },
  { radius: 1, color: '#8aa658', alpha: 0.8 },
  { radius: 1.1, color: '#ff9440', alpha: 0.88 },
  { radius: 1.2, color: '#f6e08a', alpha: 0.94 },
  { radius: 5, color: '#ff8a2a', alpha: 1 },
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
 * 星陨 / 烬冠（稀有掉落）最大、带白边，一眼能看到。
 */
export function lootDotStyle(rarity: number): LootDotStyle {
  const r = Math.min(RARITY_COLORS.length - 1, Math.max(0, Math.round(Number.isFinite(rarity) ? rarity : 0)));
  const color = RARITY_COLORS[r]!;
  if (isRareDrop(r)) return { half: r === RAINBOW_RARITY ? 3.4 : 3, color, alpha: 1, ring: '#ffffff' };
  if (isNotableRarity(r)) return { half: 2.2, color, alpha: 1, ring: 'rgba(0, 0, 0, 0.85)' };
  return { half: r >= 2 ? 1.3 : 1, color, alpha: r >= 2 ? 0.8 : 0.55, ring: null };
}

/** 遗物的标记：一个尖朝上的小三角（和怪物的圆点、首领的菱形、散件的方块都不一样），返回 3 个顶点。 */
export function bagMarkerPoints(px: number, py: number, size: number): [number, number][] {
  return [[px, py - size], [px + size * 0.95, py + size * 0.75], [px - size * 0.95, py + size * 0.75]];
}

export type MinimapData = Pick<HudState, 'mapRadius' | 'circle' | 'minimap'> & {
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

/** 把一帧状态画到 canvas 上。dpr = 设备像素比（只影响线宽和点的大小）。 */
export function drawMinimap(ctx: CanvasRenderingContext2D, geo: MinimapGeo, data: MinimapData, dpr = 1): void {
  const { size } = geo;
  const s = minimapScale(geo);
  const c = size / 2;
  const mapR = geo.mapRadius * s;
  const circle = data.circle;
  const [ccx, ccy] = worldToMinimap(geo, circle.cx, circle.cz);

  ctx.clearRect(0, 0, size, size);

  // 地面：六个环带（五档普通怪各一圈 + 王座；和场景地面同色系，压暗一档好让上面的点看得清）
  for (const band of GROUND_BANDS) {
    ctx.beginPath();
    ctx.arc(c, c, mapR * band.outer, 0, TAU);
    ctx.fillStyle = band.color;
    ctx.fill();
  }

  // 普通怪（1～5 档）：垫在最底下，只表示“这一片有怪”。风暴、圈线、掉落、玩家、首领都画在它上面。
  // 每档只走一条路径、填一次色：一千六百来个点每秒重画约 15 次，不能逐个 fill；
  // 而且同一条路径里重叠的点只算一次透明度，挤在一起也不会叠成实心的一块。
  const monsters = data.minimap.monsters;
  const sinH = Math.sin(geo.heading);
  const cosH = Math.cos(geo.heading);
  for (let t = 1; t < BOSS_MARKER_MIN_TIER; t++) {
    const style = monsterDotStyle(t);
    const r = style.radius * dpr;
    let any = false;
    for (let i = 0; i + 2 < monsters.length; i += 3) {
      const tier = Math.max(1, Math.round(monsters[i + 2]!));
      if (tier !== t) continue;
      if (!any) {
        ctx.beginPath();
        any = true;
      }
      // 和 worldToMinimap 同一个换算，展开写是为了不给每个点新建一个数组
      const x = monsters[i]!;
      const z = monsters[i + 1]!;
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

  // 凋零风暴区域：地图圆减去安全区（evenodd 挖洞）。盖在怪物点上面：风暴里的怪跟着变暗，风暴的范围不会被点糊掉
  const safeR = Math.max(0, Math.min(geo.mapRadius, circle.radius)) * s;
  ctx.beginPath();
  ctx.arc(c, c, mapR, 0, TAU);
  if (safeR > 0.5) ctx.arc(ccx, ccy, safeR, 0, TAU);
  ctx.fillStyle = 'rgba(110, 60, 200, 0.5)';
  ctx.fill('evenodd');

  // 掉落物：品质色小方块，画在怪物点上面。先画不值钱的小点，值得注意的（辉金及以上）后画，不会被前者盖住。
  const loot = data.minimap.loot ?? [];
  const drawLoot = (notable: boolean) => {
    for (let i = 0; i + 2 < loot.length; i += 3) {
      const rarity = loot[i + 2]!;
      if (isNotableRarity(rarity) !== notable) continue;
      const [px, py] = worldToMinimap(geo, loot[i]!, loot[i + 1]!);
      const style = lootDotStyle(rarity);
      const h = style.half * dpr;
      ctx.globalAlpha = style.alpha;
      ctx.fillStyle = style.color;
      ctx.fillRect(px - h, py - h, h * 2, h * 2);
      if (style.ring !== null) {
        ctx.lineWidth = 1 * dpr;
        ctx.strokeStyle = style.ring;
        ctx.strokeRect(px - h, py - h, h * 2, h * 2);
      }
    }
    ctx.globalAlpha = 1;
  };
  drawLoot(false);
  drawLoot(true);

  // 遗物（玩家死后掉的包）：小三角，颜色 = 包里最高的品质，白边
  const bags = data.minimap.bags ?? [];
  for (let i = 0; i + 2 < bags.length; i += 3) {
    const [px, py] = worldToMinimap(geo, bags[i]!, bags[i + 1]!);
    const pts = bagMarkerPoints(px, py, 4.2 * dpr);
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    ctx.lineTo(pts[1]![0], pts[1]![1]);
    ctx.lineTo(pts[2]![0], pts[2]![1]);
    ctx.closePath();
    ctx.fillStyle = RARITY_COLORS[bags[i + 2]!] ?? RARITY_COLORS[0];
    ctx.fill();
    ctx.lineWidth = 1.2 * dpr;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  // 下一圈（虚线）
  if (circle.toRadius < circle.radius - 0.01 && circle.toRadius > 0) {
    ctx.beginPath();
    ctx.arc(ccx, ccy, circle.toRadius * s, 0, TAU);
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.lineWidth = 1.2 * dpr;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.stroke();
    ctx.setLineDash([]);
  } else if (circle.toRadius <= 0 && circle.radius > 0.01) {
    // 最后一圈缩到 0：在圆心画个小叉
    const k = 3 * dpr;
    ctx.beginPath();
    ctx.moveTo(ccx - k, ccy - k);
    ctx.lineTo(ccx + k, ccy + k);
    ctx.moveTo(ccx + k, ccy - k);
    ctx.lineTo(ccx - k, ccy + k);
    ctx.lineWidth = 1.2 * dpr;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.stroke();
  }

  // 当前安全区（白色实线）
  if (safeR > 0.5) {
    ctx.beginPath();
    ctx.arc(ccx, ccy, safeR, 0, TAU);
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  // 地图边界
  ctx.beginPath();
  ctx.arc(c, c, mapR, 0, TAU);
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeStyle = 'rgba(20, 26, 40, 0.95)';
  ctx.stroke();

  // 首领：橙色菱形 + 白边。画在圈线之后（不会被圈线和怪物点压住），玩家之前（玩家永远在最上面）
  for (let i = 0; i + 2 < monsters.length; i += 3) {
    const tier = monsters[i + 2]!;
    if (Math.round(tier) < BOSS_MARKER_MIN_TIER) continue;
    const [px, py] = worldToMinimap(geo, monsters[i]!, monsters[i + 1]!);
    const style = monsterDotStyle(tier);
    const r = style.radius * dpr;
    ctx.beginPath();
    ctx.moveTo(px, py - r * 1.3);
    ctx.lineTo(px + r, py);
    ctx.lineTo(px, py + r * 1.3);
    ctx.lineTo(px - r, py);
    ctx.closePath();
    ctx.fillStyle = style.color;
    ctx.fill();
    ctx.lineWidth = 1.2 * dpr;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  // 其他玩家：红点
  const fighters = data.minimap.fighters;
  for (let i = 0; i + 2 < fighters.length; i += 3) {
    const [px, py] = worldToMinimap(geo, fighters[i]!, fighters[i + 1]!);
    ctx.beginPath();
    ctx.arc(px, py, 3 * dpr, 0, TAU);
    ctx.fillStyle = '#ff3b3b';
    ctx.fill();
    ctx.lineWidth = 1 * dpr;
    ctx.strokeStyle = '#2a0000';
    ctx.stroke();
  }

  // 自己：带朝向的箭头（死了画灰色）
  const pts = arrowPoints(geo, data.self.x, data.self.z, data.self.yaw, 7 * dpr);
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  ctx.lineTo(pts[1]![0], pts[1]![1]);
  ctx.lineTo(pts[2]![0], pts[2]![1]);
  ctx.closePath();
  ctx.fillStyle = data.self.alive ? '#4de1ff' : '#8a93a6';
  ctx.fill();
  ctx.lineWidth = 1.4 * dpr;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();
}

export interface MinimapView {
  draw(data: MinimapData): void;
  /** 窗口大小变了之后重新量画布。 */
  refit(): void;
}

/** 在占位元素里创建 canvas 并返回绘制句柄；拿不到 2D 上下文时返回 null（小地图不画，其余 HUD 照常）。 */
export function createMinimapView(host: HTMLElement, devicePixelRatio = 1): MinimapView | null {
  const doc = host.ownerDocument;
  if (!doc) return null;
  const canvas = doc.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  host.replaceChildren(canvas);
  const dpr = Math.min(2, Math.max(1, devicePixelRatio));
  let size = 0;
  const refit = () => {
    const css = Math.min(host.clientWidth, host.clientHeight) || 196;
    size = Math.round(css * dpr);
    if (canvas.width !== size) canvas.width = size;
    if (canvas.height !== size) canvas.height = size;
  };
  refit();
  return {
    refit,
    draw(data) {
      if (size <= 0) refit();
      drawMinimap(ctx, createGeo(size, data.mapRadius, 0, 3 * dpr), data, dpr);
    },
  };
}
