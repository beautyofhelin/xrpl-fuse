// Loads amendment state: live from public sources, or from the saved snapshot.

import {
  parseServerInfo,
  parseLedger,
  parseAmendmentsEntry,
  parseFeature,
  parseVoteTallies,
  buildModel,
} from './amendments.js';

export const NODE_URL = 'https://xrplcluster.com';
export const TALLIES_URL = 'https://api.xrpscan.com/api/v1/amendments';
const TIMEOUT_MS = 12000;

async function withTimeout(fn) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fn(ctrl.signal);
  } finally {
    clearTimeout(t);
  }
}

export async function rpc(method, params = {}) {
  const started = performance.now();
  const json = await withTimeout(async (signal) => {
    const res = await fetch(NODE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, params: [params] }),
      signal,
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(method + ' HTTP ' + res.status);
    return res.json();
  });
  if (!json.result || json.result.error) throw new Error(method + ' failed');
  return { json, ms: Math.round(performance.now() - started) };
}

async function getTallies() {
  const started = performance.now();
  const json = await withTimeout(async (signal) => {
    const res = await fetch(TALLIES_URL, { signal, cache: 'no-store' });
    if (!res.ok) throw new Error('vote tallies HTTP ' + res.status);
    return res.json();
  });
  if (!Array.isArray(json)) throw new Error('vote tallies: bad format');
  return { json, ms: Math.round(performance.now() - started) };
}

export function modelFromResponses(r) {
  const serverInfo = parseServerInfo(r.server_info);
  const ledger = parseLedger(r.ledger);
  const entry = parseAmendmentsEntry(r.ledger_entry);
  const feature = parseFeature(r.feature);
  const tallies = parseVoteTallies(r.vote_tallies);
  return buildModel({ serverInfo, ledger, entry, feature, tallies });
}

export async function loadSnapshot() {
  const res = await fetch('data/snapshot.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('snapshot HTTP ' + res.status);
  const snap = await res.json();
  return { snapshot: snap, model: modelFromResponses(snap.responses) };
}

export async function loadLive() {
  const [si, led, fe, le, vt] = await Promise.all([
    rpc('server_info'),
    rpc('ledger', { ledger_index: 'validated' }),
    rpc('feature'),
    rpc('ledger_entry', { amendments: true, ledger_index: 'validated' }),
    getTallies(),
  ]);
  const responses = {
    server_info: si.json,
    ledger: led.json,
    feature: fe.json,
    ledger_entry: le.json,
    vote_tallies: vt.json,
  };
  return {
    responses,
    model: modelFromResponses(responses),
    timing: {
      server_info: si.ms,
      ledger: led.ms,
      feature: fe.ms,
      ledger_entry: le.ms,
      vote_tallies: vt.ms,
    },
    fetchedAt: new Date(),
  };
}
