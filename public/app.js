const { startAuthentication, startRegistration } = window.SimpleWebAuthnBrowser;

const $ = selector => document.querySelector(selector);
const els = { form: $('#add-form'), input: $('#item-input'), list: $('#list'), popular: $('#popular'), suggestions: $('#suggestions'), empty: $('#empty'), clear: $('#clear'), count: $('#count'), date: $('#date'), toast: $('#toast'), people: $('#people'), recipeButton: $('#recipe-button'), recipeDialog: $('#recipe-dialog'), recipeForm: $('#recipe-form'), recipeUrl: $('#recipe-url'), recipeHelp: $('#recipe-help'), recipePreview: $('#recipe-preview'), recipeSubmit: $('#recipe-submit'), recipeCancel: $('#recipe-cancel'), recipeClose: $('.dialog-close'), usualMenu: $('#usual-menu'), usualDelete: $('#usual-delete'), authScreen: $('#auth-screen'), appShell: $('#app-shell'), authHelp: $('#auth-help'), authStatus: $('#auth-status'), bootstrapLabel: $('#bootstrap-label'), bootstrapToken: $('#bootstrap-token'), passkeyButton: $('#passkey-button'), signOut: $('#sign-out') };
let model = { items: [], suggestions: [], people: [] };
let suggestTimer;
let usualMenuName = '';
let longPressTimer;
let ignoreUsualClickUntil = 0;

function closeUsualMenu() { els.usualMenu.hidden = true; usualMenuName = ''; }
function openUsualMenu(name, x, y) {
  usualMenuName = name;
  els.usualMenu.hidden = false;
  const { width, height } = els.usualMenu.getBoundingClientRect();
  els.usualMenu.style.left = `${Math.min(x, innerWidth - width - 8)}px`;
  els.usualMenu.style.top = `${Math.min(y, innerHeight - height - 8)}px`;
  els.usualDelete.textContent = `Delete ${name}`;
  els.usualDelete.focus();
}

els.date.textContent = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
const escapeHtml = text => text.replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
const itemLabel = item => item.detail ? `${item.name}, ${item.detail}` : item.name;
async function request(path, options) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json();
  if (res.status === 401) showLogin();
  if (!res.ok) throw new Error(data.error || 'Could not update the list.');
  return data;
}
function showLogin() { els.appShell.hidden = true; els.authScreen.hidden = false; els.signOut.hidden = true; }
async function unlockWithPasskey(bootstrap) {
  els.passkeyButton.disabled = true; els.authStatus.textContent = 'Waiting for your passkey…';
  try {
    const token = els.bootstrapToken.value;
    const options = await request(bootstrap ? '/api/auth/register/options' : '/api/auth/login/options', bootstrap ? { method: 'POST', body: JSON.stringify({ bootstrapToken: token }) } : { method: 'POST', body: '{}' });
    const credential = bootstrap ? await startRegistration({ optionsJSON: options }) : await startAuthentication({ optionsJSON: options });
    await request(bootstrap ? '/api/auth/register/verify' : '/api/auth/login/verify', { method: 'POST', body: JSON.stringify(bootstrap ? { bootstrapToken: token, response: credential } : { response: credential }) });
    els.bootstrapToken.value = ''; els.authScreen.hidden = true; els.appShell.hidden = false; els.signOut.hidden = false; await refresh();
  } catch (error) { els.authStatus.textContent = error.message || 'Passkey verification failed.'; }
  finally { els.passkeyButton.disabled = false; }
}
async function initializeAuth() {
  const auth = await request('/api/auth/status');
  if (auth.mode === 'off' || auth.authenticated) { els.signOut.hidden = auth.mode === 'off'; return refresh(); }
  showLogin();
  const bootstrap = auth.canBootstrap;
  els.authHelp.textContent = bootstrap ? 'Enter the one-time bootstrap token, then create the first passkey.' : 'Sign in with the passkey saved to this device.';
  els.bootstrapLabel.hidden = !bootstrap; els.bootstrapToken.hidden = !bootstrap;
  els.passkeyButton.textContent = bootstrap ? 'Create passkey' : 'Use passkey';
  els.passkeyButton.onclick = () => unlockWithPasskey(bootstrap);
}
function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => els.toast.classList.remove('show'), 2200);
}
function render() {
  const active = model.items.filter(x => !x.checked);
  const done = model.items.filter(x => x.checked);
  els.list.innerHTML = [...active, ...done].map(item => `<li class="item ${item.checked ? 'done' : ''}" data-id="${item.id}">
    <button class="check" aria-label="Mark ${escapeHtml(itemLabel(item))} ${item.checked ? 'not picked up' : 'picked up'}" aria-pressed="${item.checked}">✓</button>
    <span class="item-copy"><span class="item-name">${escapeHtml(item.name)}</span>${item.detail ? `<small class="item-detail">${escapeHtml(item.detail)}</small>` : ''}</span>
    <button class="remove" aria-label="Remove ${escapeHtml(itemLabel(item))}">×</button>
  </li>`).join('');
  renderSummary();
  renderPeople();
  renderPopular();
}
function renderPeople() {
  els.people.innerHTML = (model.people || []).map(initial => `<span>${escapeHtml(initial)}</span>`).join('');
  els.people.hidden = !model.people?.length;
}
function renderSummary() {
  const active = model.items.filter(x => !x.checked);
  const done = model.items.length - active.length;
  els.count.textContent = `${active.length} ${active.length === 1 ? 'item' : 'items'}`;
  els.clear.hidden = !done;
  els.empty.hidden = model.items.length > 0;
}
function renderPopular() {
  els.popular.innerHTML = model.suggestions.slice(0, 15).map(x => `<button class="chip" data-name="${escapeHtml(x.name)}" aria-haspopup="menu">+ ${escapeHtml(x.name)}</button>`).join('');
  $('#popular-section').hidden = !model.suggestions.length;
}
function renderSuggestions(suggestions) {
  els.suggestions.innerHTML = suggestions.map(x => `<button class="suggestion" role="option" data-name="${escapeHtml(x.name)}"><span>+</span>${escapeHtml(x.name)}<small>Used ${x.count}×</small></button>`).join('');
  els.suggestions.hidden = !suggestions.length;
}
async function refresh(query = '') {
  model = await request(`/api/list${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  render();
  if (query) renderSuggestions(model.suggestions);
}
async function add(name) {
  name = name.trim();
  if (!name) return;
  try {
    const data = await request('/api/items', { method: 'POST', body: JSON.stringify({ name }) });
    model = data;
    els.input.value = '';
    els.suggestions.hidden = true;
    render();
    toast(data.duplicate ? `${data.item.name} is already on the list` : `${data.item.name} added`);
  } catch (error) { toast(error.message); }
}
function resetRecipeDialog() {
  els.recipeForm.reset();
  els.recipePreview.hidden = true;
  els.recipePreview.innerHTML = '';
  els.recipeHelp.textContent = 'We’ll show the ingredients before adding anything.';
  els.recipeSubmit.textContent = 'Find ingredients';
  els.recipeSubmit.disabled = false;
}
function showRecipePreview(recipe) {
  els.recipeHelp.textContent = `${recipe.title} · choose what to add`;
  els.recipePreview.innerHTML = recipe.ingredients.map(item => `<label class="ingredient"><input type="checkbox" data-name="${escapeHtml(item.name)}" data-detail="${escapeHtml(item.detail)}" checked><span class="ingredient-copy"><strong>${escapeHtml(item.name)}</strong>${item.detail ? `<small>${escapeHtml(item.detail)}</small>` : ''}</span></label>`).join('');
  els.recipePreview.hidden = false;
  els.recipeSubmit.textContent = 'Add selected';
}
async function importRecipe() {
  const url = els.recipeUrl.value.trim();
  if (!url) return;
  els.recipeSubmit.disabled = true;
  els.recipeHelp.textContent = 'Finding the recipe…';
  try { showRecipePreview(await request('/api/recipe-import', { method: 'POST', body: JSON.stringify({ url }) })); }
  catch (error) { els.recipeHelp.textContent = error.message; }
  finally { els.recipeSubmit.disabled = false; }
}
async function addSelectedIngredients() {
  const names = [...els.recipePreview.querySelectorAll('input:checked')].map(input => ({ name: input.dataset.name, detail: input.dataset.detail }));
  if (!names.length) return void (els.recipeHelp.textContent = 'Choose at least one ingredient.');
  els.recipeSubmit.disabled = true;
  try {
    const data = await request('/api/items/bulk', { method: 'POST', body: JSON.stringify({ names }) });
    model = data;
    render();
    els.recipeDialog.close();
    toast(`${data.added.length} ${data.added.length === 1 ? 'ingredient' : 'ingredients'} added${data.duplicates.length ? ` · ${data.duplicates.length} already listed` : ''}`);
  } catch (error) { els.recipeHelp.textContent = error.message; }
  finally { els.recipeSubmit.disabled = false; }
}
els.form.addEventListener('submit', event => { event.preventDefault(); add(els.input.value); });
els.input.addEventListener('input', () => {
  clearTimeout(suggestTimer);
  const q = els.input.value.trim();
  if (!q) return void (els.suggestions.hidden = true);
  suggestTimer = setTimeout(async () => {
    try { const data = await request(`/api/list?q=${encodeURIComponent(q)}`); renderSuggestions(data.suggestions); } catch {}
  }, 90);
});
els.input.addEventListener('keydown', event => {
  if (event.key === 'Escape') els.suggestions.hidden = true;
  if (event.key === 'ArrowDown' && !els.suggestions.hidden) { event.preventDefault(); els.suggestions.querySelector('button')?.focus(); }
});
els.suggestions.addEventListener('click', event => { const button = event.target.closest('[data-name]'); if (button) add(button.dataset.name); });
els.popular.addEventListener('click', async event => {
  const button = event.target.closest('[data-name]');
  if (!button || Date.now() < ignoreUsualClickUntil) return;
  button.classList.add('added');
  await add(button.dataset.name);
});
els.popular.addEventListener('contextmenu', event => {
  const button = event.target.closest('[data-name]');
  if (!button) return;
  event.preventDefault();
  openUsualMenu(button.dataset.name, event.clientX, event.clientY);
});
els.popular.addEventListener('pointerdown', event => {
  const button = event.target.closest('[data-name]');
  if (!button || event.pointerType === 'mouse') return;
  clearTimeout(longPressTimer);
  longPressTimer = setTimeout(() => {
    ignoreUsualClickUntil = Date.now() + 500;
    openUsualMenu(button.dataset.name, event.clientX, event.clientY);
  }, 550);
});
for (const eventName of ['pointerup', 'pointercancel', 'pointermove']) els.popular.addEventListener(eventName, () => clearTimeout(longPressTimer));
els.usualDelete.addEventListener('click', async () => {
  const name = usualMenuName;
  closeUsualMenu();
  if (!name) return;
  try { model = await request(`/api/usuals/${encodeURIComponent(name)}`, { method: 'DELETE' }); render(); toast(`${name} removed from usuals`); } catch (error) { toast(error.message); }
});
els.list.addEventListener('click', async event => {
  const row = event.target.closest('.item');
  if (!row) return;
  const item = model.items.find(x => x.id === row.dataset.id);
  try {
    if (event.target.closest('.check')) {
      item.checked = !item.checked;
      row.classList.toggle('done', item.checked);
      const check = row.querySelector('.check');
      check.setAttribute('aria-pressed', item.checked);
      check.setAttribute('aria-label', `Mark ${item.name} ${item.checked ? 'not picked up' : 'picked up'}`);
      renderSummary();
      const data = await request(`/api/items/${item.id}`, { method: 'PATCH', body: JSON.stringify({ checked: item.checked }) });
      model.suggestions = data.suggestions;
      renderPopular();
    } else if (event.target.closest('.remove')) {
      model = await request(`/api/items/${item.id}`, { method: 'DELETE' });
      render();
    }
  } catch (error) { toast(error.message); await refresh(); }
});
els.clear.addEventListener('click', async () => {
  try { model = await request('/api/completed', { method: 'DELETE' }); render(); toast('Checked items cleared'); } catch (error) { toast(error.message); }
});
els.signOut.addEventListener('click', async () => {
  try { await request('/api/auth/logout', { method: 'POST' }); await initializeAuth(); els.authStatus.textContent = 'Signed out. Sign in with your passkey to continue.'; }
  catch (error) { toast(error.message); }
});
els.recipeButton.addEventListener('click', () => { resetRecipeDialog(); els.recipeDialog.showModal(); els.recipeUrl.focus(); });
els.recipeCancel.addEventListener('click', () => els.recipeDialog.close());
els.recipeClose.addEventListener('click', () => els.recipeDialog.close());
els.recipeForm.addEventListener('submit', event => { event.preventDefault(); els.recipePreview.hidden ? importRecipe() : addSelectedIngredients(); });
document.addEventListener('click', event => { if (!event.target.closest('.composer')) els.suggestions.hidden = true; });
document.addEventListener('pointerdown', event => { if (!event.target.closest('#usual-menu, #popular')) closeUsualMenu(); });
document.addEventListener('keydown', event => { if (event.key === 'Escape') closeUsualMenu(); });
initializeAuth().catch(error => { els.authScreen.hidden = false; els.appShell.hidden = true; els.authStatus.textContent = error.message || 'Could not check authentication.'; });
