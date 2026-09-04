import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';

const root = dirname(fileURLToPath(import.meta.url));
const publicDir = join(root, 'public');
let dataFile = process.env.DATA_FILE || join(root, 'data', 'grocery.json');
const port = Number(process.env.PORT || 4173);
const execFile = promisify(execFileCallback);
const starter = ['Milk', 'Bananas', 'Eggs', 'Bread', 'Avocados', 'Apples', 'Chicken', 'Yogurt', 'Coffee', 'Spinach', 'Cheese', 'Pasta'];
let state;
let writeQueue = Promise.resolve();

const AUTH_TTL_MS = 43_200_000;
const CEREMONY_TTL_MS = 300_000;
const secureToken = () => randomBytes(32).toString('base64url');
const clearSessionCookie = () => 'basket_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0';
const ceremonyCookie = token => `basket_ceremony=${encodeURIComponent(token)}; Path=/api/auth; HttpOnly; Secure; SameSite=Strict; Max-Age=300`;

export function createCeremonyStore({ now = Date.now, randomToken = secureToken } = {}) {
  const entries = new Map();
  const prune = () => { for (const [token, ceremonies] of entries) { const live = ceremonies.filter(x => x.expiresAt > now()); if (live.length) entries.set(token, live); else entries.delete(token); } };
  return {
    issue(type, challenge, token = randomToken()) { prune(); const ceremonies = entries.get(token) || []; ceremonies.push({ type, challenge, expiresAt: now() + CEREMONY_TTL_MS }); entries.set(token, ceremonies); return token; },
    consume(type, token) { prune(); const ceremonies = entries.get(token); const index = ceremonies?.findIndex(x => x.type === type) ?? -1; if (index < 0) return undefined; const [ceremony] = ceremonies.splice(index, 1); if (!ceremonies.length) entries.delete(token); return ceremony.challenge; },
    take(type, token) { prune(); return (entries.get(token) || []).filter(x => x.type === type).map(x => x.challenge); },
    consumeChallenge(type, token, challenge) { const ceremonies = entries.get(token); const index = ceremonies?.findIndex(x => x.type === type && x.challenge === challenge) ?? -1; if (index < 0) return false; ceremonies.splice(index, 1); if (!ceremonies.length) entries.delete(token); return true; }
  };
}

export function createSessionStore({ now = Date.now, randomToken = secureToken } = {}) {
  const sessions = new Map();
  return { issue() { const id = randomToken(); sessions.set(id, now() + AUTH_TTL_MS); return id; }, isAuthenticated(id) { const expiresAt = sessions.get(id); if (!expiresAt || expiresAt <= now()) { sessions.delete(id); return false; } return true; }, has: id => sessions.has(id), delete: id => sessions.delete(id) };
}

export function createDurableJsonWriter(file) {
  let queue = Promise.resolve();
  const tempNames = [];
  return { tempNames, write(value) { const snapshot = JSON.stringify(value, null, 2); const temp = `${file}.${randomUUID()}.tmp`; tempNames.push(temp); queue = queue.catch(() => {}).then(async () => { await mkdir(dirname(file), { recursive: true }); await writeFile(temp, snapshot); await rename(temp, file); }); return queue; } };
}

export function createAuthConfig(env = process.env) {
  const mode = env.AUTH_MODE || 'off';
  if (!['off', 'passkey'].includes(mode)) throw new Error('AUTH_MODE must be "off" or "passkey".');
  if (mode === 'off') return { mode };
  if (!env.PUBLIC_ORIGIN) throw new Error('PUBLIC_ORIGIN is required when AUTH_MODE=passkey.');
  let origin;
  try { origin = new URL(env.PUBLIC_ORIGIN); } catch { throw new Error('PUBLIC_ORIGIN must be an exact https origin.'); }
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('PUBLIC_ORIGIN must be an exact https origin.');
  if (!env.WEBAUTHN_RP_ID || env.WEBAUTHN_RP_ID !== origin.hostname) throw new Error('WEBAUTHN_RP_ID must exactly match the PUBLIC_ORIGIN hostname.');
  if (!env.BOOTSTRAP_TOKEN_FILE || !existsSync(env.BOOTSTRAP_TOKEN_FILE)) throw new Error('BOOTSTRAP_TOKEN_FILE must name a readable token file.');
  const bootstrapToken = readFileSync(env.BOOTSTRAP_TOKEN_FILE, 'utf8').trim();
  if (!/^(?:[A-Fa-f0-9]{64}|[A-Za-z0-9_-]{43})$/.test(bootstrapToken)) throw new Error('BOOTSTRAP_TOKEN_FILE must contain a 256-bit hex or base64url token.');
  return { mode, origin: origin.origin, rpID: env.WEBAUTHN_RP_ID, bootstrapToken, dataFile: env.AUTH_DATA_FILE || join(root, 'data', 'auth.json') };
}

export const isUnsafeRequestOriginAllowed = (origin, expectedOrigin) => origin === expectedOrigin;

export function createRateLimiter({ limit, windowMs, now = Date.now }) {
  const entries = new Map();
  return {
    allow(key) {
      const current = now();
      const entry = entries.get(key);
      if (!entry || current >= entry.resetAt) { entries.set(key, { count: 1, resetAt: current + windowMs }); return true; }
      if (entry.count >= limit) return false;
      entry.count += 1;
      return true;
    }
  };
}

function parseCookies(header = '') { return Object.fromEntries(header.split(';').map(x => x.trim().split('=').map(decodeURIComponent)).filter(x => x.length === 2)); }
function base64url(bytes) { return Buffer.from(bytes).toString('base64url'); }
function fromBase64url(value) { return Uint8Array.from(Buffer.from(value, 'base64url')); }
async function loadAuth(file) { try { return JSON.parse(await readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return { credentials: [] }; throw error; } }
function sessionCookie(id) { return `basket_session=${encodeURIComponent(id)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`; }
function publicCredential(record) { return { id: record.id, publicKey: fromBase64url(record.publicKey), counter: record.counter, transports: record.transports }; }


export const cleanName = value => {
  const text = String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 160);
  return text ? text[0].toLocaleUpperCase() + text.slice(1) : text;
};
export function householdInitials(value) {
  return String(value ?? '').split(',').map(x => x.trim()).filter(Boolean).slice(0, 4).map(x => x[0].toLocaleUpperCase());
}
export const normalized = value => cleanName(value).toLocaleLowerCase();
export function splitIngredient(line) {
  const raw = cleanName(line);
  const amount = '(?:\\d+(?:\\s+\\d+\\/\\d+|[./-]\\d+)?|[¼½¾⅓⅔⅛⅜⅝⅞]+)';
  const unit = '(?:cups?|tablespoons?|teaspoons?|tbsp\\.?|tsp\\.?|ounces?|oz\\.?|pounds?|lbs?\\.?|grams?|g|kilograms?|kg|milliliters?|ml|liters?|l|cloves?|cans?|packages?|pinches?|dash(?:es)?)\\b\\.?';
  const [, measure = '', unparsed = raw] = raw.match(new RegExp(`^((?:${amount}\\s*(?:${unit})?\\s*(?:\\/\\s*)?)+)(.*)$`, 'i')) || [];
  const ingredient = unparsed.trim().replace(/\(\s*,\s*/g, ', ');
  const comma = ingredient.indexOf(',');
  const primary = (comma < 0 ? ingredient : ingredient.slice(0, comma)).trim();
  let note = comma < 0 ? '' : ingredient.slice(comma + 1).trim();
  if (!note.includes('(')) note = note.replace(/\)+$/, '');
  const aliases = [...primary.matchAll(/\(([^()]*)\)/g)].map(x => x[1].trim()).filter(Boolean);
  const name = cleanName(primary.replace(/\s*\([^()]*\)/g, '') || raw);
  return { name, detail: cleanName([measure.trim(), ...aliases, note].filter(Boolean).join(', ')) };
}
export function migrateMeasurements(data) {
  let changed = false;
  for (const item of data.items || []) {
    const originalName = item.name;
    item.name = cleanName(item.name);
    if (item.name !== originalName) {
      const record = data.history?.[normalized(originalName)];
      if (record) record.name = item.name;
      changed = true;
    }
    if (item.detail) continue;
    const parsed = splitIngredient(item.name);
    if (!parsed.detail || parsed.name === item.name) continue;
    const oldKey = normalized(item.name);
    const newKey = normalized(parsed.name);
    item.name = parsed.name;
    item.detail = parsed.detail;
    const old = data.history?.[oldKey];
    if (old) {
      const existing = data.history[newKey];
      data.history[newKey] = { name: existing?.name || parsed.name, count: (existing?.count || 0) + old.count, lastAdded: existing?.lastAdded > old.lastAdded ? existing.lastAdded : old.lastAdded };
      delete data.history[oldKey];
    }
    changed = true;
  }
  return changed;
}
export function validateRecipeUrl(value) {
  let url;
  try { url = new URL(String(value ?? '').trim()); } catch { throw Object.assign(new Error('Paste a complete public http(s) recipe link.'), { status: 422 }); }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const privateIpv4 = /^(?:0|10|127)\.|^169\.254\.|^172\.(?:1[6-9]|2\d|3[01])\.|^192\.168\.|^255\./.test(host);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || !host || host === 'localhost' || host.endsWith('.local') || privateIpv4 || host === '::1') {
    throw Object.assign(new Error('Use a public http(s) recipe link.'), { status: 422 });
  }
  return url.toString();
}
export function rankedSuggestions(history, query = '', exclude = []) {
  const q = normalized(query);
  const blocked = new Set(exclude.map(normalized));
  return Object.values(history)
    .filter(x => !blocked.has(normalized(x.name)) && (!q || normalized(x.name).includes(q)))
    .sort((a, b) => (b.count - a.count) || (new Date(b.lastAdded) - new Date(a.lastAdded)) || a.name.localeCompare(b.name))
    .slice(0, q ? 6 : 15);
}
export function removeUsual(history, name) {
  const key = normalized(name);
  if (!history[key]) return false;
  delete history[key];
  return true;
}
async function load() {
  try { return JSON.parse(await readFile(dataFile, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const now = new Date(0).toISOString();
    return { items: [], history: Object.fromEntries(starter.map((name, i) => [normalized(name), { name, count: starter.length - i, lastAdded: now }])) };
  }
}
async function persist() {
  const snapshot = JSON.stringify(state, null, 2);
  writeQueue = writeQueue.then(async () => {
    await mkdir(dirname(dataFile), { recursive: true });
    const temp = `${dataFile}.tmp`;
    await writeFile(temp, snapshot);
    await rename(temp, dataFile);
  });
  return writeQueue;
}
const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY'
};
const send = (res, status, value) => {
  res.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};
async function body(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw Object.assign(new Error('Request too large'), { status: 413 });
  }
  try { return raw ? JSON.parse(raw) : {}; } catch { throw Object.assign(new Error('Invalid JSON'), { status: 400 }); }
}
function payload(query = '') {
  return { items: state.items, suggestions: rankedSuggestions(state.history, query, state.items.map(x => x.name)), people: householdInitials(process.env.HOUSEHOLD_INITIALS) };
}
function addNames(names) {
  const added = [], duplicates = [];
  for (const raw of names) {
    const input = typeof raw === 'string' ? { name: raw } : raw || {};
    const name = cleanName(input.name);
    const detail = cleanName(input.detail);
    if (!name) continue;
    const key = normalized(name);
    const existing = state.items.find(x => normalized(x.name) === key);
    if (existing) { duplicates.push(existing); continue; }
    const item = { id: randomUUID(), name, detail, checked: false, createdAt: new Date().toISOString() };
    state.items.push(item);
    const old = state.history[key];
    state.history[key] = { name: old?.name || name, count: (old?.count || 0) + 1, lastAdded: item.createdAt };
    added.push(item);
  }
  return { added, duplicates };
}
async function importRecipe(rawUrl) {
  const url = validateRecipeUrl(rawUrl);
  const python = join(root, '.venv', 'bin', 'python');
  try {
    const { stdout } = await execFile(python, [join(root, 'recipe_import.py'), url], { timeout: 15_000, maxBuffer: 100_000 });
    const recipe = JSON.parse(stdout);
    if (!Array.isArray(recipe.ingredients) || !recipe.ingredients.length) throw new Error('That page did not provide ingredients.');
    return { title: cleanName(recipe.title || 'Recipe'), sourceUrl: url, ingredients: recipe.ingredients.map(splitIngredient).filter(x => x.name).slice(0, 100) };
  } catch (error) {
    if (error.code === 'ENOENT') throw Object.assign(new Error('Recipe importing is not ready yet.'), { status: 503 });
    if (error instanceof SyntaxError || error.message === 'That page did not provide ingredients.') throw Object.assign(new Error('That page did not provide ingredients.'), { status: 422 });
    throw Object.assign(new Error('Could not import that recipe. Try another recipe page.'), { status: 422 });
  }
}
async function authApi(req, res, url, config, authData, sessions, ceremonies, authWriter, authLimiter) {
  const sessionId = parseCookies(req.headers.cookie).basket_session;
  const authenticated = config.mode === 'passkey' && sessions.isAuthenticated(sessionId);
  if (req.method === 'GET' && url.pathname === '/api/auth/status') {
    if (config.mode === 'passkey' && sessionId && !authenticated) res.setHeader('Set-Cookie', clearSessionCookie());
    return send(res, 200, { mode: config.mode, authenticated, canBootstrap: config.mode === 'passkey' && authData.credentials.length === 0 });
  }
  if (config.mode !== 'passkey') return send(res, 404, { error: 'Passkey authentication is disabled.' });
  if (req.method === 'POST' && !isUnsafeRequestOriginAllowed(req.headers.origin, config.origin)) return send(res, 403, { error: 'Request origin is not allowed.' });
  if (req.method === 'POST' && !authLimiter.allow(req.socket.remoteAddress || 'unknown')) return send(res, 429, { error: 'Too many authentication attempts. Try again later.' });
  if (req.method === 'POST' && url.pathname === '/api/auth/register/options') {
    const input = await body(req);
    if (authData.credentials.length || input.bootstrapToken !== config.bootstrapToken) return send(res, 403, { error: 'Bootstrap enrollment is unavailable.' });
    const options = await generateRegistrationOptions({ rpName: 'Basket', rpID: config.rpID, userName: 'Basket owner', userID: new TextEncoder().encode('basket-owner'), attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
    const token = ceremonies.issue('registration', options.challenge, parseCookies(req.headers.cookie).basket_ceremony);
    res.setHeader('Set-Cookie', ceremonyCookie(token));
    return send(res, 200, options);
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/register/verify') {
    const input = await body(req);
    if (authData.credentials.length || input.bootstrapToken !== config.bootstrapToken) return send(res, 403, { error: 'Bootstrap enrollment is unavailable.' });
    const ceremonyToken = parseCookies(req.headers.cookie).basket_ceremony;
    let verification;
    for (const expectedChallenge of ceremonies.take('registration', ceremonyToken)) {
      verification = await verifyRegistrationResponse({ response: input.response, expectedChallenge, expectedOrigin: config.origin, expectedRPID: config.rpID, requireUserVerification: true });
      if (verification.verified) { ceremonies.consumeChallenge('registration', ceremonyToken, expectedChallenge); break; }
    }
    if (!verification?.verified || !verification.registrationInfo) return send(res, 400, { error: 'Passkey registration could not be verified.' });
    const credential = verification.registrationInfo.credential;
    authData.credentials.push({ id: credential.id, publicKey: base64url(credential.publicKey), counter: credential.counter, transports: credential.transports || [] });
    await authWriter.write(authData);
    const id = sessions.issue();
    res.setHeader('Set-Cookie', sessionCookie(id)); return send(res, 200, { verified: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/login/options') {
    if (!authData.credentials.length) return send(res, 409, { error: 'No passkey has been enrolled yet.' });
    const options = await generateAuthenticationOptions({ rpID: config.rpID, userVerification: 'required', allowCredentials: authData.credentials.map(x => ({ id: x.id, transports: x.transports })) });
    const token = ceremonies.issue('authentication', options.challenge, parseCookies(req.headers.cookie).basket_ceremony);
    res.setHeader('Set-Cookie', ceremonyCookie(token));
    return send(res, 200, options);
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/login/verify') {
    const input = await body(req); const record = authData.credentials.find(x => x.id === input.response?.id);
    if (!record) return send(res, 400, { error: 'Passkey login could not be verified.' });
    const ceremonyToken = parseCookies(req.headers.cookie).basket_ceremony;
    let verification;
    for (const expectedChallenge of ceremonies.take('authentication', ceremonyToken)) {
      verification = await verifyAuthenticationResponse({ response: input.response, expectedChallenge, expectedOrigin: config.origin, expectedRPID: config.rpID, credential: publicCredential(record), requireUserVerification: true });
      if (verification.verified) { ceremonies.consumeChallenge('authentication', ceremonyToken, expectedChallenge); break; }
    }
    if (!verification?.verified) return send(res, 401, { error: 'Passkey login could not be verified.' });
    record.counter = verification.authenticationInfo.newCounter; await authWriter.write(authData);
    const id = sessions.issue();
    res.setHeader('Set-Cookie', sessionCookie(id)); return send(res, 200, { verified: true });
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    if (!isUnsafeRequestOriginAllowed(req.headers.origin, config.origin)) return send(res, 403, { error: 'Request origin is not allowed.' });
    sessions.delete(sessionId); res.setHeader('Set-Cookie', clearSessionCookie()); return send(res, 200, { authenticated: false });
  }
  return false;
}

async function api(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/list') return send(res, 200, payload(url.searchParams.get('q') || ''));
  if (req.method === 'POST' && url.pathname === '/api/recipe-import') return send(res, 200, await importRecipe((await body(req)).url));
  if (req.method === 'POST' && url.pathname === '/api/items') {
    const result = addNames([(await body(req)).name]);
    if (!result.added.length && !result.duplicates.length) return send(res, 422, { error: 'Enter an item name.' });
    await persist();
    const item = result.added[0] || result.duplicates[0];
    return send(res, result.added.length ? 201 : 200, { ...payload(), item, duplicate: !result.added.length });
  }
  if (req.method === 'POST' && url.pathname === '/api/items/bulk') {
    const names = (await body(req)).names;
    if (!Array.isArray(names) || names.length > 100) return send(res, 422, { error: 'Choose up to 100 ingredients.' });
    const result = addNames(names);
    if (!result.added.length && !result.duplicates.length) return send(res, 422, { error: 'Choose at least one ingredient.' });
    await persist();
    return send(res, 201, { ...payload(), ...result });
  }
  const usual = url.pathname.match(/^\/api\/usuals\/([^/]+)$/);
  if (usual && req.method === 'DELETE') {
    if (!removeUsual(state.history, decodeURIComponent(usual[1]))) return send(res, 404, { error: 'Usual not found.' });
    await persist();
    return send(res, 200, payload());
  }
  const match = url.pathname.match(/^\/api\/items\/([^/]+)$/);
  if (match && req.method === 'PATCH') {
    const item = state.items.find(x => x.id === match[1]);
    if (!item) return send(res, 404, { error: 'Item not found.' });
    const input = await body(req);
    if (typeof input.checked !== 'boolean') return send(res, 422, { error: 'Checked must be true or false.' });
    item.checked = input.checked;
    item.checkedAt = input.checked ? new Date().toISOString() : null;
    await persist();
    return send(res, 200, payload());
  }
  if (match && req.method === 'DELETE') {
    const before = state.items.length;
    state.items = state.items.filter(x => x.id !== match[1]);
    if (state.items.length === before) return send(res, 404, { error: 'Item not found.' });
    await persist();
    return send(res, 200, payload());
  }
  if (req.method === 'DELETE' && url.pathname === '/api/completed') {
    state.items = state.items.filter(x => !x.checked);
    await persist();
    return send(res, 200, payload());
  }
  return send(res, 404, { error: 'Not found.' });
}
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript' };
async function serve(req, res, url) {
  if (url.pathname === '/vendor/simplewebauthn-browser.js') {
    const content = await readFile(join(root, 'node_modules', '@simplewebauthn', 'browser', 'dist', 'bundle', 'index.umd.min.js'));
    res.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable' });
    return res.end(content);
  }
  const requested = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const path = normalize(join(publicDir, requested));
  if (!path.startsWith(publicDir)) return send(res, 403, { error: 'Forbidden.' });
  try {
    const content = await readFile(path);
    res.writeHead(200, { ...securityHeaders, 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': extname(path) === '.html' ? 'no-store' : 'no-cache' });
    res.end(content);
  } catch { send(res, 404, { error: 'Not found.' }); }
}
export async function createServer({ env = process.env } = {}) {
  dataFile = env.DATA_FILE || join(root, 'data', 'grocery.json');
  const authConfig = createAuthConfig(env);
  const authData = authConfig.mode === 'passkey' ? await loadAuth(authConfig.dataFile) : { credentials: [] };
  const sessions = createSessionStore();
  const ceremonies = createCeremonyStore();
  const authLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 });
  const importLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 });
  const authWriter = authConfig.mode === 'passkey' ? createDurableJsonWriter(authConfig.dataFile) : null;
  state = await load();
  if (migrateMeasurements(state)) await persist();
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (req.method === 'GET' && url.pathname === '/healthz') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/api/auth/')) { await authApi(req, res, url, authConfig, authData, sessions, ceremonies, authWriter, authLimiter); return; }
      if (url.pathname.startsWith('/api/') && authConfig.mode === 'passkey') {
        const session = parseCookies(req.headers.cookie).basket_session;
        if (!sessions.isAuthenticated(session)) { res.setHeader('Set-Cookie', clearSessionCookie()); return send(res, 401, { error: 'Sign in with your passkey to continue.' }); }
        if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !isUnsafeRequestOriginAllowed(req.headers.origin, authConfig.origin)) return send(res, 403, { error: 'Request origin is not allowed.' });
      }
      if (req.method === 'POST' && url.pathname === '/api/recipe-import' && !importLimiter.allow(req.socket.remoteAddress || 'unknown')) return send(res, 429, { error: 'Too many recipe imports. Try again later.' });
      if (url.pathname.startsWith('/api/')) await api(req, res, url); else await serve(req, res, url);
    } catch (error) {
      console.error(error);
      send(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong.' });
    }
  });
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const server = await createServer();
  server.listen(port, '0.0.0.0', () => console.log(`Basket ready at http://localhost:${port}`));
}
