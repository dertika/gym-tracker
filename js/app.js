import * as db from './db.js';
import { Scanner, decodeImageFile } from './scanner.js';
import * as st from './stats.js';
import * as watch from './watch.js';
import * as sync from './sync.js';
import * as L from './load.js';
import * as T from './templates.js';

const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const backBtn = document.getElementById('back');
let cleanup = null;
// Wird ein Gerät aus einem Split geöffnet, führen Zurück und „Training speichern“ wieder dorthin.
let returnSplit = null;

// ---------- Helfer ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fmtNum = (n) => (Number.isFinite(n) ? n.toLocaleString('de-DE', { maximumFractionDigits: 2 }) : '–');

const fmtDate = (iso) =>
  st.parseDate(iso).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: '2-digit' });

// Wie viele Tage seit einem Datum vergangen sind: „heute“, „gestern“, „vor 5 Tagen“.
function fmtAgo(iso) {
  const days = Math.round((st.parseDate(todayIso()) - st.parseDate(iso)) / 86400000);
  if (days <= 0) return 'heute';
  if (days === 1) return 'gestern';
  return `vor ${days} Tagen`;
}

const parseNum = (v) => {
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

const todayIso = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
};

function toast(msg, ms = 2200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), ms);
}

// Diagramm-Elemente mit data-tip zeigen ihren Wert beim Antippen (Touch hat kein Hover).
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-tip]');
  if (el) toast(el.dataset.tip, 3000);
});

function setHeader(title, back) {
  titleEl.textContent = title;
  backBtn.hidden = !back;
  backBtn.onclick = back ? () => (location.hash = back) : null;
}

const go = (hash) => (location.hash = hash);

// Trainingspläne gruppieren Splits (z. B. „3er-Split“, „2er-Split“). Splits ohne Plan bilden die Gruppe ''.
// Ein Split kann in mehreren Plänen stehen (`plans`); ältere Splits haben nur `plan` (Text).
const splitPlans = (sp) =>
  [...new Set((Array.isArray(sp.plans) ? sp.plans : [sp.plan]).map((x) => String(x ?? '').trim()).filter(Boolean))];
const inPlan = (sp, plan) => (plan ? splitPlans(sp).includes(plan) : !splitPlans(sp).length);
function plansOf(splits) {
  const named = [...new Set(splits.flatMap(splitPlans))].sort((a, b) => a.localeCompare(b, 'de'));
  return splits.some((sp) => !splitPlans(sp).length) ? [...named, ''] : named;
}
// Aktiver Plan (pro Gerät gemerkt); fällt auf den ersten vorhandenen zurück.
function activePlan(splits) {
  const plans = plansOf(splits);
  const saved = pref.get('plan');
  return plans.includes(saved ?? '') ? saved ?? '' : plans[0] ?? '';
}

// Kleine Merk-Werte pro Gerät (z. B. gewählter Filter). Darf fehlen, z. B. im privaten Modus.
const pref = {
  get(key) {
    try {
      return localStorage.getItem(`gt-${key}`);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      if (value === null) localStorage.removeItem(`gt-${key}`);
      else localStorage.setItem(`gt-${key}`, value);
    } catch {}
  },
};

function setsSummary(sets, load = KG) {
  return sets.map((s) => (load.hasWeight ? `${fmtNum(s.reps)}×${load.short(s.weight)}` : `${fmtNum(s.reps)} Wdh.`)).join(' · ');
}

const maxWeight = st.sessionMaxWeight;
const volume = st.sessionVolume;

const fmtPct = (p) => (p === null ? '–' : `${p > 0 ? '+' : p < 0 ? '−' : '±'}${fmtNum(Math.abs(Math.round(p)))} %`);
const fmtKg = (n) => `${fmtNum(Math.round(n * 10) / 10)} kg`;
const fmtVol = (n) => (n >= 10000 ? `${fmtNum(Math.round(n / 100) / 10)} t` : `${fmtNum(Math.round(n))} kg`);

// Belastungsart eines Geräts bzw. einer Übung (siehe js/load.js) mit allem, was Eingabe und Anzeige brauchen.
//   fmt(w)       Anzeige eines gespeicherten Werts, z. B. „40 kg“, „Stufe 7“, „2 × 12,5 kg“
//   short(w)     Kurzform für Satzlisten, z. B. „40“, „St. 7“, „2×12,5“
//   unit         Beschriftung des Eingabefelds; toInput/fromInput rechnen zwischen Feld und gespeichertem Wert
const r1 = (n) => fmtNum(Math.round(n * 100) / 100);
const KG = {
  type: 'kg', mode: 'kg', hasWeight: true, level: false, unit: 'kg', step: 2.5, min: 0, max: Infinity,
  fmt: fmtKg, short: (w) => r1(w), toInput: (w) => w, fromInput: (v) => v,
};
function loadOf(m) {
  const type = L.loadType(m);
  if (type === 'level') {
    const max = Math.max(1, Math.round(m.load.max) || 12);
    return { ...KG, type, mode: 'level', level: true, unit: 'Stufe', step: 1, min: 1, max, fmt: (v) => `Stufe ${r1(v)}`, short: (v) => `St. ${r1(v)}` };
  }
  if (type === 'dumbbell') {
    return { ...KG, type, unit: 'kg/Hand', step: 1, fmt: (v) => `2 × ${fmtKg(v)}`, short: (v) => `2×${r1(v)}` };
  }
  if (type === 'barbell') {
    const bar = L.barWeight(m);
    return {
      ...KG, type, bar, unit: 'kg/Seite', step: 1.25,
      toInput: (w) => Math.max(0, (w - bar) / 2),
      fromInput: (v) => bar + 2 * v,
    };
  }
  if (type === 'bodyweight') {
    return { ...KG, type, mode: 'reps', hasWeight: false, unit: '', step: 0, fmt: (v) => `${fmtNum(v)} Wdh.`, short: () => '' };
  }
  if (type === 'assist') {
    // Gewicht unterstützt (z. B. Assist Chin): weniger ist besser.
    return { ...KG, type, mode: 'assist', lowerIsBetter: true, unit: 'kg Hilfe', fmt: (v) => `${fmtKg(v)} Hilfe` };
  }
  return KG;
}
// Bester Wert eines Trainings für Listen: höchstes Gewicht/Stufe bzw. meiste Wdh. bei Körpergewicht.
const bestOf = (load, s) =>
  load.lowerIsBetter ? load.fmt(st.sessionMinWeight(s) ?? 0) : load.hasWeight ? load.fmt(maxWeight(s)) : load.fmt(st.sessionMaxReps(s));
// Volumen in kg je nach Typ (Kurzhanteln ×2, Stufe/Körpergewicht 0).
const volumeOfMachine = (m) => (s) => st.sessionVolume(s) * L.volumeFactor(m);
const progressMetric = (load) =>
  load.lowerIsBetter ? st.sessionMinWeight : load.level ? st.sessionMaxWeight : load.mode === 'reps' ? st.sessionMaxReps : st.sessionBestE1rm;
const progressOf = (sessions, load) => st.progress(sessions, progressMetric(load), { lowerIsBetter: !!load.lowerIsBetter });
const progressLabel = (load) => ({ level: 'Stufe', reps: 'Wdh.', assist: 'Weniger Hilfe' })[load.mode] ?? '1RM';

// ---------- Router ----------

const routes = [
  [/^#?\/?$/, home],
  [/^#\/scan$/, scan],
  [/^#\/new\?free=1$/, () => editMachine(null, '', { free: true })],
  [/^#\/new\?also=(.*)$/, (qr) => editMachine(null, decodeURIComponent(qr), { shared: true })],
  [/^#\/pick\?qr=(.*)$/, (qr) => pickByQr(decodeURIComponent(qr))],
  [/^#\/new(?:\?qr=(.*))?$/, (qr) => editMachine(null, qr ? decodeURIComponent(qr) : '')],
  [/^#\/m\/([^/]+)$/, machineDetail],
  [/^#\/m\/([^/]+)\/edit$/, (id) => editMachine(id)],
  [/^#\/m\/([^/]+)\/log(?:\/([^/]+))?$/, logSession],
  [/^#\/settings$/, settings],
  [/^#\/stats$/, statsView],
  [/^#\/inbox(?:\?data=(.*))?$/, (data) => inbox(data ? decodeURIComponent(data) : '')],
  [/^#\/watch-help$/, watchHelp],
  [/^#\/split\/new$/, () => editSplit(null)],
  [/^#\/templates$/, templateList],
  [/^#\/templates\/([^/]+)$/, templateApply],
  [/^#\/split\/([^/]+)$/, splitView],
  [/^#\/split\/([^/]+)\/edit$/, (id) => editSplit(id)],
];

async function render() {
  if (cleanup) {
    cleanup();
    cleanup = null;
  }
  window.scrollTo(0, 0);
  const hash = location.hash || '#/';
  for (const [re, fn] of routes) {
    const m = hash.match(re);
    if (m) {
      try {
        await fn(...m.slice(1));
      } catch (e) {
        console.error(e);
        view.innerHTML = `<p class="empty">Fehler: ${esc(e.message)}</p>`;
      }
      return;
    }
  }
  go('#/');
}

window.addEventListener('hashchange', render);

// ---------- Start ----------

async function home() {
  setHeader('Gym Tracker');
  returnSplit = null;
  const machines = await db.getMachines();
  const sessions = await db.getAllSessions();
  const splits = await db.getSplits();
  const plans = plansOf(splits);
  const plan = activePlan(splits);
  const today = todayIso();
  const doneToday = new Set(sessions.filter((s) => s.date === today).map((s) => s.machineId));
  const last = {};
  sessions.forEach((s) => {
    if (!last[s.machineId] || s.date > last[s.machineId].date) last[s.machineId] = s;
  });
  const categories = watch.allCategories(machines);
  let activeCat = pref.get('category') || '';
  if (!categories.includes(activeCat)) activeCat = '';

  view.innerHTML = `
    <a class="btn primary big" href="#/scan">
      <span class="btn-icon">⌗</span> Gerät scannen
    </a>
    ${
      splits.length
        ? `<section class="splits">
            <h2 class="section-title">Splits${plans.length > 1 || plan ? ` · ${esc(plan || 'Ohne Plan')}` : ''}</h2>
            ${
              plans.length > 1
                ? `<div class="chips" id="plan-filter" role="group" aria-label="Trainingsplan">
                    ${plans.map((pl) => `<button type="button" class="chip" data-plan="${esc(pl)}" aria-pressed="${pl === plan}">${pl ? esc(pl) : 'Ohne Plan'}</button>`).join('')}
                  </div>`
                : ''
            }
            <ul class="list">
              ${splits
                .filter((sp) => inPlan(sp, plan))
                .map((sp) => {
                  const list = watch.splitSlots(sp, machines);
                  const doneN = list.filter((slot) => slot.some((m) => doneToday.has(m.id))).length;
                  const lastDate = sessions.filter((s) => sp.machineIds.includes(s.machineId)).reduce((a, s) => (s.date > a ? s.date : a), '');
                  return `<li><a href="#/split/${sp.id}">
                    <div class="li-main"><strong>${esc(sp.name)}</strong><small>${list.length} ${list.length === 1 ? 'Übung' : 'Übungen'}${lastDate ? ` · zuletzt ${fmtDate(lastDate)} (${fmtAgo(lastDate)})` : ''}</small></div>
                    <div class="li-side">${doneN ? `<span class="${doneN === list.length ? 'up' : ''}">${doneN}/${list.length} ✓</span><small>heute</small>` : ''}</div>
                  </a></li>`;
                })
                .join('')}
            </ul>
            <div class="row">
              <a class="btn ghost small" href="#/split/new">+ Split anlegen</a>
              <a class="btn ghost small" href="#/templates">Vorlagen</a>
            </div>
            ${!plan ? `<button type="button" class="btn ghost small" id="assign-plan">Diese Splits einem Trainingsplan zuordnen …</button>` : ''}
          </section>`
        : ''
    }
    ${
      categories.length
        ? `<div class="chips" id="cat-filter" role="group" aria-label="Kategorie">
            ${['', ...categories].map((c) => `<button type="button" class="chip" data-cat="${esc(c)}" aria-pressed="${c === activeCat}">${c ? esc(c) : 'Alle'}</button>`).join('')}
          </div>`
        : ''
    }
    ${machines.length > 3 ? `<input id="search" class="search" type="search" placeholder="Gerät suchen …" autocomplete="off">` : ''}
    <ul class="list" id="machine-list">
      ${machines
        .map(
          (m) => `
        <li data-name="${esc(m.name.toLowerCase())}" data-cats="${esc(JSON.stringify(m.categories || []))}">
          <a href="#/m/${m.id}">
            <div class="li-main">
              <strong>${esc(m.name)}</strong>
              ${
                m.settings.some((s) => String(s.value ?? '').trim())
                  ? `<small>${esc(m.settings.filter((s) => String(s.value ?? '').trim()).map((s) => `${s.label}: ${s.value}`).join(' · '))}</small>`
                  : L.FREE_TYPES.includes(L.loadType(m))
                    ? ''
                    : '<small>Keine Einstellungen</small>'
              }
              ${m.categories?.length ? `<small class="cats">${esc(m.categories.join(' · '))}</small>` : ''}
            </div>
            <div class="li-side">${last[m.id] ? `<small>${fmtDate(last[m.id].date)}</small><small class="ago">${fmtAgo(last[m.id].date)}</small><span>${bestOf(loadOf(m), last[m.id])}</span>` : ''}</div>
          </a>
        </li>`
        )
        .join('')}
    </ul>
    ${machines.length ? '' : `<p class="empty">Noch keine Geräte. Scanne den QR-Code an einem Gerät, um es anzulegen.</p>`}
    ${sessions.length ? `<a class="btn ghost" href="#/stats">📊 Statistik</a>` : ''}
    ${machines.length ? `<a class="btn ghost" href="#/inbox">⌚ Watch-Einträge einfügen</a>` : ''}
    <a class="btn ghost" href="#/new">+ Gerät ohne QR-Code anlegen</a>
    <a class="btn ghost" href="#/new?free=1">+ Freie Übung anlegen (Hanteln, Körpergewicht)</a>
    ${!splits.length ? `<a class="btn ghost" href="#/templates">📋 Trainingsplan aus Vorlage (2er- / 3er-Split)</a>` : ''}
    ${!splits.length && machines.length ? `<a class="btn ghost" href="#/split/new">+ Eigenen Split anlegen</a>` : ''}
  `;

  const search = document.getElementById('search');
  const applyFilter = () => {
    const q = search ? search.value.trim().toLowerCase() : '';
    view.querySelectorAll('#machine-list li').forEach((li) => {
      const inCat = !activeCat || JSON.parse(li.dataset.cats).includes(activeCat);
      li.hidden = !inCat || (q && !li.dataset.name.includes(q));
    });
  };
  if (search) search.addEventListener('input', applyFilter);
  view.querySelectorAll('#cat-filter .chip').forEach((chip) => {
    chip.onclick = () => {
      activeCat = chip.dataset.cat;
      pref.set('category', activeCat || null);
      view.querySelectorAll('#cat-filter .chip').forEach((c) => c.setAttribute('aria-pressed', c === chip));
      applyFilter();
    };
  });
  applyFilter();

  view.querySelectorAll('#plan-filter .chip').forEach((chip) => {
    chip.onclick = () => {
      pref.set('plan', chip.dataset.plan);
      home();
    };
  });
  const assign = document.getElementById('assign-plan');
  if (assign)
    assign.onclick = async () => {
      const name = (prompt('Name des Trainingsplans für diese Splits, z. B. „3er-Split“:', '3er-Split') || '').trim();
      if (!name) return;
      for (const sp of splits.filter((x) => !splitPlans(x).length)) await db.saveSplit({ ...sp, plan: undefined, plans: [name] });
      pref.set('plan', name);
      toast(`Splits dem Plan „${name}“ zugeordnet`);
      home();
    };
}

// ---------- Scannen ----------

async function handleCode(code) {
  const machines = await db.findMachinesByQr(code);
  if (machines.length && navigator.vibrate) navigator.vibrate(50);
  if (machines.length === 1) go(`#/m/${machines[0].id}`);
  else if (machines.length > 1) go(`#/pick?qr=${encodeURIComponent(code)}`);
  else go(`#/new?qr=${encodeURIComponent(code)}`);
}

// Mehrere Übungen teilen sich einen QR-Code: nachfragen, welche gemeint ist.
async function pickByQr(code) {
  const machines = await db.findMachinesByQr(code);
  if (machines.length === 1) return location.replace(`#/m/${machines[0].id}`);
  setHeader('Welche Übung?', '#/');
  const sessions = await db.getAllSessions();
  const last = {};
  sessions.forEach((s) => {
    if (!last[s.machineId] || s.date > last[s.machineId].date) last[s.machineId] = s;
  });
  view.innerHTML = `
    <p class="info">Dieser QR-Code gehört zu ${machines.length ? `${machines.length} Übungen` : 'keiner Übung'}. Welche machst du?</p>
    <ul class="list">
      ${machines
        .map((m) => {
          const settings = m.settings.filter((x) => String(x.value ?? '').trim());
          return `<li><a href="#/m/${m.id}">
            <div class="li-main"><strong>${esc(m.name)}</strong>
              ${settings.length ? `<small>${esc(settings.map((x) => `${x.label}: ${x.value}`).join(' · '))}</small>` : ''}
            </div>
            <div class="li-side">${last[m.id] ? `<small>${fmtDate(last[m.id].date)}</small><small class="ago">${fmtAgo(last[m.id].date)}</small><span>${bestOf(loadOf(m), last[m.id])}</span>` : ''}</div>
          </a></li>`;
        })
        .join('')}
    </ul>
    <a class="btn ghost" href="#/new?also=${encodeURIComponent(code)}">+ Weitere Übung für diesen QR-Code</a>
  `;
}

async function scan() {
  setHeader('Scannen', '#/');
  view.innerHTML = `
    <div class="scanner">
      <video id="video" playsinline muted></video>
      <div class="frame"></div>
      <canvas id="canvas" hidden></canvas>
    </div>
    <p class="hint" id="scan-hint">QR-Code des Geräts in den Rahmen halten.</p>
    <label class="btn ghost">
      Foto vom QR-Code wählen
      <input id="photo" type="file" accept="image/*" hidden>
    </label>
    <details class="manual">
      <summary>Gerät aus Liste wählen</summary>
      <ul class="list compact" id="pick"></ul>
    </details>
  `;

  const scanner = new Scanner(document.getElementById('video'), document.getElementById('canvas'));
  cleanup = () => scanner.stop();
  scanner.start(handleCode).catch((e) => {
    document.getElementById('scan-hint').textContent =
      e.name === 'NotAllowedError'
        ? 'Kamerazugriff verweigert. Bitte in den iOS-Einstellungen erlauben oder ein Foto wählen.'
        : `Kamera nicht verfügbar: ${e.message}`;
  });

  document.getElementById('photo').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const code = await decodeImageFile(file).catch(() => null);
    if (code) handleCode(code);
    else toast('Kein QR-Code im Foto gefunden.');
  });

  const machines = await db.getMachines();
  document.getElementById('pick').innerHTML =
    machines.map((m) => `<li><a href="#/m/${m.id}">${esc(m.name)}</a></li>`).join('') ||
    '<li class="empty">Noch keine Geräte.</li>';
}

// ---------- Gerätedetail ----------

// Liniendiagramm für einen Verlauf. pts: [{ date, v }] älteste zuerst.
function lineChart(pts, label, fmt = fmtKg) {
  if (pts.length < 2) return '';
  const W = 320, H = 160, L = 8, R = 8, T = 22, B = 34;
  const vs = pts.map((p) => p.v);
  let min = Math.min(...vs), max = Math.max(...vs);
  if (min === max) { min -= 5; max += 5; }
  const pad = (max - min) * 0.1;
  min -= pad; max += pad;
  const x = (i) => L + (i * (W - L - R)) / (pts.length - 1);
  const y = (v) => T + ((max - v) * (H - T - B)) / (max - min);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const hi = Math.max(...vs), lo = Math.min(...vs);
  const short = (iso) => st.parseDate(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
  return `
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
      <line x1="${L}" x2="${W - R}" y1="${y(hi).toFixed(1)}" y2="${y(hi).toFixed(1)}" class="grid"/>
      <text x="${L}" y="${(y(hi) - 5).toFixed(1)}" class="axis">${fmt(hi)}</text>
      ${
        hi !== lo
          ? `<line x1="${L}" x2="${W - R}" y1="${y(lo).toFixed(1)}" y2="${y(lo).toFixed(1)}" class="grid"/>
             <text x="${L}" y="${(y(lo) + 13).toFixed(1)}" class="axis">${fmt(lo)}</text>`
          : ''
      }
      <path d="${line}" class="line"/>
      ${pts.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="4" class="dot"/>`).join('')}
      ${pts.map((p, i) => `<rect x="${(x(i) - 12).toFixed(1)}" y="0" width="24" height="${H}" class="hit" data-tip="${fmtDate(p.date)}: ${fmt(p.v)}"/>`).join('')}
      <text x="${L}" y="${H - 4}" class="axis">${short(pts[0].date)}</text>
      <text x="${W - R}" y="${H - 4}" class="axis" text-anchor="end">${short(pts[pts.length - 1].date)}</text>
    </svg>`;
}

function recordsCard(sessions, load) {
  const r = st.machineRecords(sessions);
  const p = progressOf(sessions, load);
  const reps = load.mode === 'reps';
  const assist = load.mode === 'assist';
  const least = assist
    ? sessions.reduce((a, s) => {
        const v = st.sessionMinWeight(s);
        return v != null && (!a || v < a.value) ? { value: v, date: s.date } : a;
      }, null)
    : null;
  const mostInSession = reps ? sessions.reduce((a, s) => (st.sessionTotalReps(s) > (a?.value ?? 0) ? { value: st.sessionTotalReps(s), date: s.date } : a), null) : null;
  const row = (label, value, date) =>
    value ? `<div><dt>${label}</dt><dd>${value}</dd><small>${fmtDate(date)}</small></div>` : '';
  return `
    <section class="card">
      <h2>Rekorde</h2>
      <dl class="records">
        ${assist ? row('Geringste Unterstützung', least && load.fmt(least.value), least?.date) : ''}
        ${reps || assist ? '' : row(load.level ? 'Höchste Stufe' : 'Schwerster Satz', r.heaviest && `${load.fmt(r.heaviest.value)} × ${fmtNum(r.heaviest.reps)}`, r.heaviest?.date)}
        ${load.mode !== 'kg' ? '' : row(load.type === 'dumbbell' ? 'Bestes 1RM pro Hand (geschätzt)' : 'Bestes 1RM (geschätzt)', r.bestE1rm && fmtKg(r.bestE1rm.value), r.bestE1rm?.date)}
        ${load.mode !== 'kg' ? '' : row('Höchstes Volumen', r.volume && fmtVol(r.volume.value * L.volumeFactor({ load: { type: load.type } })), r.volume?.date)}
        ${row('Meiste Wdh. in einem Satz', r.mostReps && (reps ? `${fmtNum(r.mostReps.value)} Wdh.` : `${fmtNum(r.mostReps.value)} × ${load.fmt(r.mostReps.weight)}`), r.mostReps?.date)}
        ${reps ? row('Meiste Wdh. in einem Training', mostInSession && `${fmtNum(mostInSession.value)} Wdh.`, mostInSession?.date) : ''}
      </dl>
      ${p.sinceStart !== null ? `<p class="stats">${assist ? 'Weniger Unterstützung' : `${load.level ? 'Stufen' : reps ? 'Wdh.' : '1RM'}-Fortschritt`}: <strong>${fmtPct(p.sinceStart)}</strong> seit Beginn${p.last4Weeks !== null ? ` · <strong>${fmtPct(p.last4Weeks)}</strong> in 4 Wochen` : ''}</p>` : ''}
    </section>`;
}

async function machineDetail(id) {
  const m = await db.getMachine(id);
  if (!m) return go('#/');
  const sessions = await db.getSessions(id);
  setHeader(m.name, returnSplit ? `#/split/${returnSplit}` : '#/');
  const load = loadOf(m);
  const last = sessions[0];
  const best = sessions.length ? Math.max(...sessions.map(load.hasWeight ? maxWeight : st.sessionMaxReps)) : null;

  view.innerHTML = `
    <section class="card settings-card">
      <h2>Einstellungen</h2>
      ${
        m.settings.length
          ? `<dl class="settings-grid">${m.settings.map((s) => `<div><dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd></div>`).join('')}</dl>`
          : `<p class="empty">Keine Einstellungen hinterlegt. <a href="#/m/${m.id}/edit">Jetzt eintragen</a></p>`
      }
      ${m.notes ? `<p class="notes">${esc(m.notes)}</p>` : ''}
    </section>

    <a class="btn primary big" href="#/m/${m.id}/log">+ Training erfassen</a>

    ${
      last
        ? `<section class="card">
            <h2>Letztes Training <small>${fmtDate(last.date)} · ${fmtAgo(last.date)}</small></h2>
            <ol class="sets">${last.sets.map((s) => `<li><span>${fmtNum(s.reps)} Wdh.</span><strong>${load.hasWeight ? load.fmt(s.weight) : ''}</strong></li>`).join('')}</ol>
            ${last.note ? `<p class="notes">${esc(last.note)}</p>` : ''}
            <p class="stats">${load.level ? 'Höchste Stufe' : load.hasWeight ? 'Bestes Gewicht' : 'Meiste Wdh.'}: <strong>${load.fmt(best)}</strong> · Trainings: <strong>${sessions.length}</strong></p>
          </section>`
        : ''
    }

    ${sessions.length ? recordsCard(sessions, load) : ''}

    ${
      sessions.length > 1
        ? `<section class="card">
            <h2>Verlauf</h2>
            <div class="tabs" role="tablist">
              ${
                load.lowerIsBetter
                  ? `<button type="button" role="tab" data-chart="assist" aria-selected="true">Unterstützung</button>
                     <button type="button" role="tab" data-chart="reps" aria-selected="false">Wdh. gesamt</button>`
                  : load.level
                  ? `<button type="button" role="tab" data-chart="weight" aria-selected="true">Höchste Stufe</button>
                     <button type="button" role="tab" data-chart="reps" aria-selected="false">Wdh. gesamt</button>`
                  : !load.hasWeight
                  ? `<button type="button" role="tab" data-chart="maxreps" aria-selected="true">Max. Wdh.</button>
                     <button type="button" role="tab" data-chart="reps" aria-selected="false">Wdh. gesamt</button>`
                  : `<button type="button" role="tab" data-chart="weight" aria-selected="true">Höchstgewicht</button>
                     <button type="button" role="tab" data-chart="e1rm" aria-selected="false">1RM</button>
                     <button type="button" role="tab" data-chart="volume" aria-selected="false">Volumen</button>`
              }
            </div>
            <div id="chart"></div>
          </section>`
        : ''
    }

    ${
      sessions.length
        ? `<section class="card">
            <h2>Alle Trainings</h2>
            <ul class="list compact">
              ${sessions
                .map(
                  (s) => `<li><a href="#/m/${m.id}/log/${s.id}">
                    <div class="li-main"><strong>${fmtDate(s.date)}</strong><small>${esc(setsSummary(s.sets, load))}</small></div>
                    <div class="li-side"><small>${load.mode === 'kg' ? `Vol. ${fmtNum(volumeOfMachine(m)(s))}` : `${fmtNum(st.sessionTotalReps(s))} Wdh.`}</small></div>
                  </a></li>`
                )
                .join('')}
            </ul>
          </section>`
        : ''
    }

    <a class="btn ghost" href="#/m/${m.id}/edit">${L.FREE_TYPES.includes(load.type) ? 'Übung bearbeiten' : 'Gerät bearbeiten'}</a>
    ${m.qrCode ? `<a class="btn ghost" href="#/new?also=${encodeURIComponent(m.qrCode)}">+ Weitere Übung an diesem Gerät (gleicher QR-Code)</a>` : ''}
  `;

  const chartEl = document.getElementById('chart');
  if (chartEl) {
    const recent = sessions.slice(0, 30).reverse();
    const series = {
      weight: [load.level ? 'Verlauf höchste Stufe' : 'Verlauf Höchstgewicht', st.sessionMaxWeight, load.fmt],
      assist: ['Verlauf Unterstützung (weniger ist besser)', (s) => st.sessionMinWeight(s) ?? 0, load.fmt],
      reps: ['Verlauf Wiederholungen gesamt', st.sessionTotalReps, (v) => `${fmtNum(v)} Wdh.`],
      maxreps: ['Verlauf meiste Wiederholungen', st.sessionMaxReps, (v) => `${fmtNum(v)} Wdh.`],
      e1rm: ['Verlauf geschätztes 1RM', st.sessionBestE1rm, fmtKg],
      volume: ['Verlauf Volumen', volumeOfMachine(m), fmtVol],
    };
    const show = (key) => {
      const [label, fn, fmt] = series[key];
      chartEl.innerHTML = lineChart(recent.map((s) => ({ date: s.date, v: fn(s) })), label, fmt);
      view.querySelectorAll('[data-chart]').forEach((b) => b.setAttribute('aria-selected', b.dataset.chart === key));
    };
    view.querySelectorAll('[data-chart]').forEach((b) => (b.onclick = () => show(b.dataset.chart)));
    show(load.lowerIsBetter ? 'assist' : load.hasWeight ? 'weight' : 'maxreps');
  }
}

// ---------- Gerät anlegen / bearbeiten ----------

const DEFAULT_SETTINGS = ['Sitzhöhe', 'Rückenlehne'];
const DEFAULT_CATEGORIES = ['Oberkörper', 'Beine', 'Rumpf', 'Zirkel', 'Freie Gewichte'];

function settingRow(label = '', value = '') {
  return `
    <div class="setting-row">
      <input class="s-label" placeholder="z. B. Sitzhöhe" value="${esc(label)}" autocapitalize="sentences">
      <input class="s-value" placeholder="Wert" value="${esc(value)}">
      <button type="button" class="icon-btn remove" aria-label="Entfernen">✕</button>
    </div>`;
}

async function editMachine(id, qr = '', { free = false, shared = false } = {}) {
  const existing = id ? await db.getMachine(id) : null;
  if (id && !existing) return go('#/');
  if (!id && qr && !shared) {
    // Falls der Code zwischenzeitlich doch schon bekannt ist.
    const known = await db.findMachineByQr(qr);
    if (known) return go(`#/m/${known.id}`);
  }
  const m = existing || {
    id: db.uid(),
    qrCode: qr,
    name: '',
    settings: free ? [] : DEFAULT_SETTINGS.map((label) => ({ label, value: '' })),
    notes: '',
    createdAt: new Date().toISOString(),
    ...(free ? { categories: ['Freie Gewichte'], load: { type: 'dumbbell' } } : {}),
  };
  const isFree = L.FREE_TYPES.includes(L.loadType(m));

  setHeader(existing ? (isFree ? 'Übung bearbeiten' : 'Gerät bearbeiten') : isFree ? 'Neue Übung' : 'Neues Gerät', existing ? `#/m/${m.id}` : '#/');
  const used = watch.allCategories(await db.getMachines());
  const selected = new Set(m.categories || []);
  const catOptions = [...new Set([...DEFAULT_CATEGORIES, ...used, ...selected])];
  const catChip = (c) => `<button type="button" class="chip" data-cat="${esc(c)}" aria-pressed="${selected.has(c)}">${esc(c)}</button>`;

  view.innerHTML = `
    <form id="form" class="form" autocomplete="off">
      ${
        !existing && qr
          ? shared
            ? `<p class="info">Weitere Übung für diesen QR-Code. Beim Scannen fragt die App dann, welche Übung du machst.</p>`
            : `<p class="info">Neuer QR-Code erkannt. Lege das Gerät einmalig an – beim nächsten Scan erscheinen die Einstellungen direkt.</p>`
          : ''
      }
      <label>${isFree ? 'Name der Übung' : 'Name des Geräts'}
        <input name="name" required placeholder="${isFree ? 'z. B. Bankdrücken' : 'z. B. Hip Adduction'}" value="${esc(m.name)}" autocapitalize="words">
      </label>

      <fieldset>
        <legend>${isFree ? 'Einstellungen (optional, z. B. Bankneigung)' : 'Einstellungen am Gerät'}</legend>
        <div id="settings">${m.settings.map((s) => settingRow(s.label, s.value)).join('')}</div>
        <button type="button" class="btn ghost small" id="add-setting">+ Einstellung hinzufügen</button>
      </fieldset>

      <fieldset>
        <legend>Kategorien</legend>
        <div class="chips wrap" id="cats">${catOptions.map(catChip).join('')}</div>
        <div class="row">
          <input id="new-cat" placeholder="Neue Kategorie" autocapitalize="sentences" enterkeyhint="done">
          <button type="button" class="btn ghost small" id="add-cat">Hinzufügen</button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Belastung</legend>
        <div class="segmented five" role="radiogroup">
          ${[
            ['kg', 'Gewicht (kg)'],
            ['level', 'Stufe'],
            ['dumbbell', 'Kurzhanteln'],
            ['barbell', 'Langhantel'],
            ['bodyweight', 'Körpergewicht'],
            ['assist', 'Unterstützung'],
          ]
            .map(([v, label]) => `<label><input type="radio" name="loadType" value="${v}" ${L.loadType(m) === v ? 'checked' : ''}><span>${label}</span></label>`)
            .join('')}
        </div>
        <p class="hint load-hint" id="load-hint"></p>
        <label id="level-max" ${loadOf(m).level ? '' : 'hidden'}>Höchste Stufe
          <input name="levelMax" inputmode="numeric" pattern="[0-9]*" value="${loadOf(m).level ? loadOf(m).max : 12}">
        </label>
        <label id="bar-weight" ${L.loadType(m) === 'barbell' ? '' : 'hidden'}>Stangengewicht (kg)
          <input name="barWeight" inputmode="decimal" value="${String(L.barWeight(m)).replace('.', ',')}">
        </label>
        ${existing ? `<p class="hint">Beim Umstellen werden bisherige Trainings in der neuen Einheit angezeigt.</p>` : ''}
      </fieldset>

      <label>Notizen
        <textarea name="notes" rows="2" placeholder="z. B. Griffposition, Ausführung …">${esc(m.notes)}</textarea>
      </label>

      <fieldset>
        <legend>QR-Code</legend>
        <p class="qr-value" id="qr-value">${m.qrCode ? esc(m.qrCode) : '<em>Kein QR-Code zugeordnet</em>'}</p>
        <div class="row">
          <button type="button" class="btn ghost small" id="rescan">${m.qrCode ? 'Neu scannen' : 'QR-Code scannen'}</button>
          ${m.qrCode ? `<button type="button" class="btn ghost small" id="clear-qr">Entfernen</button>` : ''}
        </div>
        <div class="scanner small" id="inline-scanner" hidden>
          <video id="video" playsinline muted></video>
          <div class="frame"></div>
          <canvas id="canvas" hidden></canvas>
        </div>
      </fieldset>

      <button class="btn primary big" type="submit">Speichern</button>
      ${existing ? `<button type="button" class="btn danger" id="delete">Gerät löschen</button>` : ''}
    </form>
  `;

  const form = document.getElementById('form');
  const settingsEl = document.getElementById('settings');
  let qrCode = m.qrCode;

  const catsEl = document.getElementById('cats');
  catsEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') !== 'true');
  });
  const newCat = document.getElementById('new-cat');
  const addCat = () => {
    const name = newCat.value.trim();
    if (!name) return;
    const found = [...catsEl.children].find((c) => c.dataset.cat.toLowerCase() === name.toLowerCase());
    if (found) found.setAttribute('aria-pressed', 'true');
    else {
      selected.add(name);
      catsEl.insertAdjacentHTML('beforeend', catChip(name));
    }
    newCat.value = '';
  };
  document.getElementById('add-cat').onclick = addCat;
  newCat.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addCat();
    }
  });

  const LOAD_HINTS = {
    kg: 'Gewicht in kg, z. B. Maschine mit Gewichtsblock.',
    level: 'Stufe statt kg, z. B. Zirkelgeräte.',
    dumbbell: 'Gewicht pro Hand. Im Volumen zählt es doppelt.',
    barbell: 'Du gibst die Scheiben pro Seite ein, die Stange wird dazugerechnet.',
    bodyweight: 'Nur Wiederholungen, kein Gewicht.',
    assist: 'Das Gewicht hilft mit (z. B. Assist Chin): weniger ist besser, Rekorde und Fortschritt zählen umgekehrt.',
  };
  const onLoadType = () => {
    const t = form.loadType.value;
    document.getElementById('level-max').hidden = t !== 'level';
    document.getElementById('bar-weight').hidden = t !== 'barbell';
    document.getElementById('load-hint').textContent = LOAD_HINTS[t];
    // Freie Gewichte haben keine Geräte-Einstellungen: leere Vorgabe-Zeilen entfernen.
    if (L.FREE_TYPES.includes(t)) {
      settingsEl.querySelectorAll('.setting-row').forEach((row) => {
        if (!row.querySelector('.s-value').value.trim()) row.remove();
      });
    }
  };
  form.querySelectorAll('input[name=loadType]').forEach((r) => r.addEventListener('change', onLoadType));
  document.getElementById('load-hint').textContent = LOAD_HINTS[L.loadType(m)];

  document.getElementById('add-setting').onclick = () => {
    settingsEl.insertAdjacentHTML('beforeend', settingRow());
    settingsEl.lastElementChild.querySelector('.s-label').focus();
  };
  settingsEl.addEventListener('click', (e) => {
    if (e.target.closest('.remove')) e.target.closest('.setting-row').remove();
  });

  const scanner = new Scanner(document.getElementById('video'), document.getElementById('canvas'));
  cleanup = () => scanner.stop();
  document.getElementById('rescan').onclick = () => {
    const box = document.getElementById('inline-scanner');
    box.hidden = false;
    scanner
      .start(async (code) => {
        box.hidden = true;
        const others = (await db.findMachinesByQr(code)).filter((o) => o.id !== m.id);
        if (others.length && !confirm(`Dieser QR-Code gehört schon zu „${others.map((o) => o.name).join('“, „')}“. Auch für diese Übung verwenden? Beim Scannen wirst du dann gefragt, welche Übung du machst.`)) return;
        qrCode = code;
        document.getElementById('qr-value').textContent = code;
        toast('QR-Code übernommen');
      })
      .catch((e) => {
        box.hidden = true;
        toast(`Kamera nicht verfügbar: ${e.message}`);
      });
  };
  const clearBtn = document.getElementById('clear-qr');
  if (clearBtn)
    clearBtn.onclick = () => {
      qrCode = '';
      document.getElementById('qr-value').innerHTML = '<em>Kein QR-Code zugeordnet</em>';
    };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const settings = [...settingsEl.querySelectorAll('.setting-row')]
      .map((row) => ({ label: row.querySelector('.s-label').value.trim(), value: row.querySelector('.s-value').value.trim() }))
      .filter((s) => s.label || s.value);
    const t = fd.get('loadType');
    const load =
      t === 'level'
        ? { type: 'level', max: Math.min(99, Math.max(1, Math.round(parseNum(fd.get('levelMax')) || 12))) }
        : t === 'barbell'
          ? { type: 'barbell', bar: Math.max(0, parseNum(fd.get('barWeight')) ?? L.DEFAULT_BAR) }
          : { type: L.LOAD_TYPES.includes(t) ? t : 'kg' };
    const categories = [...catsEl.querySelectorAll('.chip[aria-pressed=true]')].map((c) => c.dataset.cat);
    await db.saveMachine({ ...m, name: fd.get('name').trim(), notes: fd.get('notes').trim(), settings, qrCode, load, categories });
    toast('Gespeichert');
    // Neues Gerät: Verlauf ersetzen, damit „Zurück“ nicht wieder im Formular landet.
    if (existing) go(`#/m/${m.id}`);
    else location.replace(`#/m/${m.id}`);
  };

  const del = document.getElementById('delete');
  if (del)
    del.onclick = async () => {
      if (!confirm(`„${m.name}“ und alle zugehörigen Trainings löschen?`)) return;
      await db.deleteMachine(m.id);
      toast('Gelöscht');
      go('#/');
    };
}

// ---------- Training erfassen ----------

function setRow(i, reps = '', weight = '', load = KG) {
  return `
    <div class="set-row">
      <span class="set-no">${i}</span>
      <div class="stepper">
        <button type="button" data-step="-1" data-field="reps">−</button>
        <input class="reps" inputmode="numeric" pattern="[0-9]*" value="${esc(reps)}" aria-label="Wiederholungen">
        <button type="button" data-step="1" data-field="reps">+</button>
        <small>Wdh.</small>
      </div>
      ${
        load.hasWeight
          ? `<div class="stepper">
              <button type="button" data-step="-${load.step}" data-field="weight">−</button>
              <input class="weight" inputmode="${load.level ? 'numeric' : 'decimal'}" value="${esc(weight)}" aria-label="${load.level ? 'Stufe' : `Gewicht (${load.unit})`}">
              <button type="button" data-step="${load.step}" data-field="weight">+</button>
              <small>${load.unit}</small>
            </div>`
          : `<input class="weight" type="hidden" value=""><span></span>`
      }
      <button type="button" class="icon-btn remove" aria-label="Satz entfernen">✕</button>
      ${load.type === 'barbell' ? `<small class="set-total"></small>` : ''}
    </div>`;
}

// Gespeicherten Wert als Eingabe darstellen (Langhantel: Gesamt → pro Seite).
const toField = (load, w) => (w == null || w === '' ? '' : String(Math.round(load.toInput(w) * 100) / 100).replace('.', ','));

async function logSession(machineId, sessionId) {
  const m = await db.getMachine(machineId);
  if (!m) return go('#/');
  const existing = sessionId ? await db.getSession(sessionId) : null;
  const sessions = await db.getSessions(machineId);
  const prev = existing ? null : sessions[0];
  // Neues Training startet mit einem Satz; weitere über „+ Satz“ (dann mit den Werten vom letzten Mal an dieser Position).
  const initialSets = existing?.sets || [prev?.sets[0] || { reps: 12, weight: '' }];

  setHeader(existing ? 'Training bearbeiten' : m.name, `#/m/${m.id}`);
  const load = loadOf(m);

  view.innerHTML = `
    ${
      m.settings.length
        ? `<div class="settings-strip">${m.settings.map((s) => `<span><small>${esc(s.label)}</small> ${esc(s.value)}</span>`).join('')}</div>`
        : ''
    }
    <form id="form" class="form" autocomplete="off">
      <label>Datum
        <input type="date" name="date" value="${existing ? existing.date : todayIso()}" required>
      </label>
      ${prev ? `<p class="info">Letztes Training (${fmtDate(prev.date)}, ${fmtAgo(prev.date)}): ${esc(setsSummary(prev.sets, load))}</p>` : ''}
      <div id="sets">${initialSets.map((s, i) => setRow(i + 1, s.reps ?? '', toField(load, s.weight), load)).join('')}</div>
      <button type="button" class="btn ghost small" id="add-set">+ Satz</button>
      <label>Notiz
        <input name="note" placeholder="optional" value="${esc(existing?.note)}">
      </label>
      <button class="btn primary big" type="submit">Training speichern</button>
      ${existing ? `<button type="button" class="btn danger" id="delete">Training löschen</button>` : ''}
    </form>
  `;

  const setsEl = document.getElementById('sets');
  const renumber = () => setsEl.querySelectorAll('.set-no').forEach((el, i) => (el.textContent = i + 1));
  // Langhantel: Gesamtgewicht unter jeder Zeile anzeigen.
  const updateTotals = () => {
    if (load.type !== 'barbell') return;
    setsEl.querySelectorAll('.set-row').forEach((row) => {
      const v = parseNum(row.querySelector('.weight').value);
      row.querySelector('.set-total').textContent =
        v === null ? `Stange ${fmtKg(load.bar)} + Scheiben pro Seite` : `= ${fmtKg(load.fromInput(v))} (${fmtNum(load.bar)} + 2 × ${fmtNum(v)})`;
    });
  };
  setsEl.addEventListener('input', updateTotals);
  updateTotals();

  document.getElementById('add-set').onclick = () => {
    const rows = setsEl.querySelectorAll('.set-row');
    const lastRow = rows[rows.length - 1];
    const fromPrev = prev?.sets[rows.length];
    const reps = fromPrev ? fromPrev.reps ?? '' : lastRow?.querySelector('.reps').value ?? '';
    const weight = fromPrev ? toField(load, fromPrev.weight) : lastRow?.querySelector('.weight').value ?? '';
    setsEl.insertAdjacentHTML('beforeend', setRow(rows.length + 1, reps, weight, load));
    updateTotals();
  };

  setsEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const row = btn.closest('.set-row');
    if (btn.classList.contains('remove')) {
      row.remove();
      renumber();
      return;
    }
    const isWeight = btn.dataset.field === 'weight';
    const input = row.querySelector(isWeight ? '.weight' : '.reps');
    const cur = parseNum(input.value);
    let next = cur === null && isWeight && load.level ? load.min : (cur ?? 0) + parseFloat(btn.dataset.step);
    next = Math.max(isWeight ? load.min : 0, next);
    if (isWeight) next = Math.min(load.max, next);
    input.value = fmtNum(next).replace(/\./g, '');
    updateTotals();
  });

  document.getElementById('form').onsubmit = async (e) => {
    e.preventDefault();
    const sets = [...setsEl.querySelectorAll('.set-row')]
      .map((row) => {
        const v = parseNum(row.querySelector('.weight').value);
        return { reps: parseNum(row.querySelector('.reps').value), weight: !load.hasWeight ? 0 : v === null ? null : load.fromInput(v) };
      })
      .filter((s) => s.reps !== null || (load.hasWeight && s.weight !== null))
      .map((s) => (load.level && s.weight !== null ? { ...s, weight: Math.min(load.max, Math.max(load.min, Math.round(s.weight))) } : s));
    if (!sets.length) return toast('Mindestens einen Satz eintragen.');
    const fd = new FormData(e.target);
    const session = {
      id: existing?.id || db.uid(),
      machineId,
      date: fd.get('date'),
      sets,
      note: fd.get('note').trim(),
      createdAt: existing?.createdAt || new Date().toISOString(),
    };
    const records = st.newRecords(session, sessions, { mode: load.mode });
    await db.saveSession(session);
    if (records.length) {
      const text = {
        heaviest: (v) => (load.level ? load.fmt(v) : `schwerster Satz ${load.fmt(v)}`),
        e1rm: (v) => `1RM ${fmtKg(v)}${load.type === 'dumbbell' ? ' pro Hand' : ''}`,
        volume: (v) => `Volumen ${fmtVol(v * L.volumeFactor(m))}`,
        reps: (v) => `${fmtNum(v)} Wdh.`,
        assist: (v) => `nur noch ${load.fmt(v)}`,
      };
      toast(`🏆 Neuer Rekord: ${records.map((r) => text[r.type](r.value)).join(' · ')}`, 4500);
    } else {
      toast('Training gespeichert 💪');
    }
    location.replace(returnSplit ? `#/split/${returnSplit}` : `#/m/${machineId}`);
  };

  const del = document.getElementById('delete');
  if (del)
    del.onclick = async () => {
      if (!confirm('Dieses Training löschen?')) return;
      await db.deleteSession(existing.id);
      location.replace(returnSplit ? `#/split/${returnSplit}` : `#/m/${machineId}`);
    };
}

// ---------- Splits ----------

async function splitView(id) {
  const split = await db.getSplit(id);
  if (!split) return go('#/');
  returnSplit = id;
  setHeader(split.name, '#/');
  const slots = watch.splitSlots(split, await db.getMachines());
  const sessions = await db.getAllSessions();
  const today = todayIso();
  const last = {};
  sessions.forEach((s) => {
    if (!last[s.machineId] || s.date > last[s.machineId].date) last[s.machineId] = s;
  });
  const done = new Set(sessions.filter((s) => s.date === today).map((s) => s.machineId));
  const doneN = slots.filter((slot) => slot.some((m) => done.has(m.id))).length;

  // Kachel für ein Gerät (bei Alternativen nebeneinander).
  const tile = (m, slotDone) => {
    const load = loadOf(m);
    const settings = m.settings.filter((x) => String(x.value ?? '').trim());
    const cls = done.has(m.id) ? 'did' : slotDone ? 'skipped' : '';
    return `<a class="slot-tile ${cls}" href="#/m/${m.id}">
      <strong>${done.has(m.id) ? '✓ ' : ''}${esc(m.name)}</strong>
      ${settings.length ? `<small>${esc(settings.map((x) => `${x.label}: ${x.value}`).join(' · '))}</small>` : ''}
      <small>${last[m.id] ? `Zuletzt ${fmtDate(last[m.id].date)} (${fmtAgo(last[m.id].date)}): ${esc(setsSummary(last[m.id].sets, load))}` : 'Noch kein Training'}</small>
    </a>`;
  };

  view.innerHTML = `
    ${
      slots.length
        ? `<p class="info">Heute erledigt: <strong>${doneN} von ${slots.length}</strong>${doneN === slots.length ? ' – stark! 💪' : ''}</p>
           ${split.note ? `<p class="hint split-note">${esc(split.note)}</p>` : ''}
           <ol class="slot-list">
             ${slots
               .map((slot, i) => {
                 const slotDone = slot.some((m) => done.has(m.id));
                 return `<li class="${slotDone ? 'done' : ''}">
                   <span class="split-no">${slotDone ? '✓' : i + 1}</span>
                   <div class="slot-tiles ${slot.length > 1 ? 'multi' : ''}">
                     ${slot.map((m) => tile(m, slotDone)).join('<span class="or">oder</span>')}
                   </div>
                 </li>`;
               })
               .join('')}
           </ol>`
        : `<p class="empty">Dieser Split hat noch keine Geräte.</p>`
    }
    <a class="btn ghost" href="#/split/${id}/edit">Split bearbeiten</a>
  `;
}

async function editSplit(id) {
  const existing = id ? await db.getSplit(id) : null;
  if (id && !existing) return go('#/');
  const split = existing || { id: db.uid(), name: '', slots: [], machineIds: [], createdAt: new Date().toISOString() };
  const all = await db.getMachines();
  const allSplits = await db.getSplits();
  const selectedPlans = new Set(existing ? splitPlans(split) : [activePlan(allSplits)].filter(Boolean));
  const planOptions = [...new Set([...plansOf(allSplits).filter(Boolean), ...selectedPlans])];
  const planChip = (pl) => `<button type="button" class="chip" data-plan="${esc(pl)}" aria-pressed="${selectedPlans.has(pl)}">${esc(pl)}</button>`;
  const byId = new Map(all.map((m) => [m.id, m]));
  // Plätze als ID-Listen; ein Platz mit mehreren Geräten ist ein Entweder-oder.
  let slots = watch.slotIds(split).map((slot) => slot.filter((x) => byId.has(x))).filter((slot) => slot.length);
  let target = null; // Platz-Index, zu dem das nächste Gerät als Alternative kommt
  const categories = watch.allCategories(all);
  let cat = '';
  setHeader(existing ? 'Split bearbeiten' : 'Neuer Split', existing ? `#/split/${id}` : '#/');

  view.innerHTML = `
    <form id="form" class="form" autocomplete="off">
      <label>Name des Splits
        <input name="name" required placeholder="z. B. Push, Pull, Beine" value="${esc(split.name)}" autocapitalize="sentences">
      </label>
      ${existing ? '' : `<a class="btn ghost small" href="#/templates">📋 Stattdessen eine Vorlage verwenden</a>`}
      <label>Notiz (optional)
        <input name="note" placeholder="z. B. 3 × 8–12 Wdh." value="${esc(split.note)}">
      </label>
      <fieldset>
        <legend>Trainingspläne (auch mehrere)</legend>
        <div class="chips wrap" id="plans">${planOptions.map(planChip).join('')}</div>
        <div class="row">
          <input id="new-plan" placeholder="Neuer Plan, z. B. 2er-Split" autocapitalize="off" enterkeyhint="done">
          <button type="button" class="btn ghost small" id="add-plan">Hinzufügen</button>
        </div>
      </fieldset>
      <fieldset>
        <legend>Übungen in Reihenfolge</legend>
        <ol class="split-edit" id="chosen"></ol>
        <p class="hint slot-hint">Geräte auf einem Platz sind ein <strong>Entweder-oder</strong>. „⧉“ verbindet einen Platz mit dem nächsten, „+ oder“ fügt eine Alternative hinzu.</p>
      </fieldset>
      <fieldset>
        <legend id="add-legend">Geräte hinzufügen</legend>
        <p class="info target-info" id="target-info" hidden></p>
        ${
          categories.length
            ? `<div class="chips" id="add-filter">${['', ...categories].map((c) => `<button type="button" class="chip" data-cat="${esc(c)}" aria-pressed="${c === ''}">${c ? esc(c) : 'Alle'}</button>`).join('')}</div>`
            : ''
        }
        <ul class="list compact" id="available"></ul>
      </fieldset>
      <button class="btn primary big" type="submit">Speichern</button>
      ${existing ? `<button type="button" class="btn danger" id="delete">Split löschen</button>` : ''}
    </form>
  `;

  const plansEl = document.getElementById('plans');
  plansEl.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') !== 'true');
  });
  const newPlan = document.getElementById('new-plan');
  const addPlan = () => {
    const name = newPlan.value.trim();
    if (!name) return;
    const found = [...plansEl.children].find((c) => c.dataset.plan.toLowerCase() === name.toLowerCase());
    if (found) found.setAttribute('aria-pressed', 'true');
    else {
      selectedPlans.add(name);
      plansEl.insertAdjacentHTML('beforeend', planChip(name));
    }
    newPlan.value = '';
  };
  document.getElementById('add-plan').onclick = addPlan;
  newPlan.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addPlan();
    }
  });

  const chosenEl = document.getElementById('chosen');
  const availEl = document.getElementById('available');
  const targetInfo = document.getElementById('target-info');
  const draw = () => {
    if (target !== null && !slots[target]) target = null;
    chosenEl.innerHTML = slots.length
      ? slots
          .map(
            (slot, i) => `<li data-i="${i}" class="${target === i ? 'targeted' : ''}">
              <span class="split-no">${i + 1}</span>
              <div class="slot-chips">
                ${slot.map((mid) => `<span class="slot-chip">${esc(byId.get(mid).name)}<button type="button" data-act="drop" data-id="${mid}" aria-label="${esc(byId.get(mid).name)} entfernen">✕</button></span>`).join('<span class="or">oder</span>')}
              </div>
              <div class="slot-actions">
                <button type="button" class="icon-btn" data-act="up" aria-label="Nach oben" ${i === 0 ? 'disabled' : ''}>↑</button>
                <button type="button" class="icon-btn" data-act="down" aria-label="Nach unten" ${i === slots.length - 1 ? 'disabled' : ''}>↓</button>
                <button type="button" class="icon-btn" data-act="merge" aria-label="Mit nächstem Platz verbinden (entweder oder)" title="Mit nächstem verbinden" ${i === slots.length - 1 ? 'disabled' : ''}>⧉</button>
                <button type="button" class="mini" data-act="or">${target === i ? 'Abbrechen' : '+ oder'}</button>
                ${slot.length > 1 ? `<button type="button" class="mini" data-act="split">Lösen</button>` : ''}
              </div>
            </li>`
          )
          .join('')
      : '<li class="empty">Noch keine Geräte – unten antippen zum Hinzufügen.</li>';
    targetInfo.hidden = target === null;
    if (target !== null) targetInfo.innerHTML = `Nächstes Gerät wird <strong>Alternative zu Platz ${target + 1}</strong>. <button type="button" class="mini" data-act="cancel">Abbrechen</button>`;
    const used = new Set(slots.flat());
    const rest = all.filter((m) => !used.has(m.id) && (!cat || (m.categories || []).includes(cat)));
    availEl.innerHTML =
      rest.map((m) => `<li><button type="button" class="pick" data-id="${m.id}"><span>${target !== null ? 'oder' : '+'} ${esc(m.name)}</span>${m.categories?.length ? `<small>${esc(m.categories.join(' · '))}</small>` : ''}</button></li>`).join('') ||
      '<li class="empty">Keine weiteren Geräte.</li>';
  };
  draw();

  chosenEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const i = Number(btn.closest('li').dataset.i);
    const act = btn.dataset.act;
    if (act === 'drop') {
      slots[i] = slots[i].filter((x) => x !== btn.dataset.id);
      if (!slots[i].length) slots.splice(i, 1);
    }
    if (act === 'up' && i > 0) [slots[i - 1], slots[i]] = [slots[i], slots[i - 1]];
    if (act === 'down' && i < slots.length - 1) [slots[i + 1], slots[i]] = [slots[i], slots[i + 1]];
    if (act === 'merge' && i < slots.length - 1) slots.splice(i, 2, [...slots[i], ...slots[i + 1]]);
    if (act === 'split') slots.splice(i, 1, ...slots[i].map((x) => [x]));
    if (act === 'or') {
      target = target === i ? null : i;
      if (target !== null) availEl.closest('fieldset').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (act !== 'drop' || !slots[target]) target = null;
    draw();
  });
  targetInfo.addEventListener('click', (e) => {
    if (e.target.closest('[data-act=cancel]')) {
      target = null;
      draw();
    }
  });
  availEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.pick');
    if (!btn) return;
    if (target !== null) {
      slots[target].push(btn.dataset.id);
      target = null;
    } else slots.push([btn.dataset.id]);
    draw();
  });
  const filter = document.getElementById('add-filter');
  if (filter)
    filter.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      cat = chip.dataset.cat;
      filter.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', c === chip));
      draw();
    });

  document.getElementById('form').onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const plans = [...plansEl.querySelectorAll('.chip[aria-pressed=true]')].map((c) => c.dataset.plan);
    const { plan: _legacy, ...rest } = split;
    await db.saveSplit({ ...rest, name: fd.get('name').trim(), note: fd.get('note').trim(), plans, slots, machineIds: watch.slotsToIds(slots) });
    if (!plans.includes(pref.get('plan') || '')) pref.set('plan', plans[0] ?? '');
    toast('Split gespeichert');
    location.replace(`#/split/${split.id}`);
  };
  const del = document.getElementById('delete');
  if (del)
    del.onclick = async () => {
      if (!confirm(`Split „${split.name}“ löschen? Geräte und Trainings bleiben erhalten.`)) return;
      await db.deleteSplit(split.id);
      toast('Split gelöscht');
      location.replace('#/');
    };
}

// ---------- Split-Vorlagen ----------

function templateList() {
  setHeader('Vorlagen', '#/');
  view.innerHTML = `
    <p class="info">Wähle eine Vorlage. Im nächsten Schritt ordnest du jeder Übung eines deiner Geräte zu oder legst es neu an.</p>
    ${T.TEMPLATES.map(
      (t) => `<a class="card template-card" href="#/templates/${t.id}">
        <h2>${esc(t.name)}</h2>
        <p class="hint">${esc(t.desc)}</p>
        ${t.splits.map((sp) => `<p><strong>${esc(sp.name)}:</strong> ${sp.exercises.map((k) => esc(T.exercise(k).name)).join(', ')}</p>`).join('')}
      </a>`
    ).join('')}
    <p class="hint">Allgemeine Vorschläge – bei Beschwerden die Übungsauswahl mit einem Trainer im Studio abstimmen.</p>
  `;
}

async function templateApply(tid) {
  const tpl = T.TEMPLATES.find((t) => t.id === tid);
  if (!tpl) return go('#/templates');
  setHeader(tpl.name.split(':')[0], '#/templates');
  const machines = await db.getMachines();
  const machineOptions = (selected) =>
    machines.map((m) => `<option value="m:${m.id}" ${selected === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('');

  view.innerHTML = `
    <p class="info">Ordne jeder Übung ein Gerät zu. Passende vorhandene Geräte sind schon ausgewählt. Neue Geräte kannst du später über „Gerät bearbeiten“ mit dem QR-Code verknüpfen.</p>
    <p class="hint split-note">Die Splits kommen in den Trainingsplan <strong>„${esc(tpl.plan)}“</strong>. Deine anderen Splits bleiben erhalten; auf der Startseite wechselst du zwischen den Plänen.</p>
    <form id="form" class="form">
      ${tpl.splits
        .map(
          (sp, si) => `<section class="card">
            <h2>Split „${esc(sp.name)}“</h2>
            <ol class="tpl-list">
              ${sp.exercises
                .map((k, ei) => {
                  const ex = T.exercise(k);
                  const match = T.matchMachine(ex, machines);
                  return `<li>
                    <div class="tpl-ex"><strong>${ei + 1}. ${esc(ex.name)}</strong><small>Gerät: ${esc(ex.machine)}${ex.alt ? ` · Alternative: ${esc(ex.alt[0])}` : ''}</small></div>
                    <select name="s${si}e${ei}" aria-label="Gerät für ${esc(ex.name)}">
                      ${machines.length ? `<optgroup label="Vorhandene Geräte">${machineOptions(match?.id)}</optgroup>` : ''}
                      <optgroup label="Neu anlegen">
                        <option value="new:machine" ${match ? '' : 'selected'}>Neu: ${esc(ex.machine)}</option>
                        ${ex.alt ? `<option value="new:alt">Neu: ${esc(ex.alt[0])} (${{ dumbbell: 'Kurzhanteln', barbell: 'Langhantel', bodyweight: 'Körpergewicht' }[ex.alt[1]]})</option>` : ''}
                      </optgroup>
                      ${ex.alt ? `<option value="both">Beides (entweder oder): ${esc(match ? match.name : ex.machine)} / ${esc(ex.alt[0])}</option>` : ''}
                      <option value="skip">– weglassen –</option>
                    </select>
                  </li>`;
                })
                .join('')}
            </ol>
          </section>`
        )
        .join('')}
      <button class="btn primary big" type="submit">${tpl.splits.length} Splits anlegen</button>
    </form>
  `;

  document.getElementById('form').onsubmit = async (e) => {
    e.preventDefault();
    e.submitter && (e.submitter.disabled = true);
    const fd = new FormData(e.target);
    const created = new Map(); // gleiche neue Geräte nur einmal anlegen (z. B. Bauch in zwei Splits)
    const existingNames = new Set((await db.getSplits()).filter((sp) => inPlan(sp, tpl.plan)).map((sp) => sp.name));
    let newCount = 0;
    for (const [si, sp] of tpl.splits.entries()) {
      const slots = [];
      // Neues Gerät (oder die Alternative) einmalig anlegen und die ID liefern.
      const ensure = async (ex, alt) => {
        const name = alt ? ex.alt[0] : ex.machine;
        // Gleichnamiges vorhandenes Gerät wiederverwenden statt doppelt anzulegen.
        const same = machines.find((m) => m.name.trim().toLowerCase() === name.toLowerCase());
        if (same) return same.id;
        if (!created.has(name)) {
          const free = alt && L.FREE_TYPES.includes(ex.alt[1]);
          const m = {
            id: db.uid(),
            qrCode: '',
            name,
            settings: free ? [] : DEFAULT_SETTINGS.map((label) => ({ label, value: '' })),
            notes: '',
            categories: [ex.cat, ...(free ? ['Freie Gewichte'] : [])],
            load: { type: alt ? ex.alt[1] : 'kg' },
            createdAt: new Date().toISOString(),
          };
          await db.saveMachine(m);
          created.set(name, m.id);
          newCount++;
        }
        return created.get(name);
      };
      for (const [ei, k] of sp.exercises.entries()) {
        const ex = T.exercise(k);
        const v = fd.get(`s${si}e${ei}`);
        if (v === 'skip') continue;
        if (v.startsWith('m:')) slots.push([v.slice(2)]);
        else if (v === 'both') {
          const match = T.matchMachine(ex, machines);
          slots.push([match ? match.id : await ensure(ex, false), await ensure(ex, true)]);
        } else slots.push([await ensure(ex, v === 'new:alt' && ex.alt)]);
      }
      let name = sp.name;
      for (let i = 2; existingNames.has(name); i++) name = `${sp.name} (${i})`;
      existingNames.add(name);
      const unique = slots.map((slot) => [...new Set(slot)]);
      await db.saveSplit({ id: db.uid(), name, note: sp.note, plans: [tpl.plan], slots: unique, machineIds: watch.slotsToIds(unique), createdAt: new Date().toISOString() });
    }
    pref.set('plan', tpl.plan);
    toast(`${tpl.splits.length} Splits angelegt${newCount ? `, ${newCount} neue Geräte` : ''} ✓`, 3500);
    location.replace('#/');
  };
}

// ---------- Statistik ----------

function barChart(weeks, valueOf, fmt, label) {
  const W = 320, H = 130, T = 18, B = 20, gap = 2;
  const vals = weeks.map(valueOf);
  const max = Math.max(...vals, 1);
  const bw = (W - gap * (weeks.length - 1)) / weeks.length;
  const short = (d) => d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
  const bars = weeks
    .map((w, i) => {
      const v = vals[i];
      const h = v ? Math.max(3, (v / max) * (H - T - B)) : 0;
      const x = i * (bw + gap);
      const y = H - B - h;
      // Oben gerundet, unten an der Grundlinie gerade.
      const r = Math.min(4, bw / 2, h);
      const path = h
        ? `M${x},${H - B} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${H - B} Z`
        : '';
      const current = i === weeks.length - 1;
      return `<g>
        ${path ? `<path d="${path}" class="bar${current ? ' current' : ''}"/>` : ''}
        <rect x="${x}" y="0" width="${bw + gap}" height="${H}" class="hit" data-tip="Woche ab ${short(w.start)}: ${fmt(v)}"/>
      </g>`;
    })
    .join('');
  const maxIdx = vals.indexOf(Math.max(...vals));
  return `
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">
      <line x1="0" x2="${W}" y1="${H - B}" y2="${H - B}" class="baseline"/>
      ${bars}
      ${vals[maxIdx] ? `<text x="${maxIdx * (bw + gap) + bw / 2}" y="${H - B - (vals[maxIdx] / max) * (H - T - B) - 5}" class="axis" text-anchor="middle">${fmt(vals[maxIdx])}</text>` : ''}
      <text x="0" y="${H - 5}" class="axis">${short(weeks[0].start)}</text>
      <text x="${W}" y="${H - 5}" class="axis" text-anchor="end">diese Woche</text>
    </svg>`;
}

function heatmap(sessions, volumeOf, weeks = 26, today = new Date()) {
  const daily = st.dailyStats(sessions, volumeOf);
  const first = st.weekStart(today);
  first.setDate(first.getDate() - 7 * (weeks - 1));
  const vols = [...daily.values()].map((d) => d.volume).filter((v) => v > 0).sort((a, b) => a - b);
  // Stufen nach Quartilen der eigenen Trainingstage, damit die Farben aussagekräftig bleiben.
  const q = (p) => vols[Math.min(vols.length - 1, Math.floor(p * vols.length))] ?? 0;
  const t1 = q(0.25), t2 = q(0.5), t3 = q(0.75);
  const level = (v) => (!v ? 1 : v <= t1 ? 1 : v <= t2 ? 2 : v <= t3 ? 3 : 4);
  const todayIso = st.toIso(today);
  const C = 11, G = 2, LEFT = 18, TOP = 14;
  const cells = [];
  const months = [];
  let lastMonth = -1;
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const date = new Date(first.getFullYear(), first.getMonth(), first.getDate() + w * 7 + d);
      const iso = st.toIso(date);
      if (iso > todayIso) continue;
      if (d === 0 && date.getMonth() !== lastMonth && w < weeks - 2) {
        lastMonth = date.getMonth();
        months.push(`<text x="${LEFT + w * (C + G)}" y="10" class="axis">${date.toLocaleDateString('de-DE', { month: 'short' })}</text>`);
      }
      const e = daily.get(iso);
      const tip = e
        ? `${fmtDate(iso)}: ${e.sessions} Gerät${e.sessions > 1 ? 'e' : ''}${e.volume ? `, ${fmtVol(e.volume)}` : ''}`
        : `${fmtDate(iso)}: kein Training`;
      cells.push(
        `<rect x="${LEFT + w * (C + G)}" y="${TOP + d * (C + G)}" width="${C}" height="${C}" rx="2" class="hm ${e ? `l${level(e.volume)}` : 'l0'}" data-tip="${tip}"/>`
      );
    }
  }
  const W = LEFT + weeks * (C + G);
  const H = TOP + 7 * (C + G);
  const dayLabels = ['Mo', '', 'Mi', '', 'Fr', '', 'So']
    .map((l, d) => (l ? `<text x="0" y="${TOP + d * (C + G) + 9}" class="axis">${l}</text>` : ''))
    .join('');
  return `
    <svg class="chart heatmap" viewBox="0 0 ${W} ${H}" role="img" aria-label="Trainingskalender der letzten ${weeks} Wochen">
      ${months.join('')}${dayLabels}${cells.join('')}
    </svg>
    <div class="hm-legend"><span>weniger</span>${[0, 1, 2, 3, 4].map((l) => `<i class="l${l}"></i>`).join('')}<span>mehr Volumen</span></div>`;
}

async function statsView() {
  setHeader('Statistik', '#/');
  const machines = await db.getMachines();
  const sessions = await db.getAllSessions();
  if (!sessions.length) {
    view.innerHTML = `<p class="empty">Noch keine Trainings erfasst. Sobald du trainierst, erscheinen hier deine Statistiken.</p>`;
    return;
  }
  // Volumen in kg nur für kg-Geräte; Stufen-Trainings zählen als Trainingstage.
  const factor = new Map(machines.map((m) => [m.id, L.volumeFactor(m)]));
  const volumeOf = (s) => st.sessionVolume(s) * (factor.get(s.machineId) ?? 1);
  const o = st.overview(sessions, new Date(), volumeOf);
  const weeks = st.weeklyStats(sessions, 12, new Date(), volumeOf);
  const byMachine = machines
    .map((m) => {
      const list = sessions.filter((s) => s.machineId === m.id);
      if (!list.length) return null;
      const last = list.reduce((a, b) => (b.date > a.date ? b : a));
      return { m, count: list.length, last, p: progressOf(list, loadOf(m)) };
    })
    .filter(Boolean)
    .sort((a, b) => (b.p.sinceStart ?? -Infinity) - (a.p.sinceStart ?? -Infinity));

  const tile = (value, label) => `<div class="tile"><strong>${value}</strong><span>${label}</span></div>`;
  view.innerHTML = `
    <div class="stat-tiles">
      ${tile(fmtNum(o.daysThisMonth), 'Trainingstage diesen Monat')}
      ${tile(fmtNum(Math.round(o.avgDaysPerWeek * 10) / 10), 'Ø Tage pro Woche (7 Wochen)')}
      ${tile(`${fmtNum(o.streak)} 🔥`, o.streak === 1 ? 'Woche in Folge' : 'Wochen in Folge')}
      ${tile(fmtVol(o.volumeThisWeek), 'Volumen diese Woche')}
    </div>

    <section class="card">
      <h2>Trainingskalender</h2>
      <div class="scroll-x">${heatmap(sessions, volumeOf)}</div>
    </section>

    <section class="card">
      <h2>Trainingstage pro Woche</h2>
      ${barChart(weeks, (w) => w.days, (v) => `${fmtNum(v)} ${v === 1 ? 'Tag' : 'Tage'}`, 'Trainingstage pro Woche, letzte 12 Wochen')}
    </section>

    <section class="card">
      <h2>Volumen pro Woche</h2>
      ${barChart(weeks, (w) => w.volume, fmtVol, 'Volumen pro Woche, letzte 12 Wochen')}
      <p class="hint">Volumen = Wiederholungen × Gewicht, über alle Sätze (Kurzhanteln ×2; ohne Stufen- und Körpergewichtsübungen).</p>
    </section>

    <section class="card">
      <h2>Fortschritt pro Gerät</h2>
      <ul class="list compact">
        ${byMachine
          .map(
            ({ m, count, last, p }) => `<li><a href="#/m/${m.id}">
              <div class="li-main"><strong>${esc(m.name)}</strong><small>${count}× · zuletzt ${fmtAgo(last.date)}</small></div>
              <div class="li-side"><span class="${p.sinceStart > 0 ? 'up' : p.sinceStart < 0 ? 'down' : ''}">${fmtPct(p.sinceStart)}</span><small>${progressLabel(loadOf(m))} seit Beginn</small></div>
            </a></li>`
          )
          .join('')}
      </ul>
    </section>
    <p class="hint">Tippe auf Balken oder Kalendertage, um die Werte zu sehen.</p>
  `;
}

// ---------- Apple Watch ----------

async function inbox(initial = '') {
  setHeader('Watch-Einträge', '#/');
  view.innerHTML = `
    <p class="info">Führe auf dem iPhone den Kurzbefehl <strong>„Gym Log übernehmen“</strong> aus und füge die Einträge dann hier ein.</p>
    <button class="btn primary big" id="paste">Aus Zwischenablage einfügen</button>
    <details class="manual">
      <summary>Text manuell einfügen</summary>
      <textarea id="raw" rows="5" placeholder="GT1;…">${esc(initial)}</textarea>
      <button class="btn ghost small" id="check">Prüfen</button>
    </details>
    <div id="preview"></div>
  `;

  const machines = new Map((await db.getMachines()).map((m) => [m.id, m]));
  const preview = document.getElementById('preview');
  const raw = document.getElementById('raw');

  async function show(text) {
    const { entries, errors } = watch.parseWatchLog(text);
    const all = await db.getAllSessions();
    const known = new Set(all.map(watch.sessionKey));
    const seen = new Set();
    const rows = entries.map((e) => {
      const key = watch.sessionKey(e);
      const status = !machines.has(e.machineId) ? 'unknown' : known.has(key) || seen.has(key) ? 'dup' : 'new';
      seen.add(key);
      return { ...e, status };
    });
    const fresh = rows.filter((r) => r.status === 'new');
    if (!rows.length && !errors.length) {
      preview.innerHTML = `<p class="empty">Keine Einträge gefunden.</p>`;
      return;
    }
    const label = { new: '', dup: 'schon übernommen', unknown: 'unbekanntes Gerät' };
    preview.innerHTML = `
      <section class="card">
        <h2>${fresh.length} neue${fresh.length === 1 ? 's' : ''} Training${fresh.length === 1 ? '' : 's'}</h2>
        <ul class="list compact">
          ${rows
            .map(
              (r) => `<li class="${r.status === 'new' ? '' : 'muted'}"><div class="row-item">
                <div class="li-main"><strong>${esc(machines.get(r.machineId)?.name ?? r.machineId)}</strong><small>${fmtDate(r.date)} · ${esc(setsSummary(r.sets, loadOf(machines.get(r.machineId))))}</small></div>
                <div class="li-side"><small>${label[r.status]}</small></div>
              </div></li>`
            )
            .join('')}
        </ul>
        ${errors.length ? `<p class="hint">${errors.length} Zeile${errors.length === 1 ? '' : 'n'} übersprungen: ${errors.map((e) => esc(e.reason)).join(', ')}</p>` : ''}
      </section>
      ${fresh.length ? `<button class="btn primary big" id="apply">${fresh.length} übernehmen</button>` : ''}
    `;
    const apply = document.getElementById('apply');
    if (apply)
      apply.onclick = async () => {
        apply.disabled = true;
        const recordMsgs = [];
        for (const r of fresh.sort((a, b) => a.date.localeCompare(b.date))) {
          const session = { id: db.uid(), machineId: r.machineId, date: r.date, sets: r.sets, note: '⌚ Apple Watch', createdAt: new Date().toISOString() };
          const prev = await db.getSessions(r.machineId);
          if (st.newRecords(session, prev, { mode: loadOf(machines.get(r.machineId)).mode }).length) recordMsgs.push(machines.get(r.machineId).name);
          await db.saveSession(session);
        }
        toast(
          recordMsgs.length
            ? `🏆 ${fresh.length} übernommen, neuer Rekord: ${recordMsgs.join(', ')}`
            : `${fresh.length} Training${fresh.length === 1 ? '' : 's'} übernommen 💪`,
          4500
        );
        location.replace('#/');
      };
  }

  document.getElementById('paste').onclick = async () => {
    try {
      const text = await navigator.clipboard.readText();
      raw.value = text;
      show(text);
    } catch {
      raw.closest('details').open = true;
      raw.focus();
      toast('Zwischenablage nicht lesbar – bitte manuell einfügen.');
    }
  };
  document.getElementById('check').onclick = () => show(raw.value);
  if (initial) show(initial);
}

function watchHelp() {
  setHeader('Anleitung Apple Watch', '#/settings');
  view.innerHTML = `
    <section class="card prose">
      <h2>So funktioniert es</h2>
      <p>Auf der Watch speichert ein Kurzbefehl jedes Training als Erinnerung in der Liste <strong>„Gym Log“</strong>. Die Erinnerungen synchronisieren sich später (das kann ein paar Minuten dauern) aufs iPhone. Dort holt ein zweiter Kurzbefehl sie ab, und du fügst sie hier ein.</p>
      <p class="hint">Die Namen der Aktionen können je nach iOS-Version leicht abweichen. Tipp: In der Kurzbefehle-App über die Suche nach dem Aktionsnamen hinzufügen.</p>
    </section>

    <section class="card prose">
      <h2>1. Vorbereitung</h2>
      <ol>
        <li>In <strong>Erinnerungen</strong> die Liste <strong>„Gym Log“</strong> anlegen.</li>
        <li>Hier in ⚙︎ auf <strong>„Geräteliste für Watch kopieren“</strong> tippen.</li>
      </ol>
    </section>

    <section class="card prose">
      <h2>2. Kurzbefehl „Training“ (für die Watch)</h2>
      <ol>
        <li><strong>Text</strong>: die kopierte Geräteliste einfügen.</li>
        <li><strong>Wörterbuch abrufen</strong> (Eingabe: Text) → Variable <code>Geräte</code>.</li>
        <li><strong>Aus Liste auswählen</strong>: Liste = <code>Geräte</code>, Aufforderung „Gerät?“.</li>
        <li><strong>Wörterbuchwert abrufen</strong>: Wert für Schlüssel = <code>Ausgewähltes Objekt</code> in <code>Geräte</code> → Variable <code>Gerät</code>.</li>
        <li><strong>Wörterbuchwert abrufen</strong>: Wert für <code>info</code> in <code>Gerät</code> → <strong>Ergebnis einblenden</strong>. Hier siehst du die Einstellungen und dein letztes Training.</li>
        <li><strong>Nach Eingabe fragen</strong>: Zahl, „Wie viele Sätze?“, Standard 3.</li>
        <li><strong>Wiederholen</strong> (Anzahl = die Eingabe). Innerhalb:
          <ul>
            <li><strong>Nach Eingabe fragen</strong>: Zahl, „Satz <code>Wiederholungsindex</code>: Wdh.?“</li>
            <li><strong>Nach Eingabe fragen</strong>: Zahl, Dezimalzahlen erlauben, „Gewicht (kg)?“</li>
            <li><strong>Text</strong>: <code>Wdh.</code>x<code>Gewicht</code> (z. B. 12x40) → <strong>Zu Variable hinzufügen</strong> <code>Sätze</code>.</li>
          </ul>
        </li>
        <li><strong>Text kombinieren</strong>: <code>Sätze</code> mit eigenem Trennzeichen <strong>/</strong>.</li>
        <li><strong>Datum formatieren</strong>: Aktuelles Datum, Format „Eigenes“: <code>yyyy-MM-dd</code>.</li>
        <li><strong>Neue Erinnerung hinzufügen</strong> in Liste „Gym Log“ mit dem Text:<br>
          <code>GT1;</code><em>Wert für id in Gerät</em><code>;</code><em>Formatiertes Datum</em><code>;</code><em>Kombinierter Text</em></li>
        <li>In den Details des Kurzbefehls <strong>„Auf Apple Watch zeigen“</strong> einschalten.</li>
      </ol>
      <p class="hint">Beispiel für eine fertige Erinnerung: <code>GT1;abc123;2026-10-10;12x40/10x42,5/8x45</code></p>
    </section>

    <section class="card prose">
      <h2>3. Kurzbefehl „Gym Log übernehmen“ (fürs iPhone)</h2>
      <ol>
        <li><strong>Erinnerungen suchen</strong>: Liste ist „Gym Log“, „Ist erledigt“ ist aus.</li>
        <li><strong>Text kombinieren</strong>: die gefundenen Erinnerungen mit <strong>Neue Zeile</strong>.</li>
        <li><strong>In Zwischenablage kopieren</strong>.</li>
        <li><strong>Wiederholen mit jedem Objekt</strong> in den gefundenen Erinnerungen: <strong>Erinnerung bearbeiten</strong> → „Ist erledigt“ einschalten. (Alternativ: <strong>Erinnerungen entfernen</strong>.)</li>
      </ol>
      <p>Danach den Gym Tracker öffnen, auf <strong>„⌚ Watch-Einträge einfügen“</strong> tippen und einfügen. Bereits übernommene Trainings werden erkannt und nicht doppelt gespeichert.</p>
    </section>

    <section class="card prose">
      <h2>Ein Kurzbefehl pro Split oder Kategorie</h2>
      <p>Damit auf der Watch nur die Geräte des Trainingstags erscheinen (z. B. Split „Push“ oder Kategorie „Beine“):</p>
      <ol>
        <li>Einen Split anlegen (Startseite → „+ Split anlegen“) oder am Gerät Kategorien vergeben. Bei Splits erscheinen die Geräte auf der Watch nummeriert in deiner Reihenfolge.</li>
        <li>In der Kurzbefehle-App den Kurzbefehl „Training“ lange drücken → <strong>Duplizieren</strong> und umbenennen, z. B. „Training Beine“.</li>
        <li>Hier in ⚙︎ auf <strong>„Split ‚Push‘ kopieren“</strong> bzw. <strong>„Liste ‚Beine‘ kopieren“</strong> tippen und im Duplikat die erste Text-Aktion ersetzen.</li>
        <li>Beim Duplikat ggf. „Auf Apple Watch zeigen“ wieder einschalten.</li>
      </ol>
      <p class="hint">Alle Kurzbefehle schreiben in dieselbe Liste „Gym Log“; der Import ordnet die Trainings über die Geräte-ID zu.</p>
    </section>

    <section class="card prose">
      <h2>Neue Geräte oder geänderte Einstellungen</h2>
      <p>Liste erneut kopieren und in Schritt 2.1 den Text ersetzen. „Zuletzt“ auf der Watch ist der Stand vom Kopieren – nach dem Training also neu kopieren, wenn du die aktuellen Werte sehen möchtest.</p>
    </section>
  `;
}

// ---------- Einstellungen / Backup ----------

// ---------- Sicherung in GitHub ----------

function fmtWhen(iso) {
  if (!iso) return 'noch nie';
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return today ? `heute ${time}` : `${d.toLocaleDateString('de-DE')} ${time}`;
}

function renderSyncCard(card) {
  const cfg = sync.getConfig();
  const state = sync.getState();
  if (!cfg) {
    card.innerHTML = `
      <h2>Sicherung in GitHub</h2>
      <p class="hint">Sichert deine Daten automatisch nach jeder Änderung in ein <strong>privates</strong> GitHub-Repo – mit Versionsverlauf.</p>
      <details class="manual">
        <summary>Einrichtung (einmalig)</summary>
        <ol class="steps">
          <li>Auf GitHub ein <strong>neues privates Repo</strong> anlegen, z. B. <code>gym-tracker-daten</code> (nicht das öffentliche App-Repo).</li>
          <li>GitHub → Settings → Developer settings → <strong>Fine-grained tokens</strong> → neuer Token: nur dieses Repo, Berechtigung <strong>Contents: Read and write</strong>.</li>
          <li>Token unten eintragen und „Verbinden & testen“ tippen.</li>
        </ol>
      </details>
      <form id="sync-form" class="form" autocomplete="off">
        <label>GitHub-Benutzer
          <input name="owner" value="dertika" autocapitalize="off" autocorrect="off" spellcheck="false" required>
        </label>
        <label>Privates Repo
          <input name="repo" value="gym-tracker-daten" autocapitalize="off" autocorrect="off" spellcheck="false" required>
        </label>
        <label>Token
          <input name="token" type="password" placeholder="github_pat_…" autocapitalize="off" autocorrect="off" spellcheck="false" required>
        </label>
        <button class="btn primary" type="submit">Verbinden & testen</button>
      </form>
      <p class="hint">Der Token bleibt nur auf diesem Gerät gespeichert und gilt nur für dieses eine Repo.</p>`;
    card.querySelector('#sync-form').onsubmit = async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      btn.textContent = 'Prüfe …';
      const fd = new FormData(e.target);
      try {
        const info = await sync.connect({ owner: fd.get('owner'), repo: fd.get('repo'), token: fd.get('token') });
        if (info.hasBackup && confirm('Im Repo liegt bereits eine Sicherung. Diese jetzt wiederherstellen? (Abbrechen = aktuelle Daten auf diesem Gerät hochladen)')) {
          await sync.restore(await sync.fetchBackup());
          toast('Sicherung wiederhergestellt');
        } else {
          await sync.backup({ force: true });
          toast('Verbunden – erste Sicherung erstellt ✓');
        }
        settings();
      } catch (err) {
        toast(err.message, 4500);
        btn.disabled = false;
        btn.textContent = 'Verbinden & testen';
      }
    };
    return;
  }

  const status = state.error
    ? `<span class="down">⚠︎ ${esc(state.error)}</span>`
    : state.pending
      ? 'Sicherung ausstehend …'
      : `Zuletzt gesichert: <strong>${fmtWhen(state.lastBackup)}</strong>`;
  card.innerHTML = `
    <h2>Sicherung in GitHub</h2>
    <p>Repo: <strong>${esc(cfg.owner)}/${esc(cfg.repo)}</strong></p>
    <p class="hint" id="sync-status">${status}</p>
    <button class="btn primary" id="sync-now">Jetzt sichern</button>
    <button class="btn ghost" id="sync-restore">Aus GitHub wiederherstellen</button>
    <a class="btn ghost" href="https://github.com/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/commits" target="_blank" rel="noopener">Versionsverlauf auf GitHub</a>
    <button class="btn danger" id="sync-off">Trennen</button>`;

  card.querySelector('#sync-now').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const uploaded = await sync.backup();
      toast(uploaded ? 'Gesichert ✓' : 'Schon aktuell ✓');
    } catch (err) {
      toast(err.message, 4500);
    }
    renderSyncCard(card);
  };
  card.querySelector('#sync-restore').onclick = async () => {
    try {
      const data = await sync.fetchBackup();
      if (!data) return toast('Im Repo liegt noch keine Sicherung.');
      const when = data.exportedAt ? fmtWhen(data.exportedAt) : 'unbekannt';
      if (!confirm(`Sicherung aus GitHub wiederherstellen? Die Daten auf diesem Gerät werden ersetzt.\n\nStand: ${when} · ${data.machines.length} Geräte · ${data.sessions.length} Trainings`)) return;
      await sync.restore(data);
      toast('Sicherung wiederhergestellt');
      settings();
    } catch (err) {
      toast(err.message, 4500);
    }
  };
  card.querySelector('#sync-off').onclick = () => {
    if (!confirm('Automatische Sicherung trennen? Die Sicherung im Repo bleibt erhalten, der Token wird von diesem Gerät entfernt.')) return;
    sync.disconnect();
    renderSyncCard(card);
  };
}

async function settings() {
  setHeader('Einstellungen', '#/');
  const machines = await db.getMachines();
  const sessions = await db.getAllSessions();
  const splits = await db.getSplits();
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted() : false;

  view.innerHTML = `
    <section class="card">
      <h2>Daten</h2>
      <p>${machines.length} Geräte · ${sessions.length} Trainings</p>
      <p class="hint">${sync.getConfig() ? 'Daten liegen auf diesem Gerät und werden automatisch in GitHub gesichert (siehe unten).' : 'Alle Daten liegen nur auf diesem Gerät. Richte unten die automatische Sicherung ein oder exportiere regelmäßig (z. B. in iCloud Drive).'}</p>
      <button class="btn primary" id="export">Sicherung exportieren</button>
      <label class="btn ghost">
        Sicherung importieren
        <input type="file" id="import" accept="application/json,.json" hidden>
      </label>
      <p class="hint">Speicher dauerhaft: ${persisted ? 'ja ✓' : 'nicht garantiert – App über „Zum Home-Bildschirm“ installieren.'}</p>
    </section>
    <section class="card" id="sync-card"></section>
    <section class="card">
      <h2>Apple Watch</h2>
      <p class="hint">Trainings per Kurzbefehl auf der Watch erfassen, ohne iPhone im Studio.</p>
      <p class="hint">Liste nach dem Training neu kopieren, damit „Zuletzt“ auf der Watch aktuell ist.</p>
      ${splits
        .slice()
        .sort((a, b) => (inPlan(a, activePlan(splits)) ? 0 : 1) - (inPlan(b, activePlan(splits)) ? 0 : 1))
        .map((sp) => `<button class="btn ghost copy-watch" data-split="${sp.id}">Split „${esc(sp.name)}“${splitPlans(sp).length ? ` (${esc(splitPlans(sp).join(', '))})` : ''} kopieren (${watch.splitMachines(sp, machines).length})</button>`)
        .join('')}
      ${watch
        .allCategories(machines)
        .map((c) => {
          const n = machines.filter((m) => (m.categories || []).includes(c)).length;
          return `<button class="btn ghost copy-watch" data-cat="${esc(c)}">Liste „${esc(c)}“ kopieren (${n})</button>`;
        })
        .join('')}
      <button class="btn primary copy-watch" id="copy-watch" data-cat="">Alle Geräte kopieren (${machines.length})</button>
      <a class="btn ghost" href="#/inbox">Watch-Einträge einfügen</a>
      <a class="btn ghost" href="#/watch-help">Anleitung</a>
    </section>
    <section class="card">
      <h2>Info</h2>
      <p class="hint">Gym Tracker – QR-Code am Gerät scannen, Einstellungen ablesen, Sätze erfassen. Funktioniert offline.</p>
    </section>
  `;

  const lastByMachine = {};
  sessions.forEach((x) => {
    if (!lastByMachine[x.machineId] || x.date > lastByMachine[x.machineId].date) lastByMachine[x.machineId] = x;
  });
  view.querySelectorAll('.copy-watch').forEach((btn) => (btn.onclick = async () => {
    const cat = btn.dataset.cat || null;
    const split = btn.dataset.split ? splits.find((sp) => sp.id === btn.dataset.split) : null;
    const config = split
      ? (() => {
          const e = watch.splitWatchEntries(split, machines);
          return watch.buildWatchConfig(e.machines, lastByMachine, null, { labels: e.labels });
        })()
      : watch.buildWatchConfig(machines, lastByMachine, cat);
    const json = JSON.stringify(config);
    const n = Object.keys(config).length;
    try {
      await navigator.clipboard.writeText(json);
      toast(`${split ? `Split „${split.name}“` : cat ? `„${cat}“` : 'Geräteliste'} kopiert (${n} Geräte)`);
    } catch {
      prompt('Kopieren nicht möglich – bitte manuell kopieren:', json);
    }
  }));

  renderSyncCard(document.getElementById('sync-card'));

  document.getElementById('export').onclick = async () => {
    const data = await db.exportAll();
    const name = `gym-tracker-${todayIso()}.json`;
    const file = new File([JSON.stringify(data, null, 2)], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: name });
        return;
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    const url = URL.createObjectURL(file);
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  document.getElementById('import').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!confirm(`Sicherung mit ${data.machines?.length ?? 0} Geräten und ${data.sessions?.length ?? 0} Trainings importieren? Aktuelle Daten werden ersetzt.`)) return;
      await db.importAll(data);
      toast('Import erfolgreich');
      settings();
    } catch (err) {
      toast(`Import fehlgeschlagen: ${err.message}`);
    }
  };
}

// ---------- Start ----------

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW-Registrierung fehlgeschlagen', e));
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

sync.start((err) => toast(`Sicherung fehlgeschlagen: ${err.message}`, 4500));

// Neues Gerät bzw. gelöschte Daten: Sicherung anbieten.
(async () => {
  if (!sync.getConfig()) return;
  const [machines, sessions] = await Promise.all([db.getMachines(), db.getAllSessions()]);
  if (machines.length || sessions.length) return;
  try {
    const data = await sync.fetchBackup();
    if (!data || !data.machines?.length) return;
    const when = data.exportedAt ? fmtWhen(data.exportedAt) : 'unbekannt';
    if (confirm(`Keine Daten auf diesem Gerät. Sicherung aus GitHub wiederherstellen?\n\nStand: ${when} · ${data.machines.length} Geräte · ${data.sessions.length} Trainings`)) {
      await sync.restore(data);
      toast('Sicherung wiederhergestellt');
      render();
    }
  } catch (err) {
    console.warn('Sicherung nicht abrufbar', err);
  }
})();

render();
