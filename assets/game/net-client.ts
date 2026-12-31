/**
 * 局域网对战，浏览器这一头的“连接”：在引擎那个线程里开一条 WebSocket，接到会话（assets/net/net-session.ts）上。
 * 会话是一台不碰网络的状态机；这里就是它说的“连接的主人”：
 *   连上了 → session.opened()；收到一段文字 → session.receive()；断了 → session.closed(原因码)；会话要发什么，从这条连接发出去。
 *
 * 重连靠接对局的那一层（net-driver.ts）每个固定步调一次 update()：这里看一眼表，该重连就重连。
 *
 * 【报平安不靠画面帧】页面被切走（切标签页、最小化、被别的窗口完全盖住）时引擎不走帧，update() 就没人调了；
 * 可是服务器 10 秒听不到这个人说话就当他掉线（在房间里直接请出去，对局里让电脑接管）。所以这里另开一个半秒一次的定时器
 * （引擎线程里的定时器不受页面隐藏影响），只做两件事：
 *  - 让会话照常发 ping、查“5 秒没动静”（session.update()）。要不要断开重连不在这里做，等画面帧回来由 update() 做；
 *  - 画面帧停了半秒以上：替玩家发一条“什么都不按”的操作，让自己的角色站住。不发的话服务器会照他切走前的方向一直走下去。
 *    例外：自己的对比窗口开着（照复制品看）时先不发——窗口开着人本来就不动；而这条“什么都不按”在服务器眼里等于“松过手了”，
 *    按着方向键开的窗口本来不会被自己关掉，发了它，画面卡一下以后还按着的方向键就会把窗口关掉。停了 3 秒以上（WINDOW_REST_STALL_MS，
 *    那就不是卡一下、是真的切走了）照发：窗口要是在这期间被别人拿空而关了，人不能照着切走前的方向一直走下去。
 * 切走期间服务器发来的补丁照常进会话的队列，回来以后由接对局的那一层一口气追上（见 net-session.ts）。
 *
 * 【重连】连接断了、或者会话说“该重连了”（5 秒没动静、补丁打不上……）：过 1 秒再连，再不行 2、4、8 秒，之后一直 8 秒一次；
 * 进了房间以后重新从 1 秒算。被拒（session.phase 是 refused：版本不对、房间满了、被另一个窗口顶掉……）以后不再连。
 * 换了新连接以后，旧连接上迟到的消息和“断了”都不再转给会话。
 * 例外：会话说“只是要一份新底稿”（session.wantsFreshBase：页面被切走一分钟以上，手里的补丁攒得太多）——连接本身是好的，
 * 这时不等那 1 秒，而且先开新连接、旧的留着，等新连接进了门（服务器已经把这个人换到新连接上）才放开旧的。
 * 这样服务器那头这个人一直连着：电脑不会替他打，别人也看不到“掉线了”。
 *
 * 【握手一直被拒】状态页说这里有对战服务（vs: true），连接却连着几次都没连上（HANDSHAKE_HINT_AFTER 次）：最常见的原因是
 * 打开网页用的名字服务器不认（公司内网给这台电脑起的长域名、经过代理——服务器只认它自己的地址、电脑名和 localhost，
 * 见 tools/play-host.mjs；握手被拒的原因浏览器不给网页看），或者没报到的连接太多。照常重连，但界面上要有一句话（LINK_HINT_TEXT），
 * 不能一直只是“正在进房间…”。
 *
 * 【这个地址根本没有对战服务】（比如开发预览、同事自己电脑上解压的单机包）：
 *  - 这个线程里没有 WebSocket、或者认不出页面是从哪个地址来的：当场报“进不去”；
 *  - 第一次连就没连上：去问一次 /__play（试玩服务的状态页）。它答了、而且没说 vs: true = 这里没有对战服务，报“进不去”；
 *    问不到（没有 fetch、网络不通、服务正在重启）就照常一直重连，界面上是“正在进房间”。
 *  “进不去”是在本地给会话递一条和服务器发的一样的 refuse，所以界面上和被服务器拒绝是同一个样子，只是那句话不同。
 *
 * 【口令】服务器给的口令记在会话里（内存），页面开着的时候断线重连靠它认回自己的座位。引擎线程里没有存东西的地方，
 * 所以口令由根插件交给页面（HUD）存进 sessionStorage（按标签页存），刷新页面以后 HUD 的 net-join 把它带回来（options.token），
 * 对局中刷新一下还是自己那个座位。
 *
 * 【地址】ws(s)://<页面的主机>/__vs。引擎线程可能是从 blob: 地址起的（那时 location.host 是空的），所以先看 location 的
 * protocol / host，不行再看 origin，再不行从 blob:http(s)://… 里拆。
 */
import type { FighterInput } from '../sim/types.ts';
import { createSession, type Session, type SessionOptions } from '../net/net-session.ts';

/** 对战服务挂在哪个路径上。 */
export const NET_PATH = '/__vs';
/** 试玩服务的状态页（JSON；有对战服务时带 vs: true）。 */
export const PLAY_INFO_PATH = '/__play';
/** 第几次重连等多久（毫秒）；用完了一直按最后一个。 */
export const RECONNECT_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000];
/** 连接发出去这么久还没连上，就当这一次没连上（毫秒）。 */
export const CONNECT_TIMEOUT_MS = 5000;
/** “这个地址没有对战服务”时 session.refusedReason 是这个词，界面上是下面那句话。 */
export const REFUSED_NO_SERVICE = 'no-service';
export const NO_SERVICE_TEXT = '这个地址没有对战服务';
/**
 * 报平安的定时器多久响一次（毫秒）。比“每秒一次 ping”密一倍：定时器和 ping 的间隔一样长的话，
 * 定时器早响几毫秒那一次就会因为“还不到一秒”而不发，变成两秒才一条。
 */
export const HEARTBEAT_MS = 500;
/** 这么久没人调 update()（毫秒）= 画面帧停了（页面被切走了）。 */
export const FRAME_STALL_MS = 500;
/** 自己的对比窗口开着的时候，画面帧停了这么久（毫秒）才替玩家发“站住”（见文件开头）。 */
export const WINDOW_REST_STALL_MS = 3000;
/** 状态页说有对战服务、连接却连着这么多次都没连上：给界面一句说明。 */
export const HANDSHAKE_HINT_AFTER = 3;
export const LINK_HINT_TEXT = '一直连不上对战：请用开服务那台电脑的地址打开网页（不要用电脑名、域名或代理），或者过一会儿再试。';
/** 画面帧停了以后替玩家发的那一条：什么都不按，站住。 */
const REST_INPUT: FighterInput = { moveX: 0, moveZ: 0, dash: false, whirlwind: false, interact: false, lootChoice: 'none' };

/** 用到的那一点点 WebSocket 接口（浏览器的 WebSocket 满足它；测试里换成假的）。 */
export interface NetSocket {
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data?: unknown }) => void) | null;
  onclose: ((event: { code?: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  send(text: string): void;
  close(code?: number, reason?: string): void;
}
export type NetSocketClass = new (url: string) => NetSocket;
/** 用到的那一点点 location。 */
export interface NetLocation {
  readonly protocol?: string;
  readonly host?: string;
  readonly origin?: string;
  readonly href?: string;
}
/** 用到的那一点点 fetch：只发 GET，只读状态码和 JSON。 */
export type NetFetch = (url: string) => Promise<{ readonly status?: number; json(): Promise<unknown> }>;
/** 每隔 ms 毫秒叫一次 run；返回的函数用来停掉它。 */
export type NetEvery = (ms: number, run: () => void) => () => void;

/**
 * 连接要用到的外面的东西。正式运行一样都不用给（用引擎线程里的 WebSocket / location / fetch / performance.now）；
 * 测试里换成假的。WebSocket / location / fetch 给 null = 当作没有。
 */
export interface NetEnv {
  readonly WebSocket?: NetSocketClass | null;
  readonly location?: NetLocation | null;
  readonly fetch?: NetFetch | null;
  /** 现在第几毫秒（只要一直往前走）。 */
  readonly now?: () => number;
  /** 报平安用的定时器（见文件开头）。不给就用这个线程的 setInterval；给 null = 不开（那就只在 update() 里报平安）。 */
  readonly every?: NetEvery | null;
  /** 连接上值得留一行记录的事（连不上、断了、为什么重连）。不给就写到控制台，前面带 [vs]。 */
  readonly report?: (text: string) => void;
  /** 会话的几个可调的数（缓冲几步、多久算掉线……），测试用。 */
  readonly session?: Partial<Omit<SessionOptions, 'send' | 'now' | 'name' | 'aspect' | 'build'>>;
}

export interface NetClientOptions extends NetEnv {
  /** 想叫的名字、窗口的宽 ÷ 高、成品的版本号：HUD 的 net-join 带来的那三样。 */
  readonly name: string;
  readonly aspect: number;
  readonly build: string;
  /** 页面存着的上一次的口令（刷新页面后认回座位用）；没有就不给。 */
  readonly token?: string;
}

export interface NetClient {
  readonly session: Session;
  /** 连到哪（ws:// 或 wss:// 的完整地址）；认不出地址是 null。 */
  readonly url: string | null;
  /** 一共开过几条连接（含没连上的）。 */
  readonly attempts: number;
  /** 每个固定步调一次：会话的 update()，该断开重连就断开，到点了就再连。 */
  update(): void;
  /** 关掉连接，以后也不再连（页面要拆的时候）。 */
  close(): void;
}

const HTTP_ORIGIN = /^(https?:)\/\/([^/?#]+)/;

function originParts(text: unknown): { protocol: string; host: string } | null {
  const hit = typeof text === 'string' ? HTTP_ORIGIN.exec(text) : null;
  return hit === null ? null : { protocol: hit[1]!, host: hit[2]! };
}

/**
 * 对战服务和状态页的地址；认不出页面是从哪来的返回 null。
 * scopeOrigin = 线程自己的 origin（globalThis.origin），location 里拆不出来时再看它。
 */
export function serviceUrls(location: NetLocation | null | undefined, scopeOrigin?: unknown): { ws: string; info: string } | null {
  let at: { protocol: string; host: string } | null = null;
  if (location !== null && location !== undefined) {
    const { protocol, host, href } = location;
    if ((protocol === 'http:' || protocol === 'https:') && typeof host === 'string' && host !== '') at = { protocol, host };
    at ??= originParts(location.origin);
    if (at === null && typeof href === 'string' && href.startsWith('blob:')) at = originParts(href.slice(5));
  }
  at ??= originParts(scopeOrigin);
  if (at === null) return null;
  return { ws: `${at.protocol === 'https:' ? 'wss://' : 'ws://'}${at.host}${NET_PATH}`, info: `${at.protocol}//${at.host}${PLAY_INFO_PATH}` };
}

interface Scope {
  WebSocket?: unknown;
  location?: unknown;
  origin?: unknown;
  fetch?: unknown;
  performance?: { now?: () => number };
  setInterval?: unknown;
  clearInterval?: unknown;
}

/** 这个线程自己的定时器；没有（或者停不掉）返回 null。 */
function scopeEvery(scope: Scope): NetEvery | null {
  const set = scope.setInterval, clear = scope.clearInterval;
  if (typeof set !== 'function' || typeof clear !== 'function') return null;
  return (ms, run) => {
    const handle: unknown = (set as (run: () => void, ms: number) => unknown)(run, ms);
    // Node（测试、无界面工具）里别让它拦着进程退出；浏览器里没有这个方法。
    (handle as { unref?: () => void } | null)?.unref?.();
    return () => void (clear as (handle: unknown) => void)(handle);
  };
}

/** 建会话和连接，并马上开第一条连接。 */
export function createNetClient(options: NetClientOptions): NetClient {
  const scope = globalThis as unknown as Scope;
  const Socket: NetSocketClass | null =
    options.WebSocket !== undefined ? options.WebSocket : typeof scope.WebSocket === 'function' ? (scope.WebSocket as NetSocketClass) : null;
  const urls =
    options.location !== undefined
      ? serviceUrls(options.location)
      : serviceUrls(typeof scope.location === 'object' ? (scope.location as NetLocation | null) : null, scope.origin);
  const fetchInfo: NetFetch | null =
    options.fetch !== undefined
      ? options.fetch
      : typeof scope.fetch === 'function'
        ? (url) => (scope.fetch as (url: string, init: { cache: string }) => ReturnType<NetFetch>)(url, { cache: 'no-store' })
        : null;
  const now = options.now ?? (() => (typeof scope.performance?.now === 'function' ? scope.performance.now() : Date.now()));
  const report = options.report ?? ((text: string) => console.info(`[vs] ${text}`));
  const every: NetEvery | null = options.every !== undefined ? options.every : scopeEvery(scope);

  /** 现在用的那条连接；null = 没有（在等下一次重连，或者不再连了）。 */
  let socket: NetSocket | null = null;
  /** 换连接时先留着的旧连接（见文件开头“只是要一份新底稿”）：新连接进了门、或者没连上，才关它。它再报什么都不理。 */
  let stale: NetSocket | null = null;
  /** 现在这条连接连上了。 */
  let isOpen = false;
  /** 现在这条连接是什么时候发出去的。 */
  let startedAt = 0;
  /** 有哪一条连接连上过。 */
  let everOpened = false;
  /** 不再连了（被拒了 / close() 了）。 */
  let stopped = false;
  /** 什么时候开下一条连接；null = 不用（连着，或者不再连了）。 */
  let retryAt: number | null = null;
  /** 进房间以后（或者从一开始）已经重连过几次：决定下一次等多久。 */
  let tries = 0;
  let attempts = 0;
  /** /__play 问过了（只问一次）；它说这里有对战服务。 */
  let asked = false;
  let serviceHasVersus = false;
  /** 从来没连上过，已经连着几次没连上了。 */
  let failedOpens = 0;
  /** 上一次有人调 update() 是什么时候（画面帧还在不在走）；画面帧停了以后那条“站住”发过了没有。 */
  let lastFrameAt = now();
  let restSent = false;
  /** 停掉报平安的定时器。 */
  let stopBeat: (() => void) | null = null;

  const session = createSession({
    ...options.session,
    ...(typeof options.token === 'string' && options.token !== '' ? { token: options.token } : {}),
    name: options.name, aspect: options.aspect, build: options.build, now,
    send: (text) => {
      if (socket === null || !isOpen) return;
      try {
        socket.send(text);
      } catch {
        // 发不出去 = 这条连接坏了：浏览器随后会报“断了”，那时照常重连。
      }
    },
  });

  function shut(old: NetSocket | null): void {
    if (old === null) return;
    try {
      old.close();
    } catch {
      // 已经关了，或者还没连上就关：不用管。
    }
  }

  /** 留着的旧连接可以关了。 */
  function dropStale(): void {
    const old = stale;
    stale = null;
    shut(old);
  }

  /** 丢开现在这条连接（它以后再报什么都不理）。 */
  function letGo(): void {
    const old = socket;
    socket = null;
    isOpen = false;
    dropStale();
    shut(old);
  }

  /** 状态页说有对战服务，却连着几次都没连上：给界面一句说明（照常重连）。 */
  function hintIfStuck(): void {
    if (serviceHasVersus && !everOpened && failedOpens >= HANDSHAKE_HINT_AFTER) session.setLinkNote(LINK_HINT_TEXT);
  }

  function scheduleRetry(): void {
    retryAt = now() + RECONNECT_DELAYS_MS[Math.min(tries, RECONNECT_DELAYS_MS.length - 1)]!;
    tries += 1;
  }

  /** 在本地报“进不去：这个地址没有对战服务”，以后不再连。 */
  function refuseNoService(): void {
    if (stopped) return;
    stopped = true;
    retryAt = null;
    letGo();
    // 给会话递一条和服务器发的一样的 refuse：先“连上”（那句 hello 没有连接可发，自然丢掉），再“被拒”，再“断了”。
    session.opened();
    session.receive(JSON.stringify({ t: 'refuse', reason: REFUSED_NO_SERVICE, text: NO_SERVICE_TEXT }));
    session.closed();
    report(NO_SERVICE_TEXT);
  }

  /** 第一次连就没连上：问一次状态页，这个地址到底有没有对战服务。 */
  function askOnce(): void {
    if (asked || everOpened || fetchInfo === null || urls === null) return;
    asked = true;
    let asking: ReturnType<NetFetch>;
    try {
      asking = fetchInfo(urls.info);
    } catch {
      return;
    }
    Promise.resolve(asking).then(
      async (answer) => {
        // 服务正在出错（5xx）不算答了：照常重连。
        if (typeof answer?.status === 'number' && answer.status >= 500) return;
        let has = false;
        try {
          const info = await answer.json();
          has = typeof info === 'object' && info !== null && (info as { vs?: unknown }).vs === true;
        } catch {
          // 答的不是 JSON（别的服务的 404 页、首页）：这里不是试玩服务，更没有对战服务。
        }
        if (!has && !everOpened) refuseNoService();
        else if (has) {
          serviceHasVersus = true;
          hintIfStuck();
        }
      },
      () => {
        // 问不到：照常重连。
      },
    );
  }

  /** 现在这条连接没了（code = 关闭的原因码，不知道就不给）。 */
  function lost(code: number | undefined, why: string): void {
    const wasOpen = isOpen;
    socket = null;
    isOpen = false;
    dropStale();
    session.closed(code);
    if (stopped) return;
    if (session.phase === 'refused') {
      stopped = true;
      retryAt = null;
      report(`进不去：${session.hudNet().notice || session.refusedReason}`);
      return;
    }
    report(wasOpen ? `连接断了（${why}），稍后重连` : `没连上（${why}），稍后再试`);
    scheduleRetry();
    if (wasOpen) return;
    if (!everOpened) {
      failedOpens += 1;
      hintIfStuck();
    }
    askOnce();
  }

  function connect(): void {
    if (stopped || socket !== null) return;
    retryAt = null;
    attempts += 1;
    if (Socket === null || urls === null) {
      refuseNoService();
      return;
    }
    let next: NetSocket;
    try {
      next = new Socket(urls.ws);
    } catch (error) {
      report(`没连上（${error instanceof Error ? error.message : '开不了连接'}），稍后再试`);
      dropStale();
      scheduleRetry();
      askOnce();
      return;
    }
    socket = next;
    isOpen = false;
    startedAt = now();
    next.onopen = () => {
      if (socket !== next || isOpen) return;
      isOpen = true;
      everOpened = true;
      session.opened();
    };
    next.onmessage = (event) => {
      if (socket !== next || !isOpen) return;
      // 新连接上服务器回话了 = 它已经把这个人换到新连接上：留着的旧连接可以放开了。
      if (stale !== null) dropStale();
      session.receive(event?.data);
      if (session.refusedReason !== '') {
        // 服务器说不让进：不等它来关，自己关掉，以后不再连。
        stopped = true;
        retryAt = null;
        letGo();
        session.closed();
        report(`进不去：${session.hudNet().notice || session.refusedReason}`);
        return;
      }
      // 进了房间：下一次断线重新从 1 秒等起。
      if (tries !== 0) {
        const phase = session.phase;
        if (phase === 'lobby' || phase === 'playing' || phase === 'ended') tries = 0;
      }
    };
    next.onclose = (event) => {
      if (socket !== next) return;
      const code = event?.code;
      lost(typeof code === 'number' ? code : undefined, typeof code === 'number' ? `原因码 ${code}` : '没有原因码');
    };
    next.onerror = () => {
      // 浏览器报错以后还会再报一次“断了”；有的环境不报，所以这里自己先当它断了（那一次“断了”到时候已经不是现在这条，不理）。
      if (socket !== next) return;
      try {
        next.close();
      } catch {
        // 不用管。
      }
      lost(undefined, '连接出错');
    };
  }

  /** 报平安（半秒响一次，画面帧走不走都响；ping 还是会话自己掐着每秒一条）。 */
  function beat(): void {
    if (stopped) {
      // 不再连了（被拒了）：定时器也不用留着。
      stopBeat?.();
      stopBeat = null;
      return;
    }
    if (socket === null || !isOpen) return;
    // 只发 ping、查“5 秒没动静”；它说要重连也先不动，等画面帧回来由 update() 断开重连。
    session.update();
    const stalled = now() - lastFrameAt;
    if (restSent || stalled < FRAME_STALL_MS) return;
    // 自己的对比窗口开着：人本来就不动，这条“什么都不按”反而会让还按着的方向键在恢复以后把窗口关掉。停得久了才发（见文件开头）。
    if (stalled < WINDOW_REST_STALL_MS && windowOpen()) return;
    // 画面帧停了：让自己的角色站住（没在对局里发不出去，下一秒再看）。
    restSent = session.sendInput(REST_INPUT, 0) !== 0;
  }

  /** 照复制品看，自己的对比窗口是不是开着。 */
  function windowOpen(): boolean {
    const seat = session.seat;
    const self = seat === null ? undefined : session.replica?.fighters[seat];
    return self !== undefined && self.looting !== null && self.looting !== undefined;
  }

  connect();
  if (!stopped && every !== null) {
    try {
      stopBeat = every(HEARTBEAT_MS, beat);
    } catch {
      // 开不了定时器：退回只在 update() 里报平安。
    }
  }

  return {
    session,
    url: urls?.ws ?? null,
    get attempts() {
      return attempts;
    },
    update(): void {
      lastFrameAt = now();
      restSent = false;
      if (stopped) return;
      if (socket !== null) {
        if (isOpen) {
          if (!session.update()) return;
          const why = session.problem;
          if (session.wantsFreshBase) {
            // 连接是好的，只是手里的补丁攒得太多、要一份新底稿（切走窗口一分钟以上）：不等，先开新连接，旧的留到新的进了门再放开。
            // 服务器看到同一个口令从新连接进来会直接换过去，这个人在它那头一直连着——电脑不替他打，别人也看不到“掉线了”。
            dropStale();
            stale = socket;
            socket = null;
            isOpen = false;
            session.closed();
            report(`换一条连接：${why}`);
            connect();
            return;
          }
          // 会话说这条连接不能用了（太久没动静 / 补丁打不上 / 发得太快被请出去）：断开，等一会儿带口令连回去。
          letGo();
          session.closed();
          report(`重连：${why === '' ? '会话要求' : why}`);
          scheduleRetry();
        } else if (now() - startedAt >= CONNECT_TIMEOUT_MS) {
          letGo();
          lost(undefined, `${Math.round(CONNECT_TIMEOUT_MS / 1000)} 秒没连上`);
        }
        return;
      }
      if (retryAt !== null && now() >= retryAt) connect();
    },
    close(): void {
      stopBeat?.();
      stopBeat = null;
      if (stopped && socket === null && stale === null) return;
      stopped = true;
      retryAt = null;
      const had = socket !== null;
      letGo();
      if (had) session.closed();
    },
  };
}
