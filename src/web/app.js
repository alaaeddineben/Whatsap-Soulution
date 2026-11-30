// ── WA Automatisation Panel — app.js ───────────────────────────
const socket = io();
let curPage = 'dashboard';
let cPage = 1, campPage = 1, logPage = 1;

const stateFR = {
  DISCONNECTED:  'DÉCONNECTÉ',
  INITIALIZING:  'INITIALISATION',
  QR_PENDING:    'QR PRÊT',
  AUTHENTICATED: 'AUTHENTIFIÉ',
  READY:         'PRÊT',
  FAILED:        'ÉCHEC',
};

// ── Socket & Multi-comptes ───────────────────────────────────
let allAccounts = [];
let serverClockOffsetMs = 0;
let serverTz = 'UTC';

function getServerNow() {
  return new Date(Date.now() + serverClockOffsetMs);
}

function formatInTz(dateObj, tz) {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      timeZone: tz || 'UTC',
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).format(dateObj);
  } catch {
    return dateObj.toLocaleString('fr-FR');
  }
}

function zonedTimeToUtcIso(localStr, tz) {
  if (!localStr) return null;
  const [datePart, timePart] = localStr.split('T');
  const [y, m, d] = datePart.split('-').map(Number);
  const [hh, mm] = (timePart || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm, 0);
  const getWall = (ms) => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'UTC',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date(ms));
    const map = {};
    parts.forEach(p => { if (p.type !== 'literal') map[p.type] = Number(p.value); });
    const h = map.hour === 24 ? 0 : map.hour;
    return Date.UTC(map.year, map.month - 1, map.day, h, map.minute, map.second);
  };
  const off1 = getWall(guess) - guess;
  const cand = guess - off1;
  const off2 = getWall(cand) - cand;
  return new Date(guess - off2).toISOString();
}

function getDefaultAccountTz() {
  const ready = allAccounts.find(a => a.state === 'READY') || allAccounts[0];
  return ready?.timezone || 'Africa/Casablanca';
}

function updateLiveClocks() {
  const now = getServerNow();
  const srvEl = document.getElementById('topbar-server-clock');
  if (srvEl) {
    srvEl.textContent = `🕒 Serveur : ${formatInTz(now, serverTz)} (${serverTz})`;
  }
  const accEl = document.getElementById('topbar-account-clock');
  if (accEl) {
    const tz = getDefaultAccountTz();
    if (tz && tz !== serverTz) {
      accEl.style.display = 'inline';
      accEl.textContent = `🌍 ${tz} : ${formatInTz(now, tz)}`;
    } else {
      accEl.style.display = 'none';
    }
  }
  document.querySelectorAll('[data-acc-clock]').forEach(el => {
    const tz = el.getAttribute('data-acc-clock');
    if (tz) el.textContent = `🌍 ${tz} · ${formatInTz(now, tz)}`;
  });
  updateCampClockHint();
}

async function syncServerClock() {
  try {
    const t0 = Date.now();
    const d = await api('GET', '/settings/time');
    const t1 = Date.now();
    if (d.serverNowMs) {
      serverClockOffsetMs = d.serverNowMs - Math.round((t0 + t1) / 2);
    }
    if (d.serverTimezone) serverTz = d.serverTimezone;
    updateLiveClocks();
  } catch (_) {}
}

setInterval(updateLiveClocks, 1000);
setInterval(syncServerClock, 60000);

socket.on('wa:accounts', ({ accounts }) => {
  if (Array.isArray(accounts)) {
    allAccounts = accounts;
    syncAccountsUI();
  }
});

socket.on('wa:state', ({ accountId, state, phoneNumber, pushname }) => {
  const acc = allAccounts.find(a => a.id === accountId);
  if (acc) {
    acc.state = state;
    if (phoneNumber) acc.phoneNumber = phoneNumber;
    if (pushname) acc.pushname = pushname;
    if (state !== 'QR_PENDING') { acc.qr = null; acc.qrDataUrl = null; }
    syncAccountsUI();
  } else {
    loadAuthStatus();
  }
});

socket.on('wa:ready', ({ accountId, phoneNumber, pushname }) => {
  const acc = allAccounts.find(a => a.id === accountId);
  if (acc) {
    acc.state = 'READY';
    acc.qr = null;
    acc.qrDataUrl = null;
    if (phoneNumber) acc.phoneNumber = phoneNumber;
    if (pushname) acc.pushname = pushname;
    syncAccountsUI();
  } else {
    loadAuthStatus();
  }
});

socket.on('wa:disconnected', ({ accountId }) => {
  const acc = allAccounts.find(a => a.id === accountId);
  if (acc) {
    acc.state = 'DISCONNECTED';
    acc.qr = null;
    acc.qrDataUrl = null;
    syncAccountsUI();
  }
});

socket.on('wa:qr', (data) => {
  const acc = allAccounts.find(a => a.id === data.accountId);
  if (acc) {
    acc.state = 'QR_PENDING';
    acc.qr = data.qr || null;
    acc.qrDataUrl = data.qrDataUrl || null;
    syncAccountsUI();
  } else {
    loadAuthStatus();
  }
});

socket.on('queue:sent',   ({ phone, accountName }) => feed(`✔ Envoyé (${accountName || 'WA'}) → ${phone}`, 'g'));
socket.on('queue:sending',({ phone, accountName }) => feed(`⬆ Envoi (${accountName || 'WA'}) → ${phone}`, 'a'));
socket.on('queue:stats',  (s)         => updateQStats(s));
socket.on('campaign:done',({ campaignId }) => feed('✓ Campagne #' + campaignId + ' terminée', 'g'));
socket.on('wa:chat_message', (msg)     => onLiveChatMessage(msg));

function syncAccountsUI() {
  const total = allAccounts.length;
  const readyCount = allAccounts.filter(a => a.state === 'READY').length;
  const anyQr = allAccounts.some(a => a.state === 'QR_PENDING');
  const anyConnecting = allAccounts.some(a => ['INITIALIZING', 'QR_PENDING', 'AUTHENTICATED'].includes(a.state));

  const dot = document.getElementById('sdot');
  const sstate = document.getElementById('sstate');
  if (dot && sstate) {
    dot.className = 'dot';
    if (readyCount > 0) {
      dot.classList.add('ready');
      sstate.textContent = total > 1 ? `${readyCount}/${total} PRÊTS` : 'PRÊT';
    } else if (anyConnecting) {
      dot.classList.add('connecting');
      sstate.textContent = anyQr ? 'QR PRÊT' : 'CONNEXION...';
    } else if (total > 0 && allAccounts.every(a => a.state === 'FAILED')) {
      dot.classList.add('failed');
      sstate.textContent = 'ÉCHEC';
    } else {
      sstate.textContent = 'DÉCONNECTÉ';
    }
  }

  const banner = document.getElementById('dash-qr-banner');
  if (banner) banner.style.display = anyQr ? 'flex' : 'none';

  const el = document.getElementById('ds-state');
  if (el) {
    el.className = 'sc-val';
    if (readyCount > 0) {
      el.textContent = total > 1 ? `${readyCount}/${total} PRÊTS` : 'PRÊT';
      el.classList.add('g');
    } else if (anyQr) {
      el.textContent = 'QR PRÊT';
      el.classList.add('pending');
    } else if (anyConnecting) {
      el.textContent = 'CONNEXION';
      el.classList.add('b');
    } else {
      el.textContent = 'DÉCONNECTÉ';
      el.classList.add('r');
    }
  }

  populateAccountSelects();
  if (curPage === 'auth') renderAccountsGrid();
  if (curPage === 'bot') renderBotAccounts();
}

function setStateUI() { syncAccountsUI(); }

function populateAccountSelects() {
  const readyFirst = allAccounts.find(a => a.state === 'READY')?.id || allAccounts[0]?.id || '';
  const optionsHtml = allAccounts.map(a => {
    const st = stateFR[a.state] || a.state;
    const phone = a.phoneNumber ? ` · ${a.phoneNumber}` : '';
    return `<option value="${a.id}">${esc(a.name)}${phone} (${st})</option>`;
  }).join('');

  for (const id of ['send-account', 'cm-account', 'chat-account']) {
    const sel = document.getElementById(id);
    if (!sel) continue;
    const prev = sel.value;
    sel.innerHTML = optionsHtml || '<option value="">Aucun compte</option>';
    if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
    else if (readyFirst) sel.value = String(readyFirst);
  }
}

function updateQStats(s) {
  set('ds-queued', (s.queued||0)+(s.sending||0));
  set('ds-total-sent', s.sent||0);
  set('ds-failed', s.failed||0);
}

function feed(msg, cls='n') {
  const el = document.getElementById('live-feed');
  if (!el) return;
  const row = document.createElement('div');
  row.className = 'fr';
  row.innerHTML = `<span class="ft">[${new Date().toLocaleTimeString('fr-FR')}]</span><span class="fm ${cls}">${msg}</span>`;
  el.prepend(row);
  if (el.children.length > 60) el.removeChild(el.lastChild);
  const badge = document.getElementById('feed-badge');
  if (badge) badge.textContent = el.children.length + ' entrée' + (el.children.length > 1 ? 's' : '');
}

// ── Navigation ───────────────────────────────────────────────
document.getElementById('nav').addEventListener('click', e => {
  const item = e.target.closest('.nav-item');
  if (!item) return;
  goto(item.dataset.page);
});

function goto(page) {
  curPage = page;
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === page));
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === `page-${page}`));
  ({ dashboard: loadDashboard, auth: loadAuthStatus, chats: loadChats, contacts: loadContacts, send: loadAuthStatus, campaigns: loadCampaigns, logs: loadLogs, settings: loadSettings, bot: loadBotPage, profile: loadProfile })[page]?.();
}

// ── API ──────────────────────────────────────────────────────
async function api(method, path, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body) opts.body = JSON.stringify(body);
  const res = await fetch('/api' + path, opts);
  if (res.status === 401 && !String(path).startsWith('/panel-auth/login')) {
    window.location.href = '/login';
    throw new Error('Authentification requise');
  }
  const data = await res.json();
  if (!data.success) throw new Error(data.error || 'Erreur API');
  return data;
}

function showAlert(id, type, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.innerHTML = `<div class="alert al-${type}">${msg}</div>`;
  setTimeout(() => el.innerHTML = '', 5000);
}

function set(id, val) { const e = document.getElementById(id); if (e) e.textContent = val; }

// ── Dashboard ────────────────────────────────────────────────
async function loadDashboard() {
  try {
    const [sett, stats, auth, contacts] = await Promise.all([
      api('GET','/settings'), api('GET','/messages/stats'),
      api('GET','/auth/status'), api('GET','/contacts?limit=1'),
    ]);
    if (auth.accounts) {
      allAccounts = auth.accounts;
      syncAccountsUI();
    }
    set('ds-sent-today', sett.dailyStats.sentToday);
    set('ds-limit', sett.dailyStats.limit);
    set('ds-queued', (stats.stats.queued||0)+(stats.stats.sending||0));
    set('ds-total-sent', stats.stats.sent||0);
    set('ds-failed', stats.stats.failed||0);
    set('ds-contacts', contacts.total||0);
    set('ds-warmup', `Jour ${sett.dailyStats.warmupDay}/14`);
  } catch(e){ console.error(e); }
  loadRecentMessages();
}

async function loadRecentMessages() {
  try {
    const d = await api('GET', '/messages/recent?limit=10');
    const tbody = document.getElementById('recent-msgs');
    if (!tbody) return;
    if (!d.rows || !d.rows.length) {
      tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;color:var(--t3)">Aucun envoi pour le moment</td></tr>';
      return;
    }
    const statusMap = { sent:'bg', failed:'br', sending:'ba', queued:'bgr', retry:'ba' };
    const statusFR  = { sent:'Envoyé', failed:'Échoué', sending:'En cours', queued:'En attente', retry:'Nouvel essai' };
    tbody.innerHTML = d.rows.map(m => `
      <tr>
        <td><span style="font-family:var(--mono);font-size:12px">${m.contact_phone}</span></td>
        <td style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(m.message_text)}">${esc(m.message_text||'').substring(0,60)}${(m.message_text||'').length>60?'…':''}</td>
        <td><span class="badge ${statusMap[m.status]||'bgr'}">${statusFR[m.status]||m.status}</span></td>
        <td class="dim xsm">${fmtDate(m.updated_at||m.created_at)}</td>
      </tr>`).join('');
  } catch(e){ console.error(e); }
}

// ── Auth & Multi-comptes ─────────────────────────────────────
async function loadAuthStatus() {
  try {
    const d = await api('GET', '/auth/status');
    allAccounts = d.accounts || [];
    syncAccountsUI();
  } catch(_){}
}

function renderAccountsGrid() {
  const grid = document.getElementById('accounts-grid');
  if (!grid) return;
  if (!allAccounts.length) {
    grid.innerHTML = `<div class="card"><div class="empty"><div class="empty-icon">⬡</div><div class="empty-txt">Aucun compte WhatsApp. Cliquez sur « + Ajouter un compte WhatsApp ».</div></div></div>`;
    return;
  }

  const badgeCls = { READY: 'bg', QR_PENDING: 'ba', INITIALIZING: 'bb', AUTHENTICATED: 'bb', DISCONNECTED: 'bgr', FAILED: 'br' };
  grid.innerHTML = allAccounts.map(a => {
    const stLabel = stateFR[a.state] || a.state;
    let bodyHtml = '';
    if (a.state === 'READY') {
      bodyHtml = `
        <div style="text-align:center;padding:24px 10px">
          <div style="font-size:42px;color:var(--green);margin-bottom:6px">✓</div>
          <div style="font-weight:700;color:var(--green);font-size:14px">Connexion établie</div>
          ${a.phoneNumber ? `<div class="xsm dim" style="margin-top:4px">${esc(a.phoneNumber)}${a.pushname ? ' · ' + esc(a.pushname) : ''}</div>` : ''}
        </div>`;
    } else if (a.state === 'QR_PENDING' && a.qrDataUrl) {
      bodyHtml = `
        <div style="display:flex;flex-direction:column;align-items:center;padding:14px 10px">
          <div style="background:#fff;padding:10px;border-radius:8px;display:inline-block">
            <img src="${a.qrDataUrl}" alt="QR ${esc(a.name)}" style="width:210px;height:210px;display:block"/>
          </div>
          <div class="xsm dim" style="margin-top:8px;text-align:center">WhatsApp → Appareils connectés → Connecter</div>
        </div>`;
    } else if (a.state === 'INITIALIZING' || a.state === 'AUTHENTICATED') {
      bodyHtml = `
        <div style="text-align:center;padding:30px 10px">
          <div class="qr-spinner"></div>
          <div class="xsm dim" style="margin-top:12px">${a.state === 'AUTHENTICATED' ? 'Synchronisation en cours...' : 'Démarrage de Chrome, préparation du QR...'}</div>
        </div>`;
    } else {
      bodyHtml = `
        <div style="text-align:center;padding:28px 10px">
          <div style="font-size:36px;opacity:.25;margin-bottom:8px">▣</div>
          <div class="xsm dim">Cliquez sur « Connecter » pour générer le QR code</div>
        </div>`;
    }

    return `
      <div class="card" style="margin-bottom:0">
        <div class="card-hd">
          <div>
            <div style="font-weight:700;font-size:13.5px">📱 ${esc(a.name)}</div>
            <div class="xsm dim">${a.phoneNumber ? esc(a.phoneNumber) : 'Non connecté'}</div>
            <div class="xsm" style="color:var(--amber);margin-top:2px" data-acc-clock="${esc(a.timezone || 'Africa/Casablanca')}">🌍 ${esc(a.timezone || 'Africa/Casablanca')}</div>
          </div>
          <span class="badge ${badgeCls[a.state] || 'bgr'}">${stLabel}</span>
        </div>
        ${bodyHtml}
        <div class="flex g8" style="justify-content:center;flex-wrap:wrap;margin-top:12px;padding-top:12px;border-top:1px solid var(--b1)">
          <button class="btn btn-p sm" onclick="connectAccount(${a.id})">⬡ Connecter</button>
          <button class="btn btn-g sm" onclick="restartAccount(${a.id})">↺ Redémarrer</button>
          <button class="btn btn-d sm" onclick="disconnectAccount(${a.id})">Déconnexion</button>
          <button class="btn btn-g sm" title="Modifier nom / emplacement" onclick="openAccountModal(${a.id})">✎</button>
          <button class="btn btn-d sm" title="Supprimer ce compte" onclick="deleteAccount(${a.id})">✕</button>
        </div>
      </div>`;
  }).join('');
  updateLiveClocks();
}

function openAccountModal(id = null) {
  const acc = id ? allAccounts.find(a => a.id === id) : null;
  document.getElementById('account-modal-title').textContent = acc ? 'Modifier le compte WhatsApp' : 'Ajouter un compte WhatsApp';
  document.getElementById('am-id').value = acc ? acc.id : '';
  document.getElementById('am-name').value = acc ? acc.name : `Compte ${allAccounts.length + 1}`;
  const tzSel = document.getElementById('am-timezone');
  if (tzSel) tzSel.value = acc?.timezone || 'Africa/Casablanca';
  document.getElementById('account-modal-alert').innerHTML = '';
  document.getElementById('account-modal').classList.remove('hidden');
  setTimeout(() => document.getElementById('am-name').focus(), 50);
}
function closeAccountModal() { document.getElementById('account-modal').classList.add('hidden'); }

async function saveAccount() {
  const id = document.getElementById('am-id').value;
  const name = document.getElementById('am-name').value.trim();
  const timezone = document.getElementById('am-timezone')?.value || 'Africa/Casablanca';
  if (!name) return showAlert('account-modal-alert', 'err', 'Le nom du compte est obligatoire');
  try {
    if (id) await api('PUT', `/auth/accounts/${id}`, { name, timezone });
    else await api('POST', '/auth/accounts', { name, timezone });
    closeAccountModal();
    await loadAuthStatus();
    updateLiveClocks();
  } catch (e) { showAlert('account-modal-alert', 'err', '✕ ' + e.message); }
}

async function connectAccount(id) {
  const acc = allAccounts.find(a => a.id === id);
  if (acc) { acc.state = 'INITIALIZING'; acc.qr = null; acc.qrDataUrl = null; renderAccountsGrid(); }
  try { await api('POST', `/auth/accounts/${id}/connect`); }
  catch (e) { showAlert('auth-alert', 'err', '✕ ' + e.message); loadAuthStatus(); }
}
async function restartAccount(id) {
  const acc = allAccounts.find(a => a.id === id);
  if (acc) { acc.state = 'INITIALIZING'; acc.qr = null; acc.qrDataUrl = null; renderAccountsGrid(); }
  try { await api('POST', `/auth/accounts/${id}/restart`); }
  catch (e) { showAlert('auth-alert', 'err', '✕ ' + e.message); loadAuthStatus(); }
}
async function disconnectAccount(id) {
  if (!confirm('Fermer la session WhatsApp de ce compte ?')) return;
  try { await api('POST', `/auth/accounts/${id}/disconnect`); await loadAuthStatus(); }
  catch (e) { showAlert('auth-alert', 'err', '✕ ' + e.message); }
}
async function deleteAccount(id) {
  const acc = allAccounts.find(a => a.id === id);
  if (!confirm(`Supprimer le compte « ${acc ? acc.name : ''} » et sa session ?`)) return;
  try { await api('DELETE', `/auth/accounts/${id}`); await loadAuthStatus(); }
  catch (e) { showAlert('auth-alert', 'err', '✕ ' + e.message); }
}

// ── Contacts & Groupes ───────────────────────────────────────
let allGroups = [];

async function loadGroups() {
  try {
    const d = await api('GET', '/contacts/groups');
    allGroups = d.groups || [];
    renderGroups();
    populateGroupSelects();
  } catch (e) { console.error(e); }
}

function renderGroups() {
  const wrap = document.getElementById('groups-list');
  if (!wrap) return;
  const curFilter = document.getElementById('contact-group-filter')?.value || '';
  const allBtn = `<button class="btn ${curFilter === '' ? 'btn-p' : 'btn-g'} sm" onclick="filterByGroup('')">📋 Tous les contacts</button>`;
  const noneBtn = `<button class="btn ${curFilter === 'none' ? 'btn-p' : 'btn-g'} sm" onclick="filterByGroup('none')">Sans groupe</button>`;
  const items = allGroups.map(g => {
    const active = String(curFilter) === String(g.id);
    const cnt = g.contact_count || 0;
    return `
      <div class="flex ic" style="background:${active ? 'var(--amberg)' : 'var(--s2)'};border:1px solid ${active ? 'var(--amber)' : 'var(--b2)'};border-radius:var(--r);padding:6px 10px;gap:8px">
        <div style="cursor:pointer" onclick="filterByGroup('${g.id}', true)">
          <div style="font-size:12.5px;font-weight:700;color:${active ? 'var(--amber)' : 'var(--t1)'}">📁 ${esc(g.name)}</div>
          <div class="xsm dim">${cnt} contact${cnt > 1 ? 's' : ''}</div>
        </div>
        <button class="btn ${active ? 'btn-p' : 'btn-g'} sm" style="padding:3px 8px;font-size:11px" title="Afficher les contacts de ce groupe" onclick="filterByGroup('${g.id}', true)">Voir</button>
        <button class="btn btn-s sm" style="padding:3px 8px;font-size:11px" title="Ajouter des numéros manuellement dans ce groupe" onclick="openBulkAddModal(${g.id})">+ Numéros</button>
        <button class="btn btn-g sm" style="padding:3px 7px;font-size:11px" title="Renommer le groupe" onclick="openGroupModal(${g.id})">✎</button>
        <button class="btn btn-d sm" style="padding:3px 7px;font-size:11px" title="Supprimer le groupe" onclick="deleteGroup(${g.id})">✕</button>
      </div>`;
  }).join('');
  wrap.innerHTML = allBtn + noneBtn + items;
}

function populateGroupSelects() {
  const opts = allGroups.map(g => `<option value="${g.id}">${esc(g.name)} (${g.contact_count || 0})</option>`).join('');

  const imp = document.getElementById('import-group');
  if (imp) {
    const prev = imp.value;
    imp.innerHTML = '<option value="">Sans groupe</option>' + allGroups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('');
    if (prev && [...imp.options].some(o => o.value === prev)) imp.value = prev;
  }

  const flt = document.getElementById('contact-group-filter');
  if (flt) {
    const prev = flt.value;
    flt.innerHTML = '<option value="">Tous les groupes</option><option value="none">Sans groupe</option>' + opts;
    if (prev && [...flt.options].some(o => o.value === prev)) flt.value = prev;
  }

  const ctm = document.getElementById('ctm-group');
  if (ctm) {
    const prev = ctm.value;
    ctm.innerHTML = '<option value="">Sans groupe</option>' + allGroups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('');
    if (prev && [...ctm.options].some(o => o.value === prev)) ctm.value = prev;
  }

  const bam = document.getElementById('bam-group');
  if (bam) {
    const prev = bam.value;
    bam.innerHTML = '<option value="">Sans groupe</option>' + allGroups.map(g => `<option value="${g.id}">${esc(g.name)}</option>`).join('');
    if (prev && [...bam.options].some(o => o.value === prev)) bam.value = prev;
  }

  const cmg = document.getElementById('cm-group');
  if (cmg) {
    const prev = cmg.value;
    cmg.innerHTML = '<option value="">Tous les contacts</option>' + opts;
    if (prev && [...cmg.options].some(o => o.value === prev)) cmg.value = prev;
  }
}

function filterByGroup(val, scroll = false) {
  const flt = document.getElementById('contact-group-filter');
  if (flt) flt.value = String(val);
  const imp = document.getElementById('import-group');
  if (imp && val && val !== 'none') imp.value = String(val);
  cPage = 1;
  renderGroups();
  loadContacts();
  if (scroll) {
    document.getElementById('contacts-list-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function openGroupModal(id = null) {
  const g = id ? allGroups.find(x => x.id === id) : null;
  document.getElementById('group-modal-title').textContent = g ? 'Modifier le groupe' : 'Nouveau groupe';
  document.getElementById('gm-id').value = g ? g.id : '';
  document.getElementById('gm-name').value = g ? g.name : '';
  document.getElementById('group-modal-alert').innerHTML = '';
  document.getElementById('group-modal').classList.remove('hidden');
  setTimeout(() => document.getElementById('gm-name').focus(), 50);
}
function closeGroupModal() { document.getElementById('group-modal').classList.add('hidden'); }

async function saveGroup() {
  const id = document.getElementById('gm-id').value;
  const name = document.getElementById('gm-name').value.trim();
  if (!name) return showAlert('group-modal-alert', 'err', 'Le nom du groupe est obligatoire');
  try {
    let res;
    if (id) res = await api('PUT', `/contacts/groups/${id}`, { name });
    else res = await api('POST', '/contacts/groups', { name });
    closeGroupModal();
    await loadGroups();
    if (!id && res.group?.id) {
      const imp = document.getElementById('import-group');
      if (imp) imp.value = String(res.group.id);
    }
    loadContacts();
  } catch (e) { showAlert('group-modal-alert', 'err', '✕ ' + e.message); }
}

async function deleteGroup(id) {
  const g = allGroups.find(x => x.id === id);
  if (!confirm(`Supprimer le groupe « ${g ? g.name : ''} » ?\n(Les contacts seront conservés dans « Sans groupe ».)`)) return;
  await api('DELETE', `/contacts/groups/${id}`);
  const flt = document.getElementById('contact-group-filter');
  if (flt && String(flt.value) === String(id)) flt.value = '';
  await loadGroups();
  loadContacts();
}

let cachedContacts = [];

function openContactModal(id = null) {
  populateGroupSelects();
  const c = id ? cachedContacts.find(x => x.id === id) : null;
  document.getElementById('contact-modal-title').textContent = c ? 'Modifier le contact' : 'Ajouter un contact';
  document.getElementById('ctm-id').value = c ? c.id : '';
  document.getElementById('ctm-phone').value = c ? c.phone : '';
  document.getElementById('ctm-name').value = c ? (c.name || '') : '';
  const fltVal = document.getElementById('contact-group-filter')?.value || '';
  document.getElementById('ctm-group').value = c ? (c.group_id ? String(c.group_id) : '') : (fltVal && fltVal !== 'none' ? fltVal : '');
  document.getElementById('contact-modal-alert').innerHTML = '';
  document.getElementById('contact-modal').classList.remove('hidden');
  setTimeout(() => document.getElementById('ctm-phone').focus(), 50);
}
function closeContactModal() { document.getElementById('contact-modal').classList.add('hidden'); }

function openBulkAddModal(groupId = null) {
  populateGroupSelects();
  const sel = document.getElementById('bam-group');
  if (sel) sel.value = groupId ? String(groupId) : '';
  document.getElementById('bam-text').value = '';
  document.getElementById('bulk-add-alert').innerHTML = '';
  document.getElementById('bulk-add-modal').classList.remove('hidden');
  setTimeout(() => document.getElementById('bam-text').focus(), 50);
}
function closeBulkAddModal() { document.getElementById('bulk-add-modal').classList.add('hidden'); }

async function saveBulkManualContacts() {
  const groupVal = document.getElementById('bam-group').value;
  const group_id = groupVal ? parseInt(groupVal) : null;
  const text = document.getElementById('bam-text').value.trim();
  if (!text) return showAlert('bulk-add-alert', 'err', 'Veuillez saisir au moins un numéro');
  try {
    const d = await api('POST', '/contacts/bulk', { text, group_id });
    closeBulkAddModal();
    if (group_id) filterByGroup(String(group_id), true);
    else {
      await loadGroups();
      loadContacts();
    }
    const resBox = document.getElementById('import-result');
    if (resBox) {
      resBox.innerHTML = `<div class="alert al-ok">✔ <strong>${d.imported}</strong> contact(s) ajouté(s)${d.updated ? ` — <strong>${d.updated}</strong> déplacé(s) dans le groupe` : ''} — ${d.duplicates} doublon(s) — ${d.invalid} invalide(s)</div>`;
    }
  } catch (e) {
    showAlert('bulk-add-alert', 'err', '✕ ' + e.message);
  }
}

async function saveContact() {
  const id = document.getElementById('ctm-id').value;
  const phone = document.getElementById('ctm-phone').value.trim();
  const name = document.getElementById('ctm-name').value.trim();
  const groupVal = document.getElementById('ctm-group').value;
  const group_id = groupVal ? parseInt(groupVal) : null;
  if (!phone) return showAlert('contact-modal-alert', 'err', 'Le numéro de téléphone est obligatoire');
  try {
    if (id) await api('PUT', `/contacts/${id}`, { phone, name, group_id });
    else await api('POST', '/contacts', { phone, name, group_id });
    closeContactModal();
    await loadGroups();
    loadContacts();
  } catch (e) { showAlert('contact-modal-alert', 'err', '✕ ' + e.message); }
}

async function loadContacts() {
  await loadGroups();
  const search = document.getElementById('contact-search')?.value || '';
  const groupId = document.getElementById('contact-group-filter')?.value || '';
  try {
    const d = await api('GET', `/contacts?page=${cPage}&limit=50&search=${encodeURIComponent(search)}&groupId=${encodeURIComponent(groupId)}`);
    cachedContacts = d.rows || [];
    set('contact-count-label', `${d.total} contact${d.total > 1 ? 's' : ''} enregistré${d.total > 1 ? 's' : ''}`);
    const gObj = groupId && groupId !== 'none' ? allGroups.find(g => String(g.id) === String(groupId)) : null;
    const ttl = groupId === 'none'
      ? 'Liste des contacts — Sans groupe'
      : (gObj ? `Contenu du groupe : ${gObj.name}` : 'Liste des contacts — Tous les groupes');
    set('contacts-table-title', ttl);
    set('contacts-table-count', `${d.total} contact${d.total > 1 ? 's' : ''}`);
    const tbody = document.getElementById('contacts-body');
    if (!d.rows.length) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty"><div class="empty-icon">◉</div><div class="empty-txt">Aucun contact pour le moment. Ajoutez un contact ou importez un fichier.</div></div></td></tr>`;
      renderPager('contacts-pager', 1, 1, () => {});
      return;
    }
    tbody.innerHTML = d.rows.map(c => `
      <tr>
        <td><span style="font-family:var(--mono);font-size:12px">${esc(c.phone)}</span></td>
        <td>${c.name ? esc(c.name) : '<span class="dim">—</span>'}</td>
        <td>${c.group_name ? `<span class="badge ba">${esc(c.group_name)}</span>` : '<span class="dim xsm">Sans groupe</span>'}</td>
        <td><span class="badge bgr">${esc(c.source||'manuel')}</span></td>
        <td class="dim xsm">${fmtDate(c.created_at)}</td>
        <td class="flex g8">
          <button class="btn btn-g sm" title="Modifier" onclick="openContactModal(${c.id})">✎</button>
          <button class="btn btn-d sm" title="Supprimer" onclick="deleteContact(${c.id})">✕</button>
        </td>
      </tr>`).join('');
    renderPager('contacts-pager', d.page, Math.ceil(d.total/d.limit), p => { cPage=p; loadContacts(); });
  } catch(e){ console.error(e); }
}

async function uploadContacts(input) {
  const file = input.files[0];
  if (!file) return;
  const fd = new FormData();
  const groupId = document.getElementById('import-group')?.value || '';
  if (groupId) fd.append('group_id', groupId);
  fd.append('file', file);
  document.getElementById('import-result').innerHTML = '<div class="alert al-warn">Importation en cours...</div>';
  try {
    const res = await fetch('/api/contacts/import', { method:'POST', body:fd });
    const d = await res.json();
    if (!d.success) throw new Error(d.error);
    document.getElementById('import-result').innerHTML = `
      <div class="alert al-ok">
        ✔ <strong>${d.imported}</strong> contact(s) ajouté(s)${d.updated ? ` — <strong>${d.updated}</strong> mis à jour dans le groupe` : ''} —
        ${d.duplicates} doublon(s) ignoré(s) —
        ${d.invalid} numéro(s) invalide(s)
      </div>`;
    await loadGroups();
    loadContacts();
  } catch(e) {
    document.getElementById('import-result').innerHTML = `<div class="alert al-err">✕ ${e.message}</div>`;
  }
  input.value = '';
}

async function deleteContact(id) {
  if (!confirm('Supprimer ce contact ?')) return;
  await api('DELETE', `/contacts/${id}`);
  await loadGroups();
  loadContacts();
}

async function deleteAllContacts() {
  const groupId = document.getElementById('contact-group-filter')?.value || '';
  const msg = groupId && groupId !== 'none'
    ? 'Supprimer tous les contacts de ce groupe ?'
    : 'Supprimer tous les contacts ? Cette action est irréversible.';
  if (!confirm(msg)) return;
  await api('DELETE', `/contacts/all?groupId=${encodeURIComponent(groupId)}`);
  await loadGroups();
  loadContacts();
}

// ── Send Single ──────────────────────────────────────────────
function previewMedia(input) {
  const file = input.files[0];
  if (!file) return;
  const wrap = document.getElementById('media-preview-wrap');
  const isImg = file.type.startsWith('image/');
  wrap.innerHTML = isImg
    ? `<img src="${URL.createObjectURL(file)}" style="max-height:120px;border-radius:6px;margin-bottom:6px"/><div class="up-sub">${file.name} <button class="btn btn-d sm" style="margin-left:8px" onclick="clearMedia(event)">✕ Retirer</button></div>`
    : `<div style="font-size:28px">🎥</div><div class="up-sub">${file.name} <button class="btn btn-d sm" style="margin-left:8px" onclick="clearMedia(event)">✕ Retirer</button></div>`;
}

function clearMedia(e) {
  e.stopPropagation();
  document.getElementById('media-input').value = '';
  document.getElementById('media-preview-wrap').innerHTML = `
    <div class="up-icon" style="font-size:22px">📎</div>
    <div class="up-sub">Choisir une photo ou une vidéo (optionnel)</div>`;
}

async function sendSingle() {
  const phone     = document.getElementById('send-phone').value.trim();
  const text      = document.getElementById('send-text').value.trim();
  const minDelay  = parseInt(document.getElementById('send-min').value);
  const maxDelay  = parseInt(document.getElementById('send-max').value);
  const accountId = document.getElementById('send-account')?.value || '';
  const mediaFile = document.getElementById('media-input').files[0];

  if (!phone || !text) return showAlert('send-alert','err','Le numéro de téléphone et le message sont obligatoires');

  try {
    const fd = new FormData();
    fd.append('phone', phone);
    fd.append('text', text);
    fd.append('minDelay', minDelay);
    fd.append('maxDelay', maxDelay);
    if (accountId) fd.append('account_id', accountId);
    if (mediaFile) fd.append('media', mediaFile);

    const res = await fetch('/api/messages/single', { method: 'POST', body: fd });
    const d = await res.json();
    if (!d.success) throw new Error(d.error);

    showAlert('send-alert','ok',`✔ Ajouté à la file d'attente — Campagne #${d.campaignId}`);
    document.getElementById('send-phone').value = '';
    document.getElementById('send-text').value  = '';
    clearMedia({ stopPropagation: () => {} });
  } catch(e){ showAlert('send-alert','err','✕ '+e.message); }
}

// ── Campaigns ────────────────────────────────────────────────
async function loadCampaigns() {
  try {
    const d = await api('GET', `/campaigns?page=${campPage}&limit=20`);
    const el = document.getElementById('campaigns-list');
    if (!d.rows.length) {
      el.innerHTML = '<div class="empty"><div class="empty-icon">◈</div><div class="empty-txt">Aucune campagne. Créez-en une nouvelle.</div></div>';
      return;
    }
    const statusMap = { draft:'ba', running:'bb', paused:'ba', done:'bg', failed:'br' };
    const statusFR  = { draft:'Brouillon', running:'En cours', paused:'En pause', done:'Terminée', failed:'Échouée' };
    const typeFR    = { single:'Unique', bulk:'Groupée', scheduled:'Planifiée' };
    el.innerHTML = d.rows.map(c => {
      const total = c.total_messages||0;
      const sent  = c.sent_count||0;
      const pct   = total ? Math.round(sent/total*100) : 0;
      return `
      <div class="cc">
        <div class="cc-head">
          <div>
            <span class="cc-name">${esc(c.name)}</span>
            <span class="badge ${statusMap[c.status]||'bgr'}" style="margin-left:8px">${statusFR[c.status]||c.status}</span>
            <span class="badge bgr" style="margin-left:4px">${typeFR[c.type]||c.type}</span>
            ${c.account_name ? `<span class="badge bb" style="margin-left:4px">📱 ${esc(c.account_name)}${c.account_phone ? ' (' + esc(c.account_phone) + ')' : ''}</span>` : ''}
            ${c.group_name ? `<span class="badge ba" style="margin-left:4px">📁 ${esc(c.group_name)}</span>` : ''}
            ${c.media_path ? `<span class="badge bg" style="margin-left:4px">📎 Pièce jointe</span>` : ''}
          </div>
          <div class="flex g8">
            ${c.status==='running'  ? `<button class="btn btn-w sm" onclick="pauseCamp(${c.id})">⏸ Pause</button>` : ''}
            ${c.status==='paused'   ? `<button class="btn btn-s sm" onclick="resumeCamp(${c.id})">▶ Reprendre</button>` : ''}
            <button class="btn btn-d sm" onclick="deleteCamp(${c.id})">✕</button>
          </div>
        </div>
        <div class="cc-meta">
          <div><div class="cc-ml">Total</div><div class="cc-mv">${total}</div></div>
          <div><div class="cc-ml">Envoyés</div><div class="cc-mv" style="color:var(--green)">${sent}</div></div>
          <div><div class="cc-ml">Échecs</div><div class="cc-mv" style="color:var(--red)">${c.failed_count||0}</div></div>
          <div><div class="cc-ml">En attente</div><div class="cc-mv" style="color:var(--amber)">${c.pending_count||0}</div></div>
        </div>
        <div class="prog"><div class="prog-bar" style="width:${pct}%"></div></div>
        <div class="xsm dim" style="margin-top:5px">${pct}% terminé${c.scheduled_at ? ' · Planifiée : '+fmtDate(c.scheduled_at) : ''}</div>
      </div>`;
    }).join('');
    renderPager('campaigns-pager', d.page, Math.ceil(d.total/d.limit), p => { campPage=p; loadCampaigns(); });
  } catch(e){ console.error(e); }
}

async function openCampModal()  {
  await Promise.all([loadGroups(), loadAuthStatus()]);
  clearCampMedia({ stopPropagation: () => {} });
  updateCampClockHint();
  document.getElementById('camp-modal').classList.remove('hidden');
}
function closeCampModal() { document.getElementById('camp-modal').classList.add('hidden'); }
function toggleSchField() {
  const t = document.getElementById('cm-type').value;
  document.getElementById('cm-sch-grp').style.display = t==='scheduled' ? 'block' : 'none';
  updateCampClockHint();
}

function updateCampClockHint() {
  const hint = document.getElementById('cm-clock-hint');
  if (!hint) return;
  const accId = document.getElementById('cm-account')?.value;
  const acc = allAccounts.find(a => String(a.id) === String(accId));
  const tz = acc?.timezone || getDefaultAccountTz();
  const now = getServerNow();
  hint.textContent = `🕒 Heure locale (${tz}) : ${formatInTz(now, tz)} · Serveur (${serverTz}) : ${formatInTz(now, serverTz)}`;
}

function previewCampMedia(input) {
  const file = input.files[0];
  if (!file) return;
  const wrap = document.getElementById('cm-media-preview');
  const isImg = file.type.startsWith('image/');
  wrap.innerHTML = isImg
    ? `<img src="${URL.createObjectURL(file)}" style="max-height:90px;border-radius:6px;margin-bottom:6px"/><div class="up-sub">${esc(file.name)} <button class="btn btn-d sm" style="margin-left:8px" onclick="clearCampMedia(event)">✕ Retirer</button></div>`
    : `<div style="font-size:24px">📎</div><div class="up-sub">${esc(file.name)} <button class="btn btn-d sm" style="margin-left:8px" onclick="clearCampMedia(event)">✕ Retirer</button></div>`;
}

function clearCampMedia(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  const inp = document.getElementById('cm-media-input');
  if (inp) inp.value = '';
  const wrap = document.getElementById('cm-media-preview');
  if (wrap) wrap.innerHTML = `<div class="up-icon" style="font-size:20px;margin-bottom:4px">📎</div><div class="up-sub">Joindre une photo, vidéo, PDF ou document (optionnel)</div>`;
}

async function createCampaign() {
  const name = document.getElementById('cm-name').value.trim();
  const type = document.getElementById('cm-type').value;
  const accVal = document.getElementById('cm-account')?.value || '';
  const account_id = accVal ? parseInt(accVal) : null;
  const groupVal = document.getElementById('cm-group').value;
  const group_id = groupVal ? parseInt(groupVal) : null;
  const text = document.getElementById('cm-text').value.trim();
  const sch  = document.getElementById('cm-scheduled-at').value;
  const minD = parseInt(document.getElementById('cm-min').value);
  const maxD = parseInt(document.getElementById('cm-max').value);
  const mediaFile = document.getElementById('cm-media-input')?.files[0];

  if (!name) return showAlert('camp-modal-alert','err','Le nom de la campagne est obligatoire');
  if (!text && !mediaFile) return showAlert('camp-modal-alert','err','Le message ou un fichier joint est obligatoire');
  if (type==='scheduled' && !sch) return showAlert('camp-modal-alert','err','La date de planification est requise');

  const acc = allAccounts.find(a => String(a.id) === String(account_id));
  const tz = acc?.timezone || getDefaultAccountTz();
  const scheduledIso = sch ? zonedTimeToUtcIso(sch, tz) : '';

  try {
    const fd = new FormData();
    fd.append('name', name);
    fd.append('type', type);
    if (account_id) fd.append('account_id', String(account_id));
    if (group_id) fd.append('group_id', String(group_id));
    fd.append('message_text', text);
    if (scheduledIso) fd.append('scheduled_at', scheduledIso);
    fd.append('min_delay', String(minD || 30000));
    fd.append('max_delay', String(maxD || 60000));
    if (mediaFile) fd.append('media', mediaFile);

    const res = await fetch('/api/campaigns', { method: 'POST', body: fd });
    const cr = await res.json();
    if (!cr.success) throw new Error(cr.error || 'Erreur création campagne');

    if (type==='bulk') await api('POST',`/campaigns/${cr.campaign.id}/start`,{ group_id });
    closeCampModal();
    document.getElementById('cm-name').value = '';
    document.getElementById('cm-text').value = '';
    clearCampMedia({ stopPropagation: () => {} });
    loadCampaigns();
  } catch(e){ showAlert('camp-modal-alert','err','✕ '+e.message); }
}

async function pauseCamp(id)  { await api('POST',`/campaigns/${id}/pause`);  loadCampaigns(); }
async function resumeCamp(id) { await api('POST',`/campaigns/${id}/resume`); loadCampaigns(); }
async function deleteCamp(id) {
  if (!confirm('Supprimer cette campagne et tous ses messages ?')) return;
  await api('DELETE',`/campaigns/${id}`);
  loadCampaigns();
}

// ── Logs ─────────────────────────────────────────────────────
async function loadLogs() {
  const level = document.getElementById('log-level')?.value || '';
  const ctx   = document.getElementById('log-ctx')?.value   || '';
  try {
    const d = await api('GET',`/logs?page=${logPage}&limit=200&level=${level}&context=${ctx}`);
    const el = document.getElementById('log-entries');
    if (!d.rows.length) { el.innerHTML = '<div class="empty">Aucun journal</div>'; return; }
    el.innerHTML = d.rows.map(l => `
      <div class="lr">
        <span class="lt">${l.created_at}</span>
        <span class="ll ${l.level}">${l.level.toUpperCase()}</span>
        <span class="lc">[${l.context||'—'}]</span>
        <span class="lm">${esc(l.message)}</span>
      </div>`).join('');
  } catch(e){ console.error(e); }
}

async function clearLogs() {
  if (!confirm('Supprimer tous les journaux ?')) return;
  await api('DELETE','/logs');
  loadLogs();
}

// ── Settings ─────────────────────────────────────────────────
const warmupSch = {1:15,2:20,3:25,4:35,5:45,6:55,7:65,8:80,9:95,10:110,11:130,12:150,13:175,14:200};

async function loadSettings() {
  try {
    const d = await api('GET','/settings');
    const s = d.settings;
    document.getElementById('s-daily-limit').value    = s.daily_limit||50;
    document.getElementById('s-min-delay').value      = s.min_delay||30000;
    document.getElementById('s-max-delay').value      = s.max_delay||60000;
    document.getElementById('s-warmup-enabled').value = s.warmup_enabled||'true';
    document.getElementById('s-warmup-day').value     = s.warmup_day||1;
    updateWarmupHint(parseInt(s.warmup_day||1));
  } catch(e){ console.error(e); }
}

document.getElementById('s-warmup-day')?.addEventListener('input', e => updateWarmupHint(parseInt(e.target.value)));
function updateWarmupHint(day) {
  const d = Math.min(Math.max(day,1),14);
  const el = document.getElementById('s-warmup-hint');
  if (el) el.textContent = `Jour ${d} → maximum ${warmupSch[d]||200} messages par jour`;
}

async function saveSettings() {
  try {
    await api('PUT','/settings',{
      daily_limit:       document.getElementById('s-daily-limit').value,
      min_delay:         document.getElementById('s-min-delay').value,
      max_delay:         document.getElementById('s-max-delay').value,
      warmup_enabled:    document.getElementById('s-warmup-enabled').value,
      warmup_day:        document.getElementById('s-warmup-day').value,
    });
    showAlert('settings-alert','ok','✔ Paramètres enregistrés');
  } catch(e){ showAlert('settings-alert','err','✕ '+e.message); }
}

// ── Helpers ──────────────────────────────────────────────────
function renderPager(id, cur, total, cb) {
  const el = document.getElementById(id);
  if (!el) return;
  if (total <= 1) { el.innerHTML = ''; return; }
  el.innerHTML =
    `<span class="pi">Page ${cur}/${total}</span>` +
    (cur>1    ? `<button class="pb" onclick="(${cb.toString()})(${cur-1})">← Précédent</button>` : '') +
    (cur<total? `<button class="pb" onclick="(${cb.toString()})(${cur+1})">Suivant →</button>` : '');
}

function fmtDate(s) {
  if (!s) return '—';
  try {
    const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s) ? s.replace(' ', 'T') + 'Z' : s;
    return formatInTz(new Date(iso), getDefaultAccountTz());
  } catch { return s; }
}

function esc(s) {
  return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// ── Init ─────────────────────────────────────────────────────
(async () => {
  await Promise.all([loadPanelUser(), syncServerClock(), loadAuthStatus()]);
  loadDashboard();
})();

// Interrogation de l'état pour la page Auth — fonctionne aussi avant la connexion socket
setInterval(async () => {
  if (curPage !== 'auth') return;
  await loadAuthStatus();
}, 3000);

setInterval(() => { if (curPage==='dashboard') loadDashboard(); }, 10000);
setInterval(() => { if (curPage==='campaigns') loadCampaigns(); }, 8000);

// ── Discussions (Chats) ──────────────────────────────────────
let allChats = [];
let activeChatId = null;
let activeChatMsgs = [];

function fmtChatTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts * 1000);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay
      ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
  } catch { return ''; }
}

function getActiveChatAccountId() {
  return document.getElementById('chat-account')?.value || allAccounts.find(a => a.state === 'READY')?.id || allAccounts[0]?.id || '';
}

function onChatAccountChange() {
  activeChatId = null;
  activeChatMsgs = [];
  document.getElementById('chat-title').textContent = 'Sélectionnez une discussion';
  document.getElementById('chat-sub').textContent = '';
  document.getElementById('chat-refresh-btn').style.display = 'none';
  document.getElementById('chat-compose').style.display = 'none';
  document.getElementById('chat-messages').innerHTML = '<div class="empty"><div class="empty-icon">✉</div><div class="empty-txt">Choisissez une conversation à gauche pour afficher les messages</div></div>';
  loadChats();
}

async function loadChats() {
  if (!allAccounts.length) await loadAuthStatus();
  const listEl = document.getElementById('chat-list');
  const accId = getActiveChatAccountId();
  try {
    const d = await api('GET', `/chats?limit=60&accountId=${encodeURIComponent(accId)}`);
    allChats = d.chats || [];
    renderChatList();
  } catch (e) {
    if (listEl) {
      listEl.innerHTML = `<div class="empty" style="padding:30px 12px"><div class="empty-txt">${esc(e.message)}</div></div>`;
    }
  }
}

function renderChatList() {
  const listEl = document.getElementById('chat-list');
  if (!listEl) return;
  const q = (document.getElementById('chat-search')?.value || '').trim().toLowerCase();
  const filtered = q
    ? allChats.filter(c => (c.name || '').toLowerCase().includes(q) || (c.id || '').toLowerCase().includes(q))
    : allChats;

  if (!filtered.length) {
    listEl.innerHTML = '<div class="empty" style="padding:30px 12px"><div class="empty-txt">Aucune discussion</div></div>';
    return;
  }

  listEl.innerHTML = filtered.map(c => {
    const active = c.id === activeChatId ? 'active' : '';
    const unread = c.unreadCount > 0 ? `<span class="badge bg" style="margin-left:4px">${c.unreadCount}</span>` : '';
    const prev = c.lastMessage
      ? `${c.lastMessage.fromMe ? 'Vous : ' : ''}${esc(c.lastMessage.body || '[Média]')}`
      : '—';
    return `
      <div class="chat-item ${active}" onclick="selectChat('${esc(c.id)}')">
        <div class="chat-item-top">
          <div class="chat-name">${c.isGroup ? '👥 ' : ''}${esc(c.name)}${unread}</div>
          <div class="chat-time">${fmtChatTime(c.timestamp)}</div>
        </div>
        <div class="chat-prev">${prev}</div>
      </div>`;
  }).join('');
}

async function selectChat(chatId) {
  activeChatId = chatId;
  const chat = allChats.find(c => c.id === chatId);
  document.getElementById('chat-title').textContent = chat ? chat.name : chatId;
  document.getElementById('chat-sub').textContent = chatId.replace(/@.*/, '');
  document.getElementById('chat-refresh-btn').style.display = 'inline-flex';
  document.getElementById('chat-compose').style.display = 'flex';
  renderChatList();
  await refreshActiveChat();
}

async function refreshActiveChat() {
  if (!activeChatId) return;
  const box = document.getElementById('chat-messages');
  const accId = getActiveChatAccountId();
  box.innerHTML = '<div class="empty"><div class="empty-txt">Chargement des messages...</div></div>';
  try {
    const d = await api('GET', `/chats/${encodeURIComponent(activeChatId)}/messages?limit=50&accountId=${encodeURIComponent(accId)}`);
    activeChatMsgs = d.messages || [];
    renderActiveMessages();
  } catch (e) {
    showAlert('chats-alert', 'err', '✕ ' + e.message);
  }
}

function getMediaUrl(chatId, msgId, download = false) {
  const accId = getActiveChatAccountId();
  return `/api/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(msgId)}/media?accountId=${encodeURIComponent(accId)}${download ? '&download=1' : ''}`;
}

function getMediaKind(m) {
  const t = (m.type || '').toLowerCase();
  const mime = (m.mimetype || '').toLowerCase();
  const fname = (m.filename || '').toLowerCase();
  if (t === 'image' || t === 'sticker' || mime.startsWith('image/')) return 'image';
  if (t === 'video' || mime.startsWith('video/')) return 'video';
  if (t === 'audio' || t === 'ptt' || mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf' || fname.endsWith('.pdf')) return 'pdf';
  if (mime.startsWith('text/') || /\.(txt|csv|json|log|xml)$/i.test(fname)) return 'text';
  return 'file';
}

function renderActiveMessages() {
  const box = document.getElementById('chat-messages');
  if (!box) return;
  if (!activeChatMsgs.length) {
    box.innerHTML = '<div class="empty"><div class="empty-txt">Aucun message dans cette discussion</div></div>';
    return;
  }
  box.innerHTML = activeChatMsgs.map((m, idx) => {
    let mediaHtml = '';
    if (m.hasMedia && m.id) {
      const kind = getMediaKind(m);
      const fname = m.filename || (kind === 'image' ? 'Image' : kind === 'video' ? 'Vidéo' : kind === 'audio' ? 'Audio' : 'Fichier');
      const thumbSrc = m.thumbDataUrl || '';
      if (kind === 'image') {
        const imgSrc = thumbSrc || getMediaUrl(m.chatId || activeChatId, m.id, false);
        mediaHtml = `
          <div onclick="openMediaViewer(${idx})" style="position:relative;display:inline-block;cursor:pointer;margin-bottom:${m.body ? '6px' : '0'}">
            <img src="${imgSrc}" loading="lazy" alt="${esc(fname)}" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'" style="max-width:240px;max-height:220px;border-radius:6px;display:block"/>
            <div style="display:none;align-items:center;gap:6px;padding:8px 10px;background:rgba(0,0,0,.25);border:1px solid var(--b2);border-radius:6px;font-size:12px">🖼️ Voir l'image</div>
          </div>`;
      } else if (kind === 'video') {
        mediaHtml = `
          <div onclick="openMediaViewer(${idx})" style="position:relative;cursor:pointer;max-width:240px;margin-bottom:${m.body ? '6px' : '0'};border-radius:6px;overflow:hidden;border:1px solid var(--b2);background:#0b0c10">
            ${thumbSrc ? `<img src="${thumbSrc}" alt="Aperçu vidéo" style="width:100%;max-height:200px;object-fit:cover;display:block;opacity:.88"/>` : `<div style="height:110px;display:flex;align-items:center;justify-content:center;color:var(--t2)">🎬 Vidéo</div>`}
            <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.28)">
              <span style="background:rgba(14,15,18,.85);color:var(--amber);border:1px solid var(--amber);border-radius:20px;padding:5px 12px;font-size:12px;font-weight:700">▶ Lire la vidéo</span>
            </div>
          </div>`;
      } else if (kind === 'audio') {
        mediaHtml = `
          <div class="flex ic jb g8" onclick="openMediaViewer(${idx})" style="background:rgba(0,0,0,.22);border:1px solid var(--b2);border-radius:6px;padding:7px 10px;margin-bottom:${m.body ? '6px' : '0'};cursor:pointer;min-width:190px">
            <span style="font-size:12px">🎵 Audio / Message vocal</span>
            <span class="badge ba">Écouter</span>
          </div>`;
      } else {
        const icon = kind === 'pdf' ? '📕' : kind === 'text' ? '📝' : '📄';
        mediaHtml = `
          <div class="flex ic jb g8" onclick="openMediaViewer(${idx})" style="background:rgba(0,0,0,.22);border:1px solid var(--b2);border-radius:6px;padding:7px 10px;margin-bottom:${m.body ? '6px' : '0'};cursor:pointer;min-width:190px">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:190px;font-size:12px">${icon} ${esc(fname)}</span>
            <span class="badge ba">Aperçu</span>
          </div>`;
      }
    } else if (m.hasMedia) {
      mediaHtml = '<div class="xsm" style="color:var(--amber);margin-bottom:2px">📎 [Média / Fichier]</div>';
    }

    const hideDupFilename = m.hasMedia && m.filename && m.body === m.filename;
    const isThumbBody = m.hasMedia && m.body && /^[A-Za-z0-9+/=]{80,}$/.test(m.body);
    const txt = (m.body && !hideDupFilename && !isThumbBody) ? esc(m.body) : (!m.hasMedia ? `[${esc(m.type || 'message')}]` : '');
    return `
      <div class="msg-row ${m.fromMe ? 'me' : ''}">
        <div class="msg-bubble">${mediaHtml}${txt}</div>
        <div class="msg-meta">${fmtChatTime(m.timestamp)}</div>
      </div>`;
  }).join('');
  box.scrollTop = box.scrollHeight;
}

async function openMediaViewer(idx) {
  const m = activeChatMsgs[idx];
  if (!m || !m.id) return;
  const chatId = m.chatId || activeChatId;
  const viewUrl = getMediaUrl(chatId, m.id, false);
  const dlUrl = getMediaUrl(chatId, m.id, true);
  const kind = getMediaKind(m);
  const fname = m.filename || `fichier-${m.type || 'media'}`;

  document.getElementById('mv-title').textContent = fname;
  const dlBtn = document.getElementById('mv-download');
  dlBtn.href = dlUrl;
  dlBtn.setAttribute('download', fname);

  const body = document.getElementById('mv-body');
  body.innerHTML = '<div class="empty"><div class="qr-spinner" style="margin-bottom:10px"></div><div class="empty-txt">Chargement du média depuis WhatsApp...</div></div>';
  document.getElementById('media-viewer-modal').classList.remove('hidden');

  if (kind === 'image') {
    const img = new Image();
    img.style.cssText = 'max-width:100%;max-height:75vh;border-radius:6px;display:block;margin:0 auto';
    img.onload = () => { body.innerHTML = ''; body.appendChild(img); };
    img.onerror = () => {
      if (m.thumbDataUrl) {
        body.innerHTML = `<img src="${m.thumbDataUrl}" style="max-width:100%;max-height:70vh;border-radius:6px;display:block;margin:0 auto"/><div class="xsm dim" style="margin-top:8px">Aperçu miniature (image complète expirée sur WhatsApp)</div>`;
      } else {
        body.innerHTML = '<div class="alert al-warn">Cette image n\'est plus disponible sur le téléphone / WhatsApp.</div>';
      }
    };
    img.src = viewUrl;
  } else if (kind === 'video') {
    const res = await fetch(viewUrl, { method: 'HEAD' }).catch(() => null);
    if (!res || !res.ok) {
      body.innerHTML = (m.thumbDataUrl ? `<img src="${m.thumbDataUrl}" style="max-width:100%;max-height:55vh;border-radius:6px;margin-bottom:10px;opacity:.6"/>` : '') +
        '<div class="alert al-warn">Cette vidéo a expiré ou n\'est plus disponible en cache sur le téléphone.</div>';
      return;
    }
    body.innerHTML = `<video src="${viewUrl}" controls autoplay style="max-width:100%;max-height:75vh;border-radius:6px;display:block;margin:0 auto;background:#000"></video>`;
  } else if (kind === 'audio') {
    body.innerHTML = `<audio src="${viewUrl}" controls autoplay style="width:100%;margin:20px 0"></audio>`;
  } else if (kind === 'pdf') {
    const res = await fetch(viewUrl, { method: 'HEAD' }).catch(() => null);
    if (!res || !res.ok) {
      body.innerHTML = '<div class="alert al-warn">Ce document PDF n\'est plus disponible en cache sur WhatsApp.</div>';
      return;
    }
    body.innerHTML = `<iframe src="${viewUrl}" style="width:100%;height:72vh;border:1px solid var(--b1);border-radius:6px;background:#fff"></iframe>`;
  } else if (kind === 'text') {
    try {
      const r = await fetch(viewUrl);
      if (!r.ok) throw new Error('Fichier expiré ou introuvable');
      const txt = await r.text();
      body.innerHTML = `<pre style="text-align:left;max-height:70vh;overflow:auto;background:var(--bg);border:1px solid var(--b1);padding:12px;border-radius:6px;font-family:var(--mono);font-size:12px;white-space:pre-wrap;word-break:break-word">${esc(txt)}</pre>`;
    } catch (e) {
      body.innerHTML = `<div class="alert al-warn">Impossible de charger l'aperçu : ${esc(e.message)}</div>`;
    }
  } else {
    body.innerHTML = `
      <div style="padding:36px 16px">
        <div style="font-size:44px;margin-bottom:10px">📄</div>
        <div style="font-weight:600;margin-bottom:6px">${esc(fname)}</div>
        <div class="xsm dim" style="margin-bottom:16px">Aperçu direct non disponible pour ce format — cliquez ci-dessous pour télécharger</div>
        <a class="btn btn-p" href="${dlUrl}" download="${esc(fname)}" style="text-decoration:none">⬇ Télécharger le fichier</a>
      </div>`;
  }
}

function closeMediaViewer() {
  document.getElementById('media-viewer-modal').classList.add('hidden');
  document.getElementById('mv-body').innerHTML = '';
}

function onChatFileSelect(input) {
  const file = input.files && input.files[0];
  const bar = document.getElementById('chat-file-bar');
  const lbl = document.getElementById('chat-file-name');
  if (!file || !bar || !lbl) return;
  const kb = Math.max(1, Math.round(file.size / 1024));
  lbl.textContent = `📎 ${file.name} (${kb} Ko)`;
  bar.style.display = 'flex';
}

function clearChatFile() {
  const inp = document.getElementById('chat-file');
  const bar = document.getElementById('chat-file-bar');
  if (inp) inp.value = '';
  if (bar) bar.style.display = 'none';
}

async function sendChatReply() {
  if (!activeChatId) return;
  const inp = document.getElementById('chat-input');
  const fileInp = document.getElementById('chat-file');
  const sendBtn = document.getElementById('chat-send-btn');
  const text = inp.value.trim();
  const file = fileInp && fileInp.files && fileInp.files[0];
  if (!text && !file) return;

  const accId = getActiveChatAccountId();
  inp.disabled = true;
  if (sendBtn) sendBtn.disabled = true;
  try {
    let d;
    if (file) {
      const fd = new FormData();
      if (text) fd.append('text', text);
      if (accId) fd.append('account_id', accId);
      fd.append('media', file);
      const res = await fetch(`/api/chats/${encodeURIComponent(activeChatId)}/messages?accountId=${encodeURIComponent(accId)}`, { method: 'POST', body: fd });
      d = await res.json();
      if (!d.success) throw new Error(d.error || 'Erreur envoi fichier');
    } else {
      d = await api('POST', `/chats/${encodeURIComponent(activeChatId)}/messages?accountId=${encodeURIComponent(accId)}`, { text, account_id: accId });
    }
    inp.value = '';
    clearChatFile();
    if (d.message && !activeChatMsgs.some(m => m.id && m.id === d.message.id)) {
      activeChatMsgs.push(d.message);
      renderActiveMessages();
    }
    loadChats();
  } catch (e) {
    showAlert('chats-alert', 'err', '✕ ' + e.message);
  } finally {
    inp.disabled = false;
    if (sendBtn) sendBtn.disabled = false;
    inp.focus();
  }
}

function onLiveChatMessage(msg) {
  if (!msg || !msg.chatId) return;
  const activeAcc = String(getActiveChatAccountId());
  if (msg.accountId && activeAcc && String(msg.accountId) !== activeAcc) return;
  const idx = allChats.findIndex(c => c.id === msg.chatId);
  if (idx >= 0) {
    allChats[idx].timestamp = msg.timestamp;
    allChats[idx].lastMessage = {
      body: msg.body || (msg.hasMedia ? '[Média]' : ''),
      fromMe: !!msg.fromMe,
      timestamp: msg.timestamp,
    };
    const [item] = allChats.splice(idx, 1);
    allChats.unshift(item);
    if (curPage === 'chats') renderChatList();
  } else if (curPage === 'chats') {
    loadChats();
  }

  if (curPage === 'chats' && msg.chatId === activeChatId) {
    if (!activeChatMsgs.some(m => m.id && m.id === msg.id)) {
      activeChatMsgs.push(msg);
      renderActiveMessages();
    }
  }
}

// ── Profil & Authentification Panneau ────────────────────────
let currentPanelUser = '';

async function loadPanelUser() {
  try {
    const d = await api('GET', '/panel-auth/me');
    if (d.username) {
      currentPanelUser = d.username;
      set('topbar-username', d.username);
      set('p-current-badge', '👤 ' + d.username);
      const inp = document.getElementById('p-new-user');
      if (inp && !inp.value) inp.value = d.username;
    }
  } catch (_) {}
}

async function loadProfile() {
  await loadPanelUser();
  const inp = document.getElementById('p-new-user');
  if (inp && currentPanelUser) inp.value = currentPanelUser;
  const cur = document.getElementById('p-cur-pass');
  const np = document.getElementById('p-new-pass');
  const cp = document.getElementById('p-confirm-pass');
  if (cur) cur.value = '';
  if (np) np.value = '';
  if (cp) cp.value = '';
}

async function saveProfile() {
  const currentPassword = document.getElementById('p-cur-pass')?.value || '';
  const newUsername = (document.getElementById('p-new-user')?.value || '').trim();
  const newPassword = document.getElementById('p-new-pass')?.value || '';
  const confirmPassword = document.getElementById('p-confirm-pass')?.value || '';

  if (!currentPassword) {
    return showAlert('profile-alert', 'err', '✕ Veuillez saisir votre mot de passe actuel');
  }
  if (!newUsername || newUsername.length < 2) {
    return showAlert('profile-alert', 'err', "✕ Le nom d'utilisateur doit contenir au moins 2 caractères");
  }
  if (newPassword && newPassword.length < 4) {
    return showAlert('profile-alert', 'err', '✕ Le nouveau mot de passe doit contenir au moins 4 caractères');
  }
  if (newPassword && newPassword !== confirmPassword) {
    return showAlert('profile-alert', 'err', '✕ Les nouveaux mots de passe ne correspondent pas');
  }

  try {
    const d = await api('PUT', '/panel-auth/profile', {
      currentPassword,
      newUsername,
      newPassword,
      confirmPassword,
    });
    currentPanelUser = d.username || newUsername;
    set('topbar-username', currentPanelUser);
    set('p-current-badge', '👤 ' + currentPanelUser);
    document.getElementById('p-cur-pass').value = '';
    document.getElementById('p-new-pass').value = '';
    document.getElementById('p-confirm-pass').value = '';
    showAlert('profile-alert', 'ok', '✓ ' + (d.message || 'Profil mis à jour'));
  } catch (e) {
    showAlert('profile-alert', 'err', '✕ ' + e.message);
  }
}

async function logoutPanel() {
  try { await fetch('/api/panel-auth/logout', { method: 'POST' }); } catch (_) {}
  window.location.href = '/login';
}

socket.on('connect_error', (err) => {
  if (err && /Authentification requise/i.test(err.message || '')) {
    window.location.href = '/login';
  }
});

// ── Bot Auto-Réponse ─────────────────────────────────────────
let allBotRules = [];

async function loadBotPage() {
  await Promise.all([loadAuthStatus(), loadBotRules()]);
  renderBotAccounts();
}

function renderBotAccounts() {
  const wrap = document.getElementById('bot-accounts-list');
  if (!wrap) return;

  // Populate filter & modal account selects
  const accOpts = allAccounts.map(a => `<option value="${a.id}">${esc(a.name)}${a.phoneNumber ? ' · ' + esc(a.phoneNumber) : ''}</option>`).join('');

  const filterAcc = document.getElementById('bot-filter-acc');
  if (filterAcc) {
    const prev = filterAcc.value;
    filterAcc.innerHTML = `<option value="">Tous les comptes</option><option value="global">Règles globales uniquement</option>${accOpts}`;
    if ([...filterAcc.options].some(o => o.value === prev)) filterAcc.value = prev;
  }

  const modalAcc = document.getElementById('bm-account');
  if (modalAcc) {
    const prev = modalAcc.value;
    modalAcc.innerHTML = `<option value="">Tous les comptes (Global)</option>${accOpts}`;
    if ([...modalAcc.options].some(o => o.value === prev)) modalAcc.value = prev;
  }

  const testAcc = document.getElementById('bot-test-acc');
  if (testAcc) {
    const prev = testAcc.value;
    testAcc.innerHTML = accOpts || '<option value="1">Compte principal</option>';
    if (prev && [...testAcc.options].some(o => o.value === prev)) testAcc.value = prev;
  }

  if (!allAccounts.length) {
    wrap.innerHTML = '<div class="empty" style="padding:20px"><div class="empty-txt">Aucun compte WhatsApp configuré</div></div>';
    return;
  }

  wrap.innerHTML = allAccounts.map(a => {
    const botOn = !!a.botEnabled;
    const waReady = a.state === 'READY';
    return `
      <div style="background:var(--bg);border:1px solid ${botOn ? 'rgba(62,201,122,.35)' : 'var(--b1)'};border-radius:var(--r);padding:12px 14px;display:flex;align-items:center;justify-content:space-between;gap:10px">
        <div style="min-width:0">
          <div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📱 ${esc(a.name)}</div>
          <div class="xsm dim">${a.phoneNumber ? esc(a.phoneNumber) : 'Non connecté'} · <span style="color:${waReady ? 'var(--green)' : 'var(--t3)'}">${stateFR[a.state] || a.state}</span></div>
          <div style="margin-top:5px">
            <span class="badge ${botOn ? 'bg' : 'bgr'}">${botOn ? '🟢 BOT ACTIF' : '⏸ BOT DÉSACTIVÉ'}</span>
          </div>
        </div>
        <button class="btn ${botOn ? 'btn-d' : 'btn-s'} sm" onclick="toggleAccountBot(${a.id}, ${botOn ? 'false' : 'true'})">
          ${botOn ? 'Désactiver' : 'Activer'}
        </button>
      </div>`;
  }).join('');
}

async function toggleAccountBot(accountId, enabled) {
  try {
    await api('PUT', `/bot/accounts/${accountId}/toggle`, { enabled });
    const acc = allAccounts.find(a => a.id === accountId);
    if (acc) acc.botEnabled = enabled;
    renderBotAccounts();
    showAlert('bot-alert', 'ok', enabled ? '✓ Service Bot activé pour ce compte' : '⏸ Service Bot désactivé pour ce compte');
  } catch (e) {
    showAlert('bot-alert', 'err', '✕ ' + e.message);
  }
}

async function loadBotRules() {
  try {
    const q = encodeURIComponent(document.getElementById('bot-search')?.value.trim() || '');
    const accId = encodeURIComponent(document.getElementById('bot-filter-acc')?.value || '');
    const st = encodeURIComponent(document.getElementById('bot-filter-status')?.value || '');
    const d = await api('GET', `/bot/rules?search=${q}&accountId=${accId}&status=${st}`);
    allBotRules = d.rules || [];
    const s = d.stats || {};
    set('bot-stats-badge', `${s.active || 0} active(s) · ${s.paused || 0} suspendue(s) · ${s.hits || 0} réponse(s) envoyée(s)`);
    set('bot-rules-count', `${allBotRules.length} règle${allBotRules.length > 1 ? 's' : ''}`);
    renderBotRules();
  } catch (e) {
    showAlert('bot-alert', 'err', '✕ ' + e.message);
  }
}

function renderBotRules() {
  const tbody = document.getElementById('bot-rules-body');
  if (!tbody) return;
  if (!allBotRules.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--t3);padding:34px">Aucune réponse configurée. Cliquez sur « + Ajouter une réponse ».</td></tr>';
    return;
  }

  const typeLabels = { contains: 'Contient', exact: 'Exact', starts_with: 'Commence par' };
  tbody.innerHTML = allBotRules.map(r => {
    const active = !!r.is_active;
    const accLabel = r.account_id ? esc(r.account_name || `Compte #${r.account_id}`) : 'Tous les comptes';
    let mediaBadge = '';
    if (r.media_path) {
      const mUrl = `/api/bot/rules/${r.id}/media`;
      const mime = r.media_mime || '';
      const fname = r.media_name || 'fichier';
      if (mime.startsWith('image/')) {
        mediaBadge = `<div style="margin-top:6px"><img src="${mUrl}" onclick="openBotRuleMedia(${r.id})" style="max-width:110px;max-height:70px;border-radius:5px;border:1px solid var(--b2);cursor:pointer;object-fit:cover" title="Cliquer pour agrandir"/></div>`;
      } else {
        mediaBadge = `<div style="margin-top:5px"><button type="button" class="btn btn-g sm" onclick="openBotRuleMedia(${r.id})">📎 ${esc(fname)}</button></div>`;
      }
    }

    return `
      <tr style="${active ? '' : 'opacity:.6'}">
        <td style="max-width:230px">
          <div style="font-weight:600;color:var(--amber);word-break:break-word">${esc(r.trigger_text)}</div>
          <span class="badge bb" style="margin-top:4px">${typeLabels[r.match_type] || r.match_type}</span>
        </td>
        <td><span class="badge ${r.account_id ? 'ba' : 'bgr'}">${accLabel}</span></td>
        <td style="max-width:340px">
          ${r.reply_text ? `<div style="white-space:pre-wrap;word-break:break-word;font-size:12.5px">${esc(r.reply_text)}</div>` : '<span class="xsm dim">(Média seul)</span>'}
          ${mediaBadge}
        </td>
        <td>
          <span class="badge ${active ? 'bg' : 'ba'}">${active ? '▶ Actif' : '⏸ Suspendu'}</span>
          <div class="xsm dim" style="margin-top:4px">${r.hit_count || 0} envoi(s)</div>
        </td>
        <td>
          <div class="flex g8" style="flex-wrap:wrap">
            <button class="btn ${active ? 'btn-w' : 'btn-s'} sm" title="${active ? 'Suspendre cette réponse' : 'Activer cette réponse'}" onclick="toggleBotRule(${r.id}, ${active ? 'false' : 'true'})">
              ${active ? '⏸ Suspendre' : '▶ Activer'}
            </button>
            <button class="btn btn-g sm" title="Modifier" onclick="openBotModal(${r.id})">✎</button>
            <button class="btn btn-d sm" title="Supprimer" onclick="deleteBotRule(${r.id})">✕</button>
          </div>
        </td>
      </tr>`;
  }).join('');
}

function openBotRuleMedia(id) {
  const r = allBotRules.find(x => x.id === id);
  if (!r || !r.media_path) return;
  openMediaViewer(`/api/bot/rules/${r.id}/media`, r.media_name || 'fichier', r.media_mime || '');
}

function openBotModal(id = null) {
  renderBotAccounts();
  const r = id ? allBotRules.find(x => x.id === id) : null;
  document.getElementById('bot-modal-title').textContent = r ? 'Modifier la réponse Bot' : 'Ajouter une réponse Bot';
  document.getElementById('bm-id').value = r ? r.id : '';
  document.getElementById('bm-account').value = r && r.account_id ? String(r.account_id) : '';
  document.getElementById('bm-match-type').value = r ? (r.match_type || 'contains') : 'contains';
  document.getElementById('bm-trigger').value = r ? (r.trigger_text || '') : '';
  document.getElementById('bm-reply').value = r ? (r.reply_text || '') : '';
  document.getElementById('bm-active').value = r ? (r.is_active ? '1' : '0') : '1';
  document.getElementById('bm-remove-media').value = '0';
  document.getElementById('bot-modal-alert').innerHTML = '';

  const fileInp = document.getElementById('bm-media-input');
  if (fileInp) fileInp.value = '';
  document.getElementById('bm-media-preview').innerHTML =
    '<div class="up-icon" style="font-size:20px;margin-bottom:4px">📎</div><div class="up-sub">Choisir une photo, vidéo, audio, PDF ou document (optionnel)</div>';

  const exWrap = document.getElementById('bm-existing-media');
  if (r && r.media_path) {
    exWrap.style.display = 'flex';
    document.getElementById('bm-existing-name').textContent = '📎 Média actuel : ' + (r.media_name || 'fichier');
  } else {
    exWrap.style.display = 'none';
  }

  document.getElementById('bot-rule-modal').classList.remove('hidden');
  setTimeout(() => document.getElementById('bm-trigger').focus(), 50);
}

function closeBotModal() {
  document.getElementById('bot-rule-modal').classList.add('hidden');
}

function removeExistingBotMedia() {
  document.getElementById('bm-remove-media').value = '1';
  document.getElementById('bm-existing-media').style.display = 'none';
}

function previewBotMedia(inp) {
  const f = inp.files?.[0];
  const prev = document.getElementById('bm-media-preview');
  if (!f) {
    prev.innerHTML = '<div class="up-icon" style="font-size:20px;margin-bottom:4px">📎</div><div class="up-sub">Choisir une photo, vidéo, audio, PDF ou document (optionnel)</div>';
    return;
  }
  const kb = Math.max(1, Math.round(f.size / 1024));
  if (f.type && f.type.startsWith('image/')) {
    const r = new FileReader();
    r.onload = (e) => {
      prev.innerHTML = `<img src="${e.target.result}" style="max-height:90px;border-radius:4px"><div class="fhint">${esc(f.name)} (${kb} Ko)</div>`;
    };
    r.readAsDataURL(f);
  } else {
    prev.innerHTML = `<div style="font-weight:600;color:var(--amber)">📎 ${esc(f.name)} (${kb} Ko)</div>`;
  }
}

async function saveBotRule() {
  const id = document.getElementById('bm-id').value;
  const trigger_text = document.getElementById('bm-trigger').value.trim();
  const reply_text = document.getElementById('bm-reply').value.trim();
  const account_id = document.getElementById('bm-account').value;
  const match_type = document.getElementById('bm-match-type').value;
  const is_active = document.getElementById('bm-active').value;
  const remove_media = document.getElementById('bm-remove-media').value;
  const file = document.getElementById('bm-media-input').files?.[0];

  if (!trigger_text) {
    return showAlert('bot-modal-alert', 'err', '✕ Le mot ou la phrase déclencheur est obligatoire');
  }

  const fd = new FormData();
  fd.append('account_id', account_id);
  fd.append('trigger_text', trigger_text);
  fd.append('match_type', match_type);
  fd.append('reply_text', reply_text);
  fd.append('is_active', is_active);
  fd.append('remove_media', remove_media);
  if (file) fd.append('media', file);

  try {
    const res = await fetch(id ? `/api/bot/rules/${id}` : '/api/bot/rules', {
      method: id ? 'PUT' : 'POST',
      body: fd,
    });
    if (res.status === 401) { window.location.href = '/login'; return; }
    const d = await res.json();
    if (!d.success) throw new Error(d.error || 'Erreur lors de la sauvegarde');
    closeBotModal();
    await loadBotRules();
    showAlert('bot-alert', 'ok', id ? '✓ Réponse Bot modifiée' : '✓ Réponse Bot ajoutée');
  } catch (e) {
    showAlert('bot-modal-alert', 'err', '✕ ' + e.message);
  }
}

async function toggleBotRule(id, nextActive) {
  try {
    await api('PATCH', `/bot/rules/${id}/toggle`, { is_active: nextActive });
    await loadBotRules();
  } catch (e) {
    showAlert('bot-alert', 'err', '✕ ' + e.message);
  }
}

async function bulkToggleBotRules(active) {
  const accId = document.getElementById('bot-filter-acc')?.value || '';
  const msg = active ? 'Activer toutes les réponses affichées ?' : 'Suspendre toutes les réponses affichées ?';
  if (!confirm(msg)) return;
  try {
    await api('POST', '/bot/rules/bulk-toggle', { active, account_id: accId || null });
    await loadBotRules();
    showAlert('bot-alert', 'ok', active ? '▶ Réponses activées' : '⏸ Réponses suspendues');
  } catch (e) {
    showAlert('bot-alert', 'err', '✕ ' + e.message);
  }
}

async function deleteBotRule(id) {
  if (!confirm('Supprimer définitivement cette réponse Bot ?')) return;
  try {
    await api('DELETE', `/bot/rules/${id}`);
    await loadBotRules();
    showAlert('bot-alert', 'ok', '✓ Réponse supprimée');
  } catch (e) {
    showAlert('bot-alert', 'err', '✕ ' + e.message);
  }
}

async function testBotMatch() {
  const account_id = document.getElementById('bot-test-acc')?.value || 1;
  const message = document.getElementById('bot-test-msg')?.value.trim() || '';
  const out = document.getElementById('bot-test-result');
  if (!message) {
    if (out) out.innerHTML = '<span style="color:var(--t3)">Saisissez une phrase de test ci-dessus.</span>';
    return;
  }
  try {
    const d = await api('POST', '/bot/test', { account_id, message });
    if (d.matched) {
      out.innerHTML = `<span style="color:var(--green)">✓ Correspondance trouvée : <b>${esc(d.matched.trigger_text)}</b> → « ${esc(d.matched.reply_text || d.matched.media_name || 'Média')} »</span>`;
    } else {
      out.innerHTML = `<span style="color:var(--amber)">Aucune règle active ne correspond à « ${esc(message)} » pour ce compte.</span>`;
    }
  } catch (e) {
    if (out) out.innerHTML = `<span style="color:var(--red)">✕ ${esc(e.message)}</span>`;
  }
}
