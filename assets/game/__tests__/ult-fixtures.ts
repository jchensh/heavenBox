/** 测试辅助（不是测试文件）：测试里没有资源包，职业特效的总图用一张 4×4 的小图顶替；再按“某一层的第几帧”量画布上画了什么。 */
import type { AssetHandle } from '@forgeax/engine/types';
import type { UltCanvas } from '../class-ult-canvas.ts';
import type { SheetSource } from '../class-ult-sheet.ts';

export const memorySheetSource: SheetSource = async (assets) =>
  assets.create({
    kind: 'texture', shape: { viewDimension: '2d', extent: { width: 4, height: 4 } }, format: 'rgba8unorm', data: new Uint8Array(64).fill(255), colorSpace: 'linear', mips: { kind: 'generate' },
  } as never) as unknown as { ok: true; value: AssetHandle<'texture'> };

export interface Corner {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly alpha: number;
  readonly bright: number;
}
/** 画布上这一帧的每个角（相对人站的地方）。 */
export function corners(c: UltCanvas): Corner[] {
  return Array.from({ length: c.quads * 4 }, (_, i) => ({
    x: c.positions[i * 3]!, y: c.positions[i * 3 + 1]!, z: c.positions[i * 3 + 2]!, alpha: c.colors[i * 4 + 3]!, bright: Math.max(c.colors[i * 4]!, c.colors[i * 4 + 1]!, c.colors[i * 4 + 2]!),
  }));
}
