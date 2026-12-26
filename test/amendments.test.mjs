import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  RIPPLE_EPOCH_OFFSET,
  FUSE_SECONDS,
  rippleToUnix,
  unixToRipple,
  activationUnix,
  thresholdFor,
  splitDuration,
  formatCountdown,
  fuseProgress,
  simulateFlip,
  parseServerInfo,
  parseLedger,
  parseAmendmentsEntry,
  parseFeature,
  parseVoteTallies,
  buildModel,
  filterAmendments,
} from '../src/amendments.js';
import { modelFromResponses } from '../src/data.js';

const snapshot = JSON.parse(await readFile(new URL('../data/snapshot.json', import.meta.url), 'utf8'));
const FIX = '7300E10109D19BF1E87ACE63D3A79CD4ED6B9851C37D93ED94DE9BD41CF56835';

test('ripple epoch offset is 2000-01-01 UTC', () => {
  assert.equal(RIPPLE_EPOCH_OFFSET, 946684800);
  assert.equal(new Date(RIPPLE_EPOCH_OFFSET * 1000).toISOString(), '2000-01-01T00:00:00.000Z');
  assert.equal(rippleToUnix(0), 946684800);
  assert.equal(unixToRipple(rippleToUnix(850854530)), 850854530);
});

test('14-day activation math for fixCleanup3_5_0', () => {
  assert.equal(FUSE_SECONDS, 1209600);
  const start = rippleToUnix(850854530);
  assert.equal(new Date(start * 1000).toISOString(), '2026-12-17T20:28:50.000Z');
  const act = activationUnix(850854530);
  assert.equal(new Date(act * 1000).toISOString(), '2026-12-31T20:28:50.000Z');
  assert.equal(act - start, 14 * 86400);
});

test('countdown formatting', () => {
  assert.deepEqual(splitDuration(90061), { days: 1, hours: 1, minutes: 1, seconds: 1, total: 90061 });
  assert.equal(formatCountdown(5 * 86400 + 11 * 3600 + 59), '5d 11h 00m 59s');
  assert.equal(formatCountdown(-10), '0d 00h 00m 00s');
});

test('fuse progress', () => {
  const start = rippleToUnix(850854530);
  const half = fuseProgress(850854530, start + FUSE_SECONDS / 2);
  assert.equal(half.fraction, 0.5);
  assert.equal(half.remaining, FUSE_SECONDS / 2);
  assert.equal(half.due, false);
  const before = fuseProgress(850854530, start - 100);
  assert.equal(before.fraction, 0);
  const after = fuseProgress(850854530, start + FUSE_SECONDS + 5);
  assert.equal(after.due, true);
  assert.equal(after.remaining, 0);
  assert.equal(after.fraction, 1);
});

test('threshold is 80% of validations rounded up', () => {
  assert.equal(thresholdFor(35), 28);
  assert.equal(thresholdFor(34), 28);
  assert.equal(thresholdFor(33), 27);
  assert.equal(thresholdFor(32), 26);
  assert.equal(thresholdFor(36), 29);
  assert.equal(thresholdFor(0), 0);
  assert.throws(() => thresholdFor(-1));
  assert.throws(() => thresholdFor(3.5));
});

test('simulator: majority holds, and losing votes past the margin resets the clock', () => {
  const base = { validations: 35, threshold: 28, onChainMajority: true };
  const hold = simulateFlip({ ...base, yes: 34 });
  assert.equal(hold.outcome, 'holds');
  assert.equal(hold.marginAbove, 6);
  const edge = simulateFlip({ ...base, yes: 28 });
  assert.equal(edge.outcome, 'holds');
  assert.equal(edge.marginAbove, 0);
  const reset = simulateFlip({ ...base, yes: 27 });
  assert.equal(reset.outcome, 'reset');
  assert.equal(reset.needed, 1);
  assert.equal(reset.meets, false);
});

test('simulator: amendment not in majority starts a window at the threshold', () => {
  const base = { validations: 35, threshold: 28, onChainMajority: false };
  assert.equal(simulateFlip({ ...base, yes: 22 }).outcome, 'below');
  assert.equal(simulateFlip({ ...base, yes: 27 }).needed, 1);
  assert.equal(simulateFlip({ ...base, yes: 28 }).outcome, 'starts');
  assert.equal(simulateFlip({ ...base, yes: 99 }).yes, 35);
  assert.equal(simulateFlip({ ...base, yes: -4 }).yes, 0);
  assert.equal(simulateFlip({ yes: 28, validations: 35, onChainMajority: false }).threshold, 28);
});

test('snapshot parses into a consistent model', () => {
  const m = modelFromResponses(snapshot.responses);
  assert.ok(m.ledgerIndex > 100000000);
  assert.equal(m.counts.enabled, 98);
  assert.equal(m.counts.fuse, 1);
  assert.equal(m.counts.total, m.counts.enabled + m.counts.fuse + m.counts.voting);
  assert.equal(m.threshold, 28);
  assert.equal(m.validations, 35);
  const fix = m.amendments.find((a) => a.id === FIX);
  assert.equal(fix.name, 'fixCleanup3_5_0');
  assert.equal(fix.status, 'fuse');
  assert.equal(fix.majority, 850854530);
  assert.ok(fix.count >= fix.threshold);
  for (const a of m.amendments) assert.match(a.id, /^[0-9A-F]{64}$/);
});

test('parsers reject bad payloads', () => {
  assert.throws(() => parseServerInfo({}));
  assert.throws(() => parseLedger({ result: {} }));
  assert.throws(() => parseAmendmentsEntry({ result: { node: { LedgerEntryType: 'AccountRoot' } } }));
  assert.throws(() => parseFeature({ result: {} }));
  assert.throws(() => parseVoteTallies({}));
});

test('server_info, ledger and amendments entry parsing', () => {
  const si = parseServerInfo(snapshot.responses.server_info);
  const led = parseLedger(snapshot.responses.ledger);
  const entry = parseAmendmentsEntry(snapshot.responses.ledger_entry);
  assert.equal(si.ledgerIndex, entry.ledgerIndex);
  assert.equal(led.closeTimeUnix, led.closeTimeRipple + RIPPLE_EPOCH_OFFSET);
  assert.equal(entry.enabledOnChain.length, 98);
  assert.equal(entry.majorities[FIX], 850854530);
});

test('feature majority agrees with ledger Majorities', () => {
  const feature = parseFeature(snapshot.responses.feature);
  const entry = parseAmendmentsEntry(snapshot.responses.ledger_entry);
  for (const [id, f] of Object.entries(feature)) {
    assert.equal(f.majority ?? null, entry.majorities[id] ?? null, f.name);
  }
});

test('vote tallies carry counts for pending amendments', () => {
  const t = parseVoteTallies(snapshot.responses.vote_tallies);
  assert.equal(t[FIX].validations, 35);
  assert.equal(t[FIX].threshold, 28);
  assert.equal(typeof t[FIX].count, 'number');
});

test('model marks an amendment enabled when it is in the ledger list', () => {
  const entry = { ledgerIndex: 1, enabledOnChain: ['AA'], majorities: {} };
  const m = buildModel({
    serverInfo: null,
    ledger: null,
    entry,
    feature: { AA: { name: 'A', enabled: false, supported: true, vetoed: null, majority: null, count: null, threshold: null, validations: null } },
    tallies: {},
  });
  assert.equal(m.amendments[0].status, 'enabled');
});

test('filters and sorting', () => {
  const m = modelFromResponses(snapshot.responses);
  assert.equal(filterAmendments(m.amendments, { tab: 'fuse' }).length, 1);
  assert.equal(filterAmendments(m.amendments, { tab: 'enabled' }).length, 98);
  assert.equal(filterAmendments(m.amendments, { tab: 'vetoed' }).length, 0);
  assert.equal(filterAmendments(m.amendments, { query: FIX.toLowerCase() })[0].name, 'fixCleanup3_5_0');
  assert.equal(filterAmendments(m.amendments, { query: 'confidentialtransfer' })[0].name, 'ConfidentialTransfer');
  assert.equal(filterAmendments(m.amendments, { query: 'no-such-amendment' }).length, 0);
  const byName = filterAmendments(m.amendments, { sort: 'name' }).map((a) => a.name);
  const sorted = [...byName].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }));
  assert.deepEqual(byName, sorted);
  const byVotes = filterAmendments(m.amendments, { tab: 'voting', sort: 'votes' });
  for (let i = 1; i < byVotes.length; i++) assert.ok((byVotes[i - 1].count ?? -1) >= (byVotes[i].count ?? -1));
  assert.equal(filterAmendments(m.amendments, { sort: 'status' })[0].status, 'fuse');
});
