import { z } from 'zod';
import { gameIds } from './rooms';

// The profile API (/api/profile). Sessions travel in an HttpOnly cookie, never in a body.

const name = z.string().min(1).max(32);
const password = z.string().min(8).max(128);
// The emoji a profile can use: the rooms' choice, plus the owl profiles have always had. The first is the default.
export const profileAvatars = ['🦊', '🐼', '🐸', '🐙', '🐯', '🐨', '🐧', '🐱', '🦉'] as const;

export const ProfileRequest = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('register'),
    name,
    password,
    birthday: z.string().regex(/^\d{4}-\d\d-\d\d$/),
    avatar: z.string().max(8).optional(),
  }),
  z.object({ action: z.literal('login'), name, password }),
  z.object({ action: z.literal('logout') }),
  z.object({ action: z.literal('logoutAll') }),
  z.object({ action: z.literal('changePassword'), password, newPassword: password }),
  z.object({ action: z.literal('deleteAccount'), password }),
  // The signed-in profile's own name and avatar. Names stay unique, ignoring case.
  z.object({ action: z.literal('rename'), name }),
  z.object({ action: z.literal('avatar'), avatar: z.enum(profileAvatars) }),
  // Signing a TV in from a phone. The TV starts and then claims; a signed-in phone approves the code.
  z.object({ action: z.literal('pairStart') }),
  z.object({ action: z.literal('pairApprove'), code: z.string().regex(/^[A-Za-z2-9]{6}$/) }),
  z.object({ action: z.literal('pairClaim') }),
]);
export type ProfileRequest = z.infer<typeof ProfileRequest>;

// What may be said of a profile beyond its owner: whether it is 18 or over, never the birth date.
export const PublicProfile = z
  .object({ id: z.string(), name: z.string(), avatar: z.string(), adult: z.boolean() })
  .strict();
export type PublicProfile = z.infer<typeof PublicProfile>;
// The signed-in profile seen by its owner, who also gets their birth date, read-only. A TV signed in from a phone
// is a shared screen, so it never gets the birth date.
export const OwnProfile = PublicProfile.extend({ birthday: z.string().regex(/^\d{4}-\d\d-\d\d$/).optional() }).strict();
export type OwnProfile = z.infer<typeof OwnProfile>;

// 200 for GET and POST /api/profile, to the signed-in owner only. `profile` is null when nobody is signed in.
export const ProfileResponse = z.object({ profile: OwnProfile.nullable() }).strict();

// The signed-in profile's own progress (/api/profile/progress). 401 when nobody is signed in.
// POST { action: 'favourite', game, favourite } adds or removes a favourite game and answers the same.
export const ProgressRequest = z
  .object({ action: z.literal('favourite'), game: z.enum(gameIds), favourite: z.boolean() })
  .strict();
export type ProgressRequest = z.infer<typeof ProgressRequest>;
export const ProgressResponse = z
  .object({
    // Oldest first. `earnedAt` is in milliseconds since 1970.
    achievements: z.array(z.object({ id: z.string(), game: z.enum(gameIds), earnedAt: z.number() }).strict()),
    favourites: z.array(z.enum(gameIds)),
  })
  .strict();
export type ProgressResponse = z.infer<typeof ProgressResponse>;
// pairApprove answers with the phone's own profile. pairClaim answers 202 with `profile: null` while the code
// waits for a phone, 200 with the TV's new profile once approved, and 410 once the code has expired.

// 200 for pairStart. The TV shows `code` (and a QR code to /pair?code=…) until `expiresAt`, then starts again.
// The secret that claims the session goes in an HttpOnly cookie, never in the body.
export const PairStartResponse = z.object({ code: z.string().regex(/^[A-Z2-9]{6}$/), expiresAt: z.number() }).strict();

// 200 for GET /api/after-hours. 403 when the profile is not an adult.
export const AfterHoursResponse = z
  .object({
    games: z.array(z.enum(gameIds)),
  })
  .strict();
