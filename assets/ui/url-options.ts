/**
 * 网址里的调试参数（无界面验收 / 截图用，正式玩法没有入口）：
 *   ?auto=1   → 让 AI 接管 0 号玩家
 *   ?speed=N  → 时间加速 N 倍（限制在 1～16）
 *   ?class=cleaver|bloodpact|gale|mist|auto → 不停在选职业界面，直接选好（auto = 按种子随便分一个）；
 *             玩家在结算界面点过“换职业”以后不再替他选（没人看着的页面除外，见 isUnattended）
 *   ?move=N   → 键盘移动的手感档位（0 经典 / 1 顺滑 / 2 顺滑＋对准；试玩对比用）
 * 局域网对战（不是调试参数，是进对战的入口）：
 *   ?vs=1     → 进房间对战（不带就是单机，什么都不变）
 *   &name=…   → 想用的名字（不写就用上次的；都没有由服务器起）
 *   对战里只认不动规则的参数（versusSearch）：代打、加速、展台、看风景、定种子、量数的暂停一律不发给引擎；
 *   class= 只让卡片先停在那个职业上，不替玩家确认。
 */
import type { ClassId } from '../sim/types.ts';
import { parseShowcaseStage } from '../shared/showcase-message.ts';
import { parseTerrainTour } from '../shared/terrain-tour-message.ts';
import { isClassId } from './class-format.ts';
import { cleanName } from './net-setting.ts';

export interface UrlOptions {
  auto: boolean;
  /** null = 没给或不是数字。 */
  speed: number | null;
  /** null = 没给或不是 0 / 1 / 2。 */
  move: number | null;
}

export const SPEED_MIN = 1;
export const SPEED_MAX = 16;

export function clampSpeed(value: number): number {
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, value));
}

export function parseUrlOptions(search: string): UrlOptions {
  const params = new URLSearchParams(search);
  const rawSpeed = params.get('speed');
  const speed = rawSpeed === null || rawSpeed.trim() === '' ? Number.NaN : Number(rawSpeed);
  const rawMove = params.get('move');
  return {
    move: rawMove === '0' || rawMove === '1' || rawMove === '2' ? Number(rawMove) : null,
    auto: params.get('auto') === '1',
    speed: Number.isFinite(speed) ? clampSpeed(speed) : null,
  };
}

/** 没人看着的页面：AI 代打、展台、看风景。这些不能卡在任何要人点的界面上。 */
export function isUnattended(search: string): boolean {
  return parseUrlOptions(search).auto || parseShowcaseStage(search) > 0 || parseTerrainTour(search) >= 0;
}

/**
 * 选职业界面要不要跳过、跳过时选哪个；null = 照常停下来让玩家选。
 * 没写 class、但写了 auto=1 / showcase / tour 的一律当 class=auto：无界面截图和 AI 代打不能卡在选职业界面。
 */
export function parseClassOption(search: string): ClassId | 'auto' | null {
  const raw = new URLSearchParams(search).get('class');
  if (raw === 'auto' || isClassId(raw)) return raw;
  return isUnattended(search) ? 'auto' : null;
}

/** 是不是局域网对战的页面（网址带 vs=1）。 */
export function isVersus(search: string): boolean {
  return new URLSearchParams(search).get('vs') === '1';
}

/** 对战里还认的网址参数：进房间用的三个，加上只改自己这块屏幕的两个（手感档位、地表细节）。 */
export const VERSUS_PARAMS: readonly string[] = ['vs', 'name', 'class', 'move', 'ground'];

/**
 * 对战页面的网址只留 VERSUS_PARAMS 里的参数，其余全部丢掉：以后新加的调试参数默认也进不了对战。
 * 返回的还是 "?a=1&b=2" 的样子（一个都不剩是空串），可以原样交给各个解析函数。
 */
export function versusSearch(search: string): string {
  const kept = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(search)) if (VERSUS_PARAMS.includes(key)) kept.append(key, value);
  const text = kept.toString();
  return text === '' ? '' : `?${text}`;
}

/** 对战里网址写的名字（收拾过的，见 cleanName）；没写为空串。 */
export function parseNameOption(search: string): string {
  return cleanName(new URLSearchParams(search).get('name'));
}

/** 对战里网址写的职业：只用来让卡片先停在它上面；没写、写的是 auto 或不认识的为 null。 */
export function parseClassCard(search: string): ClassId | null {
  const raw = new URLSearchParams(search).get('class');
  return isClassId(raw) ? raw : null;
}
