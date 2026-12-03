import type { Difficulty, DuelView } from '../contract/rooms';
import type { GameModule, MatchContext } from './engine';
import { GameError } from './games';
import { addTiebreak, contends, totalRounds } from './rounds';

// A standoff: everyone draws on the signal and the slowest falls, until one is left standing.
// `aims` holds each bot's plan for this draw: its reaction time, or `early` when it jumps the gun.
// `done` is the match being over, where `over` is only the round's.
type Aim = { ms: number } | { early: true };
export type Duel = DuelView & { wasted: number; aims?: Record<string, Aim>; done?: boolean };
type Seat = {
  bot?: boolean;
  difficulty?: Difficulty;
  id: string;
  score: number;
  answered: boolean;
  reactionMs?: number;
  early?: boolean;
  gained?: number;
};
export type DuelRoom = {
  phase: 'lobby' | 'playing' | 'paused' | 'results' | 'ended';
  duel?: Duel;
  players: Seat[];
  round: number;
  rounds: number;
  tiebreaks?: number;
  contenders?: string[];
  started: number;
  deadline: number;
  signalAt: number;
  revealing?: boolean;
};

// Fixed, so the deadline does not give the signal away. Longest wait is five seconds.
const drawMs = 9000;
const bangMs = 4500;
const roundOverMs = 6000;
// Draws in a row where nobody survives before the round is called off.
const wasteLimit = 3;

// A bot's reaction after the signal, in ms, and how often it jumps the gun.
const botReaction: Record<Difficulty, { from: number; to: number; early: number }> = {
  easy: { from: 420, to: 650, early: 0.1 },
  normal: { from: 290, to: 420, early: 0.03 },
  hard: { from: 210, to: 300, early: 0 },
};
// How long before the signal a bot that jumps the gun shoots.
const botJumpMs = 400;
// Nobody reacts faster than this, so a quicker tap was a guess.
const fastestReactionMs = 80;
// Most of a late tap's delay we accept as network time: enough to lose a message twice on a slow phone.
const networkAllowanceMs = 3000;

// Rolled once, when the draw starts, so the plan is saved with the room and holds on every request.
function planBots(r: DuelRoom) {
  const d = r.duel!;
  for (const p of r.players) {
    if (!p.bot || !d.alive.includes(p.id)) continue;
    const { from, to, early } = botReaction[p.difficulty ?? 'normal'];
    d.aims![p.id] =
      Math.random() < early ? { early: true } : { ms: Math.round(from + Math.random() * (to - from)) };
  }
}

function newDraw(r: DuelRoom, now: number) {
  const d = r.duel!;
  // Never reused, so a shot that arrives late cannot count in the next draw.
  d.draw++;
  d.fallen = [];
  d.aims = {};
  r.revealing = false;
  r.started = now;
  r.deadline = now + drawMs;
  r.signalAt = now + 2000 + Math.floor(Math.random() * 3000);
  for (const p of r.players) {
    p.answered = false;
    p.reactionMs = undefined;
    p.early = undefined;
    p.gained = 0;
  }
  planBots(r);
}
// After a pause, with the shots already fired kept.
function rearm(r: DuelRoom, now: number) {
  if (r.revealing) return;
  r.started = now;
  r.deadline = now + drawMs;
  r.signalAt = now + 2000 + Math.floor(Math.random() * 3000);
}
function newRound(r: DuelRoom, now: number) {
  r.round++;
  Object.assign(r.duel!, {
    alive: r.players.filter((p) => contends(r, p.id)).map((p) => p.id),
    winner: null,
    over: false,
    wasted: 0,
  });
  newDraw(r, now);
}
function startDuel(r: DuelRoom, now: number) {
  r.duel = { alive: [], draw: 0, fallen: [], winner: null, over: false, wins: {}, wasted: 0 };
  r.round = 0;
  newRound(r, now);
}

function crown(r: DuelRoom) {
  const d = r.duel!;
  const winner = r.players.find((p) => p.id === d.alive[0]);
  if (d.over || d.alive.length !== 1 || !winner) return;
  d.over = true;
  d.winner = winner.id;
  d.wins[winner.id] = (d.wins[winner.id] ?? 0) + 1;
  winner.score += 500;
  winner.gained = (winner.gained ?? 0) + 500;
}
function bang(r: DuelRoom, now: number) {
  const d = r.duel!;
  const standing = r.players.filter((p) => d.alive.includes(p.id));
  const shots = standing.filter((p) => p.reactionMs !== undefined);
  // Jumping the gun or never drawing costs more than being slow.
  const foul = standing.filter((p) => p.reactionMs === undefined);
  const slowest = Math.max(...shots.map((p) => p.reactionMs!));
  let dead = foul.length ? foul : shots.filter((p) => p.reactionMs === slowest);
  if (dead.length === standing.length) dead = [];
  const survivors = standing.filter((p) => !dead.includes(p));
  const fastest = [...shots].sort((a, b) => a.reactionMs! - b.reactionMs!)[0];
  d.fallen = dead.map((p) => ({
    id: p.id,
    by: fastest && fastest !== p ? fastest.id : null,
    why: p.early ? 'early' : p.reactionMs === undefined ? 'silent' : 'slow',
  }));
  d.alive = survivors.map((p) => p.id);
  d.wasted = dead.length ? 0 : d.wasted + 1;
  if (dead.length)
    for (const p of survivors) {
      p.gained = 100;
      p.score += 100;
    }
  crown(r);
  if (d.wasted >= wasteLimit) d.over = true;
  r.revealing = true;
  r.deadline = now + (d.over ? roundOverMs : bangMs);
}
function bangWhenAllShot(r: DuelRoom, now: number) {
  const { alive } = r.duel!;
  if (!r.revealing && r.players.every((p) => p.answered || !alive.includes(p.id))) bang(r, now);
}
// Returns false when nothing happened, or 'over' after the last round.
function advanceDuel(r: DuelRoom, now: number): boolean | 'over' {
  if (now < r.deadline) return false;
  if (!r.revealing) bang(r, now);
  else if (!r.duel!.over) newDraw(r, now);
  else if (r.round >= totalRounds(r)) return 'over';
  else newRound(r, now);
  return true;
}
// A removed player leaves the standoff. Fewer than two players end the match elsewhere.
function leaveDuel(r: DuelRoom, id: string, now: number) {
  const d = r.duel!;
  d.alive = d.alive.filter((other) => other !== id);
  d.fallen = d.fallen.filter((f) => f.id !== id).map((f) => (f.by === id ? { ...f, by: null } : f));
  if (d.over) return;
  if (d.alive.length > 1) {
    bangWhenAllShot(r, now);
    return;
  }
  crown(r);
  d.over = true;
  r.revealing = true;
  r.deadline = now + roundOverMs;
}
function duelView({ alive, draw, fallen, winner, over, wins }: Duel): DuelView {
  return { alive, draw, fallen, winner, over, wins };
}

// When the bots still standing in this draw shoot, as planned when it started.
function duelWakes(r: DuelRoom): number[] {
  const d = r.duel;
  if (!d || r.revealing) return [];
  return r.players
    .filter((p) => p.bot && !p.answered && d.alive.includes(p.id) && d.aims?.[p.id])
    .map((p) => {
      const aim = d.aims![p.id];
      return r.signalAt + ('early' in aim ? -botJumpMs : aim.ms);
    });
}
// Shoots for the bots whose moment has come. Returns whether one shot.
function duelBots(r: DuelRoom, bots: Record<string, Difficulty>, now: number) {
  const d = r.duel!;
  if (r.revealing) return false;
  let acted = false;
  for (const p of r.players) {
    const level = bots[p.id];
    if (!level || p.answered || !d.alive.includes(p.id)) continue;
    const aim = d.aims?.[p.id];
    if (!aim || now < r.signalAt + ('early' in aim ? -botJumpMs : aim.ms)) continue;
    if ('early' in aim) p.early = true;
    else p.reactionMs = aim.ms;
    p.answered = true;
    acted = true;
  }
  return acted;
}

function reactionTime(command: Record<string, unknown>, now: number, signal: number): number | null {
  const elapsed = now - signal;
  if (command.early === true || elapsed < 0) return null;
  const reported = command.reactionMs;
  if (typeof reported !== 'number' || !Number.isFinite(reported)) throw new GameError('Invalid reaction.');
  const ms = Math.round(Math.max(reported, elapsed - networkAllowanceMs));
  return ms < fastestReactionMs ? null : ms;
}

// Draws, rounds and tie-breaks on a timer, with each shot sent as `input`. The signal, the reveal and the
// players' shots and scores sit on the room, where the screens already read them, so this game gets the room.
export const duelModule: GameModule<Duel, DuelView, DuelRoom> = {
  game: 'reaction',
  action: 'input',
  key: 'duel',
  ownClock: true,
  start(_players, ctx, r) {
    startDuel(r, ctx.now);
    return r.duel!;
  },
  move(d, playerId, command, ctx, r) {
    if (r.revealing || command.draw !== d.draw) throw new GameError('This draw is over.', 409);
    if (!d.alive.includes(playerId)) throw new GameError('You are out of this round.', 409);
    const p = r.players.find((other) => other.id === playerId)!;
    if (p.answered) return;
    const ms = reactionTime(command, ctx.now, r.signalAt);
    if (ms === null) p.early = true;
    else p.reactionMs = ms;
    p.answered = true;
    bangWhenAllShot(r, ctx.now);
  },
  wake: (_d, r) => [r.deadline, ...duelWakes(r)],
  // Bots shoot first, so a shot planned before the deadline still counts.
  tick(d, ctx: MatchContext, r) {
    const shot = duelBots(r, ctx.bots, ctx.now);
    if (shot) bangWhenAllShot(r, ctx.now);
    const moved = advanceDuel(r, ctx.now);
    if (moved !== 'over') return shot || moved;
    if (addTiebreak(r)) advanceDuel(r, ctx.now);
    else d.done = true;
    return true;
  },
  // A fresh signal keeps resuming from giving away the moment.
  resume: (_d, _ms, ctx, r) => rearm(r, ctx.now),
  leave(d, playerId, ctx, r) {
    leaveDuel(r, playerId, ctx.now);
    if (r.players.length < 2) d.done = true;
  },
  over: (d) => !!d.done,
  score: (_d, playerId, r) => r.players.find((p) => p.id === playerId)?.score ?? 0,
  view: duelView,
};
