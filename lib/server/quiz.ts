import type { Difficulty, QuizPower, QuizType, QuizView } from '../contract/rooms';
import { crossOutAt, introMs, powerMs, quizPowers, quizTypes, revealMs, suspenseMs } from '../quiz/rules';
import type { GameModule, MatchContext } from './engine';
import { GameError } from './games';
import { addTiebreak, contends, maxTiebreaks, totalRounds } from './rounds';
import { ownQuestions, type Question } from './trivia';

export type QuizRound = { theme: string; type: QuizType; text: string; options: string[]; correct: number };
type Play = { from: string; power: QuizPower; to: string | null; bounced: boolean };
export type Quiz = {
  stage: 'intro' | 'power' | 'question' | 'suspense' | 'reveal';
  rounds: QuizRound[];
  // Powers each player still has. Each can be used once in a match.
  hands: Record<string, QuizPower[]>;
  // This round's choices; null saves them all for later.
  chosen: Record<string, { power: QuizPower | null; target?: string }>;
  plays: Play[];
  smoked: Record<string, number[]>;
  removed: Record<string, number[]>;
  rushed: string[];
  cost: Record<string, number>;
  picks: Record<string, { value: number; at: number }>;
  // Wrong answers the TV crosses out during the suspense, in order.
  crossed: number[];
  // Each bot's plan for this question: when it answers, and whether it knows the answer.
  aims?: Record<string, { at: number; right: boolean }>;
  // The match is over, where `reveal` is only the round's end.
  done?: boolean;
};
type Seat = {
  bot?: boolean;
  difficulty?: Difficulty;
  id: string;
  score: number;
  gained?: number;
  answered: boolean;
};
// The parts of a room a quiz works with.
export type QuizRoom = {
  phase: 'lobby' | 'playing' | 'paused' | 'results' | 'ended';
  quiz?: Quiz;
  players: Seat[];
  round: number;
  rounds: number;
  tiebreaks?: number;
  contenders?: string[];
  started: number;
  deadline: number;
  revealing?: boolean;
  asked?: string[];
};

function shuffle<T>(list: readonly T[]): T[] {
  const left = [...list];
  return Array.from(
    { length: left.length },
    () => left.splice(Math.floor(Math.random() * left.length), 1)[0],
  );
}

// Three powers in a match of five rounds, four in seven, five in ten. Everyone gets the same ones.
export function dealPowers(rounds: number, players: number): QuizPower[] {
  const extras = shuffle<QuizPower>(['thief', 'rush', 'mirror', 'copycat']);
  const kit: QuizPower[] = [
    'smoke',
    'half',
    'wager',
    ...extras.slice(0, rounds >= 10 ? 2 : rounds >= 7 ? 1 : 0),
  ];
  // Alone, there is nobody to aim at or be hit by.
  return players > 1 ? kit : kit.filter((p) => !quizPowers[p].target && p !== 'mirror');
}

const safeTypes = (Object.keys(quizTypes) as QuizType[]).filter((t) => t !== 'minefield');

function dealRounds(count: number, supply: Question[], asked: string[]): QuizRound[] {
  const seen = new Set(asked);
  const fresh = supply.filter((q) => !seen.has(q.text));
  // Questions from earlier matches only fill in once the fresh ones run out.
  const stale = shuffle(supply.filter((q) => seen.has(q.text)));
  const byTheme = new Map<string, Question[]>();
  for (const q of [...fresh, ...stale.slice(0, Math.max(0, count - fresh.length))])
    byTheme.set(q.theme, [...(byTheme.get(q.theme) ?? []), q]);
  let themes: string[] = [];
  let types: QuizType[] = [];
  let last = '';
  return Array.from({ length: count }, () => {
    if (!themes.length) {
      themes = shuffle([...byTheme.keys()].filter((t) => byTheme.get(t)!.length));
      // Themes are taken from the end, so a new lap never opens on the theme just played.
      if (themes.length > 1 && themes.at(-1) === last) themes.unshift(themes.pop()!);
    }
    if (!types.length) types = shuffle(Object.keys(quizTypes) as QuizType[]);
    const theme = themes.pop()!;
    last = theme;
    const list = byTheme.get(theme)!;
    const q = list.splice(Math.floor(Math.random() * list.length), 1)[0];
    const options = shuffle([q.right, ...q.wrong]);
    return { theme, type: types.pop()!, text: q.text, options, correct: options.indexOf(q.right) };
  });
}

export function startQuiz(r: QuizRoom, supply: Question[], now: number) {
  const pool = supply.length ? supply : ownQuestions;
  const asked = r.asked ?? [];
  // Rounds and spares are dealt together, so a spare repeats neither a question nor, while themes
  // last, a theme of this match. Spares count as asked only once played.
  const spares = Math.max(0, Math.min(maxTiebreaks, pool.length - r.rounds));
  const dealt = dealRounds(r.rounds + spares, pool, asked);
  const planned = dealt.slice(0, r.rounds);
  // A tie-break takes no points away, and Minefield does.
  const spare = dealt
    .slice(r.rounds)
    .map((q) => (q.type === 'minefield' ? { ...q, type: shuffle(safeTypes)[0] } : q));
  r.asked = [...asked, ...planned.map((q) => q.text)].slice(-100);
  const kit = dealPowers(r.rounds, r.players.length);
  r.quiz = {
    stage: 'intro',
    rounds: [...planned, ...spare],
    hands: Object.fromEntries(r.players.map((p) => [p.id, [...kit]])),
    chosen: {},
    plays: [],
    smoked: {},
    removed: {},
    rushed: [],
    cost: {},
    picks: {},
    crossed: [],
  };
  r.round = 0;
  nextRound(r, now);
}

function enter(r: QuizRoom, stage: Quiz['stage'], now: number, ms: number) {
  r.quiz!.stage = stage;
  r.started = now;
  r.deadline = now + ms;
}
function nextRound(r: QuizRoom, now: number) {
  r.round++;
  if (r.round > r.rounds) r.asked = [...(r.asked ?? []), roundOf(r).text].slice(-100);
  r.revealing = false;
  Object.assign(r.quiz!, {
    chosen: {},
    plays: [],
    smoked: {},
    removed: {},
    rushed: [],
    cost: {},
    picks: {},
    crossed: [],
    aims: {},
  });
  for (const p of r.players) {
    p.answered = false;
    p.gained = 0;
  }
  enter(r, 'intro', now, introMs);
}
const roundOf = (r: QuizRoom) => r.quiz!.rounds[r.round - 1];

function playPowers(r: QuizRoom) {
  const q = r.quiz!;
  const { correct } = roundOf(r);
  const here = (id?: string) => r.players.some((p) => p.id === id);
  for (const p of r.players) {
    const choice = q.chosen[p.id];
    if (!choice?.power) continue;
    const { power, target } = choice;
    const aimed = quizPowers[power].target;
    // The target left the room: the power stays in the hand.
    if (aimed && !here(target)) continue;
    q.hands[p.id] = q.hands[p.id].filter((held) => held !== power);
    const bounced = aimed && power !== 'copycat' && q.chosen[target!]?.power === 'mirror';
    q.plays.push({ from: p.id, power, to: aimed ? target! : null, bounced });
    const hit = bounced ? p.id : target!;
    if (power === 'smoke')
      q.smoked[hit] = [...new Set([...(q.smoked[hit] ?? []), ...shuffle([0, 1, 2, 3]).slice(0, 2)])];
    if (power === 'rush') q.rushed.push(hit);
    if (power === 'half') {
      q.removed[p.id] = shuffle([0, 1, 2, 3].filter((i) => i !== correct)).slice(0, 2);
      q.cost[p.id] = Math.max(100, Math.round(p.score * 0.2));
    }
  }
}
// When a player's time is up: earlier for those hit by Time Crunch.
function cutoff(r: QuizRoom, id: string) {
  const full = quizTypes[roundOf(r).type].ms;
  return r.started + (r.quiz!.rushed.includes(id) ? full / 2 : full);
}
// Moments within a stage when the quiz changes by itself: bots choosing a power or answering, and players hit
// by Time Crunch running out of time before the question does.
function quizWakes(r: QuizRoom): number[] {
  const q = r.quiz;
  if (q?.stage === 'power')
    return r.players
      .filter((p) => p.bot && !q.chosen[p.id] && q.hands[p.id]?.length && contends(r, p.id))
      .map(() => r.started + botPowerMs);
  if (q?.stage !== 'question') return [];
  const answers = r.players
    .filter((p) => p.bot && !p.answered && q.aims?.[p.id])
    .map((p) => r.started + q.aims![p.id].at);
  return [...q.rushed.map((id) => cutoff(r, id)), ...answers];
}
// Skips the wait once everyone who is still here has acted.
function hurryQuiz(r: QuizRoom, here: (p: Seat) => boolean, now: number) {
  const q = r.quiz!;
  const waiting = r.players.filter((p) => here(p) && contends(r, p.id));
  if (!waiting.length) return;
  if (q.stage === 'power' && waiting.every((p) => q.chosen[p.id] || !q.hands[p.id]?.length))
    toQuestion(r, now);
  else if (q.stage === 'question' && waiting.every((p) => p.answered || now >= cutoff(r, p.id)))
    toSuspense(r, now);
}
function toQuestion(r: QuizRoom, now: number) {
  playPowers(r);
  enter(r, 'question', now, quizTypes[roundOf(r).type].ms);
  planBots(r);
}
function toSuspense(r: QuizRoom, now: number) {
  const q = r.quiz!;
  // Speed was measured from the start of the question, which `started` stops meaning now.
  for (const pick of Object.values(q.picks)) pick.at -= r.started;
  q.crossed = shuffle([0, 1, 2, 3].filter((i) => i !== roundOf(r).correct)).slice(0, crossOutAt.length);
  enter(r, 'suspense', now, suspenseMs);
}

function earnings(r: QuizRoom): Record<string, number> {
  const q = r.quiz!;
  const round = roundOf(r);
  const { ms } = quizTypes[round.type];
  const ids = r.players.map((p) => p.id);
  const right = (id: string) => q.picks[id]?.value === round.correct;
  const winners = ids.filter(right).length;
  const left = (id: string) => Math.max(0, 1 - q.picks[id].at / ms);
  const worth: Record<QuizType, (id: string) => number> = {
    accuracy: () => 1000,
    minefield: () => 1000,
    speed: (id) => 200 + Math.round(1000 * left(id)),
    balanced: (id) => 500 + Math.round(500 * left(id)),
    jackpot: () => Math.round((600 + 400 * ids.length) / winners),
  };
  const gains: Record<string, number> = {};
  for (const id of ids) {
    const allIn = q.plays.some((p) => p.from === id && p.power === 'wager');
    if (right(id)) gains[id] = worth[round.type](id) * (allIn ? 2 : 1);
    else if (allIn) gains[id] = -1000;
    else gains[id] = round.type === 'minefield' && q.picks[id] ? -500 : 0;
  }
  // Copies first, so the order people sit in never changes a score.
  const own = { ...gains };
  for (const { from, power, to } of q.plays)
    if (power === 'copycat' && ids.includes(from) && ids.includes(to!))
      gains[from] = Math.max(own[from], own[to!]);
  for (const { from, power, to, bounced } of q.plays) {
    if (!ids.includes(from) || (to && !ids.includes(to))) continue;
    if (power === 'half') gains[from] -= q.cost[from];
    if (power === 'thief') {
      const [thief, victim] = bounced ? [to!, from] : [from, to!];
      if (right(thief) && !right(victim)) {
        gains[thief] += 400;
        gains[victim] -= 400;
      }
    }
  }
  // Bystanders watch a tie-break: nothing they pick can score.
  for (const id of ids) if (!contends(r, id)) gains[id] = 0;
  return gains;
}

// Moves on when time is up. Returns false when nothing happened, or 'over' after the last round.
function advanceQuiz(r: QuizRoom, here: (p: Seat) => boolean, now: number): boolean | 'over' {
  const q = r.quiz!;
  if (now < r.deadline) {
    // Everyone still to answer may have run out of time under Time Crunch.
    const before = q.stage;
    if (before === 'question' && q.rushed.length) hurryQuiz(r, here, now);
    return q.stage !== before;
  }
  if (q.stage === 'intro') {
    if (r.round <= r.rounds && r.players.some((p) => q.hands[p.id]?.length)) enter(r, 'power', now, powerMs);
    else toQuestion(r, now);
  } else if (q.stage === 'power') toQuestion(r, now);
  else if (q.stage === 'question') toSuspense(r, now);
  else if (q.stage === 'suspense') {
    const gains = earnings(r);
    for (const p of r.players) {
      p.gained = gains[p.id];
      p.score += gains[p.id];
    }
    r.revealing = true;
    enter(r, 'reveal', now, revealMs);
  } else if (r.round >= totalRounds(r)) return 'over';
  else nextRound(r, now);
  return true;
}

function choosePower(r: QuizRoom, id: string, command: Record<string, unknown>) {
  const q = r.quiz!;
  if (r.round > r.rounds) throw new GameError('There are no powers in a tie-break.', 409);
  if (q.stage !== 'power' || command.round !== r.round)
    throw new GameError('Powers are closed for this round.', 409);
  if (q.chosen[id]) return;
  const power = command.power as QuizPower | null;
  if (power === null) {
    q.chosen[id] = { power };
    return;
  }
  if (!q.hands[id]?.includes(power)) throw new GameError('You have already used that power.');
  const target = command.target as string | undefined;
  if (quizPowers[power].target && (target === id || !r.players.some((p) => p.id === target)))
    throw new GameError('Choose another player.');
  q.chosen[id] = { power, target: quizPowers[power].target ? target : undefined };
}

function answerQuiz(r: QuizRoom, p: Seat, command: Record<string, unknown>, now: number) {
  const q = r.quiz!;
  if (q.stage !== 'question' || command.round !== r.round) throw new GameError('This round is closed.', 409);
  if (!contends(r, p.id)) throw new GameError('Only the players tied for first play the tie-break.', 403);
  if (p.answered) return;
  const { value } = command;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 3)
    throw new GameError('Choose one answer.');
  if (now >= cutoff(r, p.id)) throw new GameError('Your time is up.', 409);
  if (q.removed[p.id]?.includes(value)) throw new GameError('That answer is gone.');
  q.picks[p.id] = { value, at: now };
  p.answered = true;
}

// The correct answer and everyone's picks go only to the TV, and only once revealed.
export function quizView(r: QuizRoom, viewer: string | undefined, host: boolean, clock: number) {
  const q = r.quiz!;
  const round = roundOf(r);
  const asking = q.stage === 'question';
  const reveal = q.stage === 'reveal';
  const conceal = (option: string, i: number) => {
    if (host) return asking ? '' : option;
    if (!viewer || !asking) return '';
    return q.smoked[viewer]?.includes(i) || q.removed[viewer]?.includes(i) ? '' : option;
  };
  const view: QuizView = {
    stage: q.stage,
    theme: round.theme,
    type: round.type,
    chosen: r.players.filter((p) => q.chosen[p.id] || !q.hands[p.id]?.length).map((p) => p.id),
    plays: q.plays,
    crossed:
      host && q.stage === 'suspense' ? q.crossed.filter((_, i) => clock - r.started >= crossOutAt[i]) : [],
    picks: host && reveal ? Object.fromEntries(Object.entries(q.picks).map(([id, p]) => [id, p.value])) : {},
  };
  if (viewer)
    view.mine = {
      powers: q.hands[viewer] ?? [],
      choice: q.chosen[viewer]?.power ?? null,
      smoked: asking ? (q.smoked[viewer] ?? []) : [],
      removed: asking ? (q.removed[viewer] ?? []) : [],
      until: asking ? cutoff(r, viewer) : r.deadline,
      right: reveal ? q.picks[viewer]?.value === round.correct : null,
      silent: reveal && !q.picks[viewer],
    };
  return {
    view,
    question:
      q.stage === 'intro' || q.stage === 'power'
        ? null
        : { text: round.text, options: round.options.map(conceal) },
    correct: host && reveal ? round.correct : null,
  };
}

// How often a bot knows the answer (otherwise it guesses), and when it answers, as a share of the time.
const botSkill: Record<Difficulty, { right: number; from: number; to: number }> = {
  easy: { right: 0.3, from: 0.45, to: 0.85 },
  normal: { right: 0.55, from: 0.3, to: 0.65 },
  hard: { right: 0.8, from: 0.15, to: 0.4 },
};
// How far into the power stage bots choose, so the table sees them think.
export const botPowerMs = 2500;
const pick = <T>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];

// Easy keeps its powers. Normal plays one a round in three, never at a player. Hard plays one every round,
// aiming at the leader, but no 50:50: it mostly knows the answer, so the cost would be wasted.
function botPower(r: QuizRoom, id: string, level: Difficulty) {
  const hand = r.quiz!.hands[id] ?? [];
  const others = r.players.filter((p) => p.id !== id);
  const usable = hand.filter((p) =>
    level === 'hard' ? p !== 'half' && (!quizPowers[p].target || others.length) : !quizPowers[p].target,
  );
  if (level === 'easy' || !usable.length || (level === 'normal' && Math.random() >= 1 / 3))
    return { power: null };
  const power = pick(usable);
  const leader = others.reduce((a, b) => (b.score > a.score ? b : a), others[0]);
  return quizPowers[power].target ? { power, target: leader.id } : { power };
}

// Rolled once, when the question starts, so the plan is saved with the room and holds on every request.
function planBots(r: QuizRoom) {
  const q = r.quiz!;
  const { ms } = quizTypes[roundOf(r).type];
  q.aims = {};
  for (const p of r.players) {
    if (!p.bot || !contends(r, p.id)) continue;
    const skill = botSkill[p.difficulty ?? 'normal'];
    q.aims[p.id] = {
      at: Math.round(ms * (skill.from + Math.random() * (skill.to - skill.from))),
      right: Math.random() < skill.right,
    };
  }
}

// Plays for the bots whose moment has come. Returns whether one acted. Bystanders sit out a tie-break.
function quizBots(r: QuizRoom, bots: Record<string, Difficulty>, now: number) {
  const q = r.quiz!;
  let acted = false;
  for (const p of r.players) {
    const level = bots[p.id];
    if (!level || !contends(r, p.id)) continue;
    if (q.stage === 'power' && !q.chosen[p.id] && q.hands[p.id]?.length && now >= r.started + botPowerMs) {
      choosePower(r, p.id, { round: r.round, ...botPower(r, p.id, level) });
      acted = true;
    } else if (q.stage === 'question' && !p.answered) {
      const aim = q.aims?.[p.id];
      if (!aim) continue;
      const at = r.started + aim.at;
      if (now < at || at >= cutoff(r, p.id)) continue;
      const { correct } = roundOf(r);
      const allowed = [0, 1, 2, 3].filter((i) => !q.removed[p.id]?.includes(i));
      // Smoke hides answers from bots too: one that cannot see the right one guesses, like one that never knew.
      const knows = aim.right && !q.smoked[p.id]?.includes(correct);
      const value = knows ? correct : pick(allowed);
      answerQuiz(r, p, { round: r.round, value }, at);
      acted = true;
    }
  }
  return acted;
}

const here = (ctx: MatchContext) => (p: Seat) => ctx.connected.includes(p.id);

// Rounds of one question each, with powers, bots and tie-breaks on a timer. Answers come as `input` and powers
// as `quizPower`. The round, its clock and the players' answers and scores sit on the room, where the screens
// read them, so this game gets the room and keeps the clock itself: answers are timed from `started`.
export const quizModule: GameModule<Quiz, ReturnType<typeof quizView>, QuizRoom> = {
  game: 'quiz',
  action: ['input', 'quizPower'],
  key: 'quiz',
  ownClock: true,
  start(_players, ctx, r) {
    startQuiz(r, ctx.questions ?? [], ctx.now);
    return r.quiz!;
  },
  move(_q, playerId, command, ctx, r) {
    if (command.action === 'quizPower') choosePower(r, playerId, command);
    else
      answerQuiz(
        r,
        r.players.find((p) => p.id === playerId)!,
        command,
        ctx.now,
      );
    hurryQuiz(r, here(ctx), ctx.now);
  },
  wake: (_q, r) => [r.deadline, ...quizWakes(r)],
  // Bots act first, so an answer planned before the deadline still counts.
  tick(q, ctx, r) {
    const acted = quizBots(r, ctx.bots, ctx.now);
    if (acted) hurryQuiz(r, here(ctx), ctx.now);
    const moved = advanceQuiz(r, here(ctx), ctx.now);
    if (moved !== 'over') return acted || moved;
    // A tie-break needs a spare question. Rooms from before tie-breaks have none.
    if (addTiebreak(r, !!q.rounds[r.round])) advanceQuiz(r, here(ctx), ctx.now);
    else q.done = true;
    return true;
  },
  resume(q, ms) {
    if (q.stage === 'question') for (const pick of Object.values(q.picks)) pick.at += ms;
  },
  leave: (_q, _id, ctx, r) => hurryQuiz(r, here(ctx), ctx.now),
  over: (q) => !!q.done,
  score: (_q, playerId, r) => r.players.find((p) => p.id === playerId)?.score ?? 0,
  view: (_q, viewer, r) => quizView(r, viewer.id, viewer.host, viewer.clock),
};
