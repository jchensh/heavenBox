/**
 * 整条链路，房间里混进了捣乱的：两个老实人（真的会话）打一局，旁边一串不走会话、直接往房间塞字的连接——
 * 不报到、乱报到、冒充口令、重复报到、不该这个阶段发的消息、不是房主却点开战、超长的、读不懂的、一秒几百条的。
 * 要看的：捣乱的照规矩被拒 / 被断开 / 被无视；两个老实人的对局不受影响（没断过、没卡过、操作没被掺东西、复制品逐条对得上、
 * 正常打到结束）；发给任何人（包括捣乱的）的每一个字里都没有种子、密钥和别人的口令。
 */
import { describe, expect, it } from 'vitest';
import { NET_LIMITS, NET_PROTOCOL, REFUSE } from '../net-protocol.ts';
import { ROOM_CLOSE } from '../net-room.ts';
import { type RawPeer, createE2E, quickSim } from './e2e-harness.ts';

const RELEASE = 'e2e-release';
const hello = (name: string, more: Record<string, unknown> = {}) => ({ t: 'hello', protocol: NET_PROTOCOL, build: RELEASE, name, aspect: 16 / 9, ...more });

describe('捣乱的连接', () => {
  it('照规矩被拒、被断开、被无视；两个老实人的一局不受影响，谁也没收到不该收的', { timeout: 90_000 }, () => {
    const END = 1500;
    const h = createE2E({ seed: 808, sim: quickSim(END), release: RELEASE, secrecy: true });
    const a = h.join('甲');
    h.until(() => a.session.phase === 'lobby', 20, '甲进房间');
    const b = h.join('乙');
    h.until(() => b.session.phase === 'lobby', 20, '乙进房间');
    const honest = [a, b];
    const members = (): string[] => h.room.snapshot().players.map((p) => p.name);

    // ── 还没开打 ──
    // 第一句不是 hello / 读不懂 / 版本不对：回一句 refuse，然后断开。
    const cases: [unknown, string][] = [
      [{ t: 'pick', classId: 'cleaver' }, REFUSE.badHello],
      ['这不是 JSON', REFUSE.badHello],
      [{ ...hello('坏人'), protocol: NET_PROTOCOL + 1 }, REFUSE.protocol],
      [{ ...hello('坏人'), build: 'some-old-build' }, REFUSE.build],
      [JSON.stringify(hello('长'.repeat(1000))), REFUSE.badHello],
    ];
    for (const [first, reason] of cases) {
      const x = h.raw();
      x.send(first);
      expect(x.messages.map((m) => m.t)).toEqual(['refuse']);
      expect(x.last('refuse')!.reason).toBe(reason);
      expect(x.closed).toEqual({ code: ROOM_CLOSE.refused, reason });
    }
    expect(members()).toEqual(['甲', '乙']);

    // 连上不说话：5 秒后被请出去。
    const mute = h.raw();
    h.advance(4900);
    expect(mute.closed).toBeNull();
    h.advance(200);
    expect(mute.last('refuse')!.reason).toBe(REFUSE.badHello);
    expect(mute.closed!.code).toBe(ROOM_CLOSE.refused);

    // 带着“看起来像口令”的东西进来：瞎编的、把乙的口令改一位的——都只是个新人，乙的连接没被顶掉。
    const guess = h.raw();
    guess.send(hello('乙', { token: 'f'.repeat(48) }));
    const near = h.raw();
    const stolen = b.session.token.slice(0, -1) + (b.session.token.endsWith('0') ? '1' : '0');
    near.send(hello('甲', { token: stolen }));
    expect(guess.last('welcome')!.you).not.toBe(b.session.you);
    expect(near.last('welcome')!.you).not.toBe(b.session.you);
    expect(guess.last('welcome')!.host).toBe(false);
    // 名字也冒充不了：重名的被加了数字。
    expect(members()).toEqual(['甲', '乙', '乙2', '甲2']);
    expect(b.closes).toEqual([]);
    guess.leave();
    near.leave();
    expect(members()).toEqual(['甲', '乙']);

    // 坏人进了房间（这个是真的进来了，待会儿对局里有他的座位）。
    const x = h.raw('坏人');
    x.send(hello('坏人'));
    const welcome = x.last('welcome')!;
    expect(welcome.host).toBe(false);
    // 重复报到：不理（没有第二份 welcome，名字没变）。
    x.send(hello('改名'));
    x.send(hello('改名', { token: a.session.token.replace(/./g, 'a') }));
    expect(x.messages.filter((m) => m.t === 'welcome')).toHaveLength(1);
    expect(members()).toEqual(['甲', '乙', '坏人']);
    // 不是房主却点开战、再来一局；没开打就发操作：都不理，也不算错。
    x.send({ t: 'pick', classId: 'mist' });
    x.send({ t: 'start' });
    x.send({ t: 'again' });
    x.send({ t: 'in', seq: 1, input: { moveX: 1, moveZ: 0, dash: true }, lootUid: 0 });
    // 选一个没有的职业、把别人的编号塞进消息里：读不懂的丢掉，多余的字段不看。
    x.send({ t: 'pick', classId: 'dragon' });
    x.send({ t: 'pick', classId: null, you: a.session.you, id: a.session.you, seat: 0 });
    x.send({ t: 'pick', classId: 'mist' });
    h.frames(3);
    expect(h.room.snapshot().phase).toBe('lobby');
    expect(x.closed).toBeNull();
    expect(a.session.hudNet().players.map((p) => [p.name, p.classId, p.ready, p.host])).toEqual([
      ['甲', null, false, true], ['乙', null, false, false], ['坏人', 'mist', true, false],
    ]);

    // ── 开打：两个老实人绕着圈走，什么键都不按 ──
    for (const c of honest) expect(c.session.pick('cleaver')).toBe(true);
    h.frames(3);
    expect(a.session.start()).toBe(true);
    h.until(() => honest.every((c) => c.session.phase === 'playing' && c.session.replica !== null), 20, '开打');
    const match = h.match!;
    honest.forEach((c, i) => {
      c.script = (client) => {
        const angle = client.frame / 40 + i * 2;
        return { input: { moveX: Math.sin(angle), moveZ: Math.cos(angle) } };
      };
    });
    h.frames(60);

    // 坏人有座位（2 号）。他发的操作只动得了自己：消息里写着别人的座位、带着别人的流水号都没用。
    for (let seq = 1; seq <= 40; seq++) {
      x.send({ t: 'in', seq, seat: 0, you: a.session.you, fighterId: 0, input: { moveX: 1, moveZ: 0, dash: true, whirlwind: true, interact: true, lootChoice: 'replace', hp: 99999, isBot: true }, lootUid: 1 });
      if (seq % 2 === 0) h.frames(1);
    }
    expect(x.closed).toBeNull();
    // 对局里发选职业、开战、再来一局、再报到：不理。
    for (const message of [{ t: 'pick', classId: 'gale' }, { t: 'start' }, { t: 'again' }, hello('坏人')]) x.send(message);
    h.frames(2);
    expect(h.room.snapshot().phase).toBe('playing');
    expect(match.state.fighters[2]!.classId).toBe('mist');

    // 读不懂的：超长的、不是 JSON 的、不认识的种类、缺字段的。连着 19 条还忍着，中间来一条读得懂的就重新数；连着 20 条就断开。
    const junk = ['{"t":"in","seq":1,"input":{},"pad":"' + 'x'.repeat(NET_LIMITS.messageBytes) + '"}', '不是 JSON', '[]', '{"t":"dance"}', '{"t":"in"}', '{"t":"in","seq":-1,"input":{}}', '{"t":"ping","at":"now"}', 'null', '12', '{"t":"hello"}'];
    for (let i = 0; i < 19; i++) x.send(junk[i % junk.length]);
    expect(x.closed).toBeNull();
    x.send({ t: 'ping', at: 1 });
    for (let i = 0; i < 19; i++) x.send(junk[i % junk.length]);
    expect(x.closed).toBeNull();
    h.frames(30);

    // 一秒几百条：第 121 条那一刻被请出去（回一句 refuse），他的角色交给电脑。
    expect(match.state.fighters[2]!.isBot).toBe(false);
    const before = x.texts.length;
    for (let i = 0; i < 300; i++) x.send({ t: 'ping', at: i });
    expect(x.last('refuse')!.reason).toBe(REFUSE.flood);
    expect(x.closed).toEqual({ code: ROOM_CLOSE.refused, reason: REFUSE.flood });
    // 断开以后发的一条都没处理：回给他的 pong 不到 121 条。
    expect(x.texts.length - before).toBeLessThanOrEqual(122);
    expect(match.state.fighters[2]!.isBot).toBe(true);
    h.frames(3);
    expect(a.session.hudNet().players.map((p) => [p.name, p.connected])).toEqual([['甲', true], ['乙', true], ['坏人', false]]);

    // 另一个：进门以后光发读不懂的，20 条断开（不回 refuse）。它没有座位，是对局中途进来的。
    const noisy = h.raw('吵的');
    noisy.send(hello('吵的'));
    expect(noisy.last('room')!.phase).toBe('playing');
    for (let i = 0; i < 20; i++) noisy.send(junk[i % junk.length]);
    expect(noisy.closed).toEqual({ code: ROOM_CLOSE.garbage, reason: 'garbage' });
    expect(noisy.messages.some((m) => m.t === 'refuse')).toBe(false);
    // 没座位的人收不到底稿和补丁。
    expect(noisy.texts.some((t) => t.startsWith('{"t":"tick"') || t.startsWith('{"t":"begin"'))).toBe(false);

    // 房间满了（8 个人，掉线还没过期的也算）：第 9 个进不来。
    const extras: RawPeer[] = [];
    for (let i = 0; i < 5; i++) {
      // 各从各的地址来（同一个地址最多进 2 个人，见下一段）。
      const e = h.raw(`路人${i}的地址`);
      e.send(hello(`路人${i}`));
      expect(e.last('welcome')).toBeDefined();
      extras.push(e);
    }
    const ninth = h.raw();
    ninth.send(hello('第九个'));
    expect(ninth.last('refuse')!.reason).toBe(REFUSE.full);
    expect(ninth.closed!.code).toBe(ROOM_CLOSE.refused);
    for (const e of extras) e.leave();

    // 同一个地址连着报到：只进得来 2 个，第 3 个被拒（不然一个脚本报到 8 次就把房间坐满了）。
    const sameAddress = [0, 1, 2].map((i) => {
      const p = h.raw('同一个地址');
      p.send(hello(`占座${i}`));
      return p;
    });
    expect(sameAddress.map((p) => p.last('refuse')?.reason)).toEqual([undefined, undefined, REFUSE.crowded]);
    expect(sameAddress[2]!.closed!.code).toBe(ROOM_CLOSE.refused);
    for (const p of sameAddress) p.leave();

    // ── 打到结束 ──
    h.until(() => honest.every((c) => c.session.phase === 'ended'), END + 400, '打完');
    h.frames(6);

    // 两个老实人：没断过、没重连过；每一步一条补丁，条条逐格核对过；开始以后没卡过。
    for (const [seat, c] of honest.entries()) {
      expect(c.opens).toBe(1);
      expect(c.closes).toEqual([]);
      expect(c.phases).toEqual(['connecting', 'lobby', 'playing', 'ended']);
      expect(c.stats.applied).toBe(END + 180);
      expect(c.stats.stalls).toBe(0);
      expect(c.session.seat).toBe(seat);
      expect(c.session.replica!.tick).toBe(END);
      expect(c.session.over!.tick).toBe(END);
    }
    expect(h.checks.ticks).toBe((END + 180) * 2);
    expect(h.checks.full).toBeGreaterThan(50);
    // 喂给规则的操作：老实人的座位上从头到尾没有任何按键（坏人写着“0 号”的那些只落在他自己的 2 号上）。
    let hostileDashes = 0;
    for (const row of match.fed) {
      for (let seat = 0; seat < 2; seat++) {
        const input = row[seat];
        if (input === undefined) continue;
        expect(input.dash || input.whirlwind || input.interact || input.lootChoice !== 'none').toBe(false);
        expect(Object.keys(input).sort()).toEqual(['dash', 'interact', 'lootChoice', 'moveX', 'moveZ', 'whirlwind']);
      }
      const hostile = row[2];
      if (hostile !== undefined && hostile.dash) {
        hostileDashes++;
        // 没开对比窗口时的“替换”不算数；多塞的字段进不来。
        expect(hostile.lootChoice).toBe('none');
        expect(Object.keys(hostile).sort()).toEqual(['dash', 'interact', 'lootChoice', 'moveX', 'moveZ', 'whirlwind']);
      }
    }
    // 他一帧塞两条、条条带着按键：队列满了就并，一步还是只用一条——发得再快也不比别人多按。
    expect(hostileDashes).toBeGreaterThan(15);
    expect(hostileDashes).toBeLessThanOrEqual(40);
    expect(match.state.fighters[2]!.hp).toBeLessThanOrEqual(match.state.fighters[2]!.stats.maxHp);
    // 老实人一直在走：两个人的操作每一步都喂进去了。
    expect(match.fed.filter((row) => row[0] !== undefined && Math.hypot(row[0].moveX, row[0].moveZ) > 0.9).length).toBeGreaterThan(END - 30);

    // 保密：发给每个人（包括每一个捣乱的）的每一条里，都没有种子、密钥的任何一段、别人的口令。
    expect(h.secretCount).toBeGreaterThanOrEqual(19 + 3);
    expect(h.leaks).toEqual([]);
    // 房间没有因为这些记下任何“出错”。
    expect(h.reports).toEqual([]);
  });
});
