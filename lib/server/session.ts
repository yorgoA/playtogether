import { duelModule, type Duel } from './duel';
import { roundChoices } from '../quiz/rounds';
import { GameError, games, type Game } from './games';
import { quizModule, type Quiz } from './quiz';
import type { Question } from './trivia';
import { botSeats, gameIds, type Difficulty, type RoomSnapshot } from '../contract';
import { botColors, botLevel, botName } from './bots';
import { pyramidModule, type Pyramid } from './pyramid';
import { kingsModule, type Kings } from './kings';
import { stormModule, type Storm } from './storm';
import {
  clearMatch,
  endMatch,
  leaveMatch,
  matchWakes,
  hostMatch,
  idleMatch,
  playMatch,
  playsWith,
  resumeMatch,
  startMatch,
  tickMatch,
  viewMatch,
  type MatchContext,
} from './engine';
import { activeModule, moduleForAction, moduleForGame, moduleForHostAction, modules } from './modules';
import { totalRounds } from './rounds';
import type { Island } from '../island/board';
import { settlersModule } from './settlers';
type Player = {
  bot?: boolean;
  difficulty?: Difficulty;
  // What the phone called its join, so repeating it gives back this seat. As secret as the token.
  joinId?: string;
  // A bot is playing this disconnected player's seat until they return.
  standIn?: boolean;
  // The profile this seat plays as, never sent to any screen. Only that profile can take the seat back.
  profileId?: string;
  id: string;
  token: string;
  name: string;
  avatar: string;
  color: string;
  reactionMs?: number;
  early?: boolean;
  gained?: number;
  ready: boolean;
  lastSeen: number;
  score: number;
  answered: boolean;
};
export type Room = {
  code: string;
  hostToken: string;
  game: Game;
  phase: 'lobby' | 'playing' | 'paused' | 'results' | 'ended';
  players: Player[];
  rounds: number;
  round: number;
  tiebreaks?: number;
  // Set when the first tie-break starts: the players tied for first, then those still level.
  contenders?: string[];
  quiz?: Quiz;
  duel?: Duel;
  cheers?: { n: number; from: string; emoji: string; at: number }[];
  // Quiz questions this room has had, so a rematch brings new ones.
  asked?: string[];
  // Phones asking for a seat back mid-match, until the host answers. `joinId` is the asking phone's secret.
  claims?: {
    id: string;
    joinId: string;
    seat: string;
    avatar: string;
    code: string;
    seen: number;
    refused?: boolean;
  }[];
  // Kept by a Durable Object, which pushes every change over a WebSocket.
  live?: boolean;
  botAt?: number;
  island?: Island;
  pyramid?: Pyramid;
  kings?: Kings;
  storm?: Storm;
  revealing?: boolean;
  // The match ended because players left or were removed, not by playing it out.
  endedEarly?: boolean;
  started: number;
  deadline: number;
  signalAt: number;
  pausedAt: number;
};
type Command = Record<string, unknown>;
// The profile a phone is signed in to when it joins, read by the server from its session, never from the command.
export type Joiner = { id: string; name: string; avatar: string };
const connected = (p: Player, now: number) => !!p.bot || now - p.lastSeen < 25000;
// A request for a seat goes away once its phone stops repeating it for this long.
const claimMs = 25000;
const freshClaims = (r: Room, now: number) => (r.claims ?? []).filter((c) => now - c.seen < claimMs);
// Requests a room stores, refused ones included. Refused ones make way first. Open ones are never dropped for
// another, so asking cannot push the real player's request out, and refusals never lock a seat.
const claimsPerRoom = 20;
const codeLetters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Shown on the asking phone and to the host, so the host can check whose request it is. Unlike an avatar, only
// that phone knows it.
const claimCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(4)), (v) => codeLetters[v % codeLetters.length]).join('');
// Requests the host can still answer: their seat is still quiet.
const openClaims = (r: Room, now: number) =>
  freshClaims(r, now).filter((c) => {
    const seat = r.players.find((p) => p.id === c.seat);
    return !c.refused && !!seat && !connected(seat, now);
  });
const context = (r: Room, now: number): MatchContext => ({
  now,
  connected: r.players.filter((p) => connected(p, now)).map((p) => p.id),
  bots: Object.fromEntries(r.players.filter((p) => p.bot).map((p) => [p.id, p.difficulty ?? 'normal'])),
});
// Phones learn the signal before it fires, so every screen can show it together. Long enough for a slow
// phone to lose a message and ask again, and shorter than the shortest wait (2 s).
const signalLeadMs = 1800;
// How long a reaction stays on the TV, and how often one phone can send one.
const cheerMs = 4000;
const cheerGapMs = 700;
function gameId(value: unknown): Game {
  const game = gameIds.find((id) => id === value);
  if (game) return game;
  throw new GameError('Choose an available game.');
}
function roundCount(game: Game, value: unknown) {
  const choices = roundChoices[game];
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 10)
    if (!choices || choices.includes(value)) return value;
  throw new GameError(
    choices ? 'Choose ' + choices.join(', ') + ' rounds.' : 'Choose between 1 and 10 rounds.',
  );
}
export function newRoom(code: string, body: Command): Room {
  const game = gameId(body.game ?? 'quiz');
  return {
    code,
    hostToken: crypto.randomUUID(),
    game,
    phase: 'lobby',
    players: [],
    rounds: roundCount(game, body.rounds ?? roundChoices[game]?.[0] ?? 1),
    round: 0,
    started: 0,
    deadline: 0,
    signalAt: 0,
    pausedAt: 0,
  };
}
// How long a room lives after its last change.
export const roomTtlMs = 24 * 60 * 60 * 1000;
// Whether a token opens this room: the host's, or a player's.
export const knows = (r: Room, token: string) =>
  !!token && (token === r.hostToken || r.players.some((p) => p.token === token));
// Marks the players behind these tokens as still here, like a request from their phone would. Returns whether
// that changed anything worth saving: a phone's own requests refresh it at most every 6.5 s too.
export function stillHere(r: Room, tokens: string[], now: number) {
  let changed = false;
  for (const p of r.players)
    if (tokens.includes(p.token) && now - p.lastSeen >= 6500) {
      p.lastSeen = now;
      changed = true;
    }
  return changed;
}
// Moves the room on to `now` with no player acting: deadlines, bots and races. Returns whether it changed.
export function tick(r: Room, now: number) {
  const moved = advance(r, now);
  return idle(r, now) || moved;
}
// The next moment `tick` would change the room by itself, or null when only a player can move it on.
export function nextWake(r: Room, now: number): number | null {
  const engine = activeModule(r);
  if (r.phase !== 'playing' || !engine) return null;
  // Anything already due was handled by the tick that came before.
  const due = matchWakes(engine, r, context(r, now)).filter((t) => t > now);
  return due.length ? Math.min(...due) : null;
}
function advance(r: Room, now: number) {
  const engine = activeModule(r);
  return engine ? tickMatch(engine, r, context(r, now)) : false;
}
// What the game does by itself between commands: on a wake or a screen's refresh, never before a command.
function idle(r: Room, now: number) {
  const engine = activeModule(r);
  return engine ? idleMatch(engine, r, context(r, now)) : false;
}
function lobby(r: Room) {
  r.revealing = false;
  delete r.endedEarly;
  r.phase = 'lobby';
  r.round = 0;
  delete r.tiebreaks;
  delete r.contenders;
  delete r.claims;
  r.deadline = 0;
  r.signalAt = 0;
  for (const m of modules) clearMatch(m, r);
  r.players.forEach((p) => {
    p.answered = false;
    p.reactionMs = undefined;
    p.early = undefined;
    p.gained = 0;
    p.score = 0;
  });
}
function clearStandIns(r: Room) {
  r.players.forEach((p) => {
    p.standIn = undefined;
  });
}
function removePlayer(r: Room, p: Player, now: number) {
  const before = r.phase;
  r.claims = r.claims?.filter((c) => c.seat !== p.id);
  dropPlayer(r, p, now);
  if (before !== 'results' && r.phase === 'results') r.endedEarly = true;
}
function dropPlayer(r: Room, p: Player, now: number) {
  r.players = r.players.filter((other) => p !== other);
  if (r.phase !== 'playing' && r.phase !== 'paused') return;
  if (!r.players.length) {
    lobby(r);
    return;
  }
  // Bots never play on alone: once no phone is left, the match ends with the scores as they stand.
  if (!r.players.some((other) => !other.bot)) {
    const engine = activeModule(r);
    if (engine) endMatch(engine, r);
    else {
      r.phase = 'results';
      r.deadline = 0;
    }
    return;
  }
  if (r.contenders) {
    r.contenders = r.contenders.filter((id) => id !== p.id);
    // The last contender standing wins at once.
    if (r.contenders.length < 2) {
      r.phase = 'results';
      r.deadline = 0;
      return;
    }
  }
  // While paused, the deadline moves forward on resume.
  const at = r.phase === 'paused' ? r.pausedAt : now;
  const engine = activeModule(r);
  if (engine) leaveMatch(engine, r, p.id, context(r, at));
}
function start(r: Room, now: number, questions: Question[]) {
  const { name, minPlayers, maxPlayers } = games[r.game];
  if (r.players.length < minPlayers)
    throw new GameError(name + ' needs two to ' + (maxPlayers === 4 ? 'four' : 'eight') + ' players.');
  if (!r.players.some((p) => !p.bot && !p.standIn)) throw new GameError('Join with a phone before starting.');
  if (r.players.some((p) => !p.ready || !(p.standIn || connected(p, now))))
    throw new GameError('Every player must be connected and ready.');
  lobby(r);
  r.phase = 'playing';
  const engine = moduleForGame(r.game);
  if (engine) startMatch(engine, r, { ...context(r, now), questions });
}
// What a command changed, and what a join answers besides the room: the seat, or that the host has yet to agree.
type Mutation = { dirty: boolean; extras: Record<string, string>; pending?: boolean };
// Mid-match, a guest's seat may hold a hidden hand, so it moves to another phone only once the host agrees. The
// phone repeats its join with the same id until then, and gets the seat back through it.
function claimSeat(r: Room, seat: Player, joinId: string | undefined, avatar: string, now: number): Mutation {
  if (!joinId) throw new GameError('Ask the host to let you back in.', 409);
  // One open request per phone: asking for another seat replaces the one before.
  r.claims = freshClaims(r, now).filter((c) => c.joinId !== joinId || c.seat === seat.id || c.refused);
  const claim = r.claims.find((c) => c.joinId === joinId && c.seat === seat.id && !c.refused);
  if (claim) {
    // Repeats only refresh the request now and then, so a waiting phone barely writes the room.
    const dirty = now - claim.seen > 5000 || claim.avatar !== avatar;
    if (dirty) Object.assign(claim, { seen: now, avatar });
    return { dirty, extras: { claimCode: claim.code }, pending: true };
  }
  if (r.claims.length >= claimsPerRoom) {
    const refused = r.claims.find((c) => c.refused);
    if (!refused) throw new GameError('Too many phones are asking for seats. Ask the host.', 409);
    r.claims = r.claims.filter((c) => c !== refused);
  }
  let code = claimCode();
  while (r.claims.some((c) => c.code === code)) code = claimCode();
  r.claims.push({ id: crypto.randomUUID(), joinId, seat: seat.id, avatar, code, seen: now });
  return { dirty: true, extras: { claimCode: code }, pending: true };
}

function textField(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw new GameError('Choose a valid ' + label + '.');
  return value.trim();
}
// `questions` are what a quiz starting now can ask.
export function mutate(
  r: Room,
  command: Command,
  token: string,
  now: number,
  questions: Question[] = [],
  joiner?: Joiner,
): Mutation {
  const { action } = command;
  let dirty = advance(r, now);
  const extras: Record<string, string> = {};
  if (action === 'join') {
    const joinId = typeof command.joinId === 'string' ? command.joinId : undefined;
    const profile = command.guest === true ? undefined : joiner;
    const wanted = profile
      ? profile.name.toLowerCase()
      : typeof command.name === 'string'
        ? command.name.trim().toLowerCase()
        : '';
    // The same phone repeating a join. In the lobby its join id alone gives the seat back, even under a corrected
    // nickname. Mid-match, a phone asking for another seat than the one its join id holds makes a new request. A
    // profile's seat is found by the profile, as its name may have changed since.
    const again = joinId
      ? r.players.find(
          (p) =>
            p.joinId === joinId &&
            (r.phase === 'lobby' ||
              (profile ? p.profileId === profile.id : !wanted || p.name.toLowerCase() === wanted)),
        )
      : undefined;
    if (again && r.phase !== 'ended') {
      // Both replies carry the same token, so either one works.
      again.lastSeen = now;
      again.standIn = undefined;
      return { dirty: true, extras: { playerId: again.id, playerToken: again.token } };
    }
    // A signed-in seat comes back to its own profile only, so a guest cannot play as someone's profile.
    const dropped = r.players.find((p) =>
      profile ? p.profileId === profile.id : !p.profileId && p.name.toLowerCase() === wanted,
    );
    if (dropped && profile && connected(dropped, now))
      throw new GameError('You are already playing in this room on another phone.', 409);
    // A refusal answers that guest join id for the seat it asked for, under its nickname, even once the seat went
    // to another phone. It lasts 25 s, or less when a full room makes way for new requests. The phone asks again
    // with a new id.
    const refused =
      !profile &&
      !!joinId &&
      freshClaims(r, now).some(
        (c) =>
          c.joinId === joinId &&
          c.refused &&
          r.players.find((p) => p.id === c.seat)?.name.toLowerCase() === wanted,
      );
    if (refused) throw new GameError('The host did not give you this seat.', 403);
    // Mid-match, a guest only gets a quiet seat back once the host agrees. A signed-in player gets theirs at once,
    // on any phone: only their own profile can ask for it.
    if (dropped && !profile && !connected(dropped, now) && r.phase !== 'lobby' && r.phase !== 'ended') {
      const avatar = textField(command.avatar ?? '🎮', 32, 'avatar');
      const claimed = claimSeat(r, dropped, joinId, avatar, now);
      return { ...claimed, dirty: dirty || claimed.dirty };
    }
    if (dropped && !connected(dropped, now) && r.phase !== 'ended') {
      // A fresh token moves the seat to this phone; the old one stops working.
      dropped.token = crypto.randomUUID();
      dropped.joinId = joinId;
      dropped.lastSeen = now;
      dropped.standIn = undefined;
      return { dirty: true, extras: { playerId: dropped.id, playerToken: dropped.token } };
    }
    if (r.phase !== 'lobby') throw new GameError('This room is no longer accepting players.', 409);
    if (r.players.length >= games[r.game].maxPlayers) throw new GameError('This room is full.', 409);
    const name = profile ? profile.name : textField(command.name, 20, 'nickname');
    if (r.players.some((p) => p.name.toLowerCase() === name.toLowerCase()))
      throw new GameError(
        profile
          ? 'Someone here already goes by your name. Join as a guest with another one.'
          : 'That nickname is already in the room.',
      );
    const avatar = profile ? profile.avatar : textField(command.avatar ?? '🎮', 32, 'avatar');
    const color = command.color ?? '#A783FF';
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color))
      throw new GameError('Choose a player color.');
    const id = crypto.randomUUID(),
      playerToken = crypto.randomUUID();
    r.players.push({
      id,
      token: playerToken,
      joinId,
      profileId: profile?.id,
      name,
      avatar,
      color,
      ready: false,
      lastSeen: now,
      score: 0,
      answered: false,
    });
    return { dirty: true, extras: { playerId: id, playerToken } };
  }
  const host = !!token && token === r.hostToken;
  const player = r.players.find((p) => p.token === token);
  if (!host && !player) throw new GameError('Join this room first.', 403);
  if (player && now - player.lastSeen >= 6500) {
    player.lastSeen = now;
    dirty = true;
  }
  if (player?.standIn) {
    player.standIn = undefined;
    dirty = true;
  }
  if (action === 'view') return { dirty: idle(r, now) || dirty, extras };
  if (r.phase === 'ended') throw new GameError('The host has ended this room.', 410);
  const engine = moduleForAction(action);
  if (action === 'cheer' && player) {
    const recent = (r.cheers ?? []).filter((c) => now - c.at < cheerMs);
    const moment =
      r.phase === 'results' ||
      (r.phase === 'playing' && (r.revealing || r.quiz?.stage === 'suspense') && (r.quiz || r.duel));
    if (!moment || recent.some((c) => c.from === player.id && now - c.at < cheerGapMs))
      return { dirty, extras };
    const n = Math.max(now, (r.cheers?.at(-1)?.n ?? 0) + 1);
    r.cheers = [...recent, { n, from: player.id, emoji: String(command.emoji), at: now }].slice(-20);
  } else if (action === 'ready' && player) {
    if (r.phase !== 'lobby' || typeof command.ready !== 'boolean')
      throw new GameError('Ready status can be set in the lobby.');
    player.ready = command.ready;
  } else if (engine && player) {
    playMatch(engine, r, player.id, command, context(r, now));
  } else if (action === 'input' && player) {
    if (r.game === 'storm') throw new GameError('Use the Storm Deck controls.');
    if (r.game === 'settlers') throw new GameError('Use the island controls.');
    if (r.game === 'pyramid') throw new GameError('Use the Pyramid controls.');
    if (r.game === 'kings') throw new GameError('Use the Kings Cup controls.');
    if (r.phase !== 'playing' || command.round !== r.round) throw new GameError('This round is closed.', 409);
    const own = moduleForGame(r.game);
    if (own && playsWith(own, action)) playMatch(own, r, player.id, command, context(r, now));
  } else if (host && moduleForHostAction(action)) {
    hostMatch(moduleForHostAction(action)!, r, command, context(r, now));
  } else if (host) {
    switch (action) {
      case 'addBot': {
        const seats = botSeats[r.game];
        if (!seats) throw new GameError(games[r.game].name + ' has no bots yet.');
        if (r.phase !== 'lobby') throw new GameError('Add bots in the lobby.');
        if (r.players.length >= games[r.game].maxPlayers || r.players.filter((p) => p.bot).length >= seats)
          throw new GameError('No bot seat available.');
        const difficulty = botLevel(command.difficulty);
        r.players.push({
          id: crypto.randomUUID(),
          token: crypto.randomUUID(),
          bot: true,
          difficulty,
          name: botName(r.players.map((p) => p.name)),
          avatar: '🤖',
          color: botColors.find((c) => !r.players.some((p) => p.color === c)) ?? botColors[0],
          ready: true,
          lastSeen: now,
          score: 0,
          answered: false,
        });
        break;
      }
      case 'configure':
        if (r.phase !== 'lobby') throw new GameError('Return to the lobby first.');
        if (command.game !== undefined) {
          const game = gameId(command.game);
          if (r.players.length > games[game].maxPlayers)
            throw new GameError('This game supports fewer players than are in the room.');
          if (r.game !== game) {
            clearStandIns(r);
            r.players = r.players.filter((p) => !p.bot);
            r.players.forEach((p) => (p.ready = false));
          }
          r.game = game;
          const choices = roundChoices[game];
          if (choices && !choices.includes(r.rounds)) r.rounds = choices[0];
        }
        if (command.rounds !== undefined) r.rounds = roundCount(r.game, command.rounds);
        break;
      case 'start':
        if (r.phase !== 'lobby' && r.phase !== 'results')
          throw new GameError('A match is already in progress.');
        start(r, now, questions);
        break;
      case 'restart':
        start(r, now, questions);
        break;
      case 'pause':
        if (r.phase !== 'playing') throw new GameError('No active match to pause.');
        r.phase = 'paused';
        r.pausedAt = now;
        break;
      case 'resume': {
        if (r.phase !== 'paused') throw new GameError('This match is not paused.');
        const delta = now - r.pausedAt;
        r.started += delta;
        r.deadline += delta;
        if (r.signalAt) r.signalAt += delta;
        const engine = activeModule(r);
        if (engine) resumeMatch(engine, r, delta, context(r, now));
        r.phase = 'playing';
        break;
      }
      case 'lobby':
        lobby(r);
        clearStandIns(r);
        break;
      case 'end':
        r.phase = 'ended';
        break;
      case 'claim': {
        // Gone once its phone stops asking, or once the seat's own phone is back.
        const claim = openClaims(r, now).find((c) => c.id === command.id);
        const seat = claim && r.players.find((p) => p.id === claim.seat);
        if (!claim || !seat) throw new GameError('That request has gone.', 409);
        if (command.accept === true) {
          // A fresh token moves the seat to the asking phone; the old one stops working.
          seat.token = crypto.randomUUID();
          seat.joinId = claim.joinId;
          seat.lastSeen = now;
          seat.standIn = undefined;
          // One phone holds one seat: its request for any other seat goes away with this one.
          for (const other of r.players)
            if (other !== seat && other.joinId === claim.joinId) other.joinId = undefined;
          r.claims = r.claims!.filter((c) => c.joinId !== claim.joinId || c.refused);
          // Anyone else asking for the same seat is turned down. A refusal holds 25 s from now.
          for (const other of r.claims)
            if (other.seat === seat.id) Object.assign(other, { refused: true, seen: now });
        } else Object.assign(claim, { refused: true, seen: now });
        break;
      }
      case 'kick': {
        const p = r.players.find((p) => p.id === command.playerId);
        if (r.island && (r.phase === 'playing' || r.phase === 'paused'))
          throw new GameError('Let a bot take over this seat instead.');
        if (!p || (p.bot ? r.phase !== 'lobby' : connected(p, now)))
          throw new GameError('Only disconnected players can be removed.');
        removePlayer(r, p, now);
        break;
      }
      case 'standIn': {
        const p = r.players.find((p) => p.id === command.playerId);
        if (!r.island || (r.phase !== 'playing' && r.phase !== 'paused'))
          throw new GameError('Bots can take over during Island Settlers.');
        if (!p || p.bot || connected(p, now))
          throw new GameError('Only disconnected players can be replaced.');
        p.standIn = true;
        r.botAt = now + 1150;
        break;
      }
      default:
        throw new GameError('Unknown room action.');
    }
  } else throw new GameError('This action requires the host.', 403);
  return { dirty: true, extras };
}
export function snapshot(r: Room, now: number, token = ''): RoomSnapshot {
  const viewer = r.players.find((p) => p.token === token);
  const host = !!token && token === r.hostToken;
  const clock = r.phase === 'paused' ? r.pausedAt : now;
  const signalAt = r.signalAt && clock >= r.signalAt - signalLeadMs ? r.signalAt : null;
  const who = { id: viewer?.id, host, clock };
  // The quiz shows only during the match: its results are the scores.
  const quiz = r.phase === 'playing' || r.phase === 'paused' ? viewMatch(quizModule, r, who) : undefined;
  // Who shot when stays secret until the smoke clears.
  const shotsShown = !r.duel || !!r.revealing;
  return {
    island: viewMatch(settlersModule, r, who),
    pyramid: viewMatch(pyramidModule, r, who),
    kings: viewMatch(kingsModule, r, who),
    storm: viewMatch(stormModule, r, who),
    quiz: quiz?.view,
    duel: viewMatch(duelModule, r, who),
    code: r.code,
    game: r.game,
    phase: r.phase,
    live: !!r.live,
    rounds: totalRounds(r),
    round: r.round,
    // Only tie-breaks take a match past the rounds chosen in the lobby, where the round is 0.
    tiebreak: r.round > r.rounds,
    contenders: r.contenders ?? [],
    deadline: r.deadline,
    signalAt,
    serverTime: now,
    pausedAt: r.pausedAt,
    revealing: Boolean(r.revealing),
    correct: quiz?.correct ?? null,
    question: quiz?.question ?? null,
    claims: host ? openClaims(r, now).map(({ id, seat, avatar, code }) => ({ id, seat, avatar, code })) : [],
    cheers: (r.cheers ?? [])
      .filter((c) => now - c.at < cheerMs)
      .map(({ n, from, emoji }) => ({ n, from, emoji })),
    players: r.players.map((p) => ({
      bot: p.bot,
      difficulty: p.difficulty,
      standIn: p.standIn,
      early: shotsShown || p === viewer ? p.early : undefined,
      id: p.id,
      name: p.name,
      avatar: p.avatar,
      color: p.color,
      reactionMs: shotsShown || p === viewer ? p.reactionMs : undefined,
      gained: p.gained,
      ready: p.ready,
      connected: connected(p, now),
      signedIn: !!p.profileId,
      score: p.score,
      answered: p.answered,
    })),
  };
}
