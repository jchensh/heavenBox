/** 古龙的四种动静从根插件发到 HUD（br-impact）：用展台第 15 档（古龙全套动作）走一轮。 */
import { afterEach, expect, it, vi } from 'vitest';
import { IMPACT_KINDS, isImpactMessage, type ImpactMessage } from '../../shared/impact-message.ts';
import { DRAGON_STAGE } from '../showcase.ts';
import { installReal, registryOf, releaseRegistries } from './real-session-tools.ts';
import { disposeHarnesses } from './royale-harness.ts';

vi.setConfig({ testTimeout: 180_000 });
afterEach(() => {
  releaseRegistries();
  disposeHarnesses();
});

it('砸地 / 落地 / 怒吼 / 喷火各发各的，喷火每次只发一条，远近在 0～1 之间', async () => {
  const h = await installReal([]);
  h.send({ type: 'br-debug', kind: 'showcase', stage: DRAGON_STAGE, spot: 0 } as never);
  const at: [number, ImpactMessage][] = [];
  let seen = 0;
  for (let f = 0; f < 60 * 26; f += 1) {
    await h.frame(1);
    for (; seen < h.messages.length; seen += 1) {
      const m = h.messages[seen];
      if (isImpactMessage(m)) at.push([f, m]);
    }
  }
  const frames = (kind: string) => at.filter(([, m]) => m.kind === kind).map(([f]) => f);
  console.log(`[古龙的动静] ${IMPACT_KINDS.map((kind) => `${kind} ${frames(kind).length} 次`).join('，')}`);
  for (const kind of IMPACT_KINDS) expect(frames(kind).length, kind).toBeGreaterThan(0);
  // 一次喷火一秒多，两条之间不可能更近。
  frames('breath').forEach((f, i, all) => i > 0 && expect(f - all[i - 1]!).toBeGreaterThan(60));
  for (const [, m] of at) expect(m.near).toBeGreaterThan(0.5);
  expect(registryOf(h).vertexTintFallbacks).toBe(0);
});
