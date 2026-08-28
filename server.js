import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';

const root = dirname(fileURLToPath(import.meta.url));
const publicDir = join(root, 'public');
const dataFile = process.env.DATA_FILE || join(root, 'data', 'grocery.json');
const port = Number(process.env.PORT || 4173);
const execFile = promisify(execFileCallback);
const starter = ['Milk', 'Bananas', 'Eggs', 'Bread', 'Avocados', 'Apples', 'Chicken', 'Yogurt', 'Coffee', 'Spinach', 'Cheese', 'Pasta'];
let state;
let writeQueue = Promise.resolve();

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
const send = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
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
  const requested = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const path = normalize(join(publicDir, requested));
  if (!path.startsWith(publicDir)) return send(res, 403, { error: 'Forbidden.' });
  try {
    const content = await readFile(path);
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': extname(path) === '.html' ? 'no-store' : 'no-cache' });
    res.end(content);
  } catch { send(res, 404, { error: 'Not found.' }); }
}
export async function createServer() {
  state = await load();
  if (migrateMeasurements(state)) await persist();
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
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
