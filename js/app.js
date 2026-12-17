import { SUPABASE_URL, SUPABASE_ANON_KEY, USERNAME_DOMAIN } from './config.js';
import { SPLIT_TYPES, toPaise, toNumber, formatINR, rupees, computeSplit, computeNets, simplifyDebts } from './money.js';
import { buildXlsx } from './xlsx.js';

const APP_VERSION = self.APP_VERSION || '0.0.0';
const $app = document.getElementById('app');
const $modalRoot = document.getElementById('modal-root');
const CONFIGURED = !SUPABASE_URL.includes('YOUR-PROJECT') && !SUPABASE_ANON_KEY.includes('YOUR-');

const CATEGORIES = {
  food: ['🍽️', 'Food'], groceries: ['🛒', 'Groceries'], travel: ['🚕', 'Travel'], stay: ['🏨', 'Stay'],
  fun: ['🎉', 'Fun'], bills: ['🧾', 'Bills'], shopping: ['🛍️', 'Shopping'], other: ['📦', 'Other'],
};
const THEMES = {
  classic: ['Classic', '#f4f5fb', '#4f46e5', '#1a1d33'],
  midnight: ['Midnight', '#0f1222', '#8b85ff', '#e9ebf8'],
  saffron: ['Saffron', '#fff8ef', '#e8710a', '#138808'],
  ocean: ['Ocean', '#eef7fa', '#0e7c9b', '#0b2a36'],
  forest: ['Forest', '#10170f', '#7ccf6a', '#e6f0e2'],
  rose: ['Rose', '#fdf2f5', '#d6336c', '#33141f'],
  grape: ['Grape', '#17111f', '#c084fc', '#f0e9fa'],
  paper: ['Paper', '#f3eee3', '#8a5a2b', '#3b362d'],
};
// Optional extra charges on an expense. Both start unticked.
function blankExtras() {
  return [
    { key: 'gst', label: 'GST', title: 'GST / other', on: false, pct: '18' },
    { key: 'discount', label: 'Discount', title: 'Discount', on: false, pct: '', negative: true },
  ];
}
function extrasFromCharges(charges = []) {
  const ex = blankExtras();
  const total = [0, 0];
  for (const c of charges) {
    const pct = Number(c.percent);
    total[pct < 0 ? 1 : 0] += Math.abs(pct);
  }
  total.forEach((t, i) => { if (t) { ex[i].on = true; ex[i].pct = String(+t.toFixed(2)); } });
  return ex;
}
const chargesFromExtras = (extras) => extras.filter((x) => x.on).map((x) => ({
  label: x.label,
  percent: x.negative ? -Math.abs(toNumber(x.pct)) : toNumber(x.pct),
}));

let sb = null;
const state = {
  session: null,
  me: null,            // { id, username, display_name, theme }
  groups: null,        // [{ id, name, role, net }]
  g: null,             // loaded group
  channel: null,
  form: null,          // expense form being edited
  status: { signups_open: true, paused: false, is_owner: false, has_owner: true },
};

async function loadStatus() {
  try { const st = await rpc('app_status'); if (st) { state.status = st; cacheSet('status', st); } } catch { /* keep last known */ }
  return state.status;
}

/* Local cache: the app shows the last known data at once and syncs in the background. */
const CACHE_PREFIX = 'es-c:';
const ckey = (k) => `${CACHE_PREFIX}${state.session?.user?.id || 'anon'}:${k}`;
function cacheGet(k) { try { return JSON.parse(localStorage.getItem(ckey(k))); } catch { return null; } }
function cacheSet(k, v) { try { localStorage.setItem(ckey(k), JSON.stringify(v)); } catch { /* storage full: fine */ } }
function cacheDel(k) { try { localStorage.removeItem(ckey(k)); } catch { /* ignore */ } }
function cacheClear() { Object.keys(localStorage).filter((k) => k.startsWith(CACHE_PREFIX)).forEach((k) => localStorage.removeItem(k)); }
const busyScreen = () => !!document.querySelector('.modal-backdrop') || isTyping();

/* =====================================================================
   Small helpers
   ===================================================================== */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const toEmail = (u) => `${u.trim().toLowerCase()}@${USERNAME_DOMAIN}`;
const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;

function hue(str) { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function avatar(name, size = 38) {
  const n = String(name || '?');
  return `<span class="avatar" style="width:${size}px;height:${size}px;background:hsl(${hue(n)} 55% 48%)">${esc(n[0].toUpperCase())}</span>`;
}
const myName = () => state.me?.display_name || state.me?.username || 'me';
const ICON = {
  share: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
  export: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5"/><path d="M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
};
const nameOf = (id) => (state.g?.names?.[id]) || 'former member';
const youOr = (id) => (id === state.me?.id ? 'You' : nameOf(id));

function parseDate(d) { const [y, m, day] = String(d).split('-').map(Number); return new Date(y, m - 1, day); }
const fmtDate = (d) => parseDate(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const fmtDateTime = (t) => new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
function ago(t) {
  const s = (Date.now() - new Date(t).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return fmtDateTime(t);
}
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

function cleanError(e) {
  let m = e?.message || String(e);
  if (/Invalid login credentials/i.test(m)) return 'Wrong username or password';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'No connection. Check your internet and try again.';
  if (/User already registered/i.test(m)) return 'That username is taken';
  if (/Password should be/i.test(m)) return 'Password must be at least 6 characters';
  return m.replace(/^.*?ERROR:\s*/, '');
}

async function rpc(name, args = {}) {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw new Error(error.message);
  return data;
}

async function busy(btn, fn) {
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = 'Please wait…'; }
  try { return await fn(); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = label; } }
}

/* ---------- Modals ---------- */
function closeAllModals() {
  document.querySelectorAll('.modal-backdrop').forEach((w) => (w._close ? w._close() : w.remove()));
}
function openModal(html, { dismissable = true, onClose } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { if (!wrap.isConnected) return; wrap.remove(); onClose?.(); };
  wrap._close = close;
  if (dismissable) wrap.addEventListener('click', (e) => { if (e.target === wrap) close(); });
  wrap.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  $modalRoot.appendChild(wrap);
  const first = wrap.querySelector('input, select, textarea');
  if (first && !matchMedia('(pointer: coarse)').matches) first.focus();
  return { el: wrap, close };
}

function confirmDialog({ title, body = '', ok = 'OK', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal(`
      <h2>${esc(title)}</h2>
      <div class="muted">${body}</div>
      <div class="btn-row" style="margin-top:18px">
        <button class="btn ghost" data-close>Cancel</button>
        <button class="btn ${danger ? 'danger' : ''}" data-ok>${esc(ok)}</button>
      </div>`, { onClose: () => { if (!done) resolve(false); } });
    m.el.querySelector('[data-ok]').onclick = () => { done = true; m.close(); resolve(true); };
  });
}

function showCode({ title, intro, code, footer = '', requireAck = false }) {
  return new Promise((resolve) => {
    const m = openModal(`
      <h2>${esc(title)}</h2>
      <p class="muted">${intro}</p>
      <div class="code-box">${esc(code)}</div>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn ghost small" data-copy>Copy</button>
        ${navigator.share ? '<button class="btn ghost small" data-share>Share</button>' : ''}
      </div>
      ${footer}
      ${requireAck ? `<label class="check" style="margin-top:12px;color:var(--text)"><input type="checkbox" data-ack> I have saved this code somewhere safe</label>` : ''}
      <button class="btn block" style="margin-top:12px" data-done ${requireAck ? 'disabled' : ''}>Done</button>`,
      { dismissable: !requireAck, onClose: () => resolve() });
    m.el.querySelector('[data-copy]').onclick = () => navigator.clipboard?.writeText(code).then(() => toast('Copied'));
    m.el.querySelector('[data-share]')?.addEventListener('click', () => navigator.share({ text: code }).catch(() => {}));
    const ack = m.el.querySelector('[data-ack]');
    if (ack) ack.onchange = () => { m.el.querySelector('[data-done]').disabled = !ack.checked; };
    m.el.querySelector('[data-done]').onclick = () => m.close();
  });
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/* =====================================================================
   Themes
   ===================================================================== */
function applyTheme(t) {
  if (!THEMES[t]) t = 'classic';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('es-theme', t);
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', bg || '#14172b');
}

/* =====================================================================
   Router
   ===================================================================== */
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'join' && parts[1]) return { name: 'join', code: parts[1] };
  if (parts[0] === 'settings') return { name: 'settings' };
  if (parts[0] === 'g' && parts[1]) {
    const gid = parts[1];
    if (parts[2] === 'new') return { name: 'expense-form', gid };
    if (parts[2] === 'e' && parts[3]) {
      if (parts[4] === 'edit') return { name: 'expense-form', gid, eid: parts[3] };
      return { name: 'expense', gid, eid: parts[3] };
    }
    return { name: 'group', gid, tab: ['expenses', 'balances', 'activity', 'members'].includes(parts[2]) ? parts[2] : 'expenses' };
  }
  return { name: 'home' };
}
// App-like history: the home screen is the bottom entry, and everything else is one entry above it.
// So the phone's back button goes home from anywhere, and back on the home screen closes the app.
const isHome = (hash) => { const h = (hash || '').replace(/^#\/?/, ''); return h === '' ; };
function go(hash) {
  if (location.hash === hash || (isHome(hash) && isHome(location.hash))) { render(); return; }
  if (isHome(hash)) {
    if (history.state?.esDepth === 1) history.back();          // pops to home, which fires hashchange
    else { history.replaceState({ esDepth: 0 }, '', hash); render(); }
  } else if (isHome(location.hash)) {
    history.pushState({ esDepth: 1 }, '', hash); render();
  } else {
    history.replaceState({ esDepth: 1 }, '', hash); render();
  }
}
function initHistory() {
  const here = location.hash;
  if (isHome(here)) { history.replaceState({ esDepth: 0 }, '', here || '#/'); return; }
  if (history.state?.esDepth === 1) return;                   // reload in place
  history.replaceState({ esDepth: 0 }, '', '#/');
  history.pushState({ esDepth: 1 }, '', here);
}

let renderSeq = 0;
async function render() {
  const seq = ++renderSeq;
  const route = parseRoute();
  if (!CONFIGURED) return renderNotConfigured();
  if (!state.session) {
    if (route.name === 'join') sessionStorage.setItem('es-pending-join', route.code);
    return renderAuth();
  }
  if (!state.me) {
    const cm = cacheGet('me'), cs = cacheGet('status');
    if (cm && cs) {
      state.me = cm; state.status = cs;
      Promise.all([loadMe(), loadStatus()]).then(() => {
        if (JSON.stringify([cm, cs]) !== JSON.stringify([state.me, state.status]) && !busyScreen() && parseRoute().name !== 'expense-form') render();
      }).catch(() => {});
    } else { await loadMe(); await loadStatus(); }
  }
  if (seq !== renderSeq) return;
  if (state.status.paused && !state.status.is_owner) return renderPaused();

  if (route.name !== 'expense-form') state.form = null;
  if (!route.gid) unsubscribeGroup();

  try {
    switch (route.name) {
      case 'join': return await handleJoin(route.code);
      case 'settings': return renderSettings();
      case 'group': case 'expense': case 'expense-form': {
        const cached = state.g?.id === route.gid || !!cacheGet('g:' + route.gid);
        await ensureGroup(route.gid);
        if (seq !== renderSeq) return;
        drawGroupRoute(route);
        if (cached && route.name !== 'expense-form') refreshInBackground(route, seq);
        return;
      }
      default: {
        if (!state.groups) state.groups = cacheGet('groups');
        if (state.groups) {
          renderHome();
          const before = JSON.stringify(state.groups);
          loadGroups().then(() => {
            if (seq === renderSeq && parseRoute().name === 'home' && JSON.stringify(state.groups) !== before && !busyScreen()) renderHome();
          }).catch(() => {});
          return;
        }
        await loadGroups(); if (seq === renderSeq) renderHome(); return;
      }
    }
  } catch (e) {
    console.error(e);
    if (seq !== renderSeq) return;
    toast(cleanError(e));
    if (route.name !== 'home') go('#/');
    else $app.innerHTML = `<div class="page"><div class="card">Could not load: ${esc(cleanError(e))}</div><button class="btn" data-act="reload">Try again</button></div>`;
  }
}

function drawGroupRoute(route) {
  if (route.name === 'group') renderGroup(route.tab);
  else if (route.name === 'expense') renderExpense(route.eid);
  else renderExpenseForm(route.eid);
}

// Show cached data instantly, then fetch the latest and redraw if anything changed.
async function refreshInBackground(route, seq) {
  const before = state.g?.loadedAt;
  if (before && Date.now() - before < 3000) return;
  try {
    const old = groupFingerprint(state.g);
    await ensureGroup(route.gid, true);
    if (seq !== renderSeq || groupFingerprint(state.g) === old) return;
    if (document.querySelector('.modal-backdrop') || isTyping()) return;
    drawGroupRoute(route);
  } catch { /* keep showing cached data */ }
}
const groupFingerprint = (g) => g ? JSON.stringify([g.group, g.members, g.expenses, g.shares, g.settlements, g.comments]) : '';

function topbar({ title, back, actions = '' }) {
  return `<header class="topbar">
    ${back ? `<a class="icon-btn" href="${back}" aria-label="Back">←</a>` : `<img class="logo" src="icons/icon.svg" alt="">`}
    <h1>${esc(title)}</h1>${actions}
  </header>${updateBannerHtml()}`;
}

/* =====================================================================
   Not configured / Auth
   ===================================================================== */
function renderPaused() {
  unsubscribeGroup();
  $app.innerHTML = `<div class="auth"><div class="brand"><img src="icons/icon.svg" alt=""><h1>Easy-Split</h1></div>
    <div class="card"><h2>The app is paused</h2><p class="muted">The superadmin has paused Easy-Split for now. Your data is safe and will be here when it's switched back on.</p>
    <div class="btn-row"><button class="btn" data-act="recheck-status">Check again</button><button class="btn ghost" data-act="sign-out">Sign out</button></div></div></div>`;
}

function renderNotConfigured() {
  $app.innerHTML = `<div class="auth"><div class="brand"><img src="icons/icon.svg" alt=""><h1>Easy-Split</h1></div>
    <div class="card"><h2>Almost there</h2><p>Add your Supabase project URL and anon key to <b>js/config.js</b>, then reload. The README walks through it step by step.</p></div></div>`;
}

let authTab = 'login';
function renderAuth() {
  const pendingJoin = sessionStorage.getItem('es-pending-join');
  $app.innerHTML = `<div class="auth">
    <div class="brand"><img src="icons/icon.svg" alt=""><h1>Easy-Split</h1><div class="muted">Split expenses with friends</div></div>
    ${pendingJoin ? `<div class="banner" style="margin:0 0 12px">Sign in or create an account to join the group.</div>` : ''}
    <div class="seg" style="margin-bottom:14px">
      <button data-act="auth-tab" data-tab="login" class="${authTab === 'login' ? 'on' : ''}">Sign in</button>
      <button data-act="auth-tab" data-tab="signup" class="${authTab === 'signup' ? 'on' : ''}">Create account</button>
      <button data-act="auth-tab" data-tab="reset" class="${authTab === 'reset' ? 'on' : ''}">Forgot?</button>
    </div>
    <form class="card" id="auth-form" autocomplete="on">
      ${authTab === 'login' ? `
        <div class="field"><label for="u">Username</label><input class="input" id="u" name="username" autocomplete="username" autocapitalize="none" required></div>
        <div class="field"><label for="p">Password</label><input class="input" id="p" type="password" name="password" autocomplete="current-password" required></div>
        <div class="error-text" id="auth-err"></div>
        <button class="btn block" type="submit">Sign in</button>`
      : authTab === 'signup' && !state.status.signups_open ? `
        <h3 style="margin-top:0">New sign-ups are closed</h3>
        <p class="muted">The superadmin has closed sign-ups. Ask them to open sign-ups for a moment, then try again.</p>`
      : authTab === 'signup' ? `
        <div class="field"><label for="u">Pick a username</label><input class="input" id="u" name="username" autocomplete="username" autocapitalize="none" maxlength="20" required>
          <div class="hint" id="u-hint">3 to 20 characters: letters, numbers, dot or underscore. Only you see it; you use it to sign in.</div></div>
        <div class="field"><label for="dn">Your name (what others see)</label><input class="input" id="dn" name="nickname" autocomplete="nickname" maxlength="30" required placeholder="e.g. Poorna">
          <div class="hint">Shown to your group. You can change it later in Settings.</div></div>
        <div class="field"><label for="p">Password</label><input class="input" id="p" type="password" name="password" autocomplete="new-password" minlength="6" required></div>
        <div class="field"><label for="p2">Repeat password</label><input class="input" id="p2" type="password" autocomplete="new-password" minlength="6" required></div>
        <div class="error-text" id="auth-err"></div>
        <button class="btn block" type="submit">Create account</button>`
      : `
        <p class="muted small" style="margin-top:0">Forgot your password? Ask the superadmin or your group admin for a reset code, then enter it here with a new password.</p>
        <div class="field"><label for="u">Username</label><input class="input" id="u" autocapitalize="none" autocomplete="username" required></div>
        <div class="field"><label for="c">Reset code</label><input class="input" id="c" autocapitalize="characters" autocomplete="one-time-code" required></div>
        <div class="field"><label for="p">New password</label><input class="input" id="p" type="password" autocomplete="new-password" minlength="6" required></div>
        <div class="error-text" id="auth-err"></div>
        <button class="btn block" type="submit">Set new password</button>`}
    </form>
    <p class="muted small" style="text-align:center">v${esc(APP_VERSION)}</p>
  </div>`;

  const form = document.getElementById('auth-form');
  const err = document.getElementById('auth-err');
  if (!err) return; // sign-ups closed: nothing to submit
  const u = document.getElementById('u');
  if (authTab === 'signup') {
    let t;
    u.addEventListener('input', () => {
      clearTimeout(t);
      const v = u.value.trim().toLowerCase();
      const hint = document.getElementById('u-hint');
      if (!USERNAME_RE.test(v)) { hint.textContent = '3 to 20 characters: letters, numbers, dot or underscore.'; hint.className = 'hint'; return; }
      t = setTimeout(async () => {
        try {
          const ok = await rpc('username_available', { p_username: v });
          if (u.value.trim().toLowerCase() !== v) return;
          hint.textContent = ok ? `"${v}" is available` : `"${v}" is taken`;
          hint.className = 'hint ' + (ok ? 'pos' : 'neg');
        } catch { /* ignore */ }
      }, 350);
    });
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    const btn = form.querySelector('button[type=submit]');
    const username = u.value.trim().toLowerCase();
    const password = document.getElementById('p').value;
    await busy(btn, async () => {
      try {
        if (authTab === 'login') {
          const { error } = await sb.auth.signInWithPassword({ email: toEmail(username), password });
          if (error) throw error;
        } else if (authTab === 'signup') {
          if (!USERNAME_RE.test(username)) throw new Error('Username must be 3 to 20 characters: letters, numbers, dot or underscore');
          if (password.length < 6) throw new Error('Password must be at least 6 characters');
          if (password !== document.getElementById('p2').value) throw new Error('Passwords do not match');
          const displayName = document.getElementById('dn').value.trim().replace(/\s+/g, ' ').slice(0, 30);
          if (!displayName) throw new Error('Enter the name others will see');
          if (!(await rpc('username_available', { p_username: username }))) throw new Error('That username is taken');
          signingUp = true;
          const { data, error } = await sb.auth.signUp({ email: toEmail(username), password, options: { data: { username, display_name: displayName } } });
          if (error) { if (/Database error/i.test(error.message)) { await loadStatus(); if (!state.status.signups_open) throw new Error('New sign-ups are closed by the superadmin'); } throw error; }
          if (!data.session) throw new Error('Account made, but Supabase wants email confirmation. In Supabase turn off Authentication → Sign In / Providers → Email → "Confirm email" (see README), then sign in.');
          state.session = data.session;
          await loadMe();
          await loadStatus();
          signingUp = false;
          afterSignIn();
        } else {
          const code = document.getElementById('c').value;
          const res = await rpc('reset_password', { p_username: username, p_code: code, p_new_password: password });
          if (!res?.ok) throw new Error(res?.error || 'Could not reset password');
          toast('Password changed. Sign in with the new one.');
          authTab = 'login'; renderAuth();
          document.getElementById('u').value = username;
        }
      } catch (ex) { err.textContent = cleanError(ex); if (signingUp) { signingUp = false; if (state.session) afterSignIn(); } }
    });
  });
}

let signingUp = false;
function afterSignIn() {
  const pending = sessionStorage.getItem('es-pending-join');
  if (pending && parseRoute().name !== 'join') go(`#/join/${pending}`);
  else render();
}

async function loadMe() {
  const uid = state.session.user.id;
  const { data, error } = await sb.from('profiles').select('id, username, display_name, theme').eq('id', uid).maybeSingle();
  if (error) throw error;
  state.me = data || { id: uid, username: state.session.user.user_metadata?.username || 'me', theme: 'classic' };
  cacheSet('me', state.me);
  if (data?.theme && data.theme !== localStorage.getItem('es-theme')) applyTheme(data.theme);
}

/* =====================================================================
   Home: groups
   ===================================================================== */
async function loadGroups() {
  const { data, error } = await sb.from('group_members').select('role, groups(id, name, created_at)').eq('user_id', state.me.id);
  if (error) throw error;
  const groups = (data || []).filter((r) => r.groups).map((r) => ({ ...r.groups, role: r.role, net: null }));
  groups.sort((a, b) => a.name.localeCompare(b.name));
  await Promise.all(groups.map(async (g) => { try { g.net = await rpc('member_net', { gid: g.id, uid: state.me.id }); } catch { /* ignore */ } }));
  state.groups = groups;
  cacheSet('groups', groups);
}

function netLine(net) {
  if (net == null) return '';
  if (net > 0) return `<span class="pos">you are owed ${formatINR(net)}</span>`;
  if (net < 0) return `<span class="neg">you owe ${formatINR(-net)}</span>`;
  return `<span class="muted">settled up</span>`;
}

function renderHome() {
  const groups = state.groups || [];
  const total = groups.reduce((a, g) => a + (Number(g.net) || 0), 0);
  $app.innerHTML = `${topbar({ title: 'Easy-Split', actions: `<a class="icon-btn" href="#/settings" aria-label="Settings">⚙️</a>` })}
  ${state.status.is_owner && state.status.paused ? `<div class="banner">The app is <b>paused</b> for everyone except you. <a href="#/settings">Superadmin controls</a></div>` : ''}
  <div class="page">
    ${state.me.display_name ? '' : `<a class="card row" href="#/settings" style="text-decoration:none;color:inherit"><div class="grow"><b>Add your name</b><div class="small muted">Others see your username until you set a display name.</div></div><span class="btn small">Set</span></a>`}
    <div class="card">
      <div class="muted small">Hi ${esc(myName())}, overall</div>
      <div style="font-size:1.4rem;font-weight:800">${groups.length ? netLine(total) : 'No groups yet'}</div>
    </div>
    <div class="section-title">Your groups</div>
    ${groups.length ? `<div class="list">${groups.map((g) => `
      <a class="item" href="#/g/${g.id}">
        ${avatar(g.name, 42)}
        <div class="grow"><div class="title ellipsis">${esc(g.name)}</div><div class="small">${netLine(Number(g.net))}</div></div>
        ${g.role === 'admin' ? '<span class="badge">admin</span>' : ''}
      </a>`).join('')}</div>`
      : `<div class="card empty">Create a group for your trip, flat or friends, or join one with an invite code.</div>`}
    <div class="btn-row" style="margin-top:14px">
      <button class="btn" data-act="create-group">＋ New group</button>
      <button class="btn ghost" data-act="join-group">Join with code</button>
    </div>
  </div>`;
}

async function handleJoin(code) {
  sessionStorage.removeItem('es-pending-join');
  try { await loadGroups(); renderHome(); } catch { /* still offer to join */ }
  const ok = await confirmDialog({ title: 'Join this group?', body: `Invite code <b>${esc(code.toUpperCase())}</b>`, ok: 'Join' });
  if (!ok) return go('#/');
  try {
    const gid = await rpc('join_group', { p_code: code });
    toast('You joined the group');
    go(`#/g/${gid}`);
  } catch (e) { toast(cleanError(e)); go('#/'); }
}

/* =====================================================================
   Group data
   ===================================================================== */
async function ensureGroup(gid, force = false) {
  if (!force && state.g?.id === gid) return state.g;
  if (!force) {
    const raw = cacheGet('g:' + gid);
    if (raw) { try { return useGroup(buildGroup(raw, 0)); } catch { cacheDel('g:' + gid); } }
  }
  const [grp, mem, exp, shr, stl, com] = await Promise.all([
    sb.from('groups').select('id, name, invite_code, created_by, created_at').eq('id', gid).maybeSingle(),
    sb.from('group_members').select('user_id, role, joined_at, profiles(username, display_name, placeholder_group)').eq('group_id', gid),
    sb.from('expenses').select('*').eq('group_id', gid).order('expense_date', { ascending: false }).order('created_at', { ascending: false }),
    sb.from('expense_shares').select('expense_id, user_id, amount').eq('group_id', gid),
    sb.from('settlements').select('*').eq('group_id', gid).order('created_at', { ascending: false }),
    sb.from('comments').select('*').eq('group_id', gid).order('created_at', { ascending: true }),
  ]);
  for (const r of [grp, mem, exp, shr, stl, com]) if (r.error) throw r.error;
  if (!grp.data) { forgetGroup(gid); throw new Error('Group not found, or you are no longer in it'); }

  // Names of people who have left but still appear in old expenses
  const memberIds = new Set(mem.data.map((m) => m.user_id));
  const ids = new Set();
  exp.data.forEach((e) => { ids.add(e.paid_by); ids.add(e.created_by); });
  shr.data.forEach((s) => ids.add(s.user_id));
  stl.data.forEach((s) => { ids.add(s.from_user); ids.add(s.to_user); });
  com.data.forEach((c) => ids.add(c.user_id));
  const missing = [...ids].filter((id) => !memberIds.has(id));
  let extra = [];
  if (missing.length) {
    const { data } = await sb.from('profiles').select('id, username, display_name').in('id', missing);
    extra = data || [];
  }
  const raw = { grp: grp.data, mem: mem.data, exp: exp.data, shr: shr.data, stl: stl.data, com: com.data, extra };
  let g;
  try { g = buildGroup(raw, Date.now()); } catch (e) { cacheDel('g:' + gid); throw e; }
  cacheSet('g:' + gid, raw);
  return useGroup(g);
}

function forgetGroup(gid) {
  if (state.g?.id === gid) state.g = null;
  cacheDel('g:' + gid);
  if (state.groups) { state.groups = state.groups.filter((x) => x.id !== gid); cacheSet('groups', state.groups); }
}

function useGroup(g) {
  state.g = g;
  subscribeGroup(g.id);
  return g;
}

function buildGroup(raw, loadedAt) {
  const { grp, mem, exp, shr, stl, com, extra = [] } = raw;
  const gid = grp.id;
  const members = mem.map((m) => ({ user_id: m.user_id, role: m.role, joined_at: m.joined_at, username: m.profiles?.username || '?',
    name: m.profiles?.display_name || m.profiles?.username || '?', placeholder: !!m.profiles?.placeholder_group }));
  // Two people with the same display name: add their username so they can be told apart
  const count = {};
  members.forEach((m) => { const k = m.name.toLowerCase(); count[k] = (count[k] || 0) + 1; });
  members.forEach((m) => { if (count[m.name.toLowerCase()] > 1) m.name += m.placeholder ? ' (not joined)' : ` (@${m.username})`; });
  members.sort((a, b) => a.name.localeCompare(b.name));
  const names = Object.fromEntries(members.map((m) => [m.user_id, m.name]));
  extra.forEach((p) => { if (!names[p.id]) names[p.id] = p.display_name || p.username; });

  const sharesByExpense = {};
  shr.forEach((s) => { (sharesByExpense[s.expense_id] ||= []).push(s); });
  const commentsByExpense = {};
  com.forEach((c) => { (commentsByExpense[c.expense_id] ||= []).push(c); });

  const nets = computeNets({ memberIds: members.map((m) => m.user_id), expenses: exp, shares: shr, settlements: stl });
  const g = {
    id: gid, group: grp, members, names, expenses: exp, shares: shr, settlements: stl,
    comments: com, sharesByExpense, commentsByExpense, nets,
    myRole: members.find((m) => m.user_id === state.me.id)?.role || null,
    placeholders: new Set(members.filter((m) => m.placeholder).map((m) => m.user_id)),
    loadedAt,
  };
  if (!g.myRole) throw new Error('You are no longer in this group');
  return g;
}

function subscribeGroup(gid) {
  if (state.channel?.gid === gid) return;
  unsubscribeGroup();
  let t;
  const onChange = () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const route = parseRoute();
      if (route.gid !== gid) return;
      try {
        await ensureGroup(gid, true);
        if (route.name !== 'expense-form' && !document.querySelector('.modal-backdrop') && !isTyping()) render();
      } catch { /* removed from group etc. */ }
    }, 600);
  };
  const ch = sb.channel('group-' + gid);
  for (const table of ['expenses', 'expense_shares', 'settlements', 'comments', 'group_members']) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table, filter: `group_id=eq.${gid}` }, onChange);
  }
  ch.subscribe();
  state.channel = { gid, ch };
}
function unsubscribeGroup() {
  if (state.channel) { sb.removeChannel(state.channel.ch); state.channel = null; }
}
const isTyping = () => { const a = document.activeElement; return a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.value; };

/* =====================================================================
   Group screen
   ===================================================================== */
function renderGroup(tab) {
  const g = state.g;
  const tabs = [['expenses', 'Expenses'], ['balances', 'Balances'], ['activity', 'Activity'], ['members', 'Group']];
  const pendingForMe = g.settlements.filter((s) => s.status === 'pending' && s.to_user === state.me.id).length;
  $app.innerHTML = `${topbar({ title: g.group.name, back: '#/', actions: `<button class="icon-btn" data-act="export" aria-label="Export expense sheet" title="Export expense sheet">${ICON.export}</button>` })}
  <nav class="tabs">${tabs.map(([k, l]) => `<a href="#/g/${g.id}/${k}" class="${k === tab ? 'on' : ''}">${l}${k === 'balances' && pendingForMe ? ` <span class="badge primary">${pendingForMe}</span>` : ''}</a>`).join('')}</nav>
  <div class="page">${{ expenses: expensesTab, balances: balancesTab, activity: activityTab, members: membersTab }[tab]()}</div>
  ${tab === 'expenses' || tab === 'balances' ? `<a class="btn fab" href="#/g/${g.id}/new">＋ Add expense</a>` : ''}`;
}

function myShareLine(e) {
  const me = state.me.id;
  const mine = (state.g.sharesByExpense[e.id] || []).find((s) => s.user_id === me)?.amount || 0;
  const paid = e.paid_by === me ? Number(e.total) : 0;
  const diff = paid - Number(mine);
  if (!paid && !mine) return '<span class="muted small">not involved</span>';
  if (diff > 0) return `<span class="pos small">you lent<br><b>${formatINR(diff)}</b></span>`;
  if (diff < 0) return `<span class="neg small">you owe<br><b>${formatINR(-diff)}</b></span>`;
  return '<span class="muted small">even</span>';
}

function expensesTab() {
  const g = state.g;
  const myNet = g.nets[state.me.id] || 0;
  const spend = g.expenses.reduce((a, e) => a + Number(e.total), 0);
  let html = `<div class="summary">
    <div class="card"><div class="muted small">Your balance</div><div class="big ${myNet > 0 ? 'pos' : myNet < 0 ? 'neg' : ''}">${formatINR(myNet, { sign: true })}</div>
      <div class="small muted">${myNet > 0 ? 'you are owed' : myNet < 0 ? 'you owe' : 'all settled'}</div></div>
    <div class="card"><div class="muted small">Group spend</div><div class="big">${formatINR(spend)}</div><div class="small muted">${g.expenses.length} expense${g.expenses.length === 1 ? '' : 's'}</div></div>
  </div>`;
  if (!g.expenses.length) return html + `<div class="card empty" style="margin-top:12px">No expenses yet. Tap <b>Add expense</b> to start.</div>`;

  let month = '';
  html += g.expenses.map((e) => {
    const d = parseDate(e.expense_date);
    const m = d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    const head = m !== month ? `${month ? '</div>' : ''}<div class="section-title">${m}</div><div class="list">` : '';
    month = m;
    const [icon] = CATEGORIES[e.category] || CATEGORIES.other;
    const nc = (g.commentsByExpense[e.id] || []).length;
    return `${head}<a class="item" href="#/g/${g.id}/e/${e.id}">
      <div class="date-chip">${d.toLocaleDateString('en-IN', { month: 'short' })}<b>${d.getDate()}</b></div>
      <div class="cat">${icon}</div>
      <div class="grow"><div class="title ellipsis">${esc(e.description)}</div>
        <div class="small muted ellipsis">${esc(youOr(e.paid_by))} paid ${formatINR(e.total)}${nc ? ` · 💬 ${nc}` : ''}</div></div>
      <div class="right">${myShareLine(e)}</div>
    </a>`;
  }).join('') + '</div>';
  return html;
}

function balancesTab() {
  const g = state.g;
  const me = state.me.id;
  const incoming = g.settlements.filter((s) => s.status === 'pending' && s.to_user === me);
  const outgoing = g.settlements.filter((s) => s.status === 'pending' && s.from_user === me);
  const othersPending = g.settlements.filter((s) => s.status === 'pending' && s.from_user !== me && s.to_user !== me);
  // Plan as if payments waiting for confirmation go through, so nobody is asked to pay twice.
  const projected = { ...g.nets };
  for (const s of g.settlements) {
    if (s.status !== 'pending') continue;
    projected[s.from_user] = (projected[s.from_user] || 0) + Number(s.amount);
    projected[s.to_user] = (projected[s.to_user] || 0) - Number(s.amount);
  }
  const plan = simplifyDebts(projected);
  const done = g.settlements.filter((s) => s.status !== 'pending').slice(0, 30);

  let html = '';
  if (incoming.length) {
    html += `<div class="section-title">Confirm money you received</div><div class="list">${incoming.map((s) => `
      <div class="item" style="cursor:default">
        ${avatar(nameOf(s.from_user))}
        <div class="grow"><div class="title">${esc(nameOf(s.from_user))} says they paid you ${formatINR(s.amount)}</div>
          <div class="small muted">${ago(s.created_at)}${s.note ? ' · ' + esc(s.note) : ''}</div></div>
        <div class="row"><button class="btn small" data-act="settle-respond" data-id="${s.id}" data-accept="1">Confirm</button>
        <button class="btn small ghost" data-act="settle-respond" data-id="${s.id}" data-accept="0">Reject</button></div>
      </div>`).join('')}</div>`;
  }
  if (outgoing.length) {
    html += `<div class="section-title">Waiting for the receiver to confirm</div><div class="list">${outgoing.map((s) => `
      <div class="item" style="cursor:default">
        ${avatar(nameOf(s.to_user))}
        <div class="grow"><div class="title">You paid ${esc(nameOf(s.to_user))} ${formatINR(s.amount)}</div>
          <div class="small muted">${ago(s.created_at)} · counts once ${esc(nameOf(s.to_user))} confirms</div></div>
        <button class="btn small ghost" data-act="settle-cancel" data-id="${s.id}">Cancel</button>
      </div>`).join('')}</div>`;
  }

  html += `<div class="section-title">Settle up (fewest payments)</div>`;
  const anyPending = g.settlements.some((s) => s.status === 'pending');
  if (!plan.length) html += `<div class="card empty">${anyPending ? 'Nothing more to pay. Waiting for receivers to confirm.' : '🎉 Everyone is settled up.'}</div>`;
  else {
    html += `<div class="list">${plan.map((p) => `
      <div class="item" style="cursor:default">
        ${avatar(nameOf(p.from))}
        <div class="grow"><div><b>${esc(youOr(p.from))}</b> ${p.from === me ? 'pay' : 'pays'} <b>${esc(p.to === me ? 'you' : nameOf(p.to))}</b></div>
          <div class="amount">${formatINR(p.amount)}</div></div>
        ${g.placeholders.has(p.from) || g.placeholders.has(p.to) ? '<span class="small muted" style="text-align:right">not joined yet</span>'
        : p.from === me ? `<button class="btn small" data-act="settle-new" data-from="${p.from}" data-to="${p.to}" data-amount="${p.amount}">I paid</button>`
        : p.to === me ? `<button class="btn small outline" data-act="settle-new" data-from="${p.from}" data-to="${p.to}" data-amount="${p.amount}">I got it</button>` : ''}
      </div>`).join('')}</div>`;
  }
  html += `<button class="btn ghost block" style="margin-top:10px" data-act="settle-new">Record a different payment</button>`;

  html += `<div class="section-title">Everyone's balance</div><div class="list">${g.members.map((m) => {
    const n = g.nets[m.user_id] || 0;
    return `<div class="item" style="cursor:default">${avatar(m.name)}
      <div class="grow"><div class="title">${esc(m.user_id === me ? m.name + ' (you)' : m.name)}</div>
      <div class="small">${n > 0 ? '<span class="pos">gets back</span>' : n < 0 ? '<span class="neg">owes</span>' : '<span class="muted">settled</span>'}</div></div>
      <div class="amount ${n > 0 ? 'pos' : n < 0 ? 'neg' : 'muted'}">${formatINR(Math.abs(n))}</div></div>`;
  }).join('')}</div>`;

  if (othersPending.length) {
    html += `<div class="section-title">Other pending payments</div><div class="list">${othersPending.map((s) => `
      <div class="item" style="cursor:default"><div class="grow small">${esc(nameOf(s.from_user))} → ${esc(nameOf(s.to_user))} · ${formatINR(s.amount)} <span class="badge warn">waiting</span></div></div>`).join('')}</div>`;
  }
  if (done.length) {
    html += `<div class="section-title">Payment history</div><div class="list">${done.map((s) => `
      <div class="item" style="cursor:default"><div class="grow small">${esc(youOr(s.from_user))} paid ${esc(s.to_user === me ? 'you' : nameOf(s.to_user))} <b>${formatINR(s.amount)}</b>
        <div class="muted">${fmtDateTime(s.created_at)}${s.note ? ' · ' + esc(s.note) : ''}</div></div>
        <span class="badge ${s.status === 'confirmed' ? '' : 'warn'}">${s.status}</span></div>`).join('')}</div>`;
  }
  return html;
}

function activityItems(g) {
  const items = [];
  for (const e of g.expenses) {
    items.push({ t: e.created_at, icon: (CATEGORIES[e.category] || CATEGORIES.other)[0], href: `#/g/${g.id}/e/${e.id}`,
      text: `<b>${esc(youOr(e.created_by))}</b> added <b>${esc(e.description)}</b> · ${formatINR(e.total)}` });
    if (new Date(e.updated_at) - new Date(e.created_at) > 5000) {
      items.push({ t: e.updated_at, icon: '✏️', href: `#/g/${g.id}/e/${e.id}`, text: `<b>${esc(youOr(e.created_by))}</b> edited <b>${esc(e.description)}</b>` });
    }
  }
  for (const c of g.comments) {
    const e = g.expenses.find((x) => x.id === c.expense_id);
    items.push({ t: c.created_at, icon: '💬', href: `#/g/${g.id}/e/${c.expense_id}`, text: `<b>${esc(youOr(c.user_id))}</b> commented on <b>${esc(e?.description || 'an expense')}</b>: “${esc(c.body.slice(0, 80))}”` });
  }
  for (const s of g.settlements) {
    items.push({ t: s.created_at, icon: '💸', text: `<b>${esc(youOr(s.created_by))}</b> recorded ${esc(youOr(s.from_user))} → ${esc(nameOf(s.to_user))} ${formatINR(s.amount)}` });
    if (s.responded_at && s.status !== 'pending') {
      const who = s.status === 'cancelled' ? s.from_user : s.to_user;
      items.push({ t: s.responded_at, icon: s.status === 'confirmed' ? '✅' : '❌', text: `<b>${esc(youOr(who))}</b> ${s.status} the ${formatINR(s.amount)} payment from ${esc(nameOf(s.from_user))}` });
    }
  }
  return items.sort((a, b) => new Date(b.t) - new Date(a.t));
}

function activityTab() {
  const items = activityItems(state.g).slice(0, 200);
  if (!items.length) return `<div class="card empty">Nothing has happened yet.</div>`;
  return `<div class="list">${items.map((i) => `
    <${i.href ? `a href="${i.href}"` : 'div'} class="item" ${i.href ? '' : 'style="cursor:default"'}>
      <div class="cat">${i.icon}</div><div class="grow small">${i.text}<div class="muted">${ago(i.t)}</div></div>
    </${i.href ? 'a' : 'div'}>`).join('')}</div>`;
}

function inviteLink(code) { return `${location.origin}${location.pathname}#/join/${code}`; }

function membersTab() {
  const g = state.g;
  const admin = g.myRole === 'admin';
  const me = state.me.id;
  return `
  <div class="card">
    <div class="row"><div class="grow"><h2 style="margin:0">${esc(g.group.name)}</h2><div class="small muted">Created ${fmtDate(g.group.created_at.slice(0, 10))}</div></div>
      ${admin ? `<button class="icon-btn" data-act="rename-group" aria-label="Rename group" title="Rename">${ICON.edit}</button>` : ''}</div>
    <div class="small muted" style="margin-top:14px">Invite code · share the link, or friends enter the code under “Join with code”</div>
    <div class="row" style="margin-top:6px;gap:8px">
      <div class="code-box grow" style="margin:0">${esc(g.group.invite_code)}</div>
      <button class="tool-btn" data-act="share-invite" aria-label="Share invite link">${ICON.share}<span>Share</span></button>
      <button class="tool-btn" data-act="copy-invite" aria-label="Copy invite link">${ICON.copy}<span>Copy</span></button>
    </div>
    <button class="btn ghost block" style="margin-top:12px" data-act="export">${ICON.export} Export expense sheet</button>
  </div>
  <div class="row section-title" style="align-items:center"><span class="grow">Members (${g.members.length})</span>
    ${admin ? `<button class="btn small ghost" data-act="add-placeholder">＋ Add someone</button>` : ''}</div>
  <div class="list">${g.members.map((m) => {
    const n = g.nets[m.user_id] || 0;
    return `<div class="item" style="cursor:default">${avatar(m.name)}
      <div class="grow"><div class="title">${esc(m.name)}${m.user_id === me ? ' (you)' : ''} ${m.role === 'admin' ? '<span class="badge">admin</span>' : ''}${m.placeholder ? '<span class="badge">not joined</span>' : ''}</div>
        <div class="small ${n > 0 ? 'pos' : n < 0 ? 'neg' : 'muted'}">${n ? formatINR(n, { sign: true }) : 'settled'}</div></div>
      ${admin && m.user_id !== me ? `<button class="btn small ghost" data-act="member-menu" data-id="${m.user_id}">⋯</button>` : ''}
    </div>`;
  }).join('')}</div>
  <div class="section-title">Leave${admin ? ' or delete' : ''}</div>
  <div class="card">
    <div class="btn-row">
      <button class="btn outline" data-act="leave-group">Leave group</button>
      ${admin ? `<button class="btn danger" data-act="delete-group">Delete group</button>` : ''}
    </div>
    <div class="small muted" style="margin-top:8px">You can leave once your balance is zero and no payment of yours is waiting.${admin ? ' Deleting removes the group for everyone, after you download the expense sheet.' : ''}</div>
  </div>`;
}

function placeholderMenu(g, mem) {
  const used = g.shares.some((x) => x.user_id === mem.user_id) || g.expenses.some((e) => e.paid_by === mem.user_id);
  const joined = g.members.filter((x) => !x.placeholder && x.user_id !== state.me.id);
  const m = openModal(`<h2>${esc(mem.name)} <span class="badge">not joined</span></h2>
    <form id="lk" class="stack">
      <label for="lk-u">Link to their account</label>
      <div class="small muted" style="margin-top:-4px">Once ${esc(mem.name)} has signed up, pick them below (if they've joined the group) or type their username. Their shares, payments and balance move to that account.</div>
      ${joined.length ? `<select class="input" id="lk-m"><option value="">Pick someone who joined…</option>${joined.map((x) => `<option value="${esc(x.username)}">${esc(x.name)}</option>`).join('')}</select>
      <div class="small muted" style="text-align:center">or</div>` : ''}
      <input class="input" id="lk-u" autocapitalize="none" autocomplete="off" maxlength="20" placeholder="Their username">
      <div class="error-text" id="lk-err"></div>
      <button class="btn block" type="submit">Link</button>
    </form>
    <div class="stack" style="margin-top:10px">
      ${used ? '' : `<button class="btn ghost block" data-remove>Remove ${esc(mem.name)}</button>`}
      <button class="btn ghost block" data-close>Close</button>
    </div>`);
  m.el.querySelector('#lk').onsubmit = async (ev) => {
    ev.preventDefault();
    m.el.querySelector('#lk-err').textContent = '';
    const u = (m.el.querySelector('#lk-u').value.trim() || m.el.querySelector('#lk-m')?.value || '').toLowerCase();
    if (!u) { m.el.querySelector('#lk-err').textContent = 'Pick someone or type a username'; return; }
    await busy(m.el.querySelector('#lk [type=submit]'), async () => {
      try {
        const name = await rpc('link_placeholder', { p_group: g.id, p_placeholder: mem.user_id, p_username: u });
        m.close(); toast(`${mem.name} is now linked to ${name}`); await ensureGroup(g.id, true); render();
      } catch (e) { m.el.querySelector('#lk-err').textContent = cleanError(e); }
    });
  };
  m.el.querySelector('[data-remove]')?.addEventListener('click', async () => {
    try { await rpc('remove_placeholder', { p_group: g.id, p_user: mem.user_id }); m.close(); toast(`${mem.name} removed`); await ensureGroup(g.id, true); render(); }
    catch (e) { toast(cleanError(e)); }
  });
}

/* =====================================================================
   Expense detail
   ===================================================================== */
function renderExpense(eid) {
  const g = state.g;
  const e = g.expenses.find((x) => x.id === eid);
  if (!e) { toast('That expense was deleted'); return go(`#/g/${g.id}`); }
  const shares = (g.sharesByExpense[e.id] || []).slice().sort((a, b) => nameOf(a.user_id).localeCompare(nameOf(b.user_id)));
  const comments = g.commentsByExpense[e.id] || [];
  const mine = e.created_by === state.me.id;
  const [icon, catName] = CATEGORIES[e.category] || CATEGORIES.other;
  const charges = Array.isArray(e.charges) ? e.charges : [];

  $app.innerHTML = `${topbar({ title: e.description, back: `#/g/${g.id}` })}
  <div class="page">
    <div class="card">
      <div class="row"><div class="cat" style="width:52px;height:52px;font-size:1.6rem">${icon}</div>
        <div class="grow"><div class="title" style="font-size:1.15rem;font-weight:700">${esc(e.description)}</div>
        <div class="small muted">${catName} · ${fmtDate(e.expense_date)}</div></div></div>
      <div style="font-size:2rem;font-weight:800;margin-top:10px">${formatINR(e.total)}</div>
      <div class="small muted">Paid by <b>${esc(youOr(e.paid_by))}</b> · split ${esc((SPLIT_TYPES[e.split_type] || e.split_type).toLowerCase())}</div>
      ${charges.length ? `<hr>
        <div class="preview-row"><span>Amount before charges</span><span>${formatINR(e.subtotal)}</span></div>
        ${charges.map((c) => `<div class="preview-row"><span>${esc(c.label)} (${c.percent}%)</span><span>${formatINR(c.amount, { sign: true })}</span></div>`).join('')}
        <div class="preview-row"><b>Total</b><b>${formatINR(e.total)}</b></div>` : ''}
    </div>
    <div class="section-title">Who owes what</div>
    <div class="list">${shares.map((s) => `
      <div class="item" style="cursor:default">${avatar(nameOf(s.user_id), 32)}<div class="grow">${esc(youOr(s.user_id))}</div>
      <div class="amount">${formatINR(s.amount)}</div></div>`).join('')}</div>
    <div class="small muted" style="margin:8px 4px">Added by ${esc(youOr(e.created_by))} ${ago(e.created_at)}${new Date(e.updated_at) - new Date(e.created_at) > 5000 ? ` · edited ${ago(e.updated_at)}` : ''}.
      ${mine ? '' : `Only ${esc(nameOf(e.created_by))} can edit this. You can comment below.`}</div>
    ${mine ? `<div class="btn-row"><a class="btn" href="#/g/${g.id}/e/${e.id}/edit">Edit</a><button class="btn ghost" data-act="delete-expense" data-id="${e.id}">Delete</button></div>` : ''}

    <div class="section-title">Comments</div>
    <div class="card">
      ${comments.length ? comments.map((c) => `<div class="comment">
          <div class="row"><span class="who grow">${esc(youOr(c.user_id))} <span class="muted small">${ago(c.created_at)}</span></span>
          ${c.user_id === state.me.id ? `<button class="icon-btn" style="width:28px;height:28px;font-size:.9rem" data-act="delete-comment" data-id="${c.id}" aria-label="Delete comment">🗑</button>` : ''}</div>
          <div style="white-space:pre-wrap">${esc(c.body)}</div></div>`).join('') : '<div class="muted small">No comments yet.</div>'}
      <form id="comment-form" class="row" style="margin-top:10px">
        <input class="input grow" id="comment-body" maxlength="1000" placeholder="Ask a question or add a note" autocomplete="off">
        <button class="btn" type="submit">Send</button>
      </form>
    </div>
  </div>`;

  document.getElementById('comment-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const input = document.getElementById('comment-body');
    const body = input.value.trim();
    if (!body) return;
    await busy(ev.submitter, async () => {
      try {
        await rpc('add_comment', { p_expense: e.id, p_body: body });
        input.value = '';
        await ensureGroup(g.id, true); renderExpense(e.id);
      } catch (ex) { toast(cleanError(ex)); }
    });
  });
}

/* =====================================================================
   Add / edit expense
   ===================================================================== */
function newForm(eid) {
  const g = state.g;
  const people = {};
  g.members.forEach((m) => { people[m.user_id] = { included: true, value: '' }; });
  if (!eid) {
    return { id: null, description: '', category: 'food', date: todayStr(), amount: '', paid_by: state.me.id, type: 'equal', people, extras: blankExtras() };
  }
  const e = g.expenses.find((x) => x.id === eid);
  if (!e) throw new Error('Expense not found');
  if (e.created_by !== state.me.id) throw new Error('Only the person who added this expense can edit it');
  const input = e.split_input || {};
  Object.values(people).forEach((p) => { p.included = false; });
  const saved = input.people || {};
  for (const s of g.sharesByExpense[e.id] || []) people[s.user_id] = { included: true, value: '' };
  for (const [id, p] of Object.entries(saved)) {
    if (people[id] || p.included) people[id] = { included: !!p.included, value: p.value ?? '' };
  }
  return {
    id: e.id, description: e.description, category: e.category, date: e.expense_date,
    amount: String(rupees(e.subtotal)), paid_by: e.paid_by, type: e.split_type, people,
    extras: extrasFromCharges(e.charges || []),
  };
}

function formPeopleIds() {
  const f = state.form, g = state.g;
  const ids = g.members.map((m) => m.user_id);
  for (const id of Object.keys(f.people)) if (!ids.includes(id)) ids.push(id);
  if (!ids.includes(f.paid_by)) ids.push(f.paid_by);
  return ids;
}

function formResult() {
  const f = state.form;
  return computeSplit({
    subtotal: toPaise(f.amount),
    type: f.type,
    people: formPeopleIds().filter((id) => f.people[id]).map((id) => ({ id, included: f.people[id].included, value: f.people[id].value })),
    charges: chargesFromExtras(f.extras),
  });
}

function renderExpenseForm(eid) {
  const g = state.g;
  if (!state.form || state.form.id !== (eid || null)) {
    try { state.form = newForm(eid); } catch (e) { toast(cleanError(e)); return go(`#/g/${g.id}`); }
  }
  const f = state.form;
  const ids = formPeopleIds();
  const valueLabel = { exact: '₹', parts: 'parts', percent: '%' }[f.type];

  $app.innerHTML = `${topbar({ title: f.id ? 'Edit expense' : 'Add expense', back: f.id ? `#/g/${g.id}/e/${f.id}` : `#/g/${g.id}` })}
  <form class="page" id="expense-form" novalidate>
    <div class="card">
      <div class="field"><label for="f-desc">What was it for?</label>
        <input class="input" id="f-desc" data-f="description" maxlength="100" value="${esc(f.description)}" placeholder="Dinner at the beach shack" required></div>
      <div class="field"><label for="f-amt">Amount (before GST or discount)</label>
        <input class="input big" id="f-amt" data-f="amount" data-money inputmode="decimal" value="${esc(f.amount)}" placeholder="₹0.00" required></div>
    </div>

    <div class="card">
      ${f.extras.map((x, i) => `<div class="split-person">
        <input type="checkbox" id="ex-${i}" data-extra-on="${i}" ${x.on ? 'checked' : ''} style="width:22px;height:22px;accent-color:var(--primary)">
        <label for="ex-${i}" class="grow" style="margin:0;color:var(--text);font-weight:600;font-size:1rem">${x.title}${x.negative ? ' <span class="muted small">(off the bill)</span>' : ''}</label>
        ${x.key === 'gst' ? `<button type="button" class="chip" data-act="f-gst-rate" data-v="5" ${x.on ? '' : 'disabled'}>5%</button>` : ''}
        <input class="input mini" data-extra-pct="${i}" data-money inputmode="decimal" value="${esc(x.pct)}" placeholder="${x.negative ? '10' : '18'}" ${x.on ? '' : 'disabled'}>
        <span class="muted">%</span>
      </div>`).join('')}
      <div class="small muted" style="margin-top:6px">The discount comes off first, then GST is added on the discounted amount. Everyone pays in proportion to their part.</div>
    </div>

    <div class="card">
      <div class="row">
        <div class="grow"><label for="f-paid">Paid by</label>
          <select class="input" id="f-paid" data-f="paid_by">${ids.map((id) => `<option value="${id}" ${id === f.paid_by ? 'selected' : ''}>${esc(id === state.me.id ? nameOf(id) + ' (you)' : nameOf(id))}</option>`).join('')}</select></div>
        <div class="grow"><label for="f-date">Date</label><input class="input" id="f-date" type="date" data-f="date" value="${esc(f.date)}"></div>
      </div>
    </div>

    <div class="card">
      <h3>Split</h3>
      <div class="seg" style="margin-bottom:10px">${Object.entries(SPLIT_TYPES).map(([k, l]) =>
        `<button type="button" class="${f.type === k ? 'on' : ''}" data-act="f-type" data-v="${k}">${l}</button>`).join('')}</div>
      <div class="row small" style="margin-bottom:4px"><span class="grow muted">${{ equal: 'Everyone ticked pays the same.', exact: 'Type each person\'s amount (before GST or discount).', parts: 'e.g. 2 parts for someone who had double.', percent: 'Percentages must add up to 100.' }[f.type]}</span>
        <button type="button" class="btn small ghost" data-act="f-all">All</button><button type="button" class="btn small ghost" data-act="f-none">None</button></div>
      ${ids.map((id) => {
        const p = f.people[id] || { included: false, value: '' };
        return `<div class="split-person">
          <input type="checkbox" id="pp-${id}" data-person="${id}" ${p.included ? 'checked' : ''} style="width:22px;height:22px;accent-color:var(--primary)">
          <label for="pp-${id}" class="grow" style="margin:0;color:var(--text);font-weight:500;font-size:1rem">${esc(id === state.me.id ? nameOf(id) + ' (you)' : nameOf(id))}</label>
          ${f.type !== 'equal' ? `<input class="input mini" data-pval="${id}" data-money inputmode="decimal" value="${esc(p.value)}" placeholder="${f.type === 'parts' ? '1' : '0'}" ${p.included ? '' : 'disabled'}><span class="muted small" style="width:34px">${valueLabel}</span>` : ''}
          <span class="share" id="share-${id}"></span>
        </div>`;
      }).join('')}
    </div>

    <div class="card">
      <label>Category</label><div class="chips">${Object.entries(CATEGORIES).map(([k, [i, l]]) =>
        `<button type="button" class="chip ${f.category === k ? 'on' : ''}" data-act="f-cat" data-v="${k}">${i} ${l}</button>`).join('')}</div>
    </div>

    <div class="card" id="f-preview"></div>
    <div class="error-text" id="f-err" style="margin:0 4px 8px"></div>
    <button class="btn block" type="submit" id="f-save">${f.id ? 'Save changes' : 'Add expense'}</button>
  </form>`;

  updatePreview();
  const form = document.getElementById('expense-form');
  form.addEventListener('input', onFormInput);
  form.addEventListener('change', onFormInput);
  form.addEventListener('submit', saveExpense);
}

function onFormInput(ev) {
  const f = state.form, t = ev.target;
  // Keep typed numbers to at most 2 decimal places
  if (t.dataset.money != null && /\.\d{3,}$/.test(t.value)) t.value = t.value.replace(/(\.\d{2})\d+$/, '$1');
  if (t.dataset.f) f[t.dataset.f] = t.value;
  else if (t.dataset.extraPct != null) f.extras[+t.dataset.extraPct].pct = t.value;
  else if (t.dataset.extraOn != null && ev.type === 'change') {
    const i = +t.dataset.extraOn;
    f.extras[i].on = t.checked;
    t.closest('.split-person').querySelectorAll('input:not([type=checkbox]), button').forEach((el) => { el.disabled = !t.checked; });
  }
  else if (t.dataset.pval) f.people[t.dataset.pval].value = t.value;
  else if (t.dataset.person && ev.type === 'change') {
    f.people[t.dataset.person] ||= { included: false, value: '' };
    f.people[t.dataset.person].included = t.checked;
    const v = document.querySelector(`[data-pval="${t.dataset.person}"]`);
    if (v) v.disabled = !t.checked;
  }
  updatePreview();
}

function updatePreview() {
  const f = state.form;
  const r = formResult();
  const byId = Object.fromEntries(r.shares.map((s) => [s.id, s.amount]));
  for (const id of formPeopleIds()) {
    const el = document.getElementById('share-' + id);
    if (el) el.textContent = r.ok && byId[id] != null ? formatINR(byId[id]) : '';
  }
  const sub = toPaise(f.amount);
  const prev = document.getElementById('f-preview');
  if (prev) {
    prev.innerHTML = `
      <div class="preview-row"><span>Amount</span><span>${Number.isFinite(sub) ? formatINR(sub) : '—'}</span></div>
      ${r.charges.map((c) => `<div class="preview-row"><span>${esc(c.label)} (${c.percent}%)</span><span>${formatINR(c.amount, { sign: true })}</span></div>`).join('')}
      <div class="preview-row" style="font-size:1.15rem"><b>Total</b><b>${Number.isFinite(sub) && sub > 0 ? formatINR(r.total) : '—'}</b></div>`;
  }
  const err = document.getElementById('f-err');
  if (err) err.textContent = f.amount && !r.ok ? r.error : '';
}

async function saveExpense(ev) {
  ev.preventDefault();
  const f = state.form, g = state.g;
  const err = document.getElementById('f-err');
  if (!f.description.trim()) { err.textContent = 'Add a description'; return; }
  const r = formResult();
  if (!r.ok) { err.textContent = r.error; return; }
  const btn = document.getElementById('f-save');
  await busy(btn, async () => {
    try {
      const people = {};
      for (const [id, p] of Object.entries(f.people)) people[id] = { included: p.included, value: p.value };
      const id = await rpc('save_expense', {
        p_id: f.id, p_group: g.id, p_description: f.description.trim(), p_category: f.category,
        p_date: f.date || todayStr(), p_paid_by: f.paid_by, p_subtotal: toPaise(f.amount), p_total: r.total,
        p_split_type: f.type, p_split_input: { type: f.type, people }, p_charges: r.charges,
        p_shares: r.shares.map((s) => ({ user_id: s.id, amount: s.amount })),
      });
      state.form = null;
      await ensureGroup(g.id, true);
      toast(f.id ? 'Expense updated' : 'Expense added');
      go(`#/g/${g.id}/e/${id}`);
    } catch (ex) { err.textContent = cleanError(ex); }
  });
}

/* =====================================================================
   Settings
   ===================================================================== */
function renderSettings() {
  const installed = isStandalone();
  $app.innerHTML = `${topbar({ title: 'Settings', back: '#/' })}
  <div class="page">
    <div class="card row">${avatar(myName(), 46)}<div class="grow"><div class="title" style="font-weight:700">${esc(myName())}</div><div class="small muted">Username: <b>${esc(state.me.username)}</b> (only you see this; use it to sign in)</div></div></div>
    <form class="card" id="dn-form">
      <h3>Display name</h3>
      <div class="small muted" style="margin-bottom:8px">The name people in your groups see.</div>
      <div class="row"><input class="input grow" id="dn-input" maxlength="30" value="${esc(state.me.display_name || '')}" placeholder="e.g. Poorna" required><button class="btn" type="submit">Save</button></div>
    </form>
    <div class="section-title">Colour theme</div>
    <div class="themes">${Object.entries(THEMES).map(([k, [label, bg, acc, txt]]) => `
      <button class="theme-swatch ${document.documentElement.dataset.theme === k ? 'on' : ''}" data-act="theme" data-v="${k}">
        <div class="dots"><span style="background:${bg}"></span><span style="background:${acc}"></span><span style="background:${txt}"></span></div>${label}</button>`).join('')}</div>

    <div class="section-title">Security</div>
    <form class="card" id="pw-form">
      <h3>Change password</h3>
      <div class="field"><input class="input" type="password" id="pw1" placeholder="New password" autocomplete="new-password" minlength="6"></div>
      <div class="field"><input class="input" type="password" id="pw2" placeholder="Repeat new password" autocomplete="new-password" minlength="6"></div>
      <div class="error-text" id="pw-err"></div>
      <button class="btn block" type="submit">Change password</button>
    </form>
    <div class="small muted" style="margin:6px 4px 0">Forgot it one day? The superadmin or your group admin can give you a reset code.</div>

    ${state.status.is_owner ? `
    <div class="section-title">Superadmin controls</div>
    <div class="card stack">
      <div class="small muted">You're the superadmin. These switches affect everyone.</div>
      <label class="check" style="color:var(--text);font-weight:500;font-size:1rem"><input type="checkbox" data-act-change="owner-signups" ${state.status.signups_open ? 'checked' : ''}><span class="grow">Allow new sign-ups<div class="small muted">Turn off once your trip group has joined, so nobody else can make an account.</div></span></label>
      <label class="check" style="color:var(--text);font-weight:500;font-size:1rem"><input type="checkbox" data-act-change="owner-paused" ${state.status.paused ? 'checked' : ''}><span class="grow">Pause the app<div class="small muted">Everyone except you sees a "paused" screen. No data is deleted.</div></span></label>
      <hr>
      <h3>Reset someone's password</h3>
      <form class="row" id="owner-reset"><input class="input grow" id="owner-reset-u" placeholder="Their username" autocapitalize="none"><button class="btn" type="submit">Get code</button></form>
      <button class="btn ghost block" data-act="owner-users">See all accounts</button>
    </div>` : ''}

    <div class="section-title">App</div>
    <div class="card stack">
      <div class="row"><div class="grow">Version <b>${esc(APP_VERSION)}</b></div><button class="btn small ghost" data-act="check-update">Check for update</button></div>
      ${installed ? '<div class="small muted">Installed on this device ✓</div>' : `<button class="btn outline block" data-act="install">Install app on this device</button>`}
    </div>
    <button class="btn ghost block" style="margin-top:6px" data-act="sign-out">Sign out</button>
  </div>`;

  document.getElementById('owner-reset')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const u = document.getElementById('owner-reset-u').value.trim().toLowerCase();
    if (!u) return;
    await busy(ev.submitter, async () => {
      try {
        const code = await rpc('owner_issue_reset_code', { p_username: u });
        showCode({ title: `Temporary code for ${u}`, intro: `Send this to ${esc(u)}. They open Easy-Split → <b>Forgot?</b>, enter their username, this code and a new password. It works once and expires in 24 hours.`, code });
        ev.target.reset();
      } catch (e) { toast(cleanError(e)); }
    });
  });

  document.getElementById('dn-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.target.querySelector('button[type=submit]');
    const v = document.getElementById('dn-input').value.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (!v) return toast('Enter a name');
    await busy(btn, async () => {
      try {
        state.me.display_name = await rpc('set_display_name', { p_name: v });
        if (state.g) state.g = null; // reload names next time a group opens
        toast('Name saved');
        renderSettings();
      } catch (e) { toast(cleanError(e)); }
    });
  });
  document.getElementById('pw-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const p1 = document.getElementById('pw1').value, p2 = document.getElementById('pw2').value;
    const err = document.getElementById('pw-err');
    err.textContent = '';
    if (p1.length < 6) { err.textContent = 'At least 6 characters'; return; }
    if (p1 !== p2) { err.textContent = 'Passwords do not match'; return; }
    await busy(ev.submitter, async () => {
      const { error } = await sb.auth.updateUser({ password: p1 });
      if (error) err.textContent = cleanError(error);
      else { toast('Password changed'); ev.target.reset(); }
    });
  });
}

/* =====================================================================
   Export to Excel
   ===================================================================== */
function exportWorkbook(g) {
  const m = (p) => ({ v: rupees(p), money: true });
  const H = (s) => ({ v: s, bold: true });
  const people = [...new Set([...g.members.map((x) => x.user_id), ...g.shares.map((s) => s.user_id), ...g.expenses.map((e) => e.paid_by)])]
    .sort((a, b) => nameOf(a).localeCompare(nameOf(b)));

  // Summary
  const paid = {}, owed = {}, sent = {}, recv = {};
  g.expenses.forEach((e) => { paid[e.paid_by] = (paid[e.paid_by] || 0) + Number(e.total); });
  g.shares.forEach((s) => { owed[s.user_id] = (owed[s.user_id] || 0) + Number(s.amount); });
  g.settlements.filter((s) => s.status === 'confirmed').forEach((s) => {
    sent[s.from_user] = (sent[s.from_user] || 0) + Number(s.amount);
    recv[s.to_user] = (recv[s.to_user] || 0) + Number(s.amount);
  });
  const nets = computeNets({ memberIds: people, expenses: g.expenses, shares: g.shares, settlements: g.settlements });
  const summary = [
    [H('Easy-Split expense sheet')],
    ['Group', g.group.name],
    ['Exported on', new Date().toLocaleString('en-IN')],
    ['Exported by', myName()],
    ['Total spend', m(g.expenses.reduce((a, e) => a + Number(e.total), 0))],
    [],
    [H('Member'), H('Paid for expenses'), H('Share of expenses'), H('Payments sent'), H('Payments received'), H('Balance (+ gets back, − owes)'), H('Status')],
    ...people.map((id) => [nameOf(id), m(paid[id] || 0), m(owed[id] || 0), m(sent[id] || 0), m(recv[id] || 0), m(nets[id] || 0),
      g.placeholders.has(id) ? 'not joined' : g.members.some((x) => x.user_id === id) ? 'member' : 'left']),
    [],
    [H('Suggested payments to settle up')],
    [H('From'), H('To'), H('Amount')],
    ...simplifyDebts(nets).map((p) => [nameOf(p.from), nameOf(p.to), m(p.amount)]),
  ];

  // Split sheet (first page): one row per expense, one column per person, totals and balance at the bottom
  const C = { head: '#DAE3F3', none: '#FFF2CC', tot: '#FCE4D6', owe: '#FFC7CE', oweTxt: '#9C0006', get: '#C6EFCE', getTxt: '#006100', paidTxt: '#00873C' };
  const hd = (v) => ({ v, bold: true, fill: C.head });
  const sorted = [...g.expenses].sort((a, b) => a.expense_date.localeCompare(b.expense_date) || String(a.created_at).localeCompare(String(b.created_at)));
  const anySettled = g.settlements.some((s) => s.status === 'confirmed');
  const grand = g.expenses.reduce((a, e) => a + Number(e.total), 0);
  const splitRows = [[hd('Expense'), ...people.map((id) => hd(nameOf(id))), { v: 'Total', bold: true, fill: C.tot }]];
  sorted.forEach((e) => {
    const sh = Object.fromEntries((g.sharesByExpense[e.id] || []).map((x) => [x.user_id, x.amount]));
    splitRows.push([{ v: e.description, fill: C.head }, ...people.map((id) => (sh[id] != null ? m(sh[id]) : { v: '', fill: C.none })), { v: rupees(e.total), money: true, fill: C.tot }]);
  });
  const line = (cells) => cells.map((c) => ({ ...(typeof c === 'object' && c ? c : { v: c }), line: true }));
  splitRows.push(line([{ v: 'Total', bold: true, fill: C.head }, ...people.map((id) => ({ v: rupees(owed[id] || 0), money: true, bold: true })), { v: rupees(grand), money: true, bold: true, fill: C.tot }]));
  const paidCell = (p) => ({ v: rupees(p), money: true, bold: true, color: C.paidTxt });
  if (anySettled) {
    splitRows.push([{ v: 'Paid for expenses', bold: true, fill: C.head }, ...people.map((id) => paidCell(paid[id] || 0)), { v: rupees(grand), money: true, fill: C.tot }]);
    splitRows.push([{ v: 'Settled (sent − received)', bold: true, fill: C.head }, ...people.map((id) => ({ v: rupees((sent[id] || 0) - (recv[id] || 0)), money: true, bold: true, color: C.paidTxt })), { v: '', fill: C.tot }]);
  } else {
    splitRows.push([{ v: 'Already paid', bold: true, fill: C.head }, ...people.map((id) => paidCell(paid[id] || 0)), { v: rupees(grand), money: true, fill: C.tot }]);
  }
  splitRows.push([{ v: 'To pay', bold: true, fill: C.head }, ...people.map((id) => {
    const due = -(nets[id] || 0);
    return due > 0 ? { v: rupees(due), money: true, bold: true, fill: C.owe, color: C.oweTxt }
      : due < 0 ? { v: rupees(due), money: true, bold: true, fill: C.get, color: C.getTxt } : { v: 0, money: true, bold: true };
  }), { v: '', fill: C.tot }]);
  splitRows.push([], ['To pay: a positive amount (red) is what that person still owes. A negative amount (green) is what they get back.'],
    ['Blank, shaded cells: that person was not part of the expense. See the Summary sheet for who pays whom.']);

  const expRows = [[H('Date'), H('Description'), H('Category'), H('Paid by'), H('Amount before charges'), H('Charges'), H('Total'), H('Split'), H('Added by'),
    ...people.map((id) => H(nameOf(id) + ' share'))]];
  [...g.expenses].sort((a, b) => a.expense_date.localeCompare(b.expense_date)).forEach((e) => {
    const sh = Object.fromEntries((g.sharesByExpense[e.id] || []).map((s) => [s.user_id, s.amount]));
    expRows.push([e.expense_date, e.description, (CATEGORIES[e.category] || CATEGORIES.other)[1], nameOf(e.paid_by), m(e.subtotal),
      (e.charges || []).map((c) => `${c.label} ${c.percent}% = ${rupees(c.amount)}`).join('; '), m(e.total),
      SPLIT_TYPES[e.split_type] || e.split_type, nameOf(e.created_by), ...people.map((id) => (sh[id] != null ? m(sh[id]) : ''))]);
  });
  expRows.push([], [H('Total'), '', '', '', m(g.expenses.reduce((a, e) => a + Number(e.subtotal), 0)), '', m(g.expenses.reduce((a, e) => a + Number(e.total), 0)), '', '',
    ...people.map((id) => m(owed[id] || 0))]);

  const setRows = [[H('Recorded on'), H('From'), H('To'), H('Amount'), H('Status'), H('Note'), H('Recorded by'), H('Confirmed / answered on')],
    ...[...g.settlements].reverse().map((s) => [fmtDateTime(s.created_at), nameOf(s.from_user), nameOf(s.to_user), m(s.amount), s.status, s.note || '',
      nameOf(s.created_by), s.responded_at ? fmtDateTime(s.responded_at) : ''])];

  const comRows = [[H('Date'), H('Expense'), H('Member'), H('Comment')],
    ...g.comments.map((c) => [fmtDateTime(c.created_at), g.expenses.find((e) => e.id === c.expense_id)?.description || '', nameOf(c.user_id), c.body])];

  return buildXlsx([
    { name: 'Split', rows: splitRows, widths: [28, ...people.map((id) => Math.max(11, Math.min(22, nameOf(id).length + 3))), 13], freeze: { rows: 1, cols: 1 } },
    { name: 'Summary', rows: summary, widths: [26, 20, 20, 18, 18, 26, 10] },
    { name: 'Expenses', rows: expRows, widths: [12, 30, 12, 16, 14, 30, 14, 14, 16, ...people.map(() => 14)] },
    { name: 'Payments', rows: setRows, widths: [20, 16, 16, 14, 12, 24, 16, 22] },
    { name: 'Comments', rows: comRows, widths: [20, 30, 16, 60] },
  ]);
}

function exportFileName(g) {
  return `Easy-Split-${g.group.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'group'}-${todayStr()}.xlsx`;
}

function cleanFileName(name, g) {
  let n = String(name || '').replace(/\.xlsx$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').trim().slice(0, 80);
  if (!n) n = exportFileName(g).replace(/\.xlsx$/, '');
  return n + '.xlsx';
}
async function exportGroup(fileName) {
  const g = await ensureGroup(state.g.id, true);
  download(exportWorkbook(g), cleanFileName(fileName, g));
  toast('Expense sheet downloaded');
}
const fileNameField = (g, id = 'ex-name') => `<label for="${id}">File name</label>
  <div class="row" style="gap:6px"><input class="input grow" id="${id}" maxlength="80" value="${esc(exportFileName(g).replace(/\.xlsx$/, ''))}" autocomplete="off"><span class="muted">.xlsx</span></div>`;
function exportDialog() {
  const g = state.g;
  const m = openModal(`<h2>Export expense sheet</h2>
    <p class="muted small" style="margin-top:0">An Excel file: the split table first, then a summary, every expense, payments and comments.</p>
    <form id="ex" class="stack">
      ${fileNameField(g)}
      <div class="btn-row"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit">${ICON.export} Export</button></div>
    </form>`);
  m.el.querySelector('#ex').onsubmit = async (ev) => {
    ev.preventDefault();
    await busy(ev.submitter || m.el.querySelector('#ex [type=submit]'), async () => {
      try { await exportGroup(m.el.querySelector('#ex-name').value); m.close(); } catch (e) { toast(cleanError(e)); }
    });
  };
}

/* =====================================================================
   Install pop-up
   ===================================================================== */
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installModal = null;

function showInstallPopup(force = false) {
  if (isStandalone() || installModal) return;
  if (!force && sessionStorage.getItem('es-install-dismissed')) return;
  const prompt = window.__installPrompt;
  let body;
  if (prompt) {
    body = `<p class="muted">Add Easy-Split to your home screen. It opens like a normal app, full screen, and updates itself.</p>
      <button class="btn block" data-install-now>Install app</button>`;
  } else if (isIOS()) {
    body = `<p class="muted">Add Easy-Split to your home screen so it opens like a normal app:</p>
      <ol style="padding-left:20px;line-height:1.9"><li>Open this page in <b>Safari</b></li><li>Tap the <b>Share</b> button <span style="font-size:1.2em">⬆︎</span></li><li>Choose <b>Add to Home Screen</b></li><li>Tap <b>Add</b></li></ol>`;
  } else {
    body = `<p class="muted">Add Easy-Split to your home screen so it opens like a normal app:</p>
      <ol style="padding-left:20px;line-height:1.9"><li>Open your browser menu <b>⋮</b></li><li>Choose <b>Install app</b> or <b>Add to Home screen</b></li></ol>
      <p class="small muted">Already installed? Open Easy-Split from your home screen instead of the browser.</p>`;
  }
  installModal = openModal(`
    <div class="row"><img src="icons/icon.svg" width="56" height="56" alt=""><div class="grow"><h2 style="margin:0">Install Easy-Split</h2><div class="small muted">Free · no app store needed</div></div></div>
    ${body}
    <button class="btn ghost block" style="margin-top:8px" data-close>Not now</button>`, {
    onClose: () => { installModal = null; sessionStorage.setItem('es-install-dismissed', '1'); },
  });
  installModal.el.querySelector('[data-install-now]')?.addEventListener('click', async () => {
    const p = window.__installPrompt;
    if (!p) return;
    p.prompt();
    const choice = await p.userChoice.catch(() => null);
    window.__installPrompt = null;
    installModal?.close();
    if (choice?.outcome === 'accepted') toast('Installing…');
  });
}

window.addEventListener('es-installable', () => {
  // The browser just offered install: upgrade an open instructions pop-up to the one-tap version.
  if (installModal && !installModal.el.querySelector('[data-install-now]')) {
    installModal.el.remove(); installModal = null; showInstallPopup(true);
  }
});
window.addEventListener('appinstalled', () => { installModal?.close(); toast('Easy-Split installed'); });

/* =====================================================================
   Auto update
   ===================================================================== */
let updateAvailable = null;
function updateBannerHtml() {
  return updateAvailable ? `<div class="banner row"><span class="grow">Version ${esc(updateAvailable)} is ready.</span><button class="btn small" data-act="apply-update">Update now</button></div>` : '';
}

async function applyUpdate(version) {
  const key = 'es-update-tries-' + version;
  const tries = +(sessionStorage.getItem(key) || 0);
  if (tries >= 2) { // already tried twice this session: don't loop, show a banner instead
    updateAvailable = version; render(); return;
  }
  sessionStorage.setItem(key, String(tries + 1));
  toast(`Updating to version ${version}…`);
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.update();
    if (reg?.waiting) reg.waiting.postMessage('skipWaiting');
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('easysplit-')).map((k) => caches.delete(k)));
  } catch { /* reload anyway */ }
  setTimeout(() => location.reload(), 600);
}

async function checkForUpdate(manual = false) {
  try {
    const res = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error('version check failed');
    const { version } = await res.json();
    if (version && version !== APP_VERSION) {
      if (state.form || isTyping()) { updateAvailable = version; if (manual) toast(`Version ${version} is ready`); return; }
      return applyUpdate(version);
    }
    if (manual) toast(`You have the latest version (${APP_VERSION})`);
  } catch (e) {
    if (manual) toast('Could not check for updates. Are you online?');
  }
}

/* =====================================================================
   Click actions
   ===================================================================== */
const actions = {
  'reload': () => render(),
  'auth-tab': (el) => { authTab = el.dataset.tab; renderAuth(); },

  async 'create-group'() {
    const m = openModal(`<h2>New group</h2>
      <form id="ng"><input class="input" id="ng-name" maxlength="60" placeholder="Goa trip, Flat 302, Office lunch…" required>
      <div class="error-text" id="ng-err"></div>
      <div class="btn-row"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit">Create</button></div></form>`);
    m.el.querySelector('#ng').onsubmit = async (ev) => {
      ev.preventDefault();
      const name = m.el.querySelector('#ng-name').value.trim();
      if (!name) return;
      await busy(ev.submitter, async () => {
        try { const gid = await rpc('create_group', { p_name: name }); m.close(); go(`#/g/${gid}/members`); toast('Group created. Invite your friends!'); }
        catch (e) { m.el.querySelector('#ng-err').textContent = cleanError(e); }
      });
    };
  },

  async 'join-group'() {
    const m = openModal(`<h2>Join a group</h2>
      <form id="jg"><input class="input" id="jg-code" placeholder="Invite code" autocapitalize="characters" required style="text-transform:uppercase;letter-spacing:.1em">
      <div class="error-text" id="jg-err"></div>
      <div class="btn-row"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit">Join</button></div></form>`);
    m.el.querySelector('#jg').onsubmit = async (ev) => {
      ev.preventDefault();
      let code = m.el.querySelector('#jg-code').value.trim();
      const fromLink = code.match(/#\/join\/([A-Za-z0-9]+)/);
      if (fromLink) code = fromLink[1];
      await busy(ev.submitter, async () => {
        try { const gid = await rpc('join_group', { p_code: code }); m.close(); go(`#/g/${gid}`); toast('You joined the group'); }
        catch (e) { m.el.querySelector('#jg-err').textContent = cleanError(e); }
      });
    };
  },

  'export': () => exportDialog(),

  // ----- expense form -----
  'f-gst-rate': (el) => {
    const x = state.form.extras[0];
    x.pct = el.dataset.v;
    const input = document.querySelector('[data-extra-pct="0"]');
    if (input) input.value = x.pct;
    updatePreview();
  },
  'f-cat': (el) => { state.form.category = el.dataset.v; el.parentElement.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === el)); },
  'f-type': (el) => {
    const f = state.form, type = el.dataset.v;
    if (f.type === type) return;
    f.type = type;
    const ids = formPeopleIds().filter((id) => f.people[id]?.included);
    for (const id of Object.keys(f.people)) f.people[id].value = '';
    if (type === 'percent' && ids.length) {
      const each = Math.floor(10000 / ids.length) / 100;
      ids.forEach((id, i) => { f.people[id].value = i === ids.length - 1 ? String(+(100 - each * (ids.length - 1)).toFixed(2)) : String(each); });
    } else if (type === 'parts') ids.forEach((id) => { f.people[id].value = '1'; });
    renderExpenseForm(f.id);
  },
  'f-all': () => { for (const id of formPeopleIds()) { (state.form.people[id] ||= { value: '' }).included = true; } renderExpenseForm(state.form.id); },
  'f-none': () => { for (const id of Object.keys(state.form.people)) state.form.people[id].included = false; renderExpenseForm(state.form.id); },

  async 'delete-expense'(el) {
    if (!(await confirmDialog({ title: 'Delete this expense?', body: 'Its comments are deleted too. Balances update for everyone.', ok: 'Delete', danger: true }))) return;
    try { await rpc('delete_expense', { p_id: el.dataset.id }); await ensureGroup(state.g.id, true); toast('Expense deleted'); go(`#/g/${state.g.id}`); }
    catch (e) { toast(cleanError(e)); }
  },
  async 'delete-comment'(el) {
    try { await rpc('delete_comment', { p_id: el.dataset.id }); await ensureGroup(state.g.id, true); render(); }
    catch (e) { toast(cleanError(e)); }
  },

  // ----- settling up -----
  async 'settle-new'(el) {
    const g = state.g, me = state.me.id;
    const pre = el.dataset;
    const others = g.members.filter((m) => m.user_id !== me && !m.placeholder);
    if (!others.length) return toast('Invite someone to the group first');
    let dir = pre.to === me ? 'received' : 'paid';
    const other = pre.from && pre.to ? (pre.from === me ? pre.to : pre.from) : others[0].user_id;
    const m = openModal(`<h2>Record a payment</h2>
      <form id="st" class="stack">
        <div class="seg"><button type="button" data-dir="paid" class="${dir === 'paid' ? 'on' : ''}">I paid someone</button><button type="button" data-dir="received" class="${dir === 'received' ? 'on' : ''}">Someone paid me</button></div>
        <div><label id="st-who-l">${dir === 'paid' ? 'Paid to' : 'Received from'}</label><select class="input" id="st-who">${others.map((o) => `<option value="${o.user_id}" ${o.user_id === other ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></div>
        <div><label>Amount</label><input class="input big" id="st-amt" inputmode="decimal" value="${pre.amount ? rupees(pre.amount) : ''}" placeholder="₹0.00"></div>
        <div><label>Note (optional)</label><input class="input" id="st-note" maxlength="100" placeholder="UPI, cash…"></div>
        <div class="small muted" id="st-hint"></div>
        <div class="error-text" id="st-err"></div>
        <div class="btn-row"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit">Save</button></div>
      </form>`);
    const hint = () => {
      m.el.querySelector('#st-hint').textContent = dir === 'paid'
        ? 'You can pay part of it now and the rest later. It counts once the person you paid confirms they got it.'
        : 'You are the receiver, so this counts straight away.';
      m.el.querySelector('#st-who-l').textContent = dir === 'paid' ? 'Paid to' : 'Received from';
    };
    hint();
    m.el.querySelectorAll('[data-dir]').forEach((b) => b.onclick = () => {
      dir = b.dataset.dir; m.el.querySelectorAll('[data-dir]').forEach((x) => x.classList.toggle('on', x === b)); hint();
    });
    m.el.querySelector('#st').onsubmit = async (ev) => {
      ev.preventDefault();
      const who = m.el.querySelector('#st-who').value;
      const amt = toPaise(m.el.querySelector('#st-amt').value);
      if (!(amt > 0)) { m.el.querySelector('#st-err').textContent = 'Enter an amount'; return; }
      await busy(ev.submitter, async () => {
        try {
          await rpc('record_settlement', { p_group: g.id, p_from: dir === 'paid' ? me : who, p_to: dir === 'paid' ? who : me, p_amount: amt, p_note: m.el.querySelector('#st-note').value });
          m.close(); await ensureGroup(g.id, true); render();
          toast(dir === 'paid' ? `Sent to ${nameOf(who)} to confirm` : 'Payment recorded');
        } catch (e) { m.el.querySelector('#st-err').textContent = cleanError(e); }
      });
    };
  },
  async 'settle-respond'(el) {
    const accept = el.dataset.accept === '1';
    if (!accept && !(await confirmDialog({ title: 'Reject this payment?', body: 'Do this if you did not get the money. The balance stays as it was.', ok: 'Reject', danger: true }))) return;
    await busy(el, async () => {
      try { await rpc('respond_settlement', { p_id: el.dataset.id, p_accept: accept }); await ensureGroup(state.g.id, true); render(); toast(accept ? 'Payment confirmed' : 'Payment rejected'); }
      catch (e) { toast(cleanError(e)); }
    });
  },
  async 'settle-cancel'(el) {
    if (!(await confirmDialog({ title: 'Cancel this payment?', ok: 'Cancel payment', danger: true }))) return;
    try { await rpc('cancel_settlement', { p_id: el.dataset.id }); await ensureGroup(state.g.id, true); render(); }
    catch (e) { toast(cleanError(e)); }
  },

  // ----- group admin -----
  async 'share-invite'() {
    const g = state.g, url = inviteLink(g.group.invite_code);
    const text = `Join "${g.group.name}" on Easy-Split: ${url} (code ${g.group.invite_code})`;
    if (navigator.share) navigator.share({ title: 'Easy-Split', text }).catch(() => {});
    else { await navigator.clipboard?.writeText(text); toast('Invite copied'); }
  },
  async 'copy-invite'() { await navigator.clipboard?.writeText(inviteLink(state.g.group.invite_code)); toast('Link copied'); },

  'add-placeholder'() {
    const g = state.g;
    const m = openModal(`<h2>Add someone</h2>
      <p class="muted small" style="margin-top:0">For a person who hasn't joined yet. Add them by name and include them in expenses as usual. When they join, link them to their account from here and everything moves over.</p>
      <form id="ap" class="stack">
        <input class="input" id="ap-name" maxlength="30" autocomplete="off" placeholder="Their name, e.g. Rohit" required>
        <div class="error-text" id="ap-err"></div>
        <div class="btn-row"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit">Add</button></div>
      </form>`);
    m.el.querySelector('#ap').onsubmit = async (ev) => {
      ev.preventDefault();
      const name = m.el.querySelector('#ap-name').value.trim();
      if (!name) return;
      await busy(m.el.querySelector('#ap [type=submit]'), async () => {
        try { await rpc('add_placeholder', { p_group: g.id, p_name: name }); m.close(); toast(`${name} added`); await ensureGroup(g.id, true); render(); }
        catch (e) { m.el.querySelector('#ap-err').textContent = cleanError(e); }
      });
    };
  },
  async 'rename-group'() {
    const g = state.g;
    const m = openModal(`<h2>Rename group</h2><form id="rn"><input class="input" id="rn-name" maxlength="60" value="${esc(g.group.name)}">
      <div class="btn-row" style="margin-top:12px"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn" type="submit">Save</button></div></form>`);
    m.el.querySelector('#rn').onsubmit = async (ev) => {
      ev.preventDefault();
      try { await rpc('rename_group', { p_group: g.id, p_name: m.el.querySelector('#rn-name').value.trim() }); m.close(); await ensureGroup(g.id, true); render(); }
      catch (e) { toast(cleanError(e)); }
    };
  },
  async 'member-menu'(el) {
    const g = state.g, uid = el.dataset.id, mem = g.members.find((x) => x.user_id === uid);
    if (mem.placeholder) return placeholderMenu(g, mem);
    const m = openModal(`<h2>${esc(mem.name)}</h2>
      <div class="stack">
        <button class="btn ghost block" data-reset>Give a password reset code</button>
        <div class="small muted">For when ${esc(mem.name)} forgot their password. The code works once, for 24 hours.</div>
        ${mem.role !== 'admin' ? `<button class="btn ghost block" data-admin>Make admin</button>` : ''}
        <button class="btn ghost block" data-close>Close</button>
      </div>`);
    m.el.querySelector('[data-reset]').onclick = async () => {
      try {
        const code = await rpc('admin_issue_reset_code', { p_group: g.id, p_user: uid });
        m.close();
        showCode({ title: `Reset code for ${mem.name}`, intro: `Send this to ${esc(mem.name)}. They open Easy-Split → <b>Forgot?</b>, enter their username (<b>${esc(mem.username)}</b>), this code and a new password. It works once and expires in 24 hours.`, code });
      } catch (e) { toast(cleanError(e)); }
    };
    m.el.querySelector('[data-admin]')?.addEventListener('click', async () => {
      try { await rpc('make_admin', { p_group: g.id, p_user: uid }); m.close(); await ensureGroup(g.id, true); render(); }
      catch (e) { toast(cleanError(e)); }
    });
  },
  async 'leave-group'() {
    const g = state.g, net = g.nets[state.me.id] || 0;
    if (net !== 0) {
      return confirmDialog({ title: 'Settle up first', body: `You can't leave yet: ${net > 0 ? `the group still owes you ${formatINR(net)}` : `you still owe ${formatINR(-net)}`}. Settle up on the Balances tab. The other person has to confirm the payment.`, ok: 'Go to Balances' })
        .then((ok) => ok && go(`#/g/${g.id}/balances`));
    }
    if (!(await confirmDialog({ title: `Leave ${g.group.name}?`, body: 'You can rejoin later with an invite code.', ok: 'Leave', danger: true }))) return;
    try { await rpc('leave_group', { p_group: g.id }); forgetGroup(g.id); unsubscribeGroup(); toast('You left the group'); go('#/'); }
    catch (e) { confirmDialog({ title: 'Could not leave', body: esc(cleanError(e)), ok: 'OK' }); }
  },
  async 'delete-group'() {
    const g = state.g;
    let exported = false;
    const m = openModal(`<h2>Delete ${esc(g.group.name)}?</h2>
      <p class="muted">This removes every expense, payment and comment for everyone. You must download the expense sheet first.</p>
      <div class="stack">
        <div>${fileNameField(g, 'dg-file')}</div>
        <button class="btn block" data-exp>1. Download expense sheet</button>
        <div class="small muted" data-exp-status></div>
        <label for="dg-name">2. Type the group name to confirm</label>
        <input class="input" id="dg-name" autocomplete="off" placeholder="${esc(g.group.name)}">
        <button class="btn danger block" data-del disabled>Delete group forever</button>
        <button class="btn ghost block" data-close>Cancel</button>
      </div>`);
    const del = m.el.querySelector('[data-del]');
    const name = m.el.querySelector('#dg-name');
    const refresh = () => { del.disabled = !(exported && name.value.trim() === g.group.name.trim()); };
    name.oninput = refresh;
    m.el.querySelector('[data-exp]').onclick = async (ev) => {
      await busy(ev.currentTarget, async () => {
        try {
          await exportGroup(m.el.querySelector('#dg-file').value);
          exported = true;
          m.el.querySelector('[data-exp-status]').innerHTML = '<span class="pos">✓ Downloaded. Check your Downloads folder before deleting.</span>';
          refresh();
        } catch (e) { toast(cleanError(e)); }
      });
    };
    del.onclick = async () => {
      if (!exported) return;
      await busy(del, async () => {
        try { await rpc('delete_group', { p_group: g.id }); m.close(); forgetGroup(g.id); unsubscribeGroup(); toast('Group deleted'); go('#/'); }
        catch (e) { toast(cleanError(e)); }
      });
    };
  },

  // ----- settings -----
  async 'theme'(el) {
    applyTheme(el.dataset.v);
    document.querySelectorAll('.theme-swatch').forEach((b) => b.classList.toggle('on', b === el));
    try { await rpc('set_theme', { p_theme: el.dataset.v }); state.me.theme = el.dataset.v; } catch { /* offline: still applied locally */ }
  },

  'check-update': () => checkForUpdate(true),
  async 'recheck-status'() { await loadStatus(); if (state.status.paused && !state.status.is_owner) toast('Still paused'); else render(); },
  async 'owner-users'() {
    try {
      const users = await rpc('owner_list_users');
      openModal(`<h2>All accounts (${users.length})</h2>
        <div class="list" style="box-shadow:none">${users.map((u) => `<div class="item" style="cursor:default">${avatar(u.display_name || u.username, 32)}
          <div class="grow"><div class="title">${esc(u.display_name || u.username)}</div><div class="small muted">@${esc(u.username)} · joined ${fmtDate(String(u.created_at).slice(0, 10))} · ${u.groups} group${u.groups === 1 ? '' : 's'}</div></div></div>`).join('')}</div>
        <button class="btn ghost block" style="margin-top:12px" data-close>Close</button>`);
    } catch (e) { toast(cleanError(e)); }
  },
  'apply-update': () => { sessionStorage.removeItem('es-update-tries-' + updateAvailable); applyUpdate(updateAvailable); },
  'install': () => showInstallPopup(true),
  async 'sign-out'() {
    unsubscribeGroup();
    cacheClear();
    await sb.auth.signOut();
  },
};

document.addEventListener('change', async (ev) => {
  const el = ev.target.closest('[data-act-change]');
  if (!el) return;
  const which = el.dataset.actChange;
  if (which === 'owner-paused' && el.checked &&
      !(await confirmDialog({ title: 'Pause the app?', body: 'Everyone except you will see a "paused" screen until you switch it back on. No data is deleted.', ok: 'Pause' }))) {
    el.checked = false; return;
  }
  try {
    const st = await rpc('set_app_settings', which === 'owner-signups' ? { p_signups_open: el.checked, p_paused: null } : { p_signups_open: null, p_paused: el.checked });
    state.status = st;
    toast(which === 'owner-signups' ? (el.checked ? 'Sign-ups are open' : 'Sign-ups are closed') : (el.checked ? 'App paused for others' : 'App is running again'));
  } catch (e) { el.checked = !el.checked; toast(cleanError(e)); }
});

document.addEventListener('click', (ev) => {
  const link = ev.target.closest('a[href^="#/"]');
  if (link && !ev.defaultPrevented && !link.closest('[data-act]')) { ev.preventDefault(); go(link.getAttribute('href')); return; }
  const el = ev.target.closest('[data-act]');
  if (!el || !actions[el.dataset.act]) return;
  ev.preventDefault();
  Promise.resolve(actions[el.dataset.act](el, ev)).catch((e) => toast(cleanError(e)));
});

/* =====================================================================
   Start
   ===================================================================== */
async function start() {
  applyTheme(localStorage.getItem('es-theme') || 'classic');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('SW failed', e));
  }

  if (!CONFIGURED) { render(); return; }
  if (!window.supabase?.createClient) { $app.innerHTML = '<div class="page"><div class="card">Could not load the app. Check your connection and reload.</div></div>'; return; }

  sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'easysplit-auth' } });
  const { data } = await sb.auth.getSession();
  state.session = data.session;
  await loadStatus();

  sb.auth.onAuthStateChange((event, session) => {
    const wasIn = !!state.session;
    state.session = session;
    if (event === 'SIGNED_OUT' || !session) {
      Object.assign(state, { me: null, groups: null, g: null, form: null });
      state.status.is_owner = false;
      if (wasIn) { authTab = 'login'; setTimeout(render, 0); }
    } else if (event === 'SIGNED_IN' && !wasIn && !signingUp) {
      // Defer: never call Supabase inside this callback directly.
      setTimeout(afterSignIn, 0);
    }
  });

  initHistory();
  window.addEventListener('hashchange', () => { closeAllModals(); render(); });
  await render();

  setTimeout(() => showInstallPopup(), 2500);
  setTimeout(() => checkForUpdate(), 3000);
  setInterval(() => checkForUpdate(), 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    checkForUpdate();
    if (state.session) loadStatus().then(() => { if (state.status.paused && !state.status.is_owner) render(); });
    const r = parseRoute();
    if (state.session && r.gid && r.name !== 'expense-form') ensureGroup(r.gid, true).then(() => { if (!document.querySelector('.modal-backdrop') && !isTyping()) render(); }).catch(() => {});
  });
  window.addEventListener('online', () => toast('Back online'));
  window.addEventListener('offline', () => toast('You are offline. Changes need a connection.'));
}

start();
