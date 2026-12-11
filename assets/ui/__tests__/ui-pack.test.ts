/**
 * Pack 身份：forge.json#roots.frontend 的 GUID 是由 packageId + 输出键算出来的，改了任何一个界面就挂不上。
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import uiPack, { HUD_UI_GUID } from '../ui.pack.ts';

/** UUIDv5(namespace, name)，和引擎从 packageId + 输出键推导 GUID 的规则一致。 */
function uuidV5(namespace: string, name: string): string {
  const ns = Buffer.from(namespace.replace(/-/g, ''), 'hex');
  const h = createHash('sha1').update(Buffer.concat([ns, Buffer.from(name, 'utf8')])).digest().subarray(0, 16);
  h[6] = (h[6]! & 0x0f) | 0x50;
  h[8] = (h[8]! & 0x3f) | 0x80;
  const x = h.toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

const forge = JSON.parse(readFileSync(new URL('../../../forge.json', import.meta.url), 'utf8')) as { roots: { frontend: string } };

describe('UI Pack 身份', () => {
  it('packageId 和输出键没变，forge.json#roots.frontend 仍然指向它', async () => {
    expect(Buffer.from(uiPack.packageId as unknown as Uint8Array).toString('hex')).toBe('019fb7ce3d0070008000000000000000');
    expect(uuidV5('019fb7ce-3d00-7000-8000-000000000000', 'plugin/host')).toBe(forge.roots.frontend);
    const built = await uiPack.build({} as never);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(Object.keys(built.value)).toEqual(['plugin/host']);
    expect(built.value['plugin/host']).toMatchObject({
      kind: 'plugin',
      module: { specifier: './ui.pack.ts', export: 'ui' },
      config: { hud: { $asset: HUD_UI_GUID } },
    });
  });
});
