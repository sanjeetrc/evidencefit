import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFreshState, normalizeState } from './storage';
import { addsAnything, countAdded, mergeStates, withDeleted } from './merge';
import type { AppState, LoggedWorkout, ProteinItem } from '../types';
import { __setTokenForTests, pullFromDrive, syncToDrive } from '../sync/googleDrive';
import { fetchDriveBackups } from '../sync/driveRestore';
import { buildDriveJson } from '../sync/driveContent';

const entry = (name: string) => ({ id: `e-${name}`, name, sets: 3, reps: 10, unit: 'reps' as const, load: 50, loadUnit: 'kg' as const, rir: 2, pain: 0 });
const wk = (id: string, date: string, name = 'Leg press'): LoggedWorkout => ({
  id, date, location: 'Gym', sleepHours: null, climate: 'Normal', notes: '', entries: [entry(name)], estKcal: 100, muscles: ['Quads'], benefits: [],
});
const egg = (id: string): ProteinItem => ({ id, mealSlot: 'Lunch', name: 'Eggs ×2', grams: 12 });

/** A device's copy: one profile named "Owner" with the given sessions and protein. */
function copy(profileId: string, sessions: LoggedWorkout[], protein: Record<string, ProteinItem[]> = {}): AppState {
  const s = createFreshState('Owner', 66, 70);
  s.profiles[0] = { ...s.profiles[0], id: profileId, circuitLogs: sessions, proteinLogs: protein };
  s.activeProfileId = profileId;
  return normalizeState(JSON.parse(JSON.stringify(s)))!;
}

// The real situation of 30 Nov 2026, with made-up content: four Drive copies from four devices/builds.
const full28 = copy('p1', ['24', '25', '26', '26b', '27', '28', '28b'].map((d, i) => wk(`w${i}`, `2026-11-${d.slice(0, 2)}`, `Ex ${d}`)),
  { '2026-11-24': [egg('a')], '2026-11-28': [egg('b')] });
const older26 = copy('p1', ['24', '25', '26', '26b', '27'].map((d, i) => wk(`w${i}`, `2026-11-${d.slice(0, 2)}`, `Ex ${d}`)), { '2026-11-24': [egg('a')] });
const empty26 = copy('p2', []);
const newPhone30 = copy('p3', [], { '2026-11-29': [egg('c')] });

describe('mergeStates', () => {
  it('keeps everything from every copy (newest-only restore lost 7 sessions)', () => {
    const m = [full28, older26, empty26].reduce(mergeStates, newPhone30);
    expect(m.profiles).toHaveLength(1); // same person under 3 different profile ids → one profile
    expect(m.profiles[0].id).toBe('p3'); // this device's profile id stays
    expect(m.profiles[0].circuitLogs.map((w) => w.id)).toEqual(['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6']);
    expect(Object.keys(m.profiles[0].proteinLogs).sort()).toEqual(['2026-11-24', '2026-11-28', '2026-11-29']);
    expect(countAdded(newPhone30, m)).toEqual({ sessions: 7, proteinItems: 2, profiles: 0 });
  });

  it('never removes local data and is idempotent', () => {
    const once = mergeStates(full28, newPhone30);
    expect(once.profiles[0].circuitLogs).toHaveLength(7);
    expect(mergeStates(once, newPhone30)).toEqual(once);
    expect(mergeStates(once, full28)).toEqual(once);
    expect(addsAnything(once, mergeStates(once, older26))).toBe(false);
  });

  it('keeps sessions sorted by date', () => {
    const m = mergeStates(copy('p1', [wk('x', '2026-11-30')]), full28);
    const dates = m.profiles[0].circuitLogs.map((w) => w.date);
    expect(dates).toEqual([...dates].sort());
    expect(dates.at(-1)).toBe('2026-11-30');
  });

  it('does not double the same session saved under two ids', () => {
    const a = copy('p1', [wk('id-a', '2026-11-24')]);
    const b = copy('p1', [wk('id-b', '2026-11-24')]);
    expect(mergeStates(a, b).profiles[0].circuitLogs).toHaveLength(1);
  });

  it('a deliberate delete is not brought back by an older copy', () => {
    const local = structuredClone(full28);
    const p = local.profiles[0];
    local.profiles[0] = { ...p, circuitLogs: p.circuitLogs.filter((w) => w.id !== 'w0'), ...withDeleted(p, 'w0') };
    const m = mergeStates(local, older26);
    expect(m.profiles[0].circuitLogs.map((w) => w.id)).not.toContain('w0');
    // …and the delete travels to the other copy too
    expect(mergeStates(older26, m).profiles[0].circuitLogs.map((w) => w.id)).not.toContain('w0');
  });

  it('keeps a second profile that exists only in Drive', () => {
    const two = structuredClone(full28);
    two.profiles.push({ ...copy('p9', [wk('r1', '2026-11-20')]).profiles[0], name: 'Partner' });
    expect(mergeStates(newPhone30, two).profiles.map((x) => x.name)).toEqual(['Owner', 'Partner']);
  });

  it('deletedIds survives a save and reload', () => {
    const s = structuredClone(full28);
    s.profiles[0].deletedIds = ['w0', '', 5 as unknown as string];
    expect(normalizeState(JSON.parse(JSON.stringify(s)))!.profiles[0].deletedIds).toEqual(['w0']);
  });
});

// ---------- Fake Drive for restore and sync ----------
type FakeFile = { id: string; name: string; parents: string[]; modifiedTime: string; body: string };
function fakeDrive(files: FakeFile[]) {
  const writes: { id: string; body: string }[] = [];
  const created: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200 });
    const media = u.pathname.match(/\/drive\/v3\/files\/([^/]+)$/);
    if (method === 'GET' && media && u.searchParams.get('alt') === 'media') {
      const f = files.find((x) => x.id === decodeURIComponent(media[1]));
      return f ? new Response(f.body, { status: 200 }) : new Response('{}', { status: 404 });
    }
    if (method === 'GET' && u.pathname.endsWith('/drive/v3/files')) {
      const query = u.searchParams.get('q') ?? '';
      const name = query.match(/name = '([^']+)'/)?.[1];
      const parent = query.match(/'([^']+)' in parents/)?.[1];
      const hits = files.filter((f) => f.name === name && (!parent || f.parents.includes(parent)))
        .sort((a, b) => b.modifiedTime.localeCompare(a.modifiedTime));
      return json({ files: hits.map((f) => ({ id: f.id, parents: f.parents, modifiedTime: f.modifiedTime, size: String(f.body.length) })) });
    }
    const up = u.pathname.match(/\/upload\/drive\/v3\/files\/([^/]+)$/);
    if (method === 'PATCH' && up) {
      const id = decodeURIComponent(up[1]);
      writes.push({ id, body: String(init?.body) });
      const f = files.find((x) => x.id === id);
      if (f) f.body = String(init?.body);
      return json({ id });
    }
    if (method === 'POST') { const id = `new${created.length}`; created.push(id); return json({ id }); }
    return new Response('{}', { status: 400 });
  });
  return { fetchImpl, writes, created };
}

const driveFiles = (): FakeFile[] => [
  { id: 'jsonNew', name: 'evidencefit-data.json', parents: ['folderNew'], modifiedTime: '2026-11-30T03:55:43Z', body: buildDriveJson(newPhone30) },
  { id: 'docNew', name: 'EvidenceFit Coach Log', parents: ['folderNew'], modifiedTime: '2026-11-30T03:55:41Z', body: 'doc' },
  { id: 'jsonFull', name: 'evidencefit-data.json', parents: ['folderFull'], modifiedTime: '2026-11-28T10:21:17Z', body: buildDriveJson(full28) },
  { id: 'jsonOld', name: 'evidencefit-data.json', parents: ['folderOld'], modifiedTime: '2026-11-28T04:35:38Z', body: buildDriveJson(older26) },
  { id: 'jsonEmpty', name: 'evidencefit-data.json', parents: ['folderE'], modifiedTime: '2026-11-26T11:32:36Z', body: buildDriveJson(empty26) },
  { id: 'junk', name: 'evidencefit-data.json', parents: ['x'], modifiedTime: '2026-11-01T00:00:00Z', body: 'not json' },
];

afterEach(() => { vi.unstubAllGlobals(); __setTokenForTests(null); });

describe('Restore from Google Drive', () => {
  it('reads every copy, not just the newest, and merging them gives the full history', async () => {
    const { fetchImpl } = fakeDrive(driveFiles());
    const backups = await fetchDriveBackups(fetchImpl as unknown as typeof fetch, 'TOKEN');
    expect(backups.map((b) => b.id)).toEqual(['jsonNew', 'jsonFull', 'jsonOld', 'jsonEmpty']); // junk skipped
    const copies = backups.map((b) => normalizeState(b.raw)!);
    const onThisDevice = copy('p5', []);
    const merged = copies.reduce(mergeStates, onThisDevice);
    expect(merged.profiles[0].circuitLogs).toHaveLength(7);
    expect(Object.keys(merged.profiles[0].proteinLogs)).toHaveLength(3);
  });
});

describe('Sync to Google Drive', () => {
  it('a new device reuses the existing files and pulls all copies before writing', async () => {
    const files = driveFiles();
    const { fetchImpl, writes, created } = fakeDrive(files);
    vi.stubGlobal('fetch', fetchImpl);
    __setTokenForTests('TOKEN');
    const remote = await pullFromDrive({});
    expect(remote.ids).toEqual({ folderId: 'folderNew', docId: 'docNew', jsonId: 'jsonNew' });
    expect(remote.raws).toHaveLength(4);
    const local = copy('p5', [wk('today', '2026-11-30', 'Walk')]);
    const merged = remote.raws.map((r) => normalizeState(r)!).reduce(mergeStates, local);
    await syncToDrive(remote.ids, { docText: 'doc', json: buildDriveJson(merged) });
    expect(created).toEqual([]); // no fifth folder
    const written = normalizeState(JSON.parse(writes.find((w) => w.id === 'jsonNew')!.body))!;
    expect(written.profiles[0].circuitLogs).toHaveLength(8); // 7 old + today's walk
  });

  it('a device with less data never shrinks the Drive file it already uses', async () => {
    const files = driveFiles();
    const { fetchImpl, writes } = fakeDrive(files);
    vi.stubGlobal('fetch', fetchImpl);
    __setTokenForTests('TOKEN');
    const ids = { folderId: 'folderFull', jsonId: 'jsonFull' };
    const remote = await pullFromDrive(ids);
    expect(remote.raws).toHaveLength(1);
    const smallLocal = copy('p1', [wk('w0', '2026-11-24', 'Ex 24')]);
    const merged = remote.raws.map((r) => normalizeState(r)!).reduce(mergeStates, smallLocal);
    await syncToDrive(remote.ids, { docText: 'doc', json: buildDriveJson(merged) });
    const written = normalizeState(JSON.parse(writes.find((w) => w.id === 'jsonFull')!.body))!;
    expect(written.profiles[0].circuitLogs).toHaveLength(7);
  });

  it('a known file deleted in Drive falls back to finding the others', async () => {
    const files = driveFiles();
    const { fetchImpl } = fakeDrive(files);
    vi.stubGlobal('fetch', fetchImpl);
    __setTokenForTests('TOKEN');
    const remote = await pullFromDrive({ folderId: 'gone', jsonId: 'goneJson1234' });
    expect(remote.ids.jsonId).toBe('jsonNew');
    expect(remote.raws).toHaveLength(4);
  });
});
