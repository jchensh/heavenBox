/**
 * 谁能占到“8 个保护名额”，以及每个名额怎么淡入、停一会儿、再淡出（纯逻辑，不碰引擎，按真实秒数推进）。
 *
 * 名额的规矩：
 *  - 0 号名额永远给镜头跟着的那个人；洞开到几成看他被挡了多少（goal），没被挡住就不开——不然他只是从树旁边走过，树也会破一个洞；
 *  - 其余 7 个按调用方排好的先后给（tree-fade.ts：主角正在打的目标 → 正看着的掉落物 → 被挡住的人 → 被挡住的怪，近的优先）；
 *  - 一个名额换人之前必须先淡出到底，不能把洞从一个人身上“跳”到另一个人身上；0 号不能等（镜头已经跟新的人走了），所以把旧的洞挪到空着的名额里去淡完；
 *  - 名额不够时，排在后面的先让：立刻开始淡出，不再多停。
 *
 * 为什么要“停一会儿”：人在树下走动时常常露出来零点几秒又被挡住（实测二十一次里有九次不到 0.3 秒），一露头就把树补回来会一直闪。
 */
import { FADE_SLOT_COUNT } from '../materials/tree-fade-names.ts';
import { FADE_SHAPE, type FadePoint } from './fade-cut.ts';

/** 淡入 / 停留 / 淡出各多少秒。 */
export const FADE_IN_SECONDS = 0.12;
export const FADE_HOLD_SECONDS = 0.25;
export const FADE_OUT_SECONDS = 0.35;

/** 一个要保护的东西（人、怪、地上的散件）。 */
export interface FadeBody {
  /** 认人用的号：同一个东西每帧都要是同一个数（见 tree-fade.ts 的 bodyKey）。 */
  readonly key: number;
  /** 脚底的位置。 */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly height: number;
  /** 洞的半径（米）。 */
  readonly radius: number;
  /** 洞要开到几成，0～1（只有 0 号名额看它；不写 = 开满）。 */
  readonly goal?: number;
}

export interface FadeSlot extends FadePoint {
  /** 现在归谁（-1 = 空着）。 */
  readonly key: number;
  /** 不再需要以后，还要再停多少秒才开始淡出。 */
  readonly hold: number;
}
type Slot = { -readonly [K in keyof FadeSlot]: FadeSlot[K] };

const FREE = -1;

function seat(slot: Slot, body: FadeBody): void {
  slot.key = body.key;
  slot.x = body.x;
  slot.y = body.y + body.height / 2;
  slot.z = body.z;
  slot.radius = body.radius;
  slot.floorY = body.y + FADE_SHAPE.floor;
}

export class FadeTargets {
  private readonly seats: Slot[] = Array.from({ length: FADE_SLOT_COUNT }, () => ({ key: FREE, x: 0, y: 0, z: 0, radius: 0, floorY: 0, strength: 0, hold: 0 }));
  private readonly wanted = new Array<boolean>(FADE_SLOT_COUNT).fill(false);

  /** 8 个名额，下标就是材质参数里的那个号。strength = 0 的不起作用。 */
  get slots(): readonly FadeSlot[] {
    return this.seats;
  }

  /** 这个东西现在占着 1～7 号里的哪个名额（没占返回 -1）。调用方排先后时给老住户一点便宜，免得两只怪离得差不多时来回抢。 */
  seatOf(key: number): number {
    for (let i = 1; i < this.seats.length; i += 1) if (this.seats[i]!.key === key) return i;
    return -1;
  }

  /** 全部清空（新的一局）。 */
  reset(): void {
    for (const slot of this.seats) this.vacate(slot);
  }

  private vacate(slot: Slot): void {
    slot.key = FREE;
    slot.strength = 0;
    slot.hold = 0;
  }

  /** 不再需要（或不需要开那么大）的洞：先停够 hold 秒，再淡出到 floor 为止。 */
  private sink(slot: Slot, step: number, floor: number): void {
    // 停完剩下的那一点时间接着算进淡出：不然同样的一段时间，帧率高低不同，淡完的时刻会差出一帧以上。
    const over = step - slot.hold;
    slot.hold = Math.max(0, slot.hold - step);
    if (over > 0) slot.strength = Math.max(floor, slot.strength - over / FADE_OUT_SECONDS);
  }

  /** 镜头换了人：旧的洞带着现在的进度挪到 1～7 号里的一个空位，马上开始淡出。七个全占着时没地方挪，只好直接收掉（要同时有七个人被挡住，极少见）。 */
  private handOver(first: Slot): void {
    if (first.key !== FREE && first.strength > 0) {
      const at = this.seatOf(first.key);
      const slot = at > 0 ? this.seats[at]! : this.seats.find((each, i) => i > 0 && each.key === FREE);
      if (slot !== undefined) Object.assign(slot, first, { strength: Math.max(slot.strength, first.strength), hold: 0 });
    }
    this.vacate(first);
  }

  /**
   * 推进一帧。
   *  - primary = 镜头跟着的那个人；bodies 的前 count 个 = 其余想要名额的，已经按先后排好、没有重复；
   *  - locate = 查一个不再想要名额的东西现在在哪（正在淡出的洞要继续跟着他走）；查不到返回 null，洞就停在原地；
   *  - snap = 镜头这一帧是跳过去的（开局、重开、展台）：不播淡入淡出，直接到位。
   */
  update(dt: number, snap: boolean, primary: FadeBody, bodies: readonly FadeBody[], count: number, locate: (key: number) => FadeBody | null): void {
    const { seats, wanted } = this;
    const step = Math.max(0, dt);

    const first = seats[0]!;
    // 观战换了人：洞在新的人身上重新淡入，旧的那个挪开去淡完。
    if (first.key !== primary.key) this.handOver(first);
    seat(first, primary);
    const goal = primary.goal ?? 1;
    if (snap) first.strength = goal;
    if (goal >= first.strength) {
      first.hold = goal > 0 ? FADE_HOLD_SECONDS : 0;
      first.strength = Math.min(goal, first.strength + step / FADE_IN_SECONDS);
    } else this.sink(first, step, goal);

    if (snap) for (let i = 1; i < seats.length; i += 1) this.vacate(seats[i]!);
    wanted.fill(false);
    const admitted = Math.min(count, seats.length - 1);
    // 先认老住户：已经占着名额的留在原来的号上。
    for (let b = 0; b < admitted; b += 1) {
      const at = this.seatOf(bodies[b]!.key);
      if (at < 0) continue;
      wanted[at] = true;
      seat(seats[at]!, bodies[b]!);
    }
    // 再给新来的找空号。没有空号就等：这时一定有人没排进前 7（或已经不需要了），让他们马上淡出，淡完就有了。
    let crowded = false;
    for (let b = 0; b < admitted && !crowded; b += 1) {
      if (this.seatOf(bodies[b]!.key) >= 0) continue;
      const free = seats.findIndex((slot, i) => i > 0 && slot.key === FREE);
      crowded = free < 0;
      if (crowded) break;
      wanted[free] = true;
      seat(seats[free]!, bodies[b]!);
    }

    for (let i = 1; i < seats.length; i += 1) {
      const slot = seats[i]!;
      if (slot.key === FREE) continue;
      if (wanted[i]) {
        slot.hold = FADE_HOLD_SECONDS;
        slot.strength = snap ? 1 : Math.min(1, slot.strength + step / FADE_IN_SECONDS);
        continue;
      }
      const body = locate(slot.key);
      if (body !== null) seat(slot, body);
      if (crowded) slot.hold = 0;
      this.sink(slot, step, 0);
      if (slot.strength <= 1e-9) this.vacate(slot);
    }
  }
}
