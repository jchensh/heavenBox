/**
 * 数“自己打了这只怪几下”：HUD 的“一刀秒”提示要用（HudEvent 'monster-kill' 的 hits）。
 * 模拟的击杀事件里没有这个数，所以画面层自己从伤害事件里数；只数自己（self-id.ts）打怪物的伤害（普攻和技能都算）。
 */
import type { SimEvent } from '../sim/types.ts';
import { selfId } from './self-id.ts';

export class HitCounter {
  private readonly hits = new Map<number, number>();

  /** 每个模拟事件都喂进来（要在翻译成 HUD 消息之前）。 */
  record(event: SimEvent): void {
    if (event.type !== 'attack') return;
    if (event.attackerKind !== 'fighter' || event.attackerId !== selfId() || event.targetKind !== 'monster') return;
    this.hits.set(event.targetId, (this.hits.get(event.targetId) ?? 0) + 1);
  }

  /** 这只怪到现在吃了自己几次伤害。 */
  count(monsterId: number): number {
    return this.hits.get(monsterId) ?? 0;
  }

  /** 怪死了：取走它的计数（至少算 1 下）。 */
  take(monsterId: number): number {
    const n = this.hits.get(monsterId) ?? 0;
    this.hits.delete(monsterId);
    return Math.max(1, n);
  }

  /** 新的一局。 */
  reset(): void {
    this.hits.clear();
  }
}
