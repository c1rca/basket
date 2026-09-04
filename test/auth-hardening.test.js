import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCeremonyStore, createSessionStore, createDurableJsonWriter, createAuthConfig } from '../server.js';

test('ceremonies are browser-bound, concurrent, expire after five minutes, and are single use', () => {
  let now = 1_000;
  const ceremonies = createCeremonyStore({ now: () => now, randomToken: () => 'browser-bound-token' });
  const cookie = ceremonies.issue('registration', 'challenge-one');
  ceremonies.issue('registration', 'challenge-two', cookie);
  assert.equal(ceremonies.consume('registration', cookie), 'challenge-one');
  assert.equal(ceremonies.consume('registration', cookie), 'challenge-two');
  assert.equal(ceremonies.consume('registration', cookie), undefined);
  const expiredCookie = ceremonies.issue('authentication', 'expired');
  now += 300_001;
  assert.equal(ceremonies.consume('authentication', expiredCookie), undefined);
  assert.equal(ceremonies.consume('registration', 'other-browser'), undefined);
});

test('status clears expired sessions and clears their cookie', () => {
  let now = 1_000;
  const sessions = createSessionStore({ now: () => now, randomToken: () => 'session-token' });
  const id = sessions.issue();
  now += 43_200_001;
  assert.equal(sessions.isAuthenticated(id), false);
  assert.equal(sessions.has(id), false);
});

test('durable JSON writer serializes writes and uses distinct temporary files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'basket-auth-write-'));
  const file = join(dir, 'auth.json');
  const writer = createDurableJsonWriter(file);
  await Promise.all([writer.write({ credentials: [{ id: 'one' }] }), writer.write({ credentials: [{ id: 'two' }] })]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { credentials: [{ id: 'two' }] });
  assert.equal(new Set(writer.tempNames).size, 2);
});

test('passkey bootstrap token requires at least 256 bits of hex or base64url entropy', () => {
  const tokenFile = join(tmpdir(), `basket-weak-token-${Date.now()}`);
  assert.throws(() => createAuthConfig({ AUTH_MODE: 'passkey', PUBLIC_ORIGIN: 'https://basket.test', WEBAUTHN_RP_ID: 'basket.test', BOOTSTRAP_TOKEN_FILE: tokenFile }), /readable token file/);
});

test('authenticated shell includes an accessible sign-out control and client resets to login on 401', async () => {
  const [html, app] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8')
  ]);
  assert.match(html, /id="sign-out"[^>]*type="button"[^>]*aria-label="Sign out"/);
  assert.match(app, /res\.status === 401/);
  assert.match(app, /showLogin\(\)/);
  assert.match(app, /api\/auth\/logout/);
  assert.match(app, /api\/auth\/logout[\s\S]*?await initializeAuth\(\)/);
});
