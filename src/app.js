{
'use strict';
const C = Core;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = C.eur, eur0 = C.eur0, dmy = C.dmy;
const VIEWS = ['uebersicht', 'umsaetze', 'budgets', 'vertraege', 'tipps', 'einstellungen'];
const blank = () => ({ v: 1, monthStart: 26, incomeCounts: {}, refundMode: 'income', accounts: {}, tx: {}, budgets: {}, rules: [], customCats: [], holders: [], ignoredRec: [], demo: false, enc: false });

const S = { data: blank(), key: null, salt: null, view: 'uebersicht', month: null, f: { q: '', acc: '', cat: '', month: '' }, limit: 150, list: [], rec: [], tips: [] };

// ---------- Speicher (IndexedDB, Fallback localStorage) ----------
const Store = {
  db: null,
  async open() {
    if (this.db !== null) return this.db;
    try {
      this.db = await new Promise((res, rej) => {
        const r = indexedDB.open('kassensturz', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
    } catch (e) { this.db = false; }
    return this.db;
  },
  async get() {
    const db = await this.open();
    if (db) return new Promise(res => { const q = db.transaction('kv').objectStore('kv').get('main'); q.onsuccess = () => res(q.result); q.onerror = () => res(null); });
    try { const v = localStorage.getItem('kassensturz'); return v ? JSON.parse(v) : null; } catch (e) { return null; }
  },
  async put(v) {
    const db = await this.open();
    if (db) return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, 'main'); t.oncomplete = res; t.onerror = () => rej(t.error); });
    try { localStorage.setItem('kassensturz', JSON.stringify(v)); } catch (e) { toast('Speichern nicht möglich: Speicher voll oder blockiert.'); }
  },
};

// ---------- Verschlüsselung (AES-GCM, Schlüssel aus Passwort via PBKDF2) ----------
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pw, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encrypt(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, S.key, new TextEncoder().encode(JSON.stringify(obj)));
  return { enc: true, salt: b64(S.salt), iv: b64(iv), ct: b64(ct) };
}
async function decrypt(rec, pw) {
  const salt = unb64(rec.salt), key = await deriveKey(pw, salt);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, key, unb64(rec.ct));
  S.key = key; S.salt = salt;
  return JSON.parse(new TextDecoder().decode(pt));
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { await Store.put(S.data.enc && S.key ? await encrypt(S.data) : { enc: false, data: S.data }); }
    catch (e) { toast('Speichern fehlgeschlagen.'); }
  }, 150);
}

// ---------- Ableitungen ----------
let CATS = null;
// Einnahmen-Kategorien tragen die Nutzer-Einstellung: counts = zählt als Einnahme, offset = mindert Ausgaben
const cats = () => CATS || (CATS = C.CATEGORIES.concat(S.data.customCats || []).map(c => c.kind !== 'in' ? c : { ...c,
  counts: (S.data.incomeCounts || {})[c.id] !== false && !(c.id === 'erstattung' && S.data.refundMode === 'none'),
  offset: c.id === 'erstattung' && S.data.refundMode === 'offset' }));
const cat = id => cats().find(c => c.id === id) || { id, name: id, color: '#999', kind: 'out' };
function recompute() {
  CATS = null;
  const d = S.data;
  const ctx = { ownIbans: new Set(Object.values(d.accounts).map(a => a.iban).filter(Boolean)), rules: d.rules, holders: d.holders };
  S.list = Object.values(d.tx);
  for (const t of S.list) t.cat = t.manualCat || C.autoCategory(t, ctx);
  C.setMonthStart(d.monthStart || 1);
  S.list.sort((a, b) => b.date.localeCompare(a.date) || a.amount - b.amount);
  const ign = new Set(d.ignoredRec);
  S.rec = C.detectRecurring(S.list, cats()).filter(r => !ign.has(r.key));
  S.tips = C.buildTips({ txs: S.list, cats: cats(), budgets: d.budgets, recurring: S.rec, today: todayIso() });
  const months = C.monthsRange(S.list);
  if (!S.month || !months.includes(S.month)) {
    // Standard: laufender Budgetmonat, sobald das Gehalt dafür da ist – sonst letzter vollständiger Monat
    const last = C.latestDate(S.list), cur = last ? C.budgetMonth(last, false) : null;
    const full = C.completeMonths(S.list);
    S.month = cur && months.includes(cur) && C.monthStats(S.list, cur, cats()).income > 0 ? cur : (full[full.length - 1] || months[months.length - 1] || null);
  }
  $('#demoBadge').classList.toggle('hidden', !d.demo);
}
function todayIso() { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; }
const accName = id => { const a = S.data.accounts[id]; return a ? (a.label || `${a.bank || 'Konto'} ${a.accountName || ''}`.trim()) : '?'; };
const signed = n => `<span class="num ${n > 0 ? 'pos' : ''}">${n > 0 ? '+' : n < 0 ? '−' : ''}${eur(Math.abs(n))}</span>`;

// ---------- Render ----------
function render(keep) {
  const v = S.view;
  document.querySelectorAll('#tabs a').forEach(a => a.toggleAttribute('aria-current', a.dataset.v === v));
  const html = { uebersicht: vOverview, umsaetze: vTx, budgets: vBudgets, vertraege: vRec, tipps: vTips, einstellungen: vSettings }[v]();
  $('#view').innerHTML = html;
  $('#navTitle').textContent = TITLES[v] || '';
  if (!keep) window.scrollTo(0, 0);
  topState();
}
function go(v) { if (!VIEWS.includes(v)) v = 'uebersicht'; S.view = v; if (location.hash !== '#' + v) history.replaceState(null, '', '#' + v); render(); }

const TITLES = { uebersicht: 'Übersicht', umsaetze: 'Umsätze', budgets: 'Budgets', vertraege: 'Verträge & Abos', tipps: 'Tipps', einstellungen: 'Einstellungen' };
const chev = d => `<svg viewBox="0 0 24 24"><path d="${d < 0 ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'}"/></svg>`;
const ic = k => `<span class="ic" style="background:${k.color}">${esc((k.name || '?')[0])}</span>`;
const longDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: iso.slice(0, 4) === todayIso().slice(0, 4) ? undefined : 'numeric' });

function vEmpty() {
  return `<h1 class="brand" style="font-size:40px">Kassen<b>sturz</b></h1>
  <section class="hero"><div class="big" style="font-size:clamp(30px,8.5vw,44px);line-height:1.08">Dein Geld.<br>Nur auf deinem Gerät.</div>
  <p style="margin:12px 0 0;color:#3a3a3c">Importiere die Umsätze von ING und DKB als CSV. Kassensturz sortiert sie, erkennt Abos und zeigt, wo Geld versickert. Nichts davon verlässt dieses Gerät.</p></section>
  <div class="btns" style="margin:16px 0"><button class="btn" data-act="import">CSV importieren</button><button class="btn ghost" data-act="demo">Mit Demo-Daten testen</button></div>
  <div class="sec">So kommst du an die CSV</div>
  <ol class="steps group">
   <li><div><b>Im Browser ins Online-Banking</b> von ING bzw. DKB einloggen (am iPhone in Safari, oft bequemer am Laptop).</div></li>
   <li><div><b>Umsatzliste des Kontos öffnen,</b> Zeitraum möglichst groß wählen (12 Monate oder mehr) und <b>als CSV exportieren</b>.</div></li>
   <li><div><b>Datei hier importieren.</b> Mehrere Dateien gleichzeitig gehen, doppelte Umsätze werden erkannt.</div></li>
  </ol>
  <p class="foot" style="margin:8px 16px">Wird eine Datei nicht automatisch erkannt, ordnest du die Spalten einmal von Hand zu.</p>`;
}

function vOverview() {
  if (!S.list.length) return vEmpty();
  const months = C.monthsRange(S.list), m = S.month, i = months.indexOf(m);
  const st = C.monthStats(S.list, m, cats());
  const last = C.latestDate(S.list), per = C.period(m), partial = last >= per.start && C.toDay(last) < C.toDay(per.end) - 2;
  const dm = iso => iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.';
  const rate = st.income > 0 ? Math.round(((st.income - st.expense + (st.byCat.sparen || 0)) / st.income) * 100) : null;
  const byCat = Object.entries(st.byCat).filter(([, v]) => v > 0.005).sort((a, b) => b[1] - a[1]);
  const max = Math.max(...byCat.map(x => Math.max(x[1], S.data.budgets[x[0]] || 0)), 1);
  const inc = Object.entries(st.byIn).filter(([, v]) => v > 0.005).sort((a, b) => b[1] - a[1]), imax = Math.max(...inc.map(x => x[1]), 1);
  const tstats = months.slice(-12).map(x => [x, C.monthStats(S.list, x, cats())]);
  const tmax = Math.max(...tstats.map(([, s]) => Math.max(s.income, s.expense)), 1);
  const accs = Object.values(S.data.accounts), total = accs.reduce((a, x) => a + (x.balance || 0), 0);
  const flow = st.income + st.expense || 1;
  return `<h1>Übersicht</h1>
  <div class="msel"><button class="iconbtn" data-act="month" data-d="-1" ${i <= 0 ? 'disabled' : ''} aria-label="Vormonat">${chev(-1)}</button><span class="mname">${esc(C.monthName(m))}${(S.data.monthStart || 1) > 1 ? `<span class="foot" style="display:block;font-weight:400">${dm(per.start)} – ${dm(per.end)}</span>` : ''}</span><button class="iconbtn" data-act="month" data-d="1" ${i >= months.length - 1 ? 'disabled' : ''} aria-label="Nächster Monat">${chev(1)}</button></div>
  <section class="hero" data-swipe aria-roledescription="Monatskarte, zum Wechseln wischen">
   <div class="lbl">${st.net >= 0 ? 'Überschuss' : 'Minus'}${partial ? ` bis ${dmy(last)}` : ''}</div>
   <div class="big num">${st.net >= 0 ? '+' : '−'}${eur0(Math.abs(st.net))}</div>
   <div class="ratio" aria-hidden="true"><i style="flex:${st.income / flow};background:var(--in)"></i><i style="flex:${st.expense / flow};background:#c7c7cc"></i></div>
   <div class="kpis"><div><span><span class="dot" style="background:var(--in)"></span>Einnahmen</span><b class="num">${eur0(st.income)}</b></div><div><span><span class="dot" style="background:#c7c7cc"></span>Ausgaben</span><b class="num">${eur0(st.expense)}</b></div><div><span>Sparquote</span><b class="num">${rate == null ? '–' : rate + ' %'}</b></div></div>
  </section>
  <p class="foot" style="margin:6px 16px 0">Karte seitlich wischen wechselt den Monat. Umbuchungen zwischen eigenen Konten zählen nicht mit, „Sparen & Investieren“ zählt zur Sparquote.</p>
  ${sortCta()}

  <h2>Wofür das Geld ging</h2>
  ${byCat.length ? `<div class="group bars">${byCat.map(([c, v]) => { const b = S.data.budgets[c], k = cat(c); return `<button class="bar" data-act="filtercat" data-c="${esc(c)}">${ic(k)}<span>${esc(k.name)}</span><span class="num rnd" style="font-weight:600">${eur(v)}${b ? ` <span class="foot">/ ${eur0(b)}</span>` : ''}</span><span class="track"><span class="fill" style="width:${(v / max * 100).toFixed(1)}%;background:${b && v > b ? 'var(--red)' : k.color}"></span>${b ? `<span class="mark" style="left:${(b / max * 100).toFixed(1)}%"></span>` : ''}</span></button>`; }).join('')}</div>` : '<p class="mute">Keine Ausgaben in diesem Monat.</p>'}

  <h2>Woher das Geld kam</h2>
  ${inc.length ? `<div class="group bars">${inc.map(([c, v]) => { const k = cat(c); return `<button class="bar" data-act="filtercat" data-c="${esc(c)}">${ic(k)}<span>${esc(k.name)}</span><span class="num rnd pos" style="font-weight:600">+${eur(v)}</span><span class="track"><span class="fill" style="width:${(v / imax * 100).toFixed(1)}%;background:${k.color}"></span></span></button>`; }).join('')}</div>` : '<p class="mute">Keine Einnahmen in diesem Monat.</p>'}
  <button class="link" data-act="go" data-v="einstellungen">Festlegen, was als Einnahme zählt</button>

  <h2>Verlauf</h2>
  <div class="card"><div class="trend">${tstats.map(([x, s]) => `<button class="m" data-act="setmonth" data-m="${x}" ${x === m ? 'aria-current="true"' : ''} aria-label="${esc(C.monthName(x))}: Einnahmen ${eur0(s.income)}, Ausgaben ${eur0(s.expense)}"><span class="cols"><i style="height:${(s.income / tmax * 100).toFixed(1)}%;background:var(--in)"></i><i style="height:${(s.expense / tmax * 100).toFixed(1)}%;background:#c7c7cc"></i></span><span>${C.monthName(x, true)}</span></button>`).join('')}</div>
  <div class="legend"><span><span class="dot" style="background:var(--in)"></span>Einnahmen</span><span><span class="dot" style="background:#c7c7cc"></span>Ausgaben</span><span>Tippen wählt den Monat</span></div></div>

  ${S.tips.length ? `<h2>Wichtigste Hinweise</h2>${S.tips.slice(0, 3).map(tipCard).join('')}<button class="link" data-act="go" data-v="tipps">Alle ${S.tips.length} Hinweise</button>` : ''}

  <h2>Konten</h2>
  <div class="accs">${accs.map(a => `<div class="card"><div class="foot">${esc(a.bank || '')}</div><div style="font-weight:600">${esc(a.label || a.accountName || 'Konto')}</div><b class="num">${a.balance != null ? eur(a.balance) : '–'}</b><div class="foot">${a.balanceDate ? 'laut CSV vom ' + dmy(a.balanceDate) : 'kein Kontostand in der CSV'}</div></div>`).join('')}
   ${accs.length > 1 ? `<div class="card"><div class="foot">Summe</div><div style="font-weight:600">Alle Konten</div><b class="num">${eur(total)}</b></div>` : ''}</div>
  <div class="btns" style="margin-top:16px"><button class="btn ghost" data-act="import">Neue CSV importieren</button></div>`;
}

function filtered() {
  const f = S.f, q = C.norm(f.q);
  return S.list.filter(t => (!f.acc || t.accountId === f.acc) && (!f.cat || t.cat === f.cat) && (!f.month || C.bmOf(t) === f.month) &&
    (!q || C.norm(t.counterparty + ' ' + t.purpose + ' ' + (t.note || '') + ' ' + cat(t.cat).name).includes(q) || String(Math.abs(t.amount)).includes(f.q.replace(',', '.'))));
}
function vTx() {
  if (!S.list.length) return vEmpty();
  const list = filtered(), shown = list.slice(0, S.limit);
  const sumIn = list.filter(t => t.amount > 0 && cat(t.cat).kind !== 'transfer').reduce((a, t) => a + t.amount, 0);
  const sumOut = list.filter(t => t.amount < 0 && cat(t.cat).kind !== 'transfer').reduce((a, t) => a + t.amount, 0);
  const months = C.monthsRange(S.list).reverse();
  let day = '', rows = '';
  for (const t of shown) {
    if (t.date !== day) { if (day) rows += '</div>'; day = t.date; rows += `<div class="sec">${esc(longDay(day))}</div><div class="group">`; }
    const k = cat(t.cat);
    rows += `<button class="tx ${t.ignored ? 'ign' : ''}" data-act="tx" data-id="${esc(t.id)}"><span class="cp">${esc(t.counterparty || t.purpose || 'Ohne Namen')}</span><span class="amt">${signed(t.amount)}</span><span class="sub"><span class="dot" style="background:${k.color}"></span>${esc(k.name)}${t.manualCat ? ' ✓' : ''} · ${esc(t.purpose || t.type)}</span><span class="sub" style="text-align:right">${esc(accName(t.accountId))}</span></button>`;
  }
  if (day) rows += '</div>';
  return `<h1>Umsätze</h1>
  <input type="search" class="search" id="fq" placeholder="Suchen" value="${esc(S.f.q)}" aria-label="Umsätze durchsuchen nach Name, Zweck oder Betrag">
  <div class="filters">
   <select id="facc" aria-label="Konto"><option value="">Konten</option>${Object.values(S.data.accounts).map(a => `<option value="${esc(a.id)}" ${S.f.acc === a.id ? 'selected' : ''}>${esc(accName(a.id))}</option>`).join('')}</select>
   <select id="fcat" aria-label="Kategorie"><option value="">Kategorien</option>${cats().map(c => `<option value="${esc(c.id)}" ${S.f.cat === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
   <select id="fmonth" aria-label="Monat"><option value="">Monate</option>${months.map(m => `<option value="${m}" ${S.f.month === m ? 'selected' : ''}>${esc(C.monthName(m))}</option>`).join('')}</select>
  </div>
  <div class="sumline"><span>${list.length} Umsätze${S.f.q || S.f.acc || S.f.cat || S.f.month ? ' · <button class="link" style="min-height:0;font-size:13px" data-act="clearf">Filter zurücksetzen</button>' : ''}</span><span class="num">+${eur0(sumIn)} / −${eur0(-sumOut)}</span></div>
  ${rows || '<p class="mute">Nichts gefunden.</p>'}
  ${list.length > S.limit ? `<div class="btns" style="justify-content:center;margin-top:16px"><button class="btn ghost" data-act="more">Weitere ${Math.min(150, list.length - S.limit)} laden</button></div>` : ''}`;
}

function vBudgets() {
  if (!S.list.length) return vEmpty();
  const last = C.latestDate(S.list), ym = C.budgetMonth(last, false);
  const cur = C.monthStats(S.list, ym, cats());
  const full = C.completeMonths(S.list).slice(-3);
  const avg = {}; full.forEach(m => { for (const [c, v] of Object.entries(C.monthStats(S.list, m, cats()).byCat)) avg[c] = (avg[c] || 0) + v / full.length; });
  const avgInc = full.length ? full.reduce((a, m) => a + C.monthStats(S.list, m, cats()).income, 0) / full.length : 0;
  const outCats = cats().filter(c => c.kind === 'out').sort((a, b) => (avg[b.id] || 0) - (avg[a.id] || 0));
  const totalB = Object.values(S.data.budgets).reduce((a, b) => a + (+b || 0), 0);
  const pp = C.period(ym), day = C.toDay(last) - C.toDay(pp.start) + 1, dim = C.toDay(pp.end) - C.toDay(pp.start) + 1;
  const rows = outCats.map(c => { const b = +S.data.budgets[c.id] || 0, s = cur.byCat[c.id] || 0, a = avg[c.id] || 0; if (!b && !a && !s) return ''; const proj = s / Math.max(day, 1) * dim; return `
   <div class="bud"><div><div style="font-weight:600"><span class="dot" style="background:${c.color}"></span>${esc(c.name)}</div><div class="foot">${eur(s)} bisher · Ø ${eur0(a)}${b && day < dim - 2 && proj > b ? ` · <span style="color:var(--red)">Prognose ${eur0(proj)}</span>` : ''}</div></div>
   <input inputmode="decimal" data-bud="${esc(c.id)}" value="${b ? String(b).replace('.', ',') : ''}" placeholder="–" aria-label="Budget ${esc(c.name)} in Euro">
   ${b ? `<div class="track"><div class="fill ${s > b ? 'over' : ''}" style="width:${Math.min(100, s / b * 100).toFixed(1)}%"></div></div>` : ''}</div>`; }).join('');
  return `<h1>Budgets</h1>
  <div class="card"><div class="kpis"><div><span>Budgets</span><b class="num">${eur0(totalB)}</b></div><div><span>Ø Einnahmen</span><b class="num">${eur0(avgInc)}</b></div><div><span>Rest geplant</span><b class="num">${avgInc && totalB ? eur0(avgInc - totalB) : '–'}</b></div></div></div>
  <p class="foot" style="margin:8px 16px 0">Fortschritt für ${esc(C.monthName(ym))}, Stand ${dmy(last)}. Ø = letzte ${full.length || 0} vollen Monate. Betrag eintippen, leer lassen = kein Budget.</p>
  <div class="btns" style="margin:14px 0"><button class="btn ghost sm" data-act="suggest">Aus Ø vorschlagen</button>${totalB ? '<button class="btn danger sm" data-act="clearbud">Alle löschen</button>' : ''}</div>
  <div class="group">${rows}</div>`;
}

function vRec() {
  if (!S.list.length) return vEmpty();
  const act = S.rec.filter(r => r.active && !r.income), inc = S.rec.filter(r => r.active && r.income), old = S.rec.filter(r => !r.active);
  const fix = act.reduce((a, r) => a + r.monthly, 0), incM = inc.reduce((a, r) => a + r.monthly, 0);
  const up = r => r.priceChange && r.priceChange.to > r.priceChange.from;
  const row = r => `<div class="rec"><div><div style="font-weight:600"><span class="dot" style="background:${cat(r.cat).color}"></span>${esc(r.name)}${up(r) ? `<span class="badge">teurer</span>` : ''}</div>
   <div class="foot">${esc(cat(r.cat).name)} · ${r.periodLabel} · ${r.active ? `nächste ca. ${dmy(r.nextDate)}` : `zuletzt ${dmy(r.lastDate)}`}</div>
   ${up(r) ? `<div class="foot" style="color:var(--tintText)">${eur(r.priceChange.from)} → ${eur(r.priceChange.to)} seit ${dmy(r.priceChange.date)}</div>` : ''}</div>
   <div style="text-align:right"><div class="num amt">${eur(r.lastAmount)}</div>${r.period !== 'monat' ? `<div class="foot num">${eur(r.monthly)}/Monat</div>` : ''}<button class="link" data-act="recign" data-k="${esc(r.key)}" style="min-height:30px;font-size:13px">Kein Vertrag</button></div></div>`;
  return `<h1>Verträge & Abos</h1>
  <section class="hero"><div class="lbl">Feste Kosten pro Monat</div><div class="big num">${eur0(fix)}</div>
   <div class="kpis" style="margin-top:16px"><div><span>pro Jahr</span><b class="num">${eur0(fix * 12)}</b></div><div><span>Verträge</span><b>${act.length}</b></div><div><span>Einnahmen fix</span><b class="num">${eur0(incM)}</b></div></div></section>
  <p class="foot" style="margin:6px 16px 0">Erkannt an regelmäßigen Abständen und gleichen Beträgen. Jahresbeiträge sind auf den Monat umgerechnet.</p>
  <div class="sec">Laufend</div>${act.length ? `<div class="group">${act.map(row).join('')}</div>` : '<p class="mute">Noch nichts erkannt. Dafür braucht es mindestens 3 Monate Umsätze.</p>'}
  ${inc.length ? `<div class="sec">Regelmäßige Einnahmen</div><div class="group">${inc.map(row).join('')}</div>` : ''}
  ${old.length ? `<details style="margin-top:18px"><summary class="sec" style="min-height:44px;display:flex;align-items:center;cursor:pointer">Beendet oder pausiert (${old.length})</summary><div class="group">${old.map(row).join('')}</div></details>` : ''}
  ${S.data.ignoredRec.length ? `<button class="link" data-act="recreset">${S.data.ignoredRec.length} ausgeblendete wieder anzeigen</button>` : ''}`;
}

function tipCard(t) {
  return `<div class="tip ${t.level}"><span class="ti" aria-hidden="true">${t.level === 'warn' ? '!' : t.level === 'good' ? '✓' : 'i'}</span><div><h3>${esc(t.title)}</h3><p>${esc(t.text)}</p>${t.link || t.txIds ? `<div class="acts">${t.link ? `<button class="link" data-act="go" data-v="${t.link}">Ansehen</button>` : ''}${t.txIds ? `<button class="link" data-act="tx" data-id="${esc(t.txIds[0])}">Umsatz öffnen</button>` : ''}</div>` : ''}</div></div>`;
}
function vTips() {
  if (!S.list.length) return vEmpty();
  return `<h1>Tipps</h1><p class="foot" style="margin:-6px 4px 14px">Berechnet aus deinen Umsätzen, direkt auf dem Gerät.</p>${S.tips.map(tipCard).join('') || '<p>Keine Auffälligkeiten.</p>'}`;
}

function vSettings() {
  const d = S.data, accs = Object.values(d.accounts);
  const framed = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
  return `<h1>Einstellungen</h1>
  ${framed ? `<div class="tip warn"><span class="ti" aria-hidden="true">!</span><div><h3>Vorschau-Modus</h3><p>Die App läuft gerade eingebettet. Hier kann der Browser gespeicherte Daten verwerfen. Für den Alltag die App selbst hosten und zum Home-Bildschirm hinzufügen (Anleitung unten), und regelmäßig ein Backup machen.</p></div></div>` : ''}
  <div class="set"><h3>Import</h3><p class="small mute">CSV-Exporte von ING und DKB (neues und altes Format) werden automatisch erkannt. Andere Banken gehen per Spaltenzuordnung.</p><div class="row" style="flex-wrap:wrap"><button class="btn" data-act="import">CSV importieren</button>${uncatGroups().length ? '<button class="btn ghost" data-act="sort">Einordnen</button>' : ''}${d.demo ? '<button class="btn ghost" data-act="cleardemo">Demo-Daten entfernen</button>' : (accs.length ? '' : '<button class="btn ghost" data-act="demo">Demo-Daten laden</button>')}</div></div>
  <div class="set"><h3>Was zählt als Einnahme</h3><p class="small mute">Nur was hier aktiv ist, zählt bei Einnahmen, Überschuss und Sparquote. Umbuchungen zwischen eigenen Konten zählen nie.</p>
   <div class="group" style="background:var(--fill);margin:8px 0">${cats().filter(c => c.kind === 'in' && c.id !== 'erstattung').map(c => `<label class="check" style="background:none"><input type="checkbox" data-incount="${esc(c.id)}" ${c.counts !== false ? 'checked' : ''}><span>${esc(c.name)}</span></label>`).join('')}</div>
   <div class="field"><label for="refundMode">Erstattungen & Gutschriften</label><select id="refundMode">${[['income', 'als Einnahme zählen'], ['offset', 'von den Ausgaben abziehen'], ['none', 'gar nicht zählen']].map(([v, l]) => `<option value="${v}" ${(d.refundMode || 'income') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
   <p class="foot">Geld von anderen für gemeinsame Kosten: beim Umsatz einer Ausgaben-Kategorie zuordnen (z. B. „Miete & Wohnen“). Dann verringert es diese Ausgabe.</p>
   ${uncatGroups(1).length ? `<button class="btn ghost sm" data-act="sort" style="margin-top:8px">${uncatGroups(1).length} unbekannte Eingänge prüfen</button>` : ''}</div>
  <div class="set"><h3>Budgetmonat</h3><p class="small mute">Ab welchem Tag zählt alles zum nächsten Monat? Stell es auf deinen Gehaltstag, dann ist das Gehalt das Budget des Monats, den es bezahlt.</p>
   <select id="monthStart" aria-label="Budgetmonat beginnt am">${[1, ...Array.from({ length: 14 }, (_, i) => i + 15)].map(n => `<option value="${n}" ${(d.monthStart || 1) === n ? 'selected' : ''}>${n === 1 ? 'Kalendermonat (1. bis Monatsende)' : `ab dem ${n}. (zählt zum Folgemonat)`}</option>`).join('')}</select>
   <p class="foot" style="margin-top:8px">Gehalt zählt sogar bis zu 7 Tage früher zum Folgemonat, falls es wegen Wochenende, Feiertag oder Weihnachten vorgezogen wird.</p></div>
  <div class="set"><h3>Konten</h3>${accs.map(a => `<div class="row" style="margin:10px 0"><div class="grow"><input data-accname="${esc(a.id)}" value="${esc(a.label || ((a.bank || '') + ' ' + (a.accountName || '')).trim())}" aria-label="Kontoname"><div class="small mute">${esc(a.bank || '')} ${a.iban ? '· ' + esc(a.iban.slice(0, 4) + ' … ' + a.iban.slice(-4)) : ''} · ${S.list.filter(t => t.accountId === a.id).length} Umsätze</div></div><button class="btn danger sm" data-act="delacc" data-id="${esc(a.id)}">Löschen</button></div>`).join('') || '<p class="mute small">Noch keine Konten.</p>'}</div>
  <div class="set"><h3>Eigene Kategorie-Regeln</h3><p class="small mute">Entstehen, wenn du bei einem Umsatz „Immer so einordnen“ wählst. Sie gehen vor die eingebauten Regeln.</p>${d.rules.map((r, i) => `<div class="row" style="padding:6px 0"><span class="grow"><b>${esc(r.match)}</b> → ${esc(cat(r.cat).name)}</span><button class="link small" data-act="delrule" data-i="${i}">Entfernen</button></div>`).join('') || '<p class="small mute">Noch keine.</p>'}</div>
  <div class="set"><h3>Eigene Kategorie anlegen</h3><div class="row"><input id="newcat" placeholder="z. B. Haustier" aria-label="Name der neuen Kategorie"><select id="newcatkind" style="width:auto" aria-label="Art"><option value="out">Ausgabe</option><option value="in">Einnahme</option></select><button class="btn sm" data-act="addcat">Anlegen</button></div>${(d.customCats || []).map(c => `<div class="row small" style="padding:6px 0"><span class="grow">${esc(c.name)}</span><button class="link small" data-act="delcat" data-id="${esc(c.id)}">Entfernen</button></div>`).join('')}</div>
  <div class="set"><h3>Verschlüsselung</h3><p class="small mute">${d.enc ? 'Aktiv. Deine Daten liegen mit AES-256 verschlüsselt im Gerätespeicher. Ohne Passwort kommt niemand ran, auch du nicht.' : 'Aus. Mit Passwort werden alle Daten verschlüsselt gespeichert (AES-256-GCM). Passwort vergessen = Daten weg, also Backup machen.'}</p><div class="row" style="flex-wrap:wrap"><button class="btn ${d.enc ? 'ghost' : ''} sm" data-act="setpw">${d.enc ? 'Passwort ändern' : 'Passwort festlegen'}</button>${d.enc ? '<button class="btn danger sm" data-act="rmpw">Verschlüsselung entfernen</button>' : ''}</div></div>
  <div class="set"><h3>Backup</h3><p class="small mute">Sicherung als JSON-Datei, zum Beispiel in die iCloud-Dateien. Damit ziehst du auch auf ein neues Gerät um.</p><div class="row" style="flex-wrap:wrap"><button class="btn ghost sm" data-act="export">Backup erstellen</button><button class="btn ghost sm" data-act="restore">Backup einspielen</button></div></div>
  <div class="set"><h3>Aufs iPhone holen</h3><p class="small">Die Seite in <b>Safari</b> öffnen → <b>Teilen</b> → <b>Zum Home-Bildschirm</b>. Dann startet sie wie eine App und funktioniert offline.</p><p class="small mute">Datenschutz: Diese App lädt nichts nach und sendet nichts. Kein Server, kein Tracking, keine Bank-Zugangsdaten. Umsätze kommen nur über die CSV-Dateien rein, die du selbst auswählst.</p></div>
  <div class="set" style="border:0"><button class="btn danger" data-act="wipe">Alle Daten löschen</button></div>`;
}

// ---------- Federn (Apple-Modell: Dämpfungsgrad + Response statt Dauer) ----------
const RM = matchMedia('(prefers-reduced-motion: reduce)');
function spring(from, to, { v = 0, damping = 1, response = 0.35, onUpdate, onDone }) {
  const w = 2 * Math.PI / response, k = w * w, c = 2 * damping * w;
  let x = from, vel = v, last = performance.now(), id = 0, stopped = false;
  const step = now => {
    if (stopped) return;
    const dt = Math.min(0.064, Math.max(0, (now - last) / 1000)); last = now;
    const n = Math.max(1, Math.ceil(dt / 0.004)), h = dt / n;
    for (let i = 0; i < n; i++) { vel += (-k * (x - to) - c * vel) * h; x += vel * h; }
    if (Math.abs(x - to) < 0.3 && Math.abs(vel) < 10) { stopped = true; onUpdate(to); if (onDone) onDone(); return; }
    onUpdate(x); id = requestAnimationFrame(step);
  };
  id = requestAnimationFrame(step);
  return { stop() { stopped = true; cancelAnimationFrame(id); }, get velocity() { return vel; } };
}
const project = (v, d = 0.998) => (v / 1000) * d / (1 - d);           // Apples Momentum-Projektion
const rubber = (o, dim, c = 0.55) => (o * dim * c) / (dim + c * Math.abs(o)); // Gummiband am Rand

// ---------- Sheet: von unten, ziehbar, jederzeit unterbrechbar ----------
const Sh = { y: 0, h: 600, anim: null, open: false };
function setSheetY(y) {
  Sh.y = y;
  $('#sheet').style.transform = `translateY(${y}px)`;
  const p = Math.max(0, Math.min(1, 1 - y / Sh.h));
  $('#scrim').style.opacity = p;
  $('#view').style.transform = p > 0.002 ? `scale(${(1 - 0.03 * p).toFixed(4)})` : '';
}
function sheet(html) {
  const el = $('#sheet'), visible = !el.classList.contains('hidden');
  if (Sh.anim) Sh.anim.stop();
  el.innerHTML = '<div class="grab" aria-hidden="true"></div>' + html;
  el.classList.remove('hidden'); $('#scrim').classList.remove('hidden');
  if (!visible) { $('#view').style.transformOrigin = `50% ${scrollY + innerHeight / 2}px`; el.scrollTop = 0; }
  Sh.open = true; Sh.h = el.offsetHeight || innerHeight;
  const from = visible ? Sh.y : Sh.h;
  const f = el.querySelector('[data-autofocus]');
  if (f) setTimeout(() => f.focus({ preventScroll: true }), 60); else { el.tabIndex = -1; el.focus({ preventScroll: true }); }
  if (RM.matches) { setSheetY(0); return; }
  setSheetY(from);
  Sh.anim = spring(from, 0, { damping: 1, response: 0.38, onUpdate: setSheetY });
}
function closeSheet(v = 0) {
  if (!Sh.open) return; Sh.open = false;
  if (Sh.anim) Sh.anim.stop();
  const done = () => { $('#sheet').classList.add('hidden'); $('#scrim').classList.add('hidden'); $('#sheet').innerHTML = ''; $('#view').style.transform = ''; };
  if (RM.matches) { setSheetY(Sh.h); done(); return; }
  Sh.anim = spring(Sh.y, Sh.h, { v, damping: 1, response: 0.3, onUpdate: setSheetY, onDone: done });
}
{
  let drag = null;
  document.addEventListener('pointerdown', e => {
    if (!Sh.open || !e.target.closest('.grab')) return;
    if (Sh.anim) Sh.anim.stop();               // greift das Sheet mitten in der Bewegung
    drag = { id: e.pointerId, y0: Sh.y, start: e.clientY, hist: [[e.timeStamp, e.clientY]] };
    e.target.setPointerCapture(e.pointerId);
  });
  document.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const y = drag.y0 + e.clientY - drag.start;
    setSheetY(y < 0 ? rubber(y, Sh.h) : y);   // 1:1, nach oben gedämpft
    drag.hist.push([e.timeStamp, e.clientY]); if (drag.hist.length > 8) drag.hist.shift();
  });
  const end = e => {
    if (!drag || e.pointerId !== drag.id) return;
    const b = drag.hist[drag.hist.length - 1], a = drag.hist.find(p => b[0] - p[0] <= 100) || b;
    const v = b[0] > a[0] ? (b[1] - a[1]) / ((b[0] - a[0]) / 1000) : 0;
    drag = null;
    if (Sh.y + project(v) > Sh.h * 0.45) closeSheet(v);
    else Sh.anim = spring(Sh.y, 0, { v, damping: Math.abs(v) > 300 ? 0.8 : 1, response: 0.3, onUpdate: setSheetY });
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
}

// ---------- Monat wischen (Übersicht) ----------
let heroAnim = null;
function heroX(el, x) { el.style.transform = Math.abs(x) > 0.05 ? `translateX(${x.toFixed(1)}px)` : ''; el.style.opacity = (1 - Math.min(0.55, Math.abs(x) / el.offsetWidth * 0.7)).toFixed(3); }
function neighbourMonth(d) { const ms = C.monthsRange(S.list), i = ms.indexOf(S.month) + d; return i >= 0 && i < ms.length ? ms[i] : null; }
// d = +1 nächster Monat (Karte fliegt nach links raus, neue kommt von rechts), d = -1 umgekehrt
function switchMonth(d, v = 0, fromX = 0) {
  const target = neighbourMonth(d); if (!target) return;
  const el = document.querySelector('#view .hero[data-swipe]');
  if (heroAnim) heroAnim.stop();
  if (!el || RM.matches) { S.month = target; render(true); return; }
  const w = el.offsetWidth, out = d > 0 ? -w : w;
  if (!v || Math.sign(v) !== Math.sign(out)) v = Math.sign(out) * 1400; // Pfeil-Tipp: Anschub in Laufrichtung
  let swapped = false;
  const a = heroAnim = spring(fromX, out, { v, damping: 1, response: 0.32, onUpdate: x => {
    heroX(el, x);
    if (swapped || Math.abs(x) < w * 0.42) return;
    swapped = true; const vel = a.velocity; a.stop();
    S.month = target; render(true);
    const n = document.querySelector('#view .hero[data-swipe]'); if (!n) return;
    const start = -Math.sign(out) * w * 0.42;                  // neue Karte setzt die Bewegung von der anderen Seite fort
    heroX(n, start);
    heroAnim = spring(start, 0, { v: vel, damping: 1, response: 0.34, onUpdate: x2 => heroX(n, x2) });
  } });
}
{
  let g = null;
  document.addEventListener('pointerdown', e => {
    const el = e.target.closest('#view .hero[data-swipe]'); if (!el || Sh.open) return;
    if (heroAnim) heroAnim.stop();                              // mitten in der Bewegung greifbar
    const cur = new DOMMatrixReadOnly(getComputedStyle(el).transform).m41 || 0;
    g = { id: e.pointerId, el, x0: e.clientX, y0: e.clientY, base: cur, mode: cur ? 'h' : null, hist: [[e.timeStamp, e.clientX]], x: cur };
    if (g.mode) el.setPointerCapture(e.pointerId);
  });
  document.addEventListener('pointermove', e => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
    if (!g.mode) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g = null; return; }   // vertikal = scrollen
      if (Math.abs(dx) < 10) return;
      g.mode = 'h'; g.x0 += Math.sign(dx) * 10; g.el.setPointerCapture(e.pointerId);
    }
    let x = g.base + e.clientX - g.x0;
    const w = g.el.offsetWidth;
    if (!neighbourMonth(x < 0 ? 1 : -1)) x = rubber(x, w);   // am Rand: Gummiband statt harter Stopp
    g.x = x; heroX(g.el, x);
    g.hist.push([e.timeStamp, e.clientX]); if (g.hist.length > 8) g.hist.shift();
  });
  const end = e => {
    if (!g || e.pointerId !== g.id) return;
    const s = g; g = null; if (s.mode !== 'h') return;
    const b = s.hist[s.hist.length - 1], a = s.hist.find(p => b[0] - p[0] <= 100) || b;
    const v = b[0] > a[0] ? (b[1] - a[1]) / ((b[0] - a[0]) / 1000) : 0;
    const w = s.el.offsetWidth, proj = s.x + project(v), d = proj < 0 ? 1 : -1;
    if (Math.abs(proj) > w * 0.33 && neighbourMonth(d) && Math.sign(s.x || proj) === Math.sign(proj)) switchMonth(d, v, s.x);
    else heroAnim = spring(s.x, 0, { v, damping: Math.abs(v) > 300 ? 0.8 : 1, response: 0.3, onUpdate: x => heroX(s.el, x) });
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
}

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3800); }
let pendingConfirm = null;
function ask(text, yes, label = 'Löschen') { pendingConfirm = yes; sheet(`<h3 style="margin:4px 4px 18px;font-size:19px;line-height:1.3">${esc(text)}</h3><div style="display:grid;gap:10px"><button class="btn danger" data-act="confirmyes">${esc(label)}</button><button class="btn ghost" data-act="close">Abbrechen</button></div>`); }

const explicitRule = (t, sign) => S.data.rules.some(r => r.match && C.merchantKey(t).includes(r.match) && (!r.sign || r.sign === sign));
// sign -1: Ausgaben in „Sonstiges“, sign 1: unbekannte Eingänge („Sonstige Einnahmen“ ohne eigene Regel)
function uncatGroups(sign = -1) {
  const g = {};
  for (const t of S.list) {
    if (t.manualCat || t.ignored) continue;
    if (sign < 0 ? !(t.amount < 0 && t.cat === 'sonstiges') : !(t.amount > 0 && t.cat === 'einnahmen' && !explicitRule(t, 1))) continue;
    const k = C.merchantKey(t);
    const x = g[k] || (g[k] = { key: k, name: t.counterparty || k, n: 0, sum: 0, purpose: t.purpose || '' });
    x.n++; x.sum += Math.abs(t.amount);
  }
  return Object.values(g).sort((a, b) => b.n - a.n || b.sum - a.sum);
}
function sortCta() {
  const o = uncatGroups(-1), i = uncatGroups(1); if (!o.length && !i.length) return '';
  const head = [i.length ? `${i.length} Eingänge prüfen` : '', o.length ? `${o.length} Händler ohne Kategorie` : ''].filter(Boolean).join(' · ');
  return `<button class="card sortcta press" data-act="sort"><span class="ti" aria-hidden="true">?</span><span><b>${head}</b><span class="foot" style="display:block">Einmal zuordnen, gilt dann immer.${i.length ? ' Bei Eingängen entscheidest du, was als Einnahme zählt.' : ''}</span></span>${chev(1)}</button>`;
}
function catOpts(sign, selected = '') {
  const o = c => `<option value="${esc(c.id)}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}${c.counts === false ? ' (zählt nicht)' : ''}</option>`;
  const all = cats();
  if (sign < 0) return all.filter(c => c.kind === 'out').map(o).join('') + `<optgroup label="Nicht zählen">${all.filter(c => c.kind === 'transfer').map(o).join('')}</optgroup>`;
  return `<optgroup label="Zählt als Einnahme">${all.filter(c => c.kind === 'in').map(o).join('')}</optgroup><optgroup label="Verringert eine Ausgabe">${all.filter(c => c.kind === 'out').map(o).join('')}</optgroup><optgroup label="Nicht zählen">${all.filter(c => c.kind === 'transfer').map(o).join('')}</optgroup>`;
}
function sortSheet() {
  const o = uncatGroups(-1).slice(0, 150), i = uncatGroups(1).slice(0, 80);
  if (!o.length && !i.length) { closeSheet(); toast('Alles eingeordnet.'); return; }
  const outOpts = '<option value="">Wählen</option>' + cats().filter(c => c.kind === 'out' && c.id !== 'sonstiges').map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  const row = (g, sign, opts) => `<div class="srow"><div><div class="cp">${esc(g.name)}</div><div class="foot">${g.n}× · ${sign > 0 ? '+' : ''}${eur(g.sum)}${g.purpose ? ' · ' + esc(g.purpose.slice(0, 36)) : ''}</div></div><select data-sortmk="${esc(g.key)}" data-sign="${sign}" data-name="${esc(g.name)}" aria-label="Zuordnung für ${esc(g.name)}">${opts}</select></div>`;
  sheet(`<h3 style="font-size:20px">Einordnen</h3><p class="foot" id="sortinfo" style="margin:4px 4px 0">${i.length + o.length} offen, die häufigsten zuerst. Die Wahl gilt für alle bisherigen und künftigen Umsätze dieses Absenders bzw. Händlers.</p>
   ${i.length ? `<div class="sec" style="margin-left:4px">Eingänge: Was zählt als Einnahme?</div><p class="foot" style="margin:0 4px 8px">Geld von anderen für gemeinsame Kosten am besten der passenden Ausgabe zuordnen, z. B. „Miete & Wohnen“. Dann sinkt diese Ausgabe, statt dass es als Einnahme zählt.</p><div class="group">${i.map(g => row(g, 1, '<option value="">Wählen</option>' + catOpts(1))).join('')}</div>` : ''}
   ${o.length ? `<div class="sec" style="margin-left:4px">Ausgaben in „Sonstiges“</div><div class="group">${o.map(g => row(g, -1, outOpts)).join('')}</div>` : ''}
   <div style="display:grid;gap:8px;margin-top:16px"><button class="btn ghost" data-act="copynames">Namen kopieren</button><p class="foot" style="margin:0 4px">Kopiert nur die Namen, keine Beträge. Schick sie mir, dann baue ich passende Regeln fest in die App ein.</p></div>`);
}

function txSheet(id) {
  const t = S.data.tx[id]; if (!t) return;
  const mk = C.merchantKey(t);
  sheet(`<div class="sheethead"><div class="grow"><h3 style="font-size:20px;line-height:1.25">${esc(t.counterparty || 'Ohne Namen')}</h3><div class="foot">${esc(longDay(t.date))} · ${esc(accName(t.accountId))}</div></div><div class="amt">${signed(t.amount)}</div></div>
   ${t.purpose || t.type || t.iban || t.creditorId ? `<dl class="kv">${t.purpose ? `<dt>Zweck</dt><dd>${esc(t.purpose)}</dd>` : ''}${t.type ? `<dt>Art</dt><dd>${esc(t.type)}</dd>` : ''}${t.iban ? `<dt>IBAN</dt><dd>${esc(t.iban)}</dd>` : ''}${t.creditorId ? `<dt>Gläubiger-ID</dt><dd>${esc(t.creditorId)}</dd>` : ''}${t.mandate ? `<dt>Mandat</dt><dd>${esc(t.mandate)}</dd>` : ''}</dl>` : ''}
   <div class="field"><label for="tcat">Kategorie</label><select id="tcat">${catOpts(t.amount > 0 ? 1 : -1, t.cat)}</select>${t.amount > 0 ? '<span class="foot" style="margin:2px 4px 0">Eingang einer Ausgabe zuordnen (z. B. Anteil an Miete oder Einkauf) = verringert diese Ausgabe statt als Einnahme zu zählen.</span>' : ''}</div>
   <div class="group" style="margin:14px 0"><label class="check"><input type="checkbox" id="trule"><span>Immer so einordnen für <b>${esc(mk)}</b></span></label><label class="check"><input type="checkbox" id="tign" ${t.ignored ? 'checked' : ''}><span>Aus Auswertungen ausschließen</span></label></div>
   <div class="field"><label for="tnote">Notiz</label><textarea id="tnote" rows="2">${esc(t.note || '')}</textarea></div>
   <div style="display:grid;gap:10px;margin-top:16px"><button class="btn" data-act="txsave" data-id="${esc(id)}">Sichern</button>${t.manualCat ? `<button class="btn ghost" data-act="txauto" data-id="${esc(id)}">Wieder automatisch einordnen</button>` : ''}</div>`);
}

// ---------- Import ----------
async function readFile(f) { return C.decodeBytes(new Uint8Array(await f.arrayBuffer())); }
let mapCtx = null;
async function handleFiles(files, report = []) {
  for (const f of files) {
    let text; try { text = await readFile(f); } catch (e) { report.push(`${f.name}: nicht lesbar`); continue; }
    const p = C.parseBankCSV(text, f.name);
    if (!p.ok) { mapCtx = { text, name: f.name, p, rest: [...files].slice([...files].indexOf(f) + 1), report }; return mapSheet(); }
    report.push(commit(p, f.name));
  }
  finishImport(report);
}
function finishImport(report) {
  recompute(); save(); go(S.view === 'einstellungen' ? 'uebersicht' : S.view);
  if (report.length) sheet(`<h3>Import abgeschlossen</h3>${report.map(r => `<p>${esc(r)}</p>`).join('')}<div style="display:grid;margin-top:14px"><button class="btn" data-act="close">Fertig</button></div>`);
}
function mapSheet() {
  const { p, name } = mapCtx, hdr = p.header || [];
  const opts = sel => `<option value="">–</option>` + hdr.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h || 'Spalte ' + (i + 1))}</option>`).join('');
  const guess = C.mapColumns(hdr);
  sheet(`<h3>Spalten zuordnen</h3><p class="small mute">${esc(name)}: ${esc(p.reason)} Wähle, welche Spalte was enthält.</p>
  <div class="field"><label for="mrow">Kopfzeile ist Zeile</label><input id="mrow" inputmode="numeric" value="${(p.headerRow || 0) + 1}"></div>
  ${[['date', 'Datum *'], ['amount', 'Betrag *'], ['counterparty', 'Empfänger / Auftraggeber'], ['purpose', 'Verwendungszweck']].map(([k, l]) => `<div class="field"><label for="m_${k}">${l}</label><select id="m_${k}">${opts(guess[k])}</select></div>`).join('')}
  <div class="row" style="flex-wrap:wrap"><button class="btn" data-act="mapok">Importieren</button><button class="btn ghost" data-act="mapreload">Kopfzeile neu laden</button><button class="btn ghost" data-act="close">Abbrechen</button></div>`);
}
function commit(p, filename, isDemo = false) {
  const d = S.data;
  if (d.demo && !isDemo) { d.accounts = {}; d.tx = {}; d.demo = false; d.ignoredRec = []; }
  const key = p.iban || `${p.bank || 'Bank'}|${p.accountName || ''}|${filename.replace(/[\d_-]+|\.csv$/gi, '')}`;
  const id = 'acc-' + C.hash(key).slice(0, 10);
  const acc = d.accounts[id] || (d.accounts[id] = { id, bank: p.bank, accountName: p.accountName || 'Konto', iban: p.iban || '', label: '' });
  const lastTx = p.transactions.reduce((m, t) => t.date > m ? t.date : m, '');
  if (p.balance != null && !isNaN(p.balance)) { const bd = p.balanceDate || lastTx; if (!acc.balanceDate || bd >= acc.balanceDate) { acc.balance = p.balance; acc.balanceDate = bd; } }
  if (p.holder) { const h = C.norm(p.holder); if (!d.holders.includes(h)) d.holders.push(h); }
  C.assignIds(id, p.transactions);
  let added = 0, dup = 0;
  for (const t of p.transactions) { if (d.tx[t.id]) { dup++; continue; } d.tx[t.id] = { ...t, manualCat: null, note: '', ignored: false }; added++; }
  return `${p.bank || 'Konto'} ${acc.accountName || ''}: ${added} neu${dup ? `, ${dup} schon vorhanden` : ''}${p.pending ? `, ${p.pending} vorgemerkte übersprungen` : ''}${p.bad ? `, ${p.bad} Zeilen ohne Datum/Betrag` : ''}.`;
}
function loadDemo() {
  const d = S.data = blank(); d.demo = true;
  const end = todayIso();
  for (const x of C.demoData(end)) {
    const p = { ...x.acc, transactions: x.txs, balance: x.acc.bank === 'ING' ? 3182.44 : 1240.17, balanceDate: end, pending: 0, bad: 0 };
    commit(p, x.acc.bank + '.csv', true);
  }
  d.holders = ['MAX MUSTER'];
  d.budgets = { lebensmittel: 250, restaurant: 100, shopping: 150 };
  recompute(); save(); go('uebersicht'); toast('Demo-Daten geladen: ein Jahr ING + DKB, frei erfunden.');
}

// ---------- Backup ----------
function exportBackup() {
  const json = JSON.stringify({ app: 'kassensturz', exported: new Date().toISOString(), data: { ...S.data, enc: false } });
  const name = `kassensturz-backup-${todayIso()}.json`;
  let url = '';
  try { url = URL.createObjectURL(new Blob([json], { type: 'application/json' })); } catch (e) {}
  sheet(`<h3>Backup erstellen</h3><p class="small mute">Enthält alle Umsätze unverschlüsselt. Sicher ablegen.</p>
   <div class="row" style="flex-wrap:wrap;margin:12px 0">${url ? `<a class="btn" href="${url}" download="${name}">Als Datei speichern</a>` : ''}<button class="btn ghost" data-act="copyjson">In Zwischenablage kopieren</button></div>
   <p class="small mute">Falls Speichern nicht klappt (z. B. in der eingebetteten Vorschau): kopieren und in eine Notiz oder Datei einfügen.</p><textarea id="bjson" rows="3" readonly>${esc(json.length > 200000 ? json.slice(0, 200) + ' …' : json)}</textarea><button class="btn ghost" data-act="close" style="margin-top:12px">Schließen</button>`);
  S._json = json;
}
async function restoreBackup(f) {
  try {
    const o = JSON.parse(await readFile(f));
    const d = o.data || o;
    if (!d || typeof d.tx !== 'object' || typeof d.accounts !== 'object') throw new Error();
    ask(`Backup vom ${o.exported ? dmy(o.exported.slice(0, 10)) : '?'} mit ${Object.keys(d.tx).length} Umsätzen einspielen? Aktuelle Daten werden ersetzt.`, () => {
      const enc = S.data.enc; S.data = Object.assign(blank(), d, { enc }); recompute(); save(); go('uebersicht'); toast('Backup eingespielt.');
    }, 'Einspielen');
  } catch (e) { toast('Das ist keine gültige Kassensturz-Backup-Datei.'); }
}

// ---------- Passwort ----------
function pwSheet() {
  sheet(`<h3>${S.data.enc ? 'Neues Passwort' : 'Passwort festlegen'}</h3><p class="small mute">Mindestens 8 Zeichen. Es gibt keine Wiederherstellung.</p>
  <div class="field"><label for="pw1">Passwort</label><input type="password" id="pw1" autocomplete="new-password" data-autofocus></div>
  <div class="field"><label for="pw2">Wiederholen</label><input type="password" id="pw2" autocomplete="new-password"></div>
  <div class="row"><button class="btn" data-act="pwok">Verschlüsseln</button><button class="btn ghost" data-act="close">Abbrechen</button></div>`);
}

// ---------- Events ----------
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const a = el.dataset.act, d = S.data;
  if (a === 'go') { closeSheet(); go(el.dataset.v); }
  else if (a === 'import') $('#fileCsv').click();
  else if (a === 'restore') $('#fileBackup').click();
  else if (a === 'demo') loadDemo();
  else if (a === 'cleardemo') ask('Demo-Daten entfernen?', () => { S.data = blank(); recompute(); save(); go('uebersicht'); });
  else if (a === 'month') switchMonth(+el.dataset.d);
  else if (a === 'setmonth') { S.month = el.dataset.m; render(true); }
  else if (a === 'filtercat') { S.f = { q: '', acc: '', cat: el.dataset.c, month: S.month }; S.limit = 150; go('umsaetze'); }
  else if (a === 'clearf') { S.f = { q: '', acc: '', cat: '', month: '' }; render(); }
  else if (a === 'more') { S.limit += 150; const y = scrollY; render(); scrollTo(0, y); }
  else if (a === 'tx') txSheet(el.dataset.id);
  else if (a === 'sort') sortSheet();
  else if (a === 'copynames') { const names = uncatGroups(1).concat(uncatGroups(-1)).map(g => g.name).join('\n'); try { await navigator.clipboard.writeText(names); toast('Händlernamen kopiert.'); } catch (err) { toast('Kopieren blockiert. Bitte Namen aus der Liste abschreiben.'); } }
  else if (a === 'close') closeSheet();
  else if (a === 'confirmyes') { const f = pendingConfirm; pendingConfirm = null; closeSheet(); if (f) f(); }
  else if (a === 'txsave' || a === 'txauto') {
    const t = d.tx[el.dataset.id], c = $('#tcat').value;
    if (a === 'txauto') t.manualCat = null;
    else {
      if ($('#trule').checked) {
        const mk = C.merchantKey(t);
        d.rules = d.rules.filter(r => r.match !== mk); d.rules.unshift({ match: mk, cat: c });
        // Regel greift für alle ohne manuelle Einzelzuordnung
        t.manualCat = null;
      } else if (c !== t.cat) t.manualCat = c;
      t.ignored = $('#tign').checked; t.note = $('#tnote').value.trim();
    }
    closeSheet(); const y = scrollY; recompute(); save(); render(); scrollTo(0, y); toast('Gespeichert.');
  }
  else if (a === 'suggest') {
    const full = C.completeMonths(S.list).slice(-3); if (!full.length) return toast('Dafür braucht es mindestens einen vollen Monat.');
    const avg = {}; full.forEach(m => { for (const [c, v] of Object.entries(C.monthStats(S.list, m, cats()).byCat)) avg[c] = (avg[c] || 0) + v / full.length; });
    for (const [c, v] of Object.entries(avg)) if (v >= 10 && !d.budgets[c] && c !== 'sparen') d.budgets[c] = Math.ceil(v / 10) * 10;
    recompute(); save(); render(); toast('Budgets aus dem Durchschnitt gesetzt. Senk sie dort, wo du sparen willst.');
  }
  else if (a === 'clearbud') ask('Alle Budgets löschen?', () => { d.budgets = {}; recompute(); save(); render(); });
  else if (a === 'recign') { d.ignoredRec.push(el.dataset.k); recompute(); save(); render(); }
  else if (a === 'recreset') { d.ignoredRec = []; recompute(); save(); render(); }
  else if (a === 'delacc') ask(`Konto „${accName(el.dataset.id)}“ mit allen Umsätzen löschen?`, () => { const id = el.dataset.id; delete d.accounts[id]; for (const k of Object.keys(d.tx)) if (d.tx[k].accountId === id) delete d.tx[k]; recompute(); save(); render(); });
  else if (a === 'delrule') { d.rules.splice(+el.dataset.i, 1); recompute(); save(); render(); }
  else if (a === 'addcat') { const n = $('#newcat').value.trim(); if (!n) return; const pal = ['#a05195', '#2a9d8f', '#e76f51', '#457b9d', '#8d6e63']; d.customCats.push({ id: 'c-' + C.hash(n + Date.now()).slice(0, 8), name: n, kind: $('#newcatkind').value, color: pal[d.customCats.length % pal.length] }); recompute(); save(); render(); toast(`Kategorie „${n}“ angelegt.`); }
  else if (a === 'delcat') { const id = el.dataset.id; d.customCats = d.customCats.filter(c => c.id !== id); for (const t of Object.values(d.tx)) if (t.manualCat === id) t.manualCat = null; d.rules = d.rules.filter(r => r.cat !== id); delete d.budgets[id]; recompute(); save(); render(); }
  else if (a === 'export') exportBackup();
  else if (a === 'copyjson') { try { await navigator.clipboard.writeText(S._json); toast('Backup in die Zwischenablage kopiert.'); } catch (err) { const ta = $('#bjson'); ta.value = S._json; ta.select(); toast('Kopieren blockiert. Text ist markiert, bitte manuell kopieren.'); } }
  else if (a === 'setpw') pwSheet();
  else if (a === 'pwok') {
    const p1 = $('#pw1').value, p2 = $('#pw2').value;
    if (p1.length < 8) return toast('Mindestens 8 Zeichen.');
    if (p1 !== p2) return toast('Passwörter stimmen nicht überein.');
    try { S.salt = crypto.getRandomValues(new Uint8Array(16)); S.key = await deriveKey(p1, S.salt); d.enc = true; save(); closeSheet(); render(); toast('Verschlüsselung aktiv.'); }
    catch (err) { toast('Verschlüsselung wird von diesem Browser hier nicht unterstützt.'); }
  }
  else if (a === 'rmpw') ask('Verschlüsselung entfernen? Daten liegen danach unverschlüsselt im Gerätespeicher.', () => { d.enc = false; S.key = null; save(); render(); }, 'Entfernen');
  else if (a === 'wipe') ask('Wirklich alle Umsätze, Konten, Regeln und Budgets löschen?', async () => { S.data = blank(); S.key = null; await Store.put({ enc: false, data: S.data }); recompute(); go('uebersicht'); toast('Alles gelöscht.'); });
  else if (a === 'mapreload') { const r = Math.max(1, +$('#mrow').value || 1) - 1; mapCtx.p.headerRow = r; mapCtx.p.header = mapCtx.p.rows[r] || []; mapSheet(); }
  else if (a === 'mapok') {
    const map = {}; for (const k of ['date', 'amount', 'counterparty', 'purpose']) { const v = $('#m_' + k).value; if (v !== '') map[k] = +v; }
    if (map.date == null || map.amount == null) return toast('Datum und Betrag sind Pflicht.');
    const p = C.parseBankCSV(mapCtx.text, mapCtx.name, { headerRow: Math.max(1, +$('#mrow').value || 1) - 1, map });
    const { report, rest } = mapCtx; report.push(commit(p, mapCtx.name)); mapCtx = null; closeSheet();
    if (rest.length) await handleFiles(rest, report); else finishImport(report);
  }
});
$('#scrim').addEventListener('click', () => closeSheet());
function topState() { $('#top').classList.toggle('scrolled', scrollY > 34); }
addEventListener('scroll', topState, { passive: true });
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); });
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'fq') { S.f.q = t.value; S.limit = 150; clearTimeout(S._qt); S._qt = setTimeout(() => { const pos = t.selectionStart; render(); const n = $('#fq'); n.focus(); n.setSelectionRange(pos, pos); }, 250); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'facc' || t.id === 'fcat' || t.id === 'fmonth') { S.f[t.id.slice(1)] = t.value; S.limit = 150; render(); }
  else if (t.id === 'monthStart') { S.data.monthStart = +t.value; S.month = null; recompute(); save(); render(true); toast(+t.value > 1 ? `Monat beginnt jetzt am ${t.value}.` : 'Kalendermonat aktiv.'); }
  else if (t.dataset.incount) { (S.data.incomeCounts || (S.data.incomeCounts = {}))[t.dataset.incount] = t.checked; recompute(); save(); render(true); toast(t.checked ? 'Zählt als Einnahme.' : 'Zählt nicht mehr als Einnahme.'); }
  else if (t.id === 'refundMode') { S.data.refundMode = t.value; recompute(); save(); render(true); }
  else if (t.dataset.sortmk && t.value) {
    const mk = t.dataset.sortmk, c = t.value, sign = +t.dataset.sign || 0;
    S.data.rules = S.data.rules.filter(r => !(r.match === mk && (r.sign || 0) === sign)); S.data.rules.unshift({ match: mk, cat: c, sign });
    recompute(); save(); render(true);
    const row = t.closest('.srow'); row.style.transition = 'opacity .25s, transform .25s'; row.style.opacity = '0'; row.style.transform = 'translateX(24px)';
    setTimeout(() => { row.remove(); if (!document.querySelector('#sheet .srow')) { closeSheet(); toast('Alles eingeordnet.'); } }, 260);
    const left = uncatGroups(-1).length + uncatGroups(1).length; const info = $('#sortinfo'); if (info) info.textContent = `Noch ${left} offen. Die Wahl gilt für alle bisherigen und künftigen Umsätze dieses Absenders bzw. Händlers.`;
    const k = cat(c); toast(`${t.dataset.name} → ${k.name}${sign > 0 && k.kind === 'out' ? ' (verringert Ausgabe)' : ''}`);
  }
  else if (t.dataset.bud) { const v = C.parseAmount(t.value); if (!t.value.trim() || isNaN(v) || v <= 0) delete S.data.budgets[t.dataset.bud]; else S.data.budgets[t.dataset.bud] = Math.round(v * 100) / 100; const y = scrollY; recompute(); save(); render(); scrollTo(0, y); }
  else if (t.dataset.accname) { const a = S.data.accounts[t.dataset.accname]; if (a) { a.label = t.value.trim(); save(); recompute(); } }
  else if (t.id === 'fileCsv' && t.files.length) { handleFiles([...t.files]); t.value = ''; }
  else if (t.id === 'fileBackup' && t.files[0]) { restoreBackup(t.files[0]); t.value = ''; }
});
window.addEventListener('hashchange', () => { const v = location.hash.slice(1); if (VIEWS.includes(v) && v !== S.view) { S.view = v; render(); } });

$('#lockForm').addEventListener('submit', async e => {
  e.preventDefault();
  try { S.data = Object.assign(blank(), await decrypt(S._locked, $('#lockPw').value)); S.data.enc = true; $('#lock').classList.add('hidden'); $('#lockPw').value = ''; boot2(); }
  catch (err) { $('#lockErr').textContent = 'Falsches Passwort.'; }
});

function boot2() { recompute(); const v = location.hash.slice(1); go(VIEWS.includes(v) ? v : 'uebersicht'); }
async function boot() {
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {}
  let rec = null; try { rec = await Store.get(); } catch (e) {}
  if (rec && rec.enc) { S._locked = rec; $('#lock').classList.remove('hidden'); setTimeout(() => $('#lockPw').focus(), 50); return; }
  if (rec && rec.data) S.data = Object.assign(blank(), rec.data);
  boot2();
}
try { if ('serviceWorker' in navigator && location.protocol === 'https:' && window.self === window.top) navigator.serviceWorker.register('sw.js').catch(() => {}); } catch (e) {}
boot();
}
