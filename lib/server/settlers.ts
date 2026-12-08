import { active, goal, handSize, pointsFor, resources, type Island } from '../island/board';
import type { GameModule, MatchContext } from './engine';
import { bankLeft, islandMove, startIsland, totalPoints } from './island';
import { botMove } from './island-bot';

// The parts of a room Island Settlers works with: seat names and colours, and who a bot plays for.
type SettlersRoom = {
  phase: 'lobby' | 'playing' | 'paused' | 'results' | 'ended';
  started: number;
  deadline: number;
  island?: Island;
  // When bots may make their next move, so the table can follow what they play.
  botAt?: number;
  players: { id: string; name: string; color: string; score: number; bot?: boolean; standIn?: boolean }[];
};
const botPauseMs = 1150;
const seatColors = ['#bc96ff', '#ffae65', '#69dafa', '#c3f76a'];

// The match is won on the turn of whoever reaches the goal, hidden victory points included.
const won = (b: Island) => totalPoints(b, active(b)) >= goal;

function play(b: Island, r: SettlersRoom, playerId: string, command: Record<string, unknown>, now: number) {
  islandMove(b, playerId, r.players.find((p) => p.id === playerId)!.name, command);
  r.botAt = now + botPauseMs;
}

// Bots, and stand-ins for players who dropped out: the first one with a move, and that move.
function nextBotMove(b: Island, r: SettlersRoom) {
  for (const p of r.players) {
    const move = p.bot || p.standIn ? botMove(b, p.id) : null;
    if (move) return { id: p.id, move };
  }
  return null;
}

// What a screen sees of the board: its own hand and development cards, and only how many the others hold.
function islandView(board: Island, viewer?: string) {
  const { hands, deck, dev, ...publicBoard } = board;
  return {
    ...publicBoard,
    hand: viewer ? hands[viewer] : undefined,
    // An offer saved before offers could hold several cards.
    offer: typeof publicBoard.offer?.give === 'string' ? null : publicBoard.offer,
    bankEmpty: resources.filter((k) => !bankLeft(board)[k]),
    // How many cards everyone holds is public; which ones is not.
    handSizes: Object.fromEntries(Object.entries(hands).map(([id, hand]) => [id, handSize(hand)])),
    devHand: viewer ? (dev?.[viewer] ?? []) : undefined,
    devSizes: Object.fromEntries(Object.keys(hands).map((id) => [id, dev?.[id]?.length ?? 0])),
    deckLeft: deck?.length ?? 0,
  };
}

// Island Settlers on the engine. The board is the match; seats keep their names and colours on the room. Bots
// move between commands (`idle`), and the public score shows during the match, hidden points only at the end.
export const settlersModule: GameModule<Island, ReturnType<typeof islandView>, SettlersRoom> = {
  game: 'settlers',
  action: 'island',
  key: 'island',
  // One move can change several scores, such as taking the longest road from someone.
  liveScores: true,
  start(players, ctx, r) {
    // Two seats with the same colour would be hard to tell apart on the board.
    const used = new Set<string>();
    for (const p of r.players) {
      if (used.has(p.color.toLowerCase())) p.color = seatColors.find((c) => !used.has(c))!;
      used.add(p.color.toLowerCase());
    }
    r.botAt = ctx.now + botPauseMs;
    return startIsland(players);
  },
  move: (b, playerId, command, ctx, r) => play(b, r, playerId, command, ctx.now),
  wake: (b, r) => (nextBotMove(b, r) ? (r.botAt ?? 0) : 0),
  idle(b, ctx: MatchContext, r) {
    const next = ctx.now < (r.botAt ?? 0) ? null : nextBotMove(b, r);
    if (!next) return false;
    play(b, r, next.id, { ...next.move, revision: b.revision }, ctx.now);
    return true;
  },
  // Nobody is removed during a match: the host lets a bot take over the seat instead.
  leave() {},
  over: won,
  score: (b, playerId) => (won(b) ? totalPoints(b, playerId) : pointsFor(b, playerId)),
  view: (b, viewer) => islandView(b, viewer.id),
};
