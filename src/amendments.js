// Pure logic for XRPL amendment voting. No DOM access, so it can be unit tested in Node.

export const RIPPLE_EPOCH_OFFSET = 946684800; // seconds between 1970-01-01 and 2000-01-01
export const FUSE_SECONDS = 14 * 24 * 60 * 60; // 1,209,600 s = 14 days
export const AMENDMENTS_INDEX = '7DB0788C020F02780A673DC74757F23823FA3014C1866E72CC4CD8B226CD6EF4';

export function rippleToUnix(rippleSeconds) {
  if (!Number.isFinite(rippleSeconds)) throw new TypeError('ripple time must be a number');
  return rippleSeconds + RIPPLE_EPOCH_OFFSET;
}

export function unixToRipple(unixSeconds) {
  if (!Number.isFinite(unixSeconds)) throw new TypeError('unix time must be a number');
  return unixSeconds - RIPPLE_EPOCH_OFFSET;
}

export function activationUnix(majorityRippleCloseTime) {
  return rippleToUnix(majorityRippleCloseTime) + FUSE_SECONDS;
}

// The threshold is 80% of trusted validations, rounded up. With 35 validations that is 28.
// 28 of 35 is exactly 80%, and that counts as a majority.
export function thresholdFor(validations) {
  if (!Number.isInteger(validations) || validations < 0) throw new RangeError('validations must be a non-negative integer');
  if (validations === 0) return 0;
  return Math.ceil((validations * 8) / 10 - 1e-9);
}

export function splitDuration(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  return {
    days: Math.floor(s / 86400),
    hours: Math.floor((s % 86400) / 3600),
    minutes: Math.floor((s % 3600) / 60),
    seconds: s % 60,
    total: s,
  };
}

const pad = (n) => String(n).padStart(2, '0');

export function formatCountdown(seconds) {
  const d = splitDuration(seconds);
  return d.days + 'd ' + pad(d.hours) + 'h ' + pad(d.minutes) + 'm ' + pad(d.seconds) + 's';
}

export function fuseProgress(majorityRippleCloseTime, nowUnix) {
  const start = rippleToUnix(majorityRippleCloseTime);
  const end = start + FUSE_SECONDS;
  const elapsed = nowUnix - start;
  return {
    startUnix: start,
    activationUnix: end,
    remaining: Math.max(0, end - nowUnix),
    fraction: Math.min(1, Math.max(0, elapsed / FUSE_SECONDS)),
    due: nowUnix >= end,
  };
}

// What happens to the 14-day clock if the yes-vote count changes to "yes".
// onChainMajority: whether the ledger currently records a majority for this amendment.
export function simulateFlip({ yes, validations, threshold, onChainMajority }) {
  const t = threshold ?? thresholdFor(validations);
  const clamped = Math.min(validations, Math.max(0, Math.round(yes)));
  const meets = clamped >= t;
  let outcome;
  if (onChainMajority) {
    outcome = meets ? 'holds' : 'reset';
  } else {
    outcome = meets ? 'starts' : 'below';
  }
  return {
    yes: clamped,
    no: validations - clamped,
    threshold: t,
    meets,
    outcome,
    // votes that can still be lost before the count drops under the threshold
    marginAbove: meets ? clamped - t : 0,
    // extra yes votes needed to reach the threshold
    needed: meets ? 0 : t - clamped,
    share: validations > 0 ? clamped / validations : 0,
  };
}

function asInt(v) {
  return Number.isInteger(v) ? v : null;
}

export function parseServerInfo(json) {
  const info = json && json.result && json.result.info;
  if (!info || !info.validated_ledger || !Number.isInteger(info.validated_ledger.seq)) {
    throw new Error('server_info: missing validated ledger');
  }
  return {
    ledgerIndex: info.validated_ledger.seq,
    ledgerHash: info.validated_ledger.hash || null,
    buildVersion: info.build_version || info.rippled_version || null,
    serverTime: info.time || null,
  };
}

export function parseLedger(json) {
  const l = json && json.result && json.result.ledger;
  if (!l || !Number.isFinite(Number(l.close_time))) throw new Error('ledger: missing close time');
  return {
    ledgerIndex: Number(l.ledger_index),
    closeTimeRipple: Number(l.close_time),
    closeTimeUnix: rippleToUnix(Number(l.close_time)),
    ledgerHash: l.ledger_hash || null,
  };
}

export function parseAmendmentsEntry(json) {
  const node = json && json.result && json.result.node;
  if (!node || node.LedgerEntryType !== 'Amendments') throw new Error('ledger_entry: not the Amendments object');
  const majorities = {};
  for (const m of node.Majorities || []) {
    const mm = m && m.Majority;
    if (mm && typeof mm.Amendment === 'string' && Number.isFinite(mm.CloseTime)) {
      majorities[mm.Amendment.toUpperCase()] = mm.CloseTime;
    }
  }
  return {
    ledgerIndex: Number(json.result.ledger_index),
    enabledOnChain: (node.Amendments || []).map((h) => String(h).toUpperCase()),
    majorities,
  };
}

export function parseFeature(json) {
  const f = json && json.result && json.result.features;
  if (!f || typeof f !== 'object') throw new Error('feature: missing features');
  const out = {};
  for (const [id, v] of Object.entries(f)) {
    out[id.toUpperCase()] = {
      name: v.name || null,
      enabled: !!v.enabled,
      supported: v.supported !== false,
      vetoed: typeof v.vetoed === 'boolean' ? v.vetoed : null,
      majority: Number.isFinite(v.majority) ? v.majority : null,
      count: asInt(v.count),
      threshold: asInt(v.threshold),
      validations: asInt(v.validations),
    };
  }
  return out;
}

export function parseVoteTallies(json) {
  if (!Array.isArray(json)) throw new Error('vote tallies: expected a list');
  const out = {};
  for (const a of json) {
    if (!a || typeof a.amendment_id !== 'string') continue;
    out[a.amendment_id.toUpperCase()] = {
      name: a.name || null,
      enabled: !!a.enabled,
      count: asInt(a.count),
      threshold: asInt(a.threshold),
      validations: asInt(a.validations),
      majority: Number.isFinite(a.majority) ? a.majority : null,
      introduced: a.introduced || null,
      xls: a.xls || null,
      xlsUrl: a.xls_url || null,
      deprecated: !!a.deprecated,
      enabledOn: a.enabled_on || null,
      enabledInLedger: asInt(a.enabled_in_ledger),
      txHash: a.tx_hash || null,
    };
  }
  return out;
}

// Combine node data (ledger truth) with vote tallies.
export function buildModel({ serverInfo, ledger, entry, feature, tallies }) {
  const ids = new Set([...Object.keys(feature || {}), ...Object.keys(tallies || {})]);
  const enabledSet = new Set(entry.enabledOnChain);
  let validations = null;
  let threshold = null;
  const list = [];
  for (const id of ids) {
    const f = (feature && feature[id]) || null;
    const t = (tallies && tallies[id]) || null;
    const enabled = enabledSet.has(id) || !!(f && f.enabled);
    const majority = Object.prototype.hasOwnProperty.call(entry.majorities, id)
      ? entry.majorities[id]
      : null;
    const count = t && t.count !== null ? t.count : f && f.count !== null ? f.count : null;
    const thr = t && t.threshold !== null ? t.threshold : f && f.threshold !== null ? f.threshold : null;
    const val = t && t.validations !== null ? t.validations : f && f.validations !== null ? f.validations : null;
    if (!enabled && val !== null) validations = val;
    if (!enabled && thr !== null) threshold = thr;
    let status;
    if (enabled) status = 'enabled';
    else if (majority !== null) status = 'fuse';
    else status = 'voting';
    list.push({
      id,
      name: (f && f.name) || (t && t.name) || id.slice(0, 12),
      enabled,
      status,
      supported: f ? f.supported : null,
      vetoed: f ? f.vetoed : null,
      knownToNode: !!f,
      majority,
      count,
      threshold: thr,
      validations: val,
      introduced: t ? t.introduced : null,
      xls: t ? t.xls : null,
      xlsUrl: t ? t.xlsUrl : null,
      obsolete: t ? t.deprecated : false,
      enabledOn: t ? t.enabledOn : null,
      enabledInLedger: t ? t.enabledInLedger : null,
      txHash: t ? t.txHash : null,
    });
  }
  if (validations === null) {
    const any = list.find((a) => a.validations !== null);
    if (any) validations = any.validations;
  }
  if (threshold === null && validations !== null) threshold = thresholdFor(validations);
  const counts = {
    total: list.length,
    fuse: list.filter((a) => a.status === 'fuse').length,
    voting: list.filter((a) => a.status === 'voting').length,
    enabled: list.filter((a) => a.status === 'enabled').length,
    vetoed: list.filter((a) => a.vetoed === true).length,
    obsolete: list.filter((a) => a.obsolete && !a.enabled).length,
  };
  return {
    ledgerIndex: entry.ledgerIndex || (serverInfo && serverInfo.ledgerIndex) || null,
    ledgerHash: (ledger && ledger.ledgerHash) || (serverInfo && serverInfo.ledgerHash) || null,
    closeTimeUnix: ledger ? ledger.closeTimeUnix : null,
    buildVersion: serverInfo ? serverInfo.buildVersion : null,
    validations,
    threshold,
    counts,
    amendments: list,
  };
}

const STATUS_ORDER = { fuse: 0, voting: 1, enabled: 2 };

export function filterAmendments(list, { tab = 'all', query = '', sort = 'status' } = {}) {
  const q = query.trim().toLowerCase();
  let out = list.filter((a) => {
    if (tab === 'fuse' && a.status !== 'fuse') return false;
    if (tab === 'voting' && a.status !== 'voting') return false;
    if (tab === 'enabled' && a.status !== 'enabled') return false;
    if (tab === 'vetoed' && a.vetoed !== true) return false;
    if (!q) return true;
    return a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q);
  });
  const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  const votes = (a) => (a.count === null ? -1 : a.count);
  out = out.slice();
  if (sort === 'name') out.sort(byName);
  else if (sort === 'votes') out.sort((a, b) => votes(b) - votes(a) || byName(a, b));
  else if (sort === 'enabled') out.sort((a, b) => (b.enabledInLedger || 0) - (a.enabledInLedger || 0) || byName(a, b));
  else {
    out.sort((a, b) => {
      const s = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
      if (s) return s;
      if (a.status === 'enabled') return (b.enabledInLedger || 0) - (a.enabledInLedger || 0) || byName(a, b);
      return votes(b) - votes(a) || byName(a, b);
    });
  }
  return out;
}
