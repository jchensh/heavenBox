/**
 * 右上角圆形小地图（canvas 2D）。canvas 由 JS 运行时创建（UI 校验不允许在 .ui.html 里写 <canvas>）。
 *
 * 坐标换算（纯函数，有单元测试）：
 *  - 模拟的朝向：yaw = 0 朝 +Z，前方向量 = (sin yaw, cos yaw)；引擎是右手系、+Y 朝上，
 *    所以面朝 +Z 时屏幕右边是 -X：右方向量 = (-cos yaw, sin yaw)。
 *  - 小地图“上方”对应 heading 这个朝向（默认 0 = +Z 朝上，固定不转；传 cameraYaw 就是跟着镜头转）。
 *    这样小地图上的左右和玩家在画面里看到的左右一致。
 */
import { RARITY_COLORS } from '../sim/config.ts';
import type { HudState } from '../shared/royale-protocol.ts';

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

/** 怪物点的样式（下标 = 档位 - 1）：越强越大、越醒目。 */
export const MONSTER_DOT_STYLE: readonly { radius: number; color: string }[] = [
  { radius: 1.2, color: '#9fb38a' },
  { radius: 1.8, color: '#ffb347' },
  { radius: 2.6, color: '#ff7a2f' },
  { radius: 5, color: '#ff4fc8' },
];

export function monsterDotStyle(tier: number): { radius: number; color: string } {
  const i = Math.min(MONSTER_DOT_STYLE.length, Math.max(1, Math.round(tier))) - 1;
  return MONSTER_DOT_STYLE[i]!;
}

export type MinimapData = Pick<HudState, 'mapRadius' | 'circle' | 'minimap'> & {
  self: Pick<HudState['self'], 'x' | 'z' | 'yaw' | 'alive'>;
};

const TAU = Math.PI * 2;

/** 把一帧状态画到 canvas 上。dpr = 设备像素比（只影响线宽和点的大小）。 */
export function drawMinimap(ctx: CanvasRenderingContext2D, geo: MinimapGeo, data: MinimapData, dpr = 1): void {
  const { size } = geo;
  const s = minimapScale(geo);
  const c = size / 2;
  const mapR = geo.mapRadius * s;
  const circle = data.circle;
  const [ccx, ccy] = worldToMinimap(geo, circle.cx, circle.cz);

  ctx.clearRect(0, 0, size, size);

  // 地面
  ctx.beginPath();
  ctx.arc(c, c, mapR, 0, TAU);
  ctx.fillStyle = '#2c4a34';
  ctx.fill();

  // 毒圈区域：地图圆减去安全区（evenodd 挖洞）
  const safeR = Math.max(0, Math.min(geo.mapRadius, circle.radius)) * s;
  ctx.beginPath();
  ctx.arc(c, c, mapR, 0, TAU);
  if (safeR > 0.5) ctx.arc(ccx, ccy, safeR, 0, TAU);
  ctx.fillStyle = 'rgba(190, 40, 160, 0.5)';
  ctx.fill('evenodd');

  // 掉落物：品质色小方块
  const loot = data.minimap.loot;
  for (let i = 0; i + 2 < loot.length; i += 3) {
    const [px, py] = worldToMinimap(geo, loot[i]!, loot[i + 1]!);
    const h = 1.4 * dpr;
    ctx.fillStyle = RARITY_COLORS[loot[i + 2]!] ?? RARITY_COLORS[0];
    ctx.fillRect(px - h, py - h, h * 2, h * 2);
  }

  // 怪物：按档位大小 / 颜色；4 档是首领，另画一个菱形标记
  const monsters = data.minimap.monsters;
  for (let i = 0; i + 2 < monsters.length; i += 3) {
    const tier = monsters[i + 2]!;
    const [px, py] = worldToMinimap(geo, monsters[i]!, monsters[i + 1]!);
    const style = monsterDotStyle(tier);
    const r = style.radius * dpr;
    ctx.fillStyle = style.color;
    if (tier >= 4) {
      ctx.beginPath();
      ctx.moveTo(px, py - r * 1.3);
      ctx.lineTo(px + r, py);
      ctx.lineTo(px, py + r * 1.3);
      ctx.lineTo(px - r, py);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1.2 * dpr;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.arc(px, py, r, 0, TAU);
      ctx.fill();
    }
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
