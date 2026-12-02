import { env } from 'cloudflare:workers';
import type { Game } from './games';
import type { Room } from './session';

// One achievement: earned by a signed-in player when a match of `game` ends, judged from the room as it ended.
// `bots` marks the ones a player can earn alone with bots; the others need at least two human players.
export type Achievement = {
  id: string;
  game: Game;
  bots?: boolean;
  earned(r: Room, playerId: string): boolean;
};

// The list comes from #83. Until it is written, nobody earns anything.
export const achievements: Achievement[] = [];

// Saves what each signed-in seat earned in the match that just ended. Guests, bots and seats a stand-in bot is
// playing when the match ends earn nothing, and a match that ended because players left awards nothing at all.
// An achievement already earned keeps its first date. A failure here never stops the game.
export async function award(r: Room, now: number) {
  if (!env.DB || r.endedEarly) return;
  try {
    const humans = r.players.filter((p) => !p.bot).length;
    const rows = achievements
      .filter((a) => a.game === r.game && (a.bots || humans >= 2))
      .flatMap((a) =>
        r.players
          .filter((p) => p.profileId && !p.bot && !p.standIn && a.earned(r, p.id))
          .map((p) => [p.profileId!, a.id]),
      );
    if (!rows.length) return;
    await env.DB.batch(
      rows.map(([profileId, achievementId]) =>
        env.DB.prepare(
          'INSERT OR IGNORE INTO achievements (profile_id, achievement_id, game, earned_at) VALUES (?,?,?,?)',
        ).bind(profileId, achievementId, r.game, now),
      ),
    );
  } catch (e) {
    console.error('Saving achievements failed', e instanceof Error ? e.message : 'unknown');
  }
}

// Whether a request just ended the match: the moment achievements are judged.
export const ended = (before: Room['phase'], r: Room) => before !== 'results' && r.phase === 'results';
