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
]);
export type ProfileRequest = z.infer<typeof ProfileRequest>;

// What may be said of a profile beyond its owner: whether it is 18 or over, never the birth date.
export const PublicProfile = z
  .object({ id: z.string(), name: z.string(), avatar: z.string(), adult: z.boolean() })
  .strict();
export type PublicProfile = z.infer<typeof PublicProfile>;
// The signed-in profile seen by its owner, who also gets their birth date, read-only.
export const OwnProfile = PublicProfile.extend({ birthday: z.string().regex(/^\d{4}-\d\d-\d\d$/) }).strict();
export type OwnProfile = z.infer<typeof OwnProfile>;

// 200 for GET and POST /api/profile, to the signed-in owner only. `profile` is null when nobody is signed in.
export const ProfileResponse = z.object({ profile: OwnProfile.nullable() }).strict();

// 200 for GET /api/after-hours. 403 when the profile is not an adult.
export const AfterHoursResponse = z
  .object({
    games: z.array(z.enum(gameIds)),
  })
  .strict();
