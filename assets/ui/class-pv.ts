/**
 * 选职业卡片里的 PV 短片：同一时刻只有一张在播，其余停在静态立绘上。
 *  - 片子是 art/pv-<职业>.webm（VP9、没有声音），首帧和卡片上的立绘对得上，所以“立绘 → 片子”是淡进去的，不跳。
 *    它盖在立绘上面，真的放出画面了才显出来（类名 live 加在 .pick-art 上）；没取完、解不了、被浏览器拦下时，看到的一直是立绘。
 *  - 先取要播的那段，放起来了再在后台取另外三段，换职业时就不用等。
 *  - open() 到 close() 是一次；close() 把视频元素、地址、没取完的请求全部收掉，一个不留。
 *    反复“换职业”不会越开越多，对局里也没有视频占着显卡。
 *  - 系统开了“减少动态效果”：片子连取都不取。
 * 只管播放；哪张该播由 class-select-view.ts 定，片子从哪来见 class-pv-source.ts。
 */
import { CLASS_IDS, CLASSES } from '../sim/config.ts';
import type { ClassId } from '../sim/types.ts';
import { makeEl } from './dom-util.ts';

/** 片子的来源（测试里换成假的）。 */
export interface ClassPvSource {
  /** 取一段片子，给出能放的地址；取不到就抛错。signal 断了表示不要了。 */
  load(id: ClassId, signal: AbortSignal): Promise<string>;
  /** 地址用完归还。 */
  release(url: string): void;
  /** 系统是不是开了“减少动态效果”。 */
  reducedMotion(): boolean;
}

export interface ClassPv {
  /** 选职业界面打开了。 */
  open(): void;
  /** 先取好，不播（加载画面还盖着的时候）。 */
  cue(id: ClassId): void;
  /** 从头播这一张，别的都停下（已经在播这张就不打断）。 */
  play(id: ClassId): void;
  /** 选好了、等开打：定格。 */
  hold(): void;
  /** 界面收起：全部停掉、释放。 */
  close(): void;
}

export const PV_MIME = 'video/webm; codecs="vp9"';

interface Reel {
  readonly video: HTMLVideoElement;
  url: string | null;
  /** failed = 这次打开不再试，下次打开重来。 */
  state: 'loading' | 'ready' | 'failed';
}

export function createClassPv(art: (id: ClassId) => HTMLElement, source: ClassPvSource | undefined): ClassPv {
  let session: AbortController | null = null;
  let current: ClassId | null = null;
  let held = false;
  const reels = new Map<ClassId, Reel>();

  const drop = (reel: Reel) => {
    const { video } = reel;
    video.pause();
    // 光摘掉元素不够：去掉地址再 load() 一次，浏览器才会当场放掉解码器。
    video.removeAttribute('src');
    video.load();
    video.remove();
    if (reel.url !== null) source?.release(reel.url);
    reel.url = null;
  };
  const fail = (id: ClassId, reel: Reel, why: unknown) => {
    if (reels.get(id) !== reel || reel.state === 'failed') return;
    reel.state = 'failed';
    art(id).classList.remove('live');
    drop(reel);
    console.warn(`[pick] ${CLASSES[id].name}的短片放不了，用静态立绘：`, why);
    preload();
  };
  const start = (id: ClassId, reel: Reel) => {
    if (held || current !== id || reel.state !== 'ready') return;
    if (reel.video.currentTime !== 0) reel.video.currentTime = 0;
    // 还没放起来就被暂停（换得快）时浏览器会报 AbortError，那不算坏。
    Promise.resolve(reel.video.play()).catch((e: unknown) => {
      if ((e as { name?: string } | null)?.name !== 'AbortError') fail(id, reel, e);
    });
  };
  const load = (id: ClassId): Reel => {
    const known = reels.get(id);
    if (known) return known;
    const signal = session!.signal;
    const video = makeEl(art(id), 'video', 'pick-video') as HTMLVideoElement;
    const reel: Reel = { video, url: null, state: 'loading' };
    reels.set(id, reel);
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.disablePictureInPicture = true;
    video.setAttribute('tabindex', '-1');
    if (video.canPlayType(PV_MIME) === '') {
      fail(id, reel, '浏览器不认 WebM / VP9');
      return reel;
    }
    video.addEventListener('playing', () => {
      if (!signal.aborted && current === id && !held) {
        art(id).classList.add('live');
        preload();
      }
    });
    video.addEventListener('error', () => {
      if (!signal.aborted) fail(id, reel, video.error?.message || '解码失败');
    });
    source!.load(id, signal).then((url) => {
      if (signal.aborted || reel.state !== 'loading') {
        source!.release(url);
        return;
      }
      reel.url = url;
      reel.state = 'ready';
      video.src = url;
      art(id).append(video);
      start(id, reel);
    }, (e: unknown) => {
      if (!signal.aborted) fail(id, reel, e);
    });
    return reel;
  };
  /** 一段一段地在后台取剩下的。 */
  const preload = () => {
    if (session === null || held || [...reels.values()].some((r) => r.state === 'loading')) return;
    const next = CLASS_IDS.find((id) => !reels.has(id));
    if (next !== undefined) load(next);
  };

  return {
    open() {
      if (session !== null || source === undefined || source.reducedMotion()) return;
      session = new AbortController();
      held = false;
      current = null;
    },
    cue(id) {
      if (session !== null && !held) load(id);
    },
    play(id) {
      if (session === null || held || current === id) return;
      current = id;
      for (const [other, reel] of reels) {
        if (other === id) continue;
        art(other).classList.remove('live');
        if (reel.state === 'ready') reel.video.pause();
      }
      start(id, load(id));
    },
    hold() {
      held = true;
      for (const reel of reels.values()) if (reel.state === 'ready') reel.video.pause();
    },
    close() {
      session?.abort();
      session = null;
      current = null;
      for (const [id, reel] of reels) {
        art(id).classList.remove('live');
        if (reel.state !== 'failed') drop(reel);
      }
      reels.clear();
    },
  };
}
