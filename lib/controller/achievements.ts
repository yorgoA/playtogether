// A game's achievements for the game page, read from the profile page's list (lib/controller/profile.ts),
// so both pages show the same ids, names and secrets. That list is a placeholder until #83 and #94 land.
import {achievements,loadProgress as sampleProgress,type Earned} from './profile';

export type {Earned};
export type GameAchievement={id:string;name:string;how:string;funny?:boolean;secret:boolean};

// A game's own achievements and its bot ones (`bots-…-quiz`), as the player may see them: adult ones only
// on an 18+ account. Anything not marked visible stays secret until it is earned.
export function gameAchievements(game:string,adult:boolean):GameAchievement[]{
 return achievements
  .filter(a=>(a.group===game||(a.group==='bots'&&a.id.endsWith('-'+game)))&&(adult||!a.adult))
  .map(a=>({id:a.id,name:a.name,how:a.how,funny:a.funny,secret:!a.visible}));
}

// Nothing is awarded yet, so a signed-in player has earned nothing. In development the profile page's
// sample progress shows, so every state of the page can be seen.
export async function loadProgress():Promise<Earned[]>{
 return import.meta.env.DEV?sampleProgress():[];
}
