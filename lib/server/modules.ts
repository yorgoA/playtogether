import { duelModule } from './duel';
import { matchOf, playsWith, type AnyModule, type MatchRoom } from './engine';
import { kingsModule } from './kings';
import { pyramidModule } from './pyramid';
import { quizModule } from './quiz';
import { settlersModule } from './settlers';
import { stormModule } from './storm';

// Every game runs on the shared engine.
export const modules: AnyModule[] = [
  stormModule,
  pyramidModule,
  kingsModule,
  duelModule,
  quizModule,
  settlersModule,
];

export const moduleForGame = (game: string) => modules.find((m) => m.game === game);
// `input` answers a round in every round game, so session.ts sends it to the room's own game instead.
export const moduleForAction = (action: unknown) =>
  action === 'input' ? undefined : modules.find((m) => playsWith(m, action));
export const moduleForHostAction = (action: unknown) => modules.find((m) => m.host?.action === action);
// The game whose match this room holds, if it runs on the engine.
export const activeModule = (r: MatchRoom) => modules.find((m) => matchOf(m, r) !== undefined);
