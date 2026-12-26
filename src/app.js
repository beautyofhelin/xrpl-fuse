import {
  RIPPLE_EPOCH_OFFSET,
  FUSE_SECONDS,
  rippleToUnix,
  activationUnix,
  fuseProgress,
  formatCountdown,
  simulateFlip,
  filterAmendments,
} from './amendments.js';
import { loadSnapshot, loadLive, NODE_URL, TALLIES_URL } from './data.js';
import { SUMMARIES } from './summaries.js';

const $ = (id) => document.getElementById(id);
const REFRESH_MS = 30000;

const state = {
  model: null,
  source: 'loading', // live | saved
  responses: null,
  timing: null,
  fetchedAt: null,
  savedAt: null,
  tab: 'all',
  query: '',
  sort: 'status',
  simId: null,
  simYes: null,
  simTouched: false,
  drawerId: null,
  rawTab: 'ledger_entry',
  lastFocus: null,
};

const nf = new Intl.NumberFormat('en-US');
const utcFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const localTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local'; } catch { return 'local'; } })();
const localFmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' });

function fmtUtc(unix) { return utcFmt.format(new Date(unix * 1000)).replace(',', '') + ' UTC'; }
function fmtLocal(unix) { return localFmt.format(new Date(unix * 1000)).replace(',', ''); }
function nowUnix() { return Date.now() / 1000; }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function pct(x) { return (x * 100).toFixed(1) + '%'; }
function nameHtml(n) { return esc(n).replace(/_/g, '_<wbr>'); }
function shortHash(h) { return h.slice(0, 8) + '…' + h.slice(-6); }

function statusLabel(a) {
  if (a.status === 'fuse') return '14-day window';
  if (a.status === 'voting') return 'Voting';
  return 'Enabled';
}

function byId(id) { return state.model ? state.model.amendments.find((a) => a.id === id) : null; }

// ---------- source badge ----------
function renderBadge() {
  const b = $('source-badge');
  const t = $('source-text');
  b.classList.remove('badge-live', 'badge-saved', 'badge-wait');
  if (state.source === 'live' && state.model) {
    b.classList.add('badge-live');
    b.dataset.state = 'live';
    t.textContent = 'Live · Ledger #' + nf.format(state.model.ledgerIndex);
  } else if (state.source === 'saved' && state.model) {
    b.classList.add('badge-saved');
    b.dataset.state = 'saved';
    const d = state.savedAt ? dateFmt.format(new Date(state.savedAt)).replace(',', '') : '';
    t.textContent = 'Saved snapshot' + (d ? ' · ' + d : '');
  } else {
    b.classList.add('badge-wait');
    b.dataset.state = 'loading';
    t.textContent = 'Loading';
  }
}

// ---------- stats ----------
function renderStats() {
  const m = state.model;
  if (!m) return;
  $('st-ledger').textContent = '#' + nf.format(m.ledgerIndex);
  $('st-close').textContent = m.closeTimeUnix ? 'closed ' + fmtUtc(m.closeTimeUnix) : '';
  if (m.threshold !== null && m.validations !== null) {
    $('st-quorum').textContent = m.threshold + ' of ' + m.validations;
    $('st-quorum-s').textContent = 'yes votes needed (' + pct(m.threshold / m.validations) + ')';
  } else {
    $('st-quorum').textContent = '—';
  }
  $('st-fuse').textContent = String(m.counts.fuse);
  $('st-voting').textContent = String(m.counts.voting);
  $('st-voting-s').textContent = m.counts.obsolete ? 'not enabled, below threshold · ' + m.counts.obsolete + ' obsolete' : 'not enabled, below threshold';
  $('st-enabled').textContent = String(m.counts.enabled);
}

// ---------- fuse ----------
function voteBarHtml(a, cls) {
  if (a.count === null || !a.validations) return '<div class="vote-bar"></div>';
  const w = Math.min(100, (a.count / a.validations) * 100);
  const thr = a.threshold !== null ? (a.threshold / a.validations) * 100 : null;
  return '<div class="vote-bar"><div class="vote-fill ' + cls + '" style="width:' + w.toFixed(2) + '%"></div>' +
    (thr !== null ? '<div class="vote-thr" style="left:' + thr.toFixed(2) + '%"></div>' : '') + '</div>';
}

function fuseCardHtml(a) {
  const start = rippleToUnix(a.majority);
  const act = activationUnix(a.majority);
  const summary = SUMMARIES[a.id];
  const votes = a.count !== null && a.validations ? a.count + ' of ' + a.validations : 'not reported';
  const share = a.count !== null && a.validations ? pct(a.count / a.validations) + ' yes' : '';
  return '<article class="fuse-card" data-fuse="' + a.id + '">' +
    '<div class="fuse-top">' +
      '<div>' +
        '<span class="fuse-status">Majority held · 14-day window</span>' +
        '<h3 class="fuse-name">' + nameHtml(a.name) + '</h3>' +
        (summary ? '<p class="fuse-sum">' + esc(summary) + '</p>' : '') +
      '</div>' +
      '<div class="fuse-clock">' +
        '<span class="fuse-clock-k">Estimated time to activation</span>' +
        '<span class="fuse-clock-v" data-countdown="' + a.id + '">—</span>' +
      '</div>' +
    '</div>' +
    '<div class="track" role="progressbar" aria-label="Progress through the 14-day window" aria-valuemin="0" aria-valuemax="100"><div class="track-fill" data-progress="' + a.id + '" style="width:0%"></div></div>' +
    '<div class="track-ticks"><span>Day 0 · majority recorded</span><span data-progress-label="' + a.id + '"></span><span>Day 14 · activation</span></div>' +
    '<div class="fuse-meta">' +
      '<div><span class="k">Validator support</span><span class="v">' + votes + '</span><span class="sub">' + share + (a.threshold !== null ? ' · threshold ' + a.threshold : '') + '</span><div style="margin-top:10px">' + voteBarHtml(a, 'em') + '</div></div>' +
      '<div><span class="k">Majority started</span><span class="v">' + fmtUtc(start) + '</span><span class="sub">' + fmtLocal(start) + ' ' + esc(localTz) + '</span></div>' +
      '<div><span class="k">Estimated activation</span><span class="v">' + fmtUtc(act) + '</span><span class="sub">' + fmtLocal(act) + ' ' + esc(localTz) + '</span></div>' +
      '<div><span class="k">Majority ledger close time</span><span class="v">' + nf.format(a.majority) + '</span><span class="sub">Ripple epoch seconds</span></div>' +
    '</div>' +
    '<div class="fuse-foot"><span class="hash">' + a.id + '</span><button class="linkbtn" type="button" data-open="' + a.id + '">Details</button></div>' +
  '</article>';
}

function spotlightHtml() {
  const m = state.model;
  const top = m.amendments
    .filter((a) => a.status === 'voting' && !a.obsolete && a.count !== null)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 5);
  return '<div class="panel spot">' +
    '<h3>No amendment is in the 14-day window right now.</h3>' +
    '<p>No majority is recorded on the ledger at this moment. These are the amendments closest to the threshold' + (m.threshold !== null ? ' of ' + m.threshold + ' yes votes' : '') + '.</p>' +
    '<div class="spot-list">' + top.map((a) =>
      '<div class="spot-row"><button class="am-name" type="button" data-open="' + a.id + '">' + nameHtml(a.name) + '</button>' +
      voteBarHtml(a, 'am') +
      '<span class="votes">' + a.count + ' <small>/ ' + a.validations + '</small></span></div>').join('') +
    '</div></div>';
}

function renderFuse() {
  const m = state.model;
  const box = $('fuse-list');
  if (!m) return;
  const active = m.amendments.filter((a) => a.status === 'fuse').sort((a, b) => a.majority - b.majority);
  box.innerHTML = active.length ? active.map(fuseCardHtml).join('') : spotlightHtml();
  tick();
}

function tick() {
  if (!state.model) return;
  const now = nowUnix();
  for (const a of state.model.amendments) {
    if (a.status !== 'fuse') continue;
    const p = fuseProgress(a.majority, now);
    const c = document.querySelector('[data-countdown="' + a.id + '"]');
    if (c) {
      if (p.due) { c.textContent = 'Due: waiting for the flag ledger'; c.classList.add('due'); }
      else { c.textContent = formatCountdown(p.remaining); c.classList.remove('due'); }
    }
    const bar = document.querySelector('[data-progress="' + a.id + '"]');
    if (bar) {
      bar.style.width = (p.fraction * 100).toFixed(3) + '%';
      bar.parentElement.setAttribute('aria-valuenow', (p.fraction * 100).toFixed(1));
    }
    const lab = document.querySelector('[data-progress-label="' + a.id + '"]');
    if (lab) {
      const day = Math.min(14, p.fraction * 14);
      lab.textContent = (p.fraction * 100).toFixed(1) + '% · day ' + day.toFixed(1);
    }
  }
  if (state.drawerId) updateDrawerCountdown();
}

// ---------- simulator ----------
function simCandidates() {
  return state.model.amendments
    .filter((a) => !a.enabled && a.count !== null && a.validations)
    .sort((a, b) => {
      if (a.status !== b.status) return a.status === 'fuse' ? -1 : 1;
      if (a.obsolete !== b.obsolete) return a.obsolete ? 1 : -1;
      return b.count - a.count || a.name.localeCompare(b.name);
    });
}

function renderSimOptions() {
  const sel = $('sim-select');
  const list = simCandidates();
  if (!list.length) { sel.innerHTML = ''; return; }
  if (!state.simId || !list.find((a) => a.id === state.simId)) {
    state.simId = list[0].id;
    state.simTouched = false;
  }
  sel.innerHTML = list.map((a) => '<option value="' + a.id + '">' + esc(a.name) + (a.status === 'fuse' ? ' · 14-day window' : '') + (a.obsolete ? ' · obsolete' : '') + ' · ' + a.count + '/' + a.validations + '</option>').join('');
  sel.value = state.simId;
}

function renderSim() {
  const a = byId(state.simId);
  if (!a) return;
  const V = a.validations;
  const T = a.threshold ?? state.model.threshold;
  if (!state.simTouched || state.simYes === null) state.simYes = a.count;
  const range = $('sim-range');
  range.max = String(V);
  range.value = String(state.simYes);
  $('sim-scale-max').textContent = String(V);
  const r = simulateFlip({ yes: Number(range.value), validations: V, threshold: T, onChainMajority: a.status === 'fuse' });
  state.simYes = r.yes;
  $('sim-out').textContent = r.yes + ' of ' + V;

  const bars = $('sim-bars');
  bars.style.setProperty('--n', String(V));
  let html = '';
  for (let i = 1; i <= V; i++) {
    const cls = ['vb'];
    if (i <= r.yes) cls.push('yes');
    if (i <= r.yes && r.meets) cls.push('meet');
    if (i === T) cls.push('thr');
    html += '<span class="' + cls.join(' ') + '"></span>';
  }
  bars.innerHTML = html;

  const res = $('sim-result');
  res.className = 'sim-result ' + r.outcome;
  res.dataset.outcome = r.outcome;
  const name = esc(a.name);
  let title = '';
  let text = '';
  if (r.outcome === 'holds') {
    title = 'Majority holds. The 14-day clock keeps running.';
    text = r.marginAbove === 0
      ? 'At ' + r.yes + ' yes votes, ' + name + ' sits exactly on the threshold of ' + T + '. One validator switching away would clear the majority and reset the clock to zero.'
      : 'With ' + r.yes + ' yes votes, ' + name + ' is ' + r.marginAbove + ' above the threshold of ' + T + '. It can lose ' + r.marginAbove + ' vote' + (r.marginAbove === 1 ? '' : 's') + ' and stay in the window. Losing ' + (r.marginAbove + 1) + ' would clear the majority and reset the 14-day clock to zero.';
  } else if (r.outcome === 'reset') {
    title = 'Below the threshold. The 14-day clock resets to zero.';
    text = 'With ' + r.yes + ' yes votes, ' + name + ' is ' + r.needed + ' short of ' + T + '. The ledger would remove its majority. If it reaches ' + T + ' again later, a new 14-day period starts from that moment, and the time already counted is lost.';
  } else if (r.outcome === 'starts') {
    title = 'Threshold reached. A new 14-day window would start.';
    text = 'With ' + r.yes + ' yes votes, ' + name + ' meets the threshold of ' + T + '. The ledger would record a majority, and the amendment would be enabled 14 days later if support holds.';
  } else {
    title = 'Below the threshold. No countdown.';
    text = 'With ' + r.yes + ' yes votes, ' + name + ' needs ' + r.needed + ' more to reach ' + T + ' of ' + V + '.';
  }
  if (a.obsolete) text += ' Note: ' + a.name + ' is marked obsolete, so newer servers no longer vote for it.';
  res.innerHTML = '<strong>' + title + '</strong><p>' + text + '</p>';

  $('sim-current').textContent = a.count + ' of ' + V + (a.status === 'fuse' ? ' · in window' : '');
  $('sim-threshold').textContent = T + ' of ' + V + ' (' + pct(T / V) + ')';
  $('sim-share').textContent = pct(r.share) + ' · ' + r.no + ' without a yes vote';
}

// ---------- explorer ----------
function renderTabs() {
  const m = state.model;
  const n = { all: m.counts.total, fuse: m.counts.fuse, voting: m.counts.voting, enabled: m.counts.enabled, vetoed: m.counts.vetoed };
  document.querySelectorAll('.tab[data-tab]').forEach((b) => {
    b.setAttribute('aria-selected', b.dataset.tab === state.tab ? 'true' : 'false');
    b.querySelector('.tab-n').textContent = String(n[b.dataset.tab]);
  });
}

function rowDate(a) {
  if (a.status === 'fuse') return 'activates ~' + dateFmt.format(new Date(activationUnix(a.majority) * 1000)).replace(',', '');
  if (a.status === 'enabled' && a.enabledOn) return 'enabled ' + dateFmt.format(new Date(a.enabledOn)).replace(',', '');
  if (a.introduced) return 'since v' + a.introduced;
  return '';
}

function renderRows() {
  const m = state.model;
  if (!m) return;
  renderTabs();
  const list = filterAmendments(m.amendments, { tab: state.tab, query: state.query, sort: state.sort });
  $('ex-count').textContent = list.length + ' of ' + m.counts.total + ' amendments shown';
  const rows = list.map((a) => {
    const cls = a.status;
    const votes = a.count !== null && a.validations ? a.count + ' <small>/ ' + a.validations + '</small>' : '<small>not reported</small>';
    const barCls = a.status === 'fuse' ? 'em' : a.status === 'enabled' ? 'sl' : 'am';
    return '<tr data-id="' + a.id + '">' +
      '<td><button class="am-name" type="button" data-open="' + a.id + '">' + nameHtml(a.name) + '</button>' + (a.obsolete && !a.enabled ? '<span class="tag">obsolete</span>' : '') + '<span class="am-hash">' + shortHash(a.id) + '</span></td>' +
      '<td><span class="pill ' + cls + '">' + statusLabel(a) + '</span></td>' +
      '<td class="num"><span class="votes">' + votes + '</span></td>' +
      '<td class="col-bar">' + voteBarHtml(a, barCls) + '</td>' +
      '<td class="col-when"><span class="when">' + esc(rowDate(a)) + '</span></td>' +
      '<td class="row-open" aria-hidden="true">›</td>' +
    '</tr>';
  });
  $('rows').innerHTML = rows.join('');
  $('no-results').hidden = list.length > 0;
  $('no-results').textContent = state.tab === 'vetoed'
    ? 'No vetoed amendments are reported. Public nodes do not publish veto information.'
    : 'No amendment matches that filter.';
  $('table').hidden = list.length === 0;
}

// ---------- drawer ----------
function drawerHtml(a) {
  const summary = SUMMARIES[a.id];
  const V = a.validations;
  const T = a.threshold;
  const voteLabel = a.enabled ? 'Recorded yes votes' : 'Current yes votes';
  let vote = '';
  if (a.count !== null && V) {
    vote = '<div class="d-vote"><div class="d-vote-row"><span>' + voteLabel + '</span><span class="mono">' + a.count + ' / ' + V + ' · ' + pct(a.count / V) + '</span></div>' +
      voteBarHtml(a, a.status === 'fuse' ? 'em' : a.enabled ? 'sl' : 'am') +
      (T !== null ? '<div class="d-vote-row" style="margin-top:8px"><span>Threshold marker at ' + T + '</span><span class="mono">' + pct(T / V) + '</span></div>' : '') + '</div>';
  } else {
    vote = '<p class="drawer-sum">No vote tally is published for this amendment.</p>';
  }

  const grid = [];
  grid.push(['Status', statusLabel(a) + (a.obsolete && !a.enabled ? ' · obsolete' : '')]);
  grid.push(['Threshold', T !== null && V ? T + ' of ' + V : '—']);
  if (a.introduced) grid.push(['Introduced in', 'xrpld ' + a.introduced]);
  if (a.xls) grid.push(['Standard', a.xls]);
  if (a.enabled && a.enabledOn) grid.push(['Enabled on', fmtUtc(Math.floor(new Date(a.enabledOn).getTime() / 1000))]);
  if (a.enabled && a.enabledInLedger) grid.push(['Enabled in ledger', '#' + nf.format(a.enabledInLedger)]);
  if (!a.knownToNode) grid.push(['Listed by', 'vote tallies only']);

  const mathRows = [];
  if (a.status === 'fuse') {
    const start = rippleToUnix(a.majority);
    const act = activationUnix(a.majority);
    const pr = fuseProgress(a.majority, nowUnix());
    mathRows.push(['Majority close time', nf.format(a.majority), 'Ripple epoch seconds']);
    mathRows.push(['+ epoch offset', nf.format(RIPPLE_EPOCH_OFFSET), 'seconds from 1970 to 2000']);
    mathRows.push(['= majority started', fmtUtc(start), fmtLocal(start) + ' ' + localTz]);
    mathRows.push(['+ 14 days', nf.format(FUSE_SECONDS) + ' s', '']);
    mathRows.push(['= activation (est.)', fmtUtc(act), fmtLocal(act) + ' ' + localTz]);
    mathRows.push(['Remaining', '<span data-drawer-countdown>' + (pr.due ? 'due' : formatCountdown(pr.remaining)) + '</span>', '', true]);
  } else if (a.status === 'voting') {
    if (a.count !== null && T !== null) {
      mathRows.push(['Yes votes', String(a.count), '']);
      mathRows.push(['Threshold', T + ' of ' + V, '']);
      mathRows.push(['Still needed', String(Math.max(0, T - a.count)), '']);
    }
    mathRows.push(['Majority on ledger', 'none', '']);
  } else {
    mathRows.push(['Enabled on ledger', 'yes', '']);
    if (a.enabledInLedger) mathRows.push(['Enabled in ledger', '#' + nf.format(a.enabledInLedger), '']);
  }
  const math = '<dl class="math">' + mathRows.map(([k, v, sub, raw]) =>
    '<div class="math-row"><dt>' + esc(k) + '</dt><dd class="mono">' + (raw ? v : esc(v)) + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</dd></div>').join('') + '</dl>';

  return '<h3>What it does</h3>' +
    (summary
      ? '<p class="drawer-sum">' + esc(summary) + '</p><p class="note">Summary based on the <a href="https://xrpl.org/resources/known-amendments" target="_blank" rel="noopener">XRP Ledger Known Amendments</a> page.</p>'
      : '<p class="drawer-sum">No verified summary is included for this amendment. Its on-chain name and hash are shown as recorded.</p>') +
    '<h3>Amendment ID</h3>' +
    '<div class="d-hash"><code id="drawer-hash">' + a.id + '</code><button class="btn btn-ghost" type="button" id="copy-hash">Copy</button></div>' +
    '<h3>Votes</h3>' + vote +
    '<h3>Facts</h3>' +
    '<div class="d-grid' + (grid.length % 2 ? ' odd' : '') + '">' + grid.map(([k, v]) => '<div><span class="k">' + esc(k) + '</span><span class="v">' + esc(v) + '</span></div>').join('') + '</div>' +
    '<h3>' + (a.status === 'fuse' ? 'Activation math' : 'Majority math') + '</h3>' +
    math +
    (a.txHash ? '<h3>Enable transaction</h3><p class="drawer-sum"><a class="mono" style="font-size:12.5px;overflow-wrap:anywhere" href="https://xrpscan.com/tx/' + esc(a.txHash) + '" target="_blank" rel="noopener">' + esc(a.txHash) + '</a></p>' : '');
}

function updateDrawerCountdown() {
  const el = document.querySelector('[data-drawer-countdown]');
  const a = byId(state.drawerId);
  if (!el || !a || a.status !== 'fuse') return;
  const p = fuseProgress(a.majority, nowUnix());
  el.textContent = p.due ? 'due' : formatCountdown(p.remaining);
}

function openDrawer(id, push) {
  const a = byId(id);
  if (!a) return;
  state.lastFocus = document.activeElement;
  state.drawerId = id;
  $('drawer-title').innerHTML = nameHtml(a.name).replace(/([a-z0-9])([A-Z])/g, '$1<wbr>$2');
  $('drawer-status').textContent = statusLabel(a);
  $('drawer-body').innerHTML = drawerHtml(a);
  $('drawer-body').scrollTop = 0;
  $('drawer').hidden = false;
  $('drawer-backdrop').hidden = false;
  document.body.classList.add('locked');
  $('drawer-close').focus();
  if (push !== false) history.replaceState(null, '', '#amendment=' + encodeURIComponent(a.name));
}

function closeDrawer() {
  if (!state.drawerId) return;
  state.drawerId = null;
  $('drawer').hidden = true;
  $('drawer-backdrop').hidden = true;
  document.body.classList.remove('locked');
  if (location.hash.startsWith('#amendment=')) history.replaceState(null, '', location.pathname + location.search);
  if (state.lastFocus && state.lastFocus.focus) state.lastFocus.focus();
}

function openFromHash() {
  if (!state.model || !location.hash.startsWith('#amendment=')) return;
  const name = decodeURIComponent(location.hash.slice('#amendment='.length)).toLowerCase();
  const a = state.model.amendments.find((x) => x.name.toLowerCase() === name);
  if (a) openDrawer(a.id, false);
}

// ---------- verifier ----------
function renderVerifier() {
  const kv = $('verify-kv');
  const m = state.model;
  if (!m) return;
  const live = state.source === 'live';
  const t = state.timing || {};
  const items = [
    ['Data shown', live ? 'Live' : 'Saved snapshot'],
    ['Ledger node', NODE_URL.replace('https://', '')],
    ['Vote tallies', 'api.xrpscan.com'],
    ['Validated ledger', '#' + nf.format(m.ledgerIndex)],
    ['Node response time', live && t.ledger_entry !== undefined ? t.ledger_entry + ' ms (ledger_entry)' : 'not measured'],
    ['Tallies response time', live && t.vote_tallies !== undefined ? t.vote_tallies + ' ms' : 'not measured'],
    [live ? 'Fetched at' : 'Snapshot saved at', live ? (state.fetchedAt ? fmtUtc(Math.floor(state.fetchedAt.getTime() / 1000)) : '—') : (state.savedAt ? fmtUtc(Math.floor(new Date(state.savedAt).getTime() / 1000)) : '—')],
    ['Ledger hash', m.ledgerHash ? shortHash(m.ledgerHash) : '—'],
  ];
  kv.innerHTML = items.map(([k, v]) => '<div><dt>' + esc(k) + '</dt><dd class="mono">' + esc(v) + '</dd></div>').join('');
  renderRaw();
}

function renderRaw() {
  const r = state.responses;
  if (!r) return;
  let data = r[state.rawTab];
  if (state.rawTab === 'ledger_entry' && data && data.result && data.result.node && Array.isArray(data.result.node.Amendments)) {
    const n = data.result.node;
    data = { result: { ...data.result, node: { ...n, Amendments: '[' + n.Amendments.length + ' enabled amendment IDs]' } } };
  }
  if (state.rawTab === 'vote_tallies' && Array.isArray(data)) {
    data = data.filter((a) => !a.enabled);
    data = { note: 'Only amendments that are not enabled are shown here.', amendments: data };
  }
  $('raw').textContent = JSON.stringify(data, null, 2);
  document.querySelectorAll('[data-raw]').forEach((b) => b.setAttribute('aria-selected', b.dataset.raw === state.rawTab ? 'true' : 'false'));
}

// ---------- render all ----------
function renderAll() {
  renderBadge();
  renderStats();
  renderFuse();
  renderSimOptions();
  renderSim();
  renderRows();
  renderVerifier();
  if (state.drawerId) {
    const a = byId(state.drawerId);
    if (a) $('drawer-body').innerHTML = drawerHtml(a);
  }
}

// ---------- events ----------
function bind() {
  $('refresh').addEventListener('click', () => refresh(true));

  document.querySelectorAll('.tab[data-tab]').forEach((b) => b.addEventListener('click', () => {
    state.tab = b.dataset.tab;
    renderRows();
  }));
  $('search').addEventListener('input', (e) => { state.query = e.target.value; renderRows(); });
  $('sort').addEventListener('change', (e) => { state.sort = e.target.value; renderRows(); });

  document.addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) { openDrawer(open.dataset.open); return; }
    const row = e.target.closest('tr[data-id]');
    if (row) { openDrawer(row.dataset.id); return; }
    if (e.target.id === 'copy-hash') {
      const text = $('drawer-hash').textContent;
      const done = () => { e.target.textContent = 'Copied'; setTimeout(() => { if (e.target.isConnected) e.target.textContent = 'Copy'; }, 1400); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => {});
      else done();
    }
  });

  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer-backdrop').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (!$('drawer').hidden) {
      if (e.key === 'Escape') closeDrawer();
      if (e.key === 'Tab') {
        const f = $('drawer').querySelectorAll('button, a[href], [tabindex="0"]');
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    }
  });

  $('sim-select').addEventListener('change', (e) => {
    state.simId = e.target.value;
    state.simTouched = false;
    renderSim();
  });
  $('sim-range').addEventListener('input', (e) => {
    state.simTouched = true;
    state.simYes = Number(e.target.value);
    renderSim();
  });
  $('sim-minus').addEventListener('click', () => { state.simTouched = true; state.simYes = Math.max(0, Number($('sim-range').value) - 1); renderSim(); });
  $('sim-plus').addEventListener('click', () => { state.simTouched = true; state.simYes = Math.min(Number($('sim-range').max), Number($('sim-range').value) + 1); renderSim(); });
  $('sim-reset').addEventListener('click', () => { state.simTouched = false; renderSim(); });

  document.querySelectorAll('[data-raw]').forEach((b) => b.addEventListener('click', () => { state.rawTab = b.dataset.raw; renderRaw(); }));
  window.addEventListener('hashchange', openFromHash);
}

async function refresh(manual) {
  const btn = $('refresh');
  btn.disabled = true;
  try {
    const live = await loadLive();
    state.model = live.model;
    state.responses = live.responses;
    state.timing = live.timing;
    state.fetchedAt = live.fetchedAt;
    state.source = 'live';
    renderAll();
  } catch (err) {
    if (state.source !== 'live' || manual) {
      if (!state.model || state.source !== 'live') state.source = 'saved';
    }
    renderBadge();
  } finally {
    btn.disabled = false;
  }
}

async function start() {
  bind();
  try {
    const s = await loadSnapshot();
    state.model = s.model;
    state.responses = s.snapshot.responses;
    state.savedAt = s.snapshot.savedAt;
    state.source = 'saved';
    renderAll();
    openFromHash();
  } catch (err) {
    // snapshot missing: live load below may still work
  }
  await refresh(false);
  if (!state.model) {
    $('fuse-list').innerHTML = '<div class="panel empty">Could not load ledger data. Check your connection and press Refresh.</div>';
  }
  openFromHash();
  setInterval(tick, 1000);
  setInterval(() => { if (!document.hidden) refresh(false); }, REFRESH_MS);
}

start();
