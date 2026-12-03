import type { Difficulty } from '../contract';
import { GameError, games, type Game } from './games';
import type { Question } from './trivia';

type Command = Record<string, unknown>;

// What the engine knows when it asks a game to act.
export type MatchContext = {
  now: number;
  // Players whose phones are still in touch, for games that wait on the whole table.
  connected: string[];
  // The bots at the table, and how well each one plays.
  bots: Record<string, Difficulty>;
  // The questions a quiz starting now can ask, fetched before the room is read.
  questions?: Question[];
};
// Who looks at the match, and when: `clock` is the pause while the match is paused.
export type Viewer = { id?: string; host: boolean; clock: number };
// How long a bot waits into its turn, so the table can follow what it plays.
export const botDelayMs = 1500;

// What a game gives the engine. The engine runs the match around it: starting it, the turn clock, players
// leaving, the end and the final scores. A game only knows its own rules and what each screen may see.
// A game that keeps part of its match on the room itself, such as Reaction Duel's draws and signal, gets the
// room as the last argument of the hooks that act.
export type GameModule<S, V, R extends MatchRoom = MatchRoom> = {
  game: Game;
  // The commands phones send to play, such as { action: 'storm', … }. `move` gets the command whole.
  action: string | readonly string[];
  // The room field that stores the match and the snapshot field that shows it.
  key: string;
  // How long a turn lasts before the engine calls `timeout`. Games without a turn clock leave it out.
  turnMs?: number;
  // Copies `score` to the players after every move, for games whose screens show it during the match.
  liveScores?: boolean;
  // The game keeps the room's `started` and `deadline` itself, so moves leave them alone.
  ownClock?: boolean;
  start(players: string[], ctx: MatchContext, r: R): S;
  move(state: S, playerId: string, command: Command, ctx: MatchContext, r: R): void;
  // The moments the game acts by itself, outside any turn clock, such as the end of a race. 0 when none is due.
  wake?(state: S, r: R): number | number[];
  // What the game does at that moment. Returns whether the match changed.
  tick?(state: S, ctx: MatchContext, r: R): boolean;
  // A move the game makes by itself between commands, such as an Island Settlers bot's. It runs when the room
  // wakes or a screen refreshes, never just before a player's command, which a bot moving first would refuse.
  // Returns whether the match changed.
  idle?(state: S, ctx: MatchContext, r: R): boolean;
  // Moves the game's own clocks on by `ms` when a paused match resumes at `ctx.now`.
  resume?(state: S, ms: number, ctx: MatchContext, r: R): void;
  // A command only the host screen may send, such as turning the next card.
  host?: { action: string; move(state: S, command: Command, ctx: MatchContext): void };
  // Plays for the player who ran out of time.
  timeout?(state: S, ctx: MatchContext): void;
  // Whose turn it is, for games played in turns.
  turn?(state: S): string | null;
  // A bot's next command when it holds the turn. It sends it like a phone would, through `move`.
  bot?(state: S, playerId: string, level: Difficulty): Command;
  leave(state: S, playerId: string, ctx: MatchContext, r: R): void;
  over(state: S): boolean;
  score(state: S, playerId: string, r: R): number;
  // Hidden cards stay hidden: a player sees their own, the host screen sees none.
  view(state: S, viewer: Viewer, r: R): V;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyModule = GameModule<any, unknown, any>;

// The parts of a room the engine reads and writes. The match itself sits under the module's `key`.
export type MatchRoom = {
  phase: 'lobby' | 'playing' | 'paused' | 'results' | 'ended';
  // When the current turn started. Pausing moves it on, like the deadline.
  started: number;
  deadline: number;
  players: { id: string; score: number }[];
};

const slot = (r: MatchRoom) => r as unknown as Record<string, unknown>;
export const matchOf = <S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R) =>
  slot(r)[m.key] as S | undefined;
export const playsWith = <S, V, R extends MatchRoom>(m: GameModule<S, V, R>, action: unknown) =>
  [m.action].flat().includes(action as string);

// The clock is set first, so a game that runs its own can set it in `start`.
export function startMatch<S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R, ctx: MatchContext) {
  r.started = ctx.now;
  r.deadline = m.turnMs ? ctx.now + m.turnMs : 0;
  slot(r)[m.key] = m.start(
    r.players.map((p) => p.id),
    ctx,
    r,
  );
}

// Every accepted move restarts the turn clock.
export function playMatch<S, V, R extends MatchRoom>(
  m: GameModule<S, V, R>,
  r: R,
  playerId: string,
  command: Command,
  ctx: MatchContext,
) {
  const state = active(m, r);
  m.move(state, playerId, command, ctx, r);
  settle(m, r, state, ctx.now, true);
}

export function hostMatch<S, V, R extends MatchRoom>(
  m: GameModule<S, V, R>,
  r: R,
  command: Command,
  ctx: MatchContext,
) {
  const state = active(m, r);
  m.host!.move(state, command, ctx);
  settle(m, r, state, ctx.now, true);
}

function active<S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R) {
  const state = matchOf(m, r);
  if (state && r.phase === 'paused') throw new GameError('The game is paused.', 409);
  if (!state || r.phase !== 'playing') throw new GameError(games[m.game].name + ' is not active.', 409);
  return state;
}

// When the engine next acts with no request: a bot's move, or the end of the turn. 0 when nothing is due.
export function matchWakes<S, V, R extends MatchRoom>(
  m: GameModule<S, V, R>,
  r: R,
  ctx: MatchContext,
): number[] {
  const state = matchOf(m, r);
  if (!state || r.phase !== 'playing') return [];
  const turn = m.turn?.(state);
  return [
    turn && ctx.bots[turn] && m.bot ? r.started + botDelayMs : 0,
    m.turnMs && m.timeout ? r.deadline : 0,
    ...[m.wake?.(state, r) ?? 0].flat(),
  ];
}

// Plays one move for a bot whose turn it is, or for whoever ran out of time. Returns whether the match changed.
export function tickMatch<S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R, ctx: MatchContext) {
  const state = matchOf(m, r);
  if (!state || r.phase !== 'playing') return false;
  if (m.tick?.(state, ctx, r)) {
    settle(m, r, state, ctx.now, false);
    return true;
  }
  const turn = m.turn?.(state);
  const level = turn ? ctx.bots[turn] : undefined;
  if (turn && level && m.bot && ctx.now >= r.started + botDelayMs) {
    try {
      m.move(state, turn, m.bot(state, turn, level), ctx, r);
    } catch (error) {
      // Every request runs this first, so a bot's bad move must not jam the room. It plays as if out of time.
      console.warn(games[m.game].name + ' refused a bot move:', error);
      if (!m.timeout) return false;
      m.timeout(state, ctx);
    }
    settle(m, r, state, ctx.now, true);
    return true;
  }
  if (!m.turnMs || !m.timeout || ctx.now < r.deadline) return false;
  m.timeout(state, ctx);
  settle(m, r, state, ctx.now, true);
  return true;
}

export function idleMatch<S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R, ctx: MatchContext) {
  const state = matchOf(m, r);
  if (!state || r.phase !== 'playing' || !m.idle?.(state, ctx, r)) return false;
  settle(m, r, state, ctx.now, false);
  return true;
}

// The clock restarts only when the player who left had the turn. While paused, `ctx.now` is the pause, and
// resuming moves the deadline on.
export function leaveMatch<S, V, R extends MatchRoom>(
  m: GameModule<S, V, R>,
  r: R,
  playerId: string,
  ctx: MatchContext,
) {
  const state = matchOf(m, r);
  if (!state) return;
  const theirs = m.turn?.(state) === playerId;
  m.leave(state, playerId, ctx, r);
  settle(m, r, state, ctx.now, theirs);
}

export function resumeMatch<S, V, R extends MatchRoom>(
  m: GameModule<S, V, R>,
  r: R,
  ms: number,
  ctx: MatchContext,
) {
  const state = matchOf(m, r);
  if (state !== undefined) m.resume?.(state, ms, ctx, r);
}

// Back to the lobby: the match is gone.
export function clearMatch<S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R) {
  delete slot(r)[m.key];
}

export function viewMatch<S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R, viewer: Viewer) {
  const state = matchOf(m, r);
  return state === undefined ? undefined : m.view(state, viewer, r);
}

// Ends the match now, with the scores as they stand.
export function endMatch<S, V, R extends MatchRoom>(m: GameModule<S, V, R>, r: R) {
  const state = matchOf(m, r);
  r.phase = 'results';
  r.deadline = 0;
  if (state !== undefined) for (const p of r.players) p.score = m.score(state, p.id, r);
}

function settle<S, V, R extends MatchRoom>(
  m: GameModule<S, V, R>,
  r: R,
  state: S,
  now: number,
  restart: boolean,
) {
  if (restart && !m.ownClock) {
    r.started = now;
    if (m.turnMs) r.deadline = now + m.turnMs;
  }
  if (m.liveScores) for (const p of r.players) p.score = m.score(state, p.id, r);
  if (m.over(state)) endMatch(m, r);
}
