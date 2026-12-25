/** 职业特效的总图（class-ult-sheet.ts）：格子不重叠、和拼图工具写的一样、图和编号对得上；加载、加载不出来、加载到一半就拆，都不漏放。 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLASS_FX_TEXTURE_GUID } from '../../fx/class-fx-guid.ts';
import { CELL_PIXELS, CELLS, setUltSheetSource, SHEET_HEIGHT, SHEET_WIDTH, UltSheet, WRAPPED } from '../class-ult-sheet.ts';
import { createTestAssetRegistry } from './asset-world.ts';
import { memorySheetSource } from './ult-fixtures.ts';

const boxes = Object.entries(CELL_PIXELS) as [keyof typeof CELL_PIXELS, readonly [number, number, number, number]][];
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

afterEach(() => {
  setUltSheetSource(null);
  vi.restoreAllMocks();
});

describe('总图', () => {
  it('每一格都在图里、互不重叠；横着能接的几格占满整张图的宽', () => {
    boxes.forEach(([name, [x, y, w, h]], i) => {
      expect([x >= 0, y >= 0, x + w <= SHEET_WIDTH, y + h <= SHEET_HEIGHT], name).toEqual([true, true, true, true]);
      for (const [other, [ox, oy, ow, oh]] of boxes.slice(i + 1)) expect(x < ox + ow && ox < x + w && y < oy + oh && oy < y + h, `${name} 和 ${other}`).toBe(false);
      expect(CELLS[name].u0).toBeLessThan(CELLS[name].u1);
    });
    for (const name of WRAPPED) expect([CELLS[name].u0, CELLS[name].u1]).toEqual([0, 1]);
  });

  it('拼图工具里的格子位置和这里一字不差', () => {
    const tool = readFileSync('tools/class-fx-sheet.py', 'utf8'), found: Record<string, number[]> = {};
    for (const [, name, box] of tool.matchAll(/'(\w+)': \((\d+, \d+, \d+, \d+)\)/g)) found[name!] = box!.split(', ').map(Number);
    expect(found).toEqual(Object.fromEntries(boxes.map(([name, box]) => [name, [...box]])));
  });

  it('图的大小、编号和导入设置：线性（灰度是倍数，不是颜色）、不压缩、有逐级缩小的图', () => {
    const png = readFileSync('assets/fx/class-fx.png');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([SHEET_WIDTH, SHEET_HEIGHT]);
    const meta = JSON.parse(readFileSync('assets/fx/class-fx.png.meta.json', 'utf8')) as { importSettings: object; subAssets: { guid: string }[] };
    expect(meta.subAssets.map((s) => s.guid)).toEqual([CLASS_FX_TEXTURE_GUID]);
    expect(meta.importSettings).toMatchObject({ colorSpace: 'linear', mipmap: true, compressionMode: 'none' });
  });
});

describe('加载', () => {
  it('加载好了给 1 个材质；重复叫 load 只加载一次；拆掉以后句柄全还', async () => {
    const assets = createTestAssetRegistry(), source = vi.fn(memorySheetSource);
    setUltSheetSource(source);
    const sheet = new UltSheet(assets);
    expect([sheet.count, sheet.material]).toEqual([0, null]);
    sheet.load();
    sheet.load();
    await settle();
    expect([source.mock.calls.length, sheet.count]).toEqual([1, 1]);
    const { material } = sheet;
    expect(assets.validate(material!).ok).toBe(true);
    sheet.dispose();
    expect([sheet.count, assets.validate(material!).ok]).toEqual([0, false]);
    assets.dispose();
  });

  it('加载不出来：不报错，控制台留一行，没有材质', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {}), assets = createTestAssetRegistry();
    for (const source of [async () => ({ ok: false as const, error: { code: 'nope' } }), async () => Promise.reject(new Error('断了'))]) {
      setUltSheetSource(source);
      const sheet = new UltSheet(assets);
      sheet.load();
      await settle();
      expect(sheet.count).toBe(0);
      sheet.dispose();
    }
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]![0]).toContain('[fx]');
    assets.dispose();
  });

  it('加载到一半就拆：晚到的贴图当场还掉', async () => {
    const assets = createTestAssetRegistry();
    let texture = 0;
    setUltSheetSource(async (a) => {
      const got = await memorySheetSource(a);
      if (got.ok) texture = got.value;
      return got;
    });
    const sheet = new UltSheet(assets);
    sheet.load();
    sheet.dispose();
    await settle();
    expect([sheet.count, texture > 0, assets.validate(texture as never).ok]).toEqual([0, true, false]);
    assets.dispose();
  });
});
