import { describe, expect, it, vi, afterEach } from 'vitest';
import { mutate, newRoom, nextWake, snapshot, tick, type Room } from '../lib/server/session';
import { DROP, T0, table } from './helpers';

afterEach(() => vi.restoreAllMocks());

function duel(count = 4, rounds = 2) {
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  const t = table('reaction', count, rounds);
  t.host({ action: 'start' });
  const { room } = t;
  const shoot = (i: number, reactionMs: unknown, at = 600) =>
    t.play(i, { action: 'input', round: room.round, draw: room.duel!.draw, reactionMs }, room.signalAt + at);
  const early = (i: number) =>
    t.play(i, { action: 'input', round: room.round, draw: room.duel!.draw, early: true }, room.started + 100);
  const next = () => t.host({ action: 'view' }, room.deadline);
  const alive = () => room.duel!.alive.map((id) => t.seats.findIndex((s) => s.id === id));
  return { ...t, shoot, early, next, alive };
}

describe('standoff', () => {
  it('needs two players', () => {
    const { host } = table('reaction', 1);
    expect(() => host({ action: 'start' })).toThrow('two to eight');
  });
  it('drops the slowest each draw until one is left, then starts a new round', () => {
    const { room, shoot, next, alive, seats } = duel();
    [300, 200, 400, 250].forEach((ms, i) => shoot(i, ms));
    expect(room.revealing).toBe(true);
    expect(room.duel!.fallen).toEqual([{ id: seats[2].id, by: seats[1].id, why: 'slow' }]);
    next();
    expect(alive()).toEqual([0, 1, 3]);
    [300, 200].forEach((ms, i) => shoot(i, ms));
    shoot(3, 250);
    next();
    shoot(1, 350);
    shoot(3, 250);
    expect(room.duel).toMatchObject({ winner: seats[3].id, over: true, wins: { [seats[3].id]: 1 } });
    expect(room.players.map((p) => p.score)).toEqual([100, 200, 0, 800]);
    next();
    expect(room.round).toBe(2);
    expect(alive()).toEqual([0, 1, 2, 3]);
  });
  it('ends after the last round', () => {
    const { room, shoot, next } = duel(2, 1);
    shoot(0, 200);
    shoot(1, 300);
    next();
    expect(room.phase).toBe('results');
  });
  it('drops everyone who fouls, and spares the slowest then', () => {
    const { room, shoot, early, next, alive } = duel();
    early(0);
    shoot(1, 200);
    shoot(2, 500);
    next(); // Player 3 never draws.
    expect(room.duel!.fallen.map((f) => f.why)).toEqual(['early', 'silent']);
    expect(alive()).toEqual([1, 2]);
  });
  it('draws again when nobody would survive, and calls the round off after three times', () => {
    const { room, early, next, alive, shoot } = duel(2);
    shoot(0, 250);
    shoot(1, 250);
    expect(alive()).toEqual([0, 1]);
    for (let i = 0; i < 2; i++) {
      next();
      early(0);
      early(1);
    }
    expect(room.duel).toMatchObject({ over: true, winner: null });
    next();
    expect(room.round).toBe(2);
  });
  it('refuses a late shot from an earlier draw, and shots from the fallen', () => {
    const { room, play, shoot, next } = duel(3);
    [200, 300, 400].forEach((ms, i) => shoot(i, ms));
    next();
    expect(() => play(0, { action: 'input', round: 1, draw: 1, early: true }, room.started)).toThrow('over');
    expect(() => shoot(2, 200)).toThrow('out of this round');
  });
  it('hides the signal and the other shots until it is time', () => {
    const { room, seats, shoot } = duel();
    expect(snapshot(room, room.signalAt - 1801).signalAt).toBeNull();
    expect(snapshot(room, room.signalAt - 1800).signalAt).toBe(room.signalAt);
    shoot(0, 200);
    const seen = (token: string) =>
      snapshot(room, room.signalAt + 601, token).players.find((p) => p.id === seats[0].id)!.reactionMs;
    expect(seen(seats[0].token)).toBe(200);
    expect(seen(seats[1].token)).toBeUndefined();
    expect(seen(room.hostToken)).toBeUndefined();
  });
  it.each([
    [79, 300],
    [200, -1],
  ])('takes %i ms, %i ms after the signal, as a misfire', (ms, at) => {
    const { room, shoot } = duel();
    shoot(0, ms, at);
    expect(room.players[0]).toMatchObject({ early: true, answered: true });
  });
  it('limits how much of a late shot counts as network delay', () => {
    const { room, shoot } = duel();
    shoot(0, 100, 4000);
    expect(room.players[0].reactionMs).toBe(1000);
  });
  it.each([undefined, '200', NaN, Infinity])('rejects a reaction time of %s', (value) => {
    expect(() => duel().shoot(0, value)).toThrow('Invalid reaction');
  });
  it('picks a fresh signal after a pause', () => {
    const { room, host } = duel();
    const signal = room.signalAt;
    host({ action: 'pause' }, signal - 100);
    host({ action: 'resume' }, signal + 5000);
    expect(room.signalAt).toBe(signal + 5000 + 3500);
  });
  it('goes on, or ends the round, when a dropped player is removed', () => {
    const { room, host, shoot, seats, alive } = duel(3);
    shoot(0, 200);
    shoot(1, 300);
    room.players[2].lastSeen = room.started - DROP;
    mutate(room, { action: 'kick', playerId: seats[2].id }, room.hostToken, room.signalAt + 700);
    expect(alive()).toEqual([0]);
    expect(room.duel!.winner).toBe(seats[0].id);
    room.players[1].lastSeen = room.started - DROP;
    host({ action: 'kick', playerId: seats[1].id }, room.signalAt + 800);
    expect(room.phase).toBe('results');
  });
});

describe('a match saved between requests', () => {
  it('plays to the end with a bot, a pause and a tie-break, with the room read back for every request', () => {
    // As D1 or a Durable Object does: nothing survives a request but what the room stores.
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    let stored = JSON.stringify(newRoom('ABCD', { game: 'reaction', rounds: 2 }));
    const room = () => JSON.parse(stored) as Room;
    const call = (command: Record<string, unknown>, token: string, now: number) => {
      const r = room();
      const { extras } = mutate(r, command, token, now);
      stored = JSON.stringify(r);
      return extras;
    };
    // What a Durable Object's alarm does at the moment the room asked to wake.
    const wake = () => {
      const r = room();
      const at = nextWake(r, r.started)!;
      tick(r, at);
      stored = JSON.stringify(r);
      return at;
    };
    const host = room().hostToken;
    const ana = call({ action: 'join', name: 'Ana' }, '', T0);
    call({ action: 'ready', ready: true }, ana.playerToken, T0);
    call({ action: 'addBot', difficulty: 'hard' }, host, T0);
    call({ action: 'start' }, host, T0);
    const bot = room().players.find((p) => p.bot)!.id;
    // With Math.random at 0.5, the signal comes 3.5 s into each draw and the hard bot shoots 255 ms after it.
    const shoot = (reactionMs: number) => {
      const r = room();
      call(
        { action: 'input', round: r.round, draw: r.duel!.draw, reactionMs },
        ana.playerToken,
        r.signalAt + 300,
      );
    };
    const scores = () => room().players.map((p) => p.score);

    expect(room().signalAt).toBe(T0 + 3_500);
    expect(nextWake(room(), T0)).toBe(T0 + 3_755);
    // Round 1: the bot shoots on its own as Ana's shot arrives, and Ana is quicker.
    shoot(200);
    expect(room().duel).toMatchObject({ winner: ana.playerId, over: true });
    expect(scores()).toEqual([600, 0]);
    wake();
    expect(room().round).toBe(2);

    // Round 2, paused before the signal: resuming draws a fresh signal, and the bot keeps its plan.
    const second = room().started;
    call({ action: 'pause' }, host, second + 1_000);
    call({ action: 'resume' }, host, second + 5_000);
    expect(room().signalAt).toBe(second + 8_500);
    shoot(300);
    expect(room().duel).toMatchObject({ winner: bot, over: true });
    expect(scores()).toEqual([600, 600]);

    // Tied after the rounds chosen: one more round between the two.
    wake();
    expect(room()).toMatchObject({
      round: 3,
      tiebreaks: 1,
      contenders: [ana.playerId, bot],
      phase: 'playing',
    });
    shoot(200);
    const end = wake();
    expect(room()).toMatchObject({ phase: 'results', deadline: 0 });
    expect(scores()).toEqual([1200, 600]);
    expect(snapshot(room(), end, ana.playerToken).duel).toMatchObject({
      winner: ana.playerId,
      wins: { [ana.playerId]: 2, [bot]: 1 },
    });
    expect(nextWake(room(), end)).toBeNull();
  });
});
