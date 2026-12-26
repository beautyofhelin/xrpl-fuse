#!/usr/bin/env node
// Saves a snapshot of XRPL Mainnet amendment state to data/snapshot.json.
// Reads the ledger directly from public nodes, and validator vote tallies from XRPScan.
// With --check it also reads a second node (Ripple's s1) and compares the on-chain facts.
//
//   node scripts/snapshot.mjs           write data/snapshot.json
//   node scripts/snapshot.mjs --check   write it, then cross-check against s1.ripple.com

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AMENDMENTS_INDEX,
  parseServerInfo,
  parseLedger,
  parseAmendmentsEntry,
  parseFeature,
  parseVoteTallies,
} from '../src/amendments.js';

const PRIMARY = 'https://xrplcluster.com';
const SECONDARY = 'https://s1.ripple.com:51234';
const TALLIES = 'https://api.xrpscan.com/api/v1/amendments';

async function rpc(url, method, params = {}) {
  const started = Date.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params: [params] }),
  });
  if (!res.ok) throw new Error(url + ' ' + method + ' HTTP ' + res.status);
  const json = await res.json();
  if (!json.result || json.result.error) throw new Error(url + ' ' + method + ': ' + (json.result && json.result.error));
  return { json, ms: Date.now() - started };
}

async function readNode(url, { entryByIndex = false } = {}) {
  const [si, led, fe, le] = await Promise.all([
    rpc(url, 'server_info'),
    rpc(url, 'ledger', { ledger_index: 'validated' }),
    rpc(url, 'feature'),
    entryByIndex
      ? rpc(url, 'ledger_entry', { index: AMENDMENTS_INDEX, ledger_index: 'validated' })
      : rpc(url, 'ledger_entry', { amendments: true, ledger_index: 'validated' }),
  ]);
  return {
    url,
    serverInfo: si.json,
    ledger: led.json,
    feature: fe.json,
    entry: le.json,
    ms: { server_info: si.ms, ledger: led.ms, feature: fe.ms, ledger_entry: le.ms },
  };
}

async function readTallies() {
  const started = Date.now();
  const res = await fetch(TALLIES, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('vote tallies HTTP ' + res.status);
  return { json: await res.json(), ms: Date.now() - started };
}

export async function collect() {
  const [node, tallies] = await Promise.all([readNode(PRIMARY), readTallies()]);
  return {
    schema: 1,
    savedAt: new Date().toISOString(),
    sources: {
      node: PRIMARY,
      voteTallies: TALLIES,
    },
    responses: {
      server_info: node.serverInfo,
      ledger: node.ledger,
      feature: node.feature,
      ledger_entry: node.entry,
      vote_tallies: tallies.json,
    },
  };
}

function sortedMajorities(entry) {
  return JSON.stringify(Object.entries(entry.majorities).sort());
}

export async function crossCheck(snapshot) {
  const a = {
    entry: parseAmendmentsEntry(snapshot.responses.ledger_entry),
    feature: parseFeature(snapshot.responses.feature),
    tallies: parseVoteTallies(snapshot.responses.vote_tallies),
  };
  const other = await readNode(SECONDARY, { entryByIndex: true });
  const b = {
    entry: parseAmendmentsEntry(other.entry),
    feature: parseFeature(other.feature),
    ledger: parseLedger(other.ledger),
  };
  const problems = [];
  const notes = [];

  // Compare the Amendments ledger object. Ledgers move every few seconds, so compare content, not ledger index.
  const enabledA = [...a.entry.enabledOnChain].sort().join(',');
  const enabledB = [...b.entry.enabledOnChain].sort().join(',');
  if (enabledA !== enabledB) problems.push('enabled amendment lists differ between nodes');
  else notes.push('enabled amendments on ledger: ' + a.entry.enabledOnChain.length + ' (same on both nodes)');
  if (sortedMajorities(a.entry) !== sortedMajorities(b.entry)) problems.push('Majorities differ between nodes');
  else notes.push('Majorities: ' + sortedMajorities(a.entry) + ' (same on both nodes)');

  // feature "majority" field vs ledger Majorities
  for (const [id, f] of Object.entries(a.feature)) {
    const onChain = a.entry.majorities[id] ?? null;
    if ((f.majority ?? null) !== onChain) problems.push('feature majority differs from ledger for ' + (f.name || id));
  }

  // vote tally majority vs ledger
  for (const [id, t] of Object.entries(a.tallies)) {
    const onChain = a.entry.majorities[id] ?? null;
    if ((t.majority ?? null) !== onChain) problems.push('vote tally majority differs from ledger for ' + (t.name || id));
    const f = a.feature[id] || b.feature[id];
    if (f && f.enabled !== t.enabled) problems.push('enabled flag differs for ' + (t.name || id));
  }
  for (const id of Object.keys(a.entry.majorities)) {
    if (!a.tallies[id]) problems.push('amendment in ledger Majorities has no vote tally: ' + id);
  }
  return { problems, notes, secondaryLedger: b.ledger.ledgerIndex, primaryLedger: a.entry.ledgerIndex };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const out = resolve(here, '..', 'data', 'snapshot.json');
  const snap = await collect();
  parseServerInfo(snap.responses.server_info);
  parseLedger(snap.responses.ledger);
  parseAmendmentsEntry(snap.responses.ledger_entry);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(snap, null, 1) + '\n');
  const entry = parseAmendmentsEntry(snap.responses.ledger_entry);
  console.log('saved', out);
  console.log('ledger', entry.ledgerIndex, 'majorities', JSON.stringify(entry.majorities));
  if (process.argv.includes('--check')) {
    const r = await crossCheck(snap);
    for (const n of r.notes) console.log('ok:', n);
    console.log('primary ledger', r.primaryLedger, '/ s1 ledger', r.secondaryLedger);
    if (r.problems.length) {
      for (const p of r.problems) console.log('MISMATCH:', p);
      process.exitCode = 1;
    } else {
      console.log('cross-check passed: xrplcluster.com, s1.ripple.com and the vote tallies agree');
    }
  }
}
