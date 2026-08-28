import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { rankedSuggestions, cleanName, validateRecipeUrl, splitIngredient, migrateMeasurements, householdInitials, removeUsual } from '../server.js';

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
