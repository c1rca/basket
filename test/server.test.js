import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rankedSuggestions, cleanName, validateRecipeUrl, splitIngredient, migrateMeasurements, householdInitials, removeUsual, createAuthConfig, createRateLimiter, isUnsafeRequestOriginAllowed, createServer } from '../server.js';

async function request(server, path, { method = 'GET', headers = {}, body } = {}) {
  const address = server.address();
  const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers, body });
  return { status: response.status, headers: response.headers, body: await response.json() };
}

async function authServer(env = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'basket-auth-'));
  const server = await createServer({ env: { DATA_FILE: join(dir, 'grocery.json'), AUTH_DATA_FILE: join(dir, 'auth.json'), ...env } });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { server, dir };
}

test('passkey mode fails closed unless its complete secure configuration is present', async () => {
  assert.throws(() => createAuthConfig({ AUTH_MODE: 'passkey' }), /PUBLIC_ORIGIN/);
  assert.throws(() => createAuthConfig({ AUTH_MODE: 'passkey', PUBLIC_ORIGIN: 'http://basket.test', WEBAUTHN_RP_ID: 'basket.test', BOOTSTRAP_TOKEN_FILE: '/missing' }), /https/);
  assert.throws(() => createAuthConfig({ AUTH_MODE: 'unexpected' }), /AUTH_MODE/);
});

test('auth off remains the default and preserves anonymous list access', async () => {
  assert.deepEqual(createAuthConfig({}), { mode: 'off' });
  const { server } = await authServer();
  try {
    const result = await request(server, '/api/list');
    assert.equal(result.status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('health is public and every response carries baseline browser security headers', async () => {
  const { server } = await authServer();
  try {
    const health = await request(server, '/healthz');
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { ok: true });
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.match(health.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(health.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('Compose applies service security controls and uses the health endpoint', async () => {
  const compose = await readFile(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  assert.match(compose, /read_only: true/);
  assert.match(compose, /cap_drop:\n\s+- ALL/);
  assert.match(compose, /no-new-privileges:true/);
  assert.match(compose, /healthcheck:/);
  assert.match(compose, /require\('http'\)\.get\('http:\/\/127\.0\.0\.1:4173\/healthz'/);
});

test('production image installs Node dependencies from the committed lockfile', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /COPY package\.json package-lock\.json \.\/\nRUN npm ci/);
});

test('passkey mode protects list data and reports unauthenticated status', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'basket-token-'));
  const tokenFile = join(dir, 'bootstrap-token');
  await writeFile(tokenFile, '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
  const { server } = await authServer({ AUTH_MODE: 'passkey', PUBLIC_ORIGIN: 'https://basket.test', WEBAUTHN_RP_ID: 'basket.test', BOOTSTRAP_TOKEN_FILE: tokenFile });
  try {
    assert.deepEqual((await request(server, '/api/auth/status')).body, { mode: 'passkey', authenticated: false, canBootstrap: true });
    assert.equal((await request(server, '/api/list')).status, 401);
    assert.equal((await request(server, '/api/items', { method: 'POST', headers: { Origin: 'https://basket.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Milk' }) })).status, 401);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('cookie-authenticated unsafe requests require the configured origin', () => {
  assert.equal(isUnsafeRequestOriginAllowed('https://basket.test', 'https://basket.test'), true);
  assert.equal(isUnsafeRequestOriginAllowed('https://evil.test', 'https://basket.test'), false);
  assert.equal(isUnsafeRequestOriginAllowed(undefined, 'https://basket.test'), false);
});

test('fixed-window rate limiter rejects excess requests and resets after its window', () => {
  let now = 10_000;
  const limiter = createRateLimiter({ limit: 2, windowMs: 1_000, now: () => now });
  assert.equal(limiter.allow('192.0.2.1'), true);
  assert.equal(limiter.allow('192.0.2.1'), true);
  assert.equal(limiter.allow('192.0.2.1'), false);
  assert.equal(limiter.allow('192.0.2.2'), true);
  now += 1_000;
  assert.equal(limiter.allow('192.0.2.1'), true);
});

test('every passkey ceremony POST requires the configured exact origin', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'basket-origin-'));
  const tokenFile = join(dir, 'bootstrap-token');
  await writeFile(tokenFile, '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
  const { server } = await authServer({ AUTH_MODE: 'passkey', PUBLIC_ORIGIN: 'https://basket.test', WEBAUTHN_RP_ID: 'basket.test', BOOTSTRAP_TOKEN_FILE: tokenFile });
  try {
    for (const headers of [{ 'Content-Type': 'application/json' }, { Origin: 'https://evil.test', 'Content-Type': 'application/json' }]) {
      const result = await request(server, '/api/auth/register/options', { method: 'POST', headers, body: JSON.stringify({ bootstrapToken: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }) });
      assert.equal(result.status, 403);
      assert.deepEqual(result.body, { error: 'Request origin is not allowed.' });
    }
    const allowed = await request(server, '/api/auth/register/options', { method: 'POST', headers: { Origin: 'https://basket.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ bootstrapToken: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef' }) });
    assert.equal(allowed.status, 200);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('serves the pinned WebAuthn browser bundle without exposing node_modules', async () => {
  const { server } = await authServer();
  try {
    const address = server.address();
    const response = await fetch(`http://127.0.0.1:${address.port}/vendor/simplewebauthn-browser.js`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /SimpleWebAuthnBrowser/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('login screen ships a passkey enrollment and sign-in contract', async () => {
  const [html, app] = await Promise.all([
    readFile(new URL('../public/index.html', import.meta.url), 'utf8'),
    readFile(new URL('../public/app.js', import.meta.url), 'utf8')
  ]);
  assert.match(html, /id="auth-screen"/);
  assert.match(html, /id="passkey-button"/);
  assert.match(app, /startRegistration/);
  assert.match(app, /startAuthentication/);
});

test('usuals include an accessible delete context menu', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="usual-menu"[^>]*role="menu"/);
  assert.match(html, /id="usual-delete"[^>]*>Delete usual<\/button>/);
});

test('carrot icon uses the requested dark green background', async () => {
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.brand-mark\{[^}]*background:#152019/);
});

test('brand uses a carrot emoji beside Basket', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<span class="brand-mark" aria-hidden="true">🥕<\/span><span>Basket<\/span>/);
});

test('recipe dismissal controls are non-submit buttons', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /class="dialog-close" type="button"/);
  assert.match(html, /id="recipe-cancel" class="secondary" type="button"/);
});

test('cleans and consistently capitalizes item names at the boundary', () => {
  assert.equal(cleanName('  oat   milk  '), 'Oat milk');
  assert.equal(cleanName('olive oil'), 'Olive oil');
});

test('reads optional household initials from instance configuration', () => {
  assert.deepEqual(householdInitials('a, mom,  X '), ['A', 'M', 'X']);
  assert.deepEqual(householdInitials(''), []);
});
test('ranks history, filters query, and excludes current items', () => {
  const history = {
    milk: { name: 'Milk', count: 8, lastAdded: '2026-01-01' },
    oat: { name: 'Oat milk', count: 4, lastAdded: '2026-02-01' },
    eggs: { name: 'Eggs', count: 12, lastAdded: '2026-03-01' }
  };
  assert.deepEqual(rankedSuggestions(history, 'milk', ['Milk']).map(x => x.name), ['Oat milk']);
  assert.deepEqual(rankedSuggestions(history).map(x => x.name), ['Eggs', 'Milk', 'Oat milk']);
});

test('removes one usual without changing other saved history', () => {
  const history = { eggs: { name: 'Eggs' }, milk: { name: 'Milk' } };
  assert.equal(removeUsual(history, 'eggs'), true);
  assert.deepEqual(history, { milk: { name: 'Milk' } });
  assert.equal(removeUsual(history, 'Bread'), false);
});

test('accepts a public https recipe URL', () => {
  assert.equal(validateRecipeUrl('https://www.allrecipes.com/recipe/10813/best-chocolate-chip-cookies/'), 'https://www.allrecipes.com/recipe/10813/best-chocolate-chip-cookies/');
});

test('rejects unsafe and unsupported recipe URLs before importing', () => {
  for (const url of ['file:///etc/passwd', 'http://localhost:3000/recipe', 'http://127.0.0.1/recipe', 'http://10.0.0.8/recipe', 'https://[::1]/recipe']) {
    assert.throws(() => validateRecipeUrl(url), /public http/i);
  }
});

test('keeps recipe measurements as reference while learning the grocery item', () => {
  assert.deepEqual(splitIngredient('1 cup butter, softened'), { name: 'Butter', detail: '1 cup, softened' });
  assert.deepEqual(splitIngredient('2-4 tablespoons nonfat milk powder'), { name: 'Nonfat milk powder', detail: '2-4 tablespoons' });
  assert.deepEqual(splitIngredient('salt to taste'), { name: 'Salt to taste', detail: '' });
  assert.deepEqual(splitIngredient('2 kg / 4 lb pork shoulder (pork butt) (, skinless, boneless)'), { name: 'Pork shoulder', detail: '2 kg / 4 lb, pork butt, skinless, boneless' });
  assert.deepEqual(splitIngredient('1 jalapeno (, deseeded, chopped)'), { name: 'Jalapeno', detail: '1, deseeded, chopped' });
});

test('migrates legacy recipe lines so history learns only grocery names', () => {
  const state = { items: [{ id: '1', name: '1 tbsp olive oil' }], history: { '1 tbsp olive oil': { name: '1 tbsp olive oil', count: 2, lastAdded: '2026-01-01' } } };
  assert.equal(migrateMeasurements(state), true);
  assert.deepEqual(state.items[0], { id: '1', name: 'Olive oil', detail: '1 tbsp' });
  assert.deepEqual(state.history, { 'olive oil': { name: 'Olive oil', count: 2, lastAdded: '2026-01-01' } });
});
