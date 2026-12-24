/**
 * 让 3D 画面画满屏幕的真实像素。引擎默认“网页上 1 个像素画 1 个像素”，系统缩放 125% 时只画了 64%，再拉大铺满，看着发糊（制作人 2026-12-24 定：画满）。
 * 引擎的倍数只能在启动设置里写死（engine-settings.ts 的 CANVAS_PIXEL_RATIO），所以那里写上限，这里按这块屏幕的真实像素封顶；
 * 引擎每帧都重读这两个属性，换显示器、缩放网页、改窗口大小都跟得上。
 */
interface CanvasLike {
  readonly clientWidth: number;
  readonly clientHeight: number;
  setAttribute(name: string, value: string): void;
}

/** 这么大的画布、这样的屏幕像素比，最多画多少像素。 */
export function canvasPixels(width: number, height: number, ratio: number): readonly [number, number] {
  const r = Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
  return [Math.max(1, Math.round(width * r)), Math.max(1, Math.round(height * r))];
}

/** 开始跟着屏幕走；返回停下的函数。win / canvas 缺了什么就什么也不做（测试环境）。 */
export function followScreenPixels(
  canvas: CanvasLike | null | undefined,
  win: { devicePixelRatio?: number; setInterval?: (fn: () => void, ms: number) => unknown; clearInterval?: (id: never) => void },
): () => void {
  if (canvas === null || canvas === undefined || typeof canvas.setAttribute !== 'function') return () => {};
  let last = '';
  const apply = (): void => {
    const [w, h] = canvasPixels(canvas.clientWidth, canvas.clientHeight, win.devicePixelRatio ?? 1);
    const key = `${w}x${h}`;
    if (key === last) return;
    last = key;
    canvas.setAttribute('data-forgeax-render-width-limit', String(w));
    canvas.setAttribute('data-forgeax-render-height-limit', String(h));
  };
  apply();
  // 换显示器时浏览器不一定发 resize，所以每半秒看一眼；没变就什么也不写。
  const timer = win.setInterval?.(apply, 500);
  return () => {
    if (timer !== undefined) win.clearInterval?.(timer as never);
  };
}
