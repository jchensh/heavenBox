/**
 * 小地图的地形底图：河、湖、桥、路、岩坎、高低明暗画成的一张小图，由引擎算好、整张发给 HUD 一次。
 * 地形是规则层的东西，HUD 不直接读规则层（见 CLAUDE.md 的架构一节），所以走消息：HUD 建好小地图以后要一次，引擎回一次；每局地形都一样，不用重发。
 */
export interface MinimapTerrainRequest {
  type: 'br-minimap';
  kind: 'request';
}

export interface MinimapTerrainImage {
  type: 'br-minimap';
  kind: 'terrain';
  /** 边长（像素，正方形）；正好盖住整张地图，北朝上、+X 在左。 */
  size: number;
  /** RGBA，size × size × 4 个字节；地图圆以外是透明的。 */
  pixels: Uint8ClampedArray;
}

const kindOf = (data: unknown): unknown => (typeof data === 'object' && data !== null && (data as { type?: unknown }).type === 'br-minimap' ? (data as { kind?: unknown }).kind : undefined);

export const isMinimapTerrainRequest = (data: unknown): data is MinimapTerrainRequest => kindOf(data) === 'request';

export function isMinimapTerrainImage(data: unknown): data is MinimapTerrainImage {
  if (kindOf(data) !== 'terrain') return false;
  const { size, pixels } = data as { size?: unknown; pixels?: unknown };
  return typeof size === 'number' && Number.isInteger(size) && size > 0 && pixels instanceof Uint8ClampedArray && pixels.length === size * size * 4;
}
