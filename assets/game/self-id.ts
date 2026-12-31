/**
 * “自己”是几号玩家：画面层和发给 HUD 的数据里，凡是要认“哪一个是坐在这台电脑前的人”的地方都问这里，只此一处。
 * 单机永远是 0 号（默认值，什么都不用做）。联机时每台电脑各管一个真人：第 k 台电脑上自己就是 k 号（真人占 0 ～ 人数-1 号），
 * 由接对局的那一层在【新的一局开始之前】调 setSelfId 改过来。
 *
 * 只能在两局之间换：镜头、HUD、打击感这些每帧 / 每个事件现问，换完立刻跟上；
 * 少数“建的时候就定下来”的东西（主角模型的提亮、背饰的提亮）各自记着是按几号建的，下一帧发现对不上就自己重建，不用另外通知
 * （见 model-hero-layer.ts 的 Hero.own、class-view.ts 的 Back.own）。对局打到一半换人不在考虑之内。
 *
 * 只管画面和 HUD，不碰规则：谁是真人、谁的输入给谁，由规则层的 humanCount 和 stepMatch 的输入表决定。
 *
 * 【一个进程只能有一个“自己”】这个号是整个进程共用的一个数，不分是哪个根插件问的。
 * 单机、一个浏览器页面一个玩家、服务器（不加载 assets/game）都只有一个自己，够用；
 * 但在同一个进程里装两个“客户端”（比如一个测试里同时算 0 号和 1 号玩家的画面 / HUD）是做不到的：给第二个设了号，第一个也跟着变。
 * 真要那样测，每个客户端各开一个进程 / worker；或者到时候把这个号改成由根插件自己拿着、往下传给各画面模块
 * （self-id.test.ts 的“一个进程只有一个自己”那一条钉着现在的行为，改的时候一起改）。
 */
import { FIGHTER_COUNT } from '../sim/config.ts';

let id = 0;

/** 自己是几号玩家（默认 0）。 */
export function selfId(): number {
  return id;
}

/** 改成 next 号（0 ～ 人数-1 的整数，否则报错）。只在两局之间调。 */
export function setSelfId(next: number): void {
  if (!Number.isInteger(next) || next < 0 || next >= FIGHTER_COUNT) throw new Error(`自己的玩家编号必须是 0～${FIGHTER_COUNT - 1} 的整数，收到的是 ${String(next)}`);
  id = next;
}
