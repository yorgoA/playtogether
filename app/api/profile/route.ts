import { env } from 'cloudflare:workers';
import { profileAvatars } from '@/lib/contract/profile';
import {
  client,
  current,
  exhausted,
  forget,
  hashToken,
  hit,
  minute,
  ownProfile,
  passwordHash,
  readJson,
  reply,
  sameHash,
  sameOrigin,
  sessionCookie,
  token,
} from '@/lib/server/profiles';

type Row = {
  id: string;
  name: string;
  birthday: string;
  avatar: string;
  salt: string;
  password_hash: string;
};
const sessionSeconds = 86400;
const avatars: readonly string[] = profileAvatars;
// A TV is not something you sign in to every night.
const tvSessionSeconds = 90 * 86400;
// How long a TV's code waits for a phone, and how many codes and approvals one address may try in 15 minutes.
const pairSeconds = 300;
const pairStarts = 10;
const pairApprovals = 10;
const pairCookie = 'pt_pair';
// No I, O, 0 or 1, which read alike on a TV. 32 letters, so every byte maps without bias.
const codeLetters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Wrong passwords allowed for one name, and requests from one address, in 15 minutes.
const wrongPasswords = 5;
const perAddress = 30;
const window = 15 * minute;
// New profiles from one address in an hour. Everyone on one Wi-Fi shares an address.
const registrations = 20;
// Name and avatar changes for one profile in an hour.
const edits = 20;

const tooMany = (seconds: number) =>
  reply({ error: 'Too many attempts. Try again later.' }, 429, {
    'Retry-After': String(Math.max(1, seconds)),
  });
const signedOut = (req: Request) => ({ 'Set-Cookie': sessionCookie(req, '', 0) });
const validPassword = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 8 && value.length <= 128;
const cleanName = (value: unknown) => {
  const name = typeof value === 'string' ? value.trim() : '';
  return name.length <= 32 ? name : '';
};

// Checks a password, counting wrong guesses per name. An unknown name costs the same time as a wrong password.
async function guess(row: Row | null, password: string, key: string) {
  const wait = await exhausted(key, wrongPasswords);
  if (wait) return { wait, good: false };
  const good = row
    ? sameHash(await passwordHash(password, row.salt), row.password_hash)
    : (await passwordHash(password, 'unknown-profile'), false);
  if (good) await forget(key);
  else await hit(key, wrongPasswords, window);
  return { wait: 0, good };
}
async function startSession(req: Request, profile: Row | Omit<Row, 'salt' | 'password_hash'>, tv = false) {
  const seconds = tv ? tvSessionSeconds : sessionSeconds;
  const session = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM profile_sessions WHERE expires<=? OR token=?').bind(
      Date.now(),
      await hashToken(token(req)),
    ),
    env.DB.prepare('INSERT INTO profile_sessions (token, profile_id, expires, tv) VALUES(?,?,?,?)').bind(
      await hashToken(session),
      profile.id,
      Date.now() + seconds * 1000,
      tv ? 1 : 0,
    ),
  ]);
  return reply({ profile: ownProfile({ ...profile, tv }) }, 200, {
    'Set-Cookie': sessionCookie(req, session, seconds),
  });
}

// The TV's secret for its code, sent only to /api/profile.
function pairSecretCookie(req: Request, value: string, seconds: number) {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${pairCookie}=${value}; Path=/api/profile; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure}`;
}
const pairSecret = (req: Request) =>
  req.headers
    .get('cookie')
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(pairCookie + '='))
    ?.slice(pairCookie.length + 1) || '';
const pairCode = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (v) => codeLetters[v % 32]).join('');

// Signing a TV in from a phone: the TV starts, a signed-in phone approves the code, then the TV claims a session.
// Knowing the code is not enough to claim it: that takes the secret in the TV's own cookie.
async function pair(req: Request, data: Record<string, unknown>) {
  const now = Date.now();
  if (data.action === 'pairStart') {
    const address = await hit('pair:start:ip:' + client(req), pairStarts, window);
    if (!address.allowed) return tooMany(address.retryAfter);
    await env.DB.prepare('DELETE FROM device_pairings WHERE expires<=?').bind(now).run();
    const secret = crypto.randomUUID();
    const expiresAt = now + pairSeconds * 1000;
    for (let i = 0; i < 5; i++) {
      const code = pairCode();
      const added = await env.DB.prepare(
        'INSERT OR IGNORE INTO device_pairings (code, secret, expires) VALUES (?,?,?)',
      )
        .bind(code, await hashToken(secret), expiresAt)
        .run();
      if (added.meta.changes)
        return reply({ code, expiresAt }, 200, { 'Set-Cookie': pairSecretCookie(req, secret, pairSeconds) });
    }
    return reply({ error: 'Please try again.' }, 503);
  }
  if (data.action === 'pairApprove') {
    const who = await current(req);
    if (!who) return reply({ error: 'Sign in first.' }, 401);
    const tries = await hit('pair:approve:ip:' + client(req), pairApprovals, window);
    if (!tries.allowed) return tooMany(tries.retryAfter);
    const code = typeof data.code === 'string' ? data.code.toUpperCase() : '';
    const approved = await env.DB.prepare(
      'UPDATE device_pairings SET profile_id=? WHERE code=? AND profile_id IS NULL AND expires>?',
    )
      .bind(who.id, code, now)
      .run();
    if (!approved.meta.changes)
      return reply({ error: 'This code is wrong or has expired. Ask the TV for a new one.' }, 404);
    return reply({ profile: ownProfile(who) });
  }
  // pairClaim. Taking the approved code and deleting it is one statement, so a code signs in one TV once.
  const secret = await hashToken(pairSecret(req));
  const taken = await env.DB.prepare(
    'DELETE FROM device_pairings WHERE secret=? AND profile_id IS NOT NULL AND expires>? RETURNING profile_id AS profileId',
  )
    .bind(secret, now)
    .first<{ profileId: string }>();
  if (taken) {
    const profile = await env.DB.prepare('SELECT id,name,birthday,avatar FROM profiles WHERE id=?')
      .bind(taken.profileId)
      .first<Omit<Row, 'salt' | 'password_hash'>>();
    if (profile) return startSession(req, profile, true);
  }
  const waiting = await env.DB.prepare('SELECT 1 FROM device_pairings WHERE secret=? AND expires>?')
    .bind(secret, now)
    .first();
  if (waiting) return reply({ profile: null }, 202);
  return reply({ error: 'This code has expired. Show a new one.' }, 410, {
    'Set-Cookie': pairSecretCookie(req, '', 0),
  });
}

export async function GET(req: Request) {
  return reply({ profile: ownProfile(await current(req)) });
}
export async function POST(req: Request) {
  if (!sameOrigin(req)) return reply({ error: 'Request not allowed.' }, 403);
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return reply({ error: 'Send JSON.' }, 415);
  const data = await readJson(req);
  if (data === 'tooLarge') return reply({ error: 'Request too large.' }, 413);
  if (!data) return reply({ error: 'Invalid request.' }, 400);

  if (data.action === 'logout') {
    await env.DB.prepare('DELETE FROM profile_sessions WHERE token=?')
      .bind(await hashToken(token(req)))
      .run();
    return reply({ profile: null }, 200, signedOut(req));
  }
  if (['pairStart', 'pairApprove', 'pairClaim'].includes(String(data.action))) return pair(req, data);

  // Actions for someone who is signed in. Changing or deleting also asks for the password again.
  if (['logoutAll', 'changePassword', 'deleteAccount'].includes(String(data.action))) {
    const who = await current(req);
    if (!who) return reply({ error: 'Sign in first.' }, 401);
    if (data.action === 'logoutAll') {
      // TVs signed in from a phone included, and any code approved that a TV has not claimed yet.
      await env.DB.batch([
        env.DB.prepare('DELETE FROM profile_sessions WHERE profile_id=?').bind(who.id),
        env.DB.prepare('DELETE FROM device_pairings WHERE profile_id=?').bind(who.id),
      ]);
      return reply({ profile: null }, 200, signedOut(req));
    }
    if (
      !validPassword(data.password) ||
      (data.action === 'changePassword' && !validPassword(data.newPassword))
    )
      return reply({ error: 'Use a password of 8–128 characters.' }, 400);
    const row = await env.DB.prepare('SELECT * FROM profiles WHERE id=?').bind(who.id).first<Row>();
    const check = await guess(row, data.password, 'login:name:' + who.name.toLowerCase());
    if (check.wait) return tooMany(check.wait);
    if (!check.good) return reply({ error: 'Incorrect password.' }, 401);
    if (data.action === 'deleteAccount') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM profile_sessions WHERE profile_id=?').bind(who.id),
        env.DB.prepare('DELETE FROM achievements WHERE profile_id=?').bind(who.id),
        env.DB.prepare('DELETE FROM favourites WHERE profile_id=?').bind(who.id),
        env.DB.prepare('DELETE FROM device_pairings WHERE profile_id=?').bind(who.id),
        env.DB.prepare('DELETE FROM profiles WHERE id=?').bind(who.id),
      ]);
      return reply({ profile: null }, 200, signedOut(req));
    }
    const salt = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('UPDATE profiles SET salt=?, password_hash=? WHERE id=?').bind(
        salt,
        await passwordHash(data.newPassword as string, salt),
        who.id,
      ),
      // Other devices must sign in again with the new password, and codes approved before it no longer sign a TV in.
      env.DB.prepare('DELETE FROM profile_sessions WHERE profile_id=? AND token<>?').bind(
        who.id,
        await hashToken(token(req)),
      ),
      env.DB.prepare('DELETE FROM device_pairings WHERE profile_id=?').bind(who.id),
    ]);
    return reply({ profile: ownProfile(who) });
  }

  // The signed-in profile's own name and avatar. Rooms keep the name and avatar a player joined with.
  if (data.action === 'rename' || data.action === 'avatar') {
    const who = await current(req);
    if (!who) return reply({ error: 'Sign in first.' }, 401);
    const name = cleanName(data.name);
    if (data.action === 'rename' && !name) return reply({ error: 'Use a name of 1–32 characters.' }, 400);
    if (data.action === 'avatar' && !avatars.includes(String(data.avatar)))
      return reply({ error: 'Pick one of the avatars.' }, 400);
    const limit = await hit('edit:profile:' + who.id, edits, 60 * minute);
    if (!limit.allowed) return tooMany(limit.retryAfter);
    if (data.action === 'avatar') {
      const avatar = String(data.avatar);
      await env.DB.prepare('UPDATE profiles SET avatar=? WHERE id=?').bind(avatar, who.id).run();
      return reply({ profile: ownProfile({ ...who, avatar }) });
    }
    // Names are unique ignoring case, so a rename can only fail on someone else's name.
    const result = await env.DB.prepare('UPDATE OR IGNORE profiles SET name=? WHERE id=?')
      .bind(name, who.id)
      .run();
    if (!result.meta.changes) return reply({ error: 'That profile name is taken.' }, 409);
    return reply({ profile: ownProfile({ ...who, name }) });
  }

  const name = cleanName(data.name);
  if (!name || !validPassword(data.password))
    return reply({ error: 'Use a name and a password of 8–128 characters.' }, 400);
  if (data.action !== 'register' && data.action !== 'login') return reply({ error: 'Unknown action.' }, 400);

  const address = await hit('account:ip:' + client(req), perAddress, window);
  if (!address.allowed) return tooMany(address.retryAfter);

  if (data.action === 'register') {
    const dob = data.birthday;
    const date = new Date(String(dob) + 'T00:00:00Z');
    if (
      typeof dob !== 'string' ||
      !/^\d{4}-\d\d-\d\d$/.test(dob) ||
      !Number.isFinite(date.getTime()) ||
      date.toISOString().slice(0, 10) !== dob ||
      date.getTime() > Date.now() ||
      dob < '1900-01-01'
    )
      return reply({ error: 'Enter a valid birth date.' }, 400);
    const created = await hit('register:ip:' + client(req), registrations, 60 * minute);
    if (!created.allowed) return tooMany(created.retryAfter);
    await env.DB.prepare('DELETE FROM rate_limits WHERE reset_at<=?').bind(Date.now()).run();
    const salt = crypto.randomUUID();
    const avatar =
      typeof data.avatar === 'string' && avatars.includes(data.avatar) ? data.avatar : avatars[0];
    const id = crypto.randomUUID();
    const result = await env.DB.prepare('INSERT OR IGNORE INTO profiles VALUES(?,?,?,?,?,?)')
      .bind(id, name, dob, avatar, salt, await passwordHash(data.password, salt))
      .run();
    if (!result.meta.changes) return reply({ error: 'That profile name is taken.' }, 409);
    return startSession(req, { id, name, birthday: dob, avatar });
  }

  const row = await env.DB.prepare('SELECT * FROM profiles WHERE name=?').bind(name).first<Row>();
  const check = await guess(row, data.password, 'login:name:' + name.toLowerCase());
  if (check.wait) return tooMany(check.wait);
  if (!row || !check.good) return reply({ error: 'Incorrect name or password.' }, 401);
  return startSession(req, row);
}
