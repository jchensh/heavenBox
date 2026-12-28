/** 对比地表细节的页面开关（../ground-detail-sink.ts）：只认和网址参数一样的写法，写错的不发。 */
import { expect, it } from 'vitest';
import { GROUND_DETAIL_GLOBAL, installGroundDetailSwitch } from '../ground-detail-sink.ts';

it('挂上以后：old / 0～1 的数发出对应的消息并返回 true；写错的不发、返回 false', () => {
  const page: Record<string, unknown> = {}, sent: unknown[] = [];
  expect(GROUND_DETAIL_GLOBAL).toBe('__brGroundDetail');
  installGroundDetailSwitch((message) => void sent.push(message), page);
  const call = page[GROUND_DETAIL_GLOBAL] as (value: unknown) => boolean;
  expect(call('old')).toBe(true);
  expect(call(1)).toBe(true);
  expect(call('0.5')).toBe(true);
  expect(call('new')).toBe(false);
  expect(call(7)).toBe(false);
  expect(sent).toEqual([
    { type: 'br-debug', kind: 'ground-detail', strength: 1, old: true },
    { type: 'br-debug', kind: 'ground-detail', strength: 1 },
    { type: 'br-debug', kind: 'ground-detail', strength: 0.5 },
  ]);
});
