import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import DriveRestoreCard from './DriveRestoreCard';
import { createFreshState } from '../../lib/storage';
import { describeAdded, logIsEmpty, mergeRawCopies } from '../../lib/merge';
import { normalizeState } from '../../lib/storage';
import { isDriveRestoreConfigured } from '../../sync/driveRestore';

const withWorkout = () => {
  const s = createFreshState('Owner', 66, 70);
  s.profiles[0].circuitLogs = [{ id: 'w1', date: '2026-11-28', location: 'Gym', sleepHours: null, climate: 'Normal', notes: '', entries: [{ id: 'e1', name: 'Leg press', sets: 3, reps: 10, unit: 'reps', load: 50, loadUnit: 'kg', rir: 2, pain: 0 }], estKcal: 0, muscles: [], benefits: [] }];
  return s;
};

afterEach(() => vi.unstubAllGlobals());

describe('Empty-device Drive restore', () => {
  it('detects an empty log, and a log with protein only is not empty', () => {
    expect(logIsEmpty(createFreshState('Owner', 66, 70))).toBe(true);
    expect(logIsEmpty(withWorkout())).toBe(false);
    const p = createFreshState('Owner', 66, 70);
    p.profiles[0].proteinLogs = { '2026-11-29': [{ id: 'a', mealSlot: 'Lunch', name: 'Eggs', grams: 12 }] };
    expect(logIsEmpty(p)).toBe(false);
  });

  it('merging Drive copies into an empty device brings everything back', () => {
    const empty = createFreshState('Owner', 66, 70);
    const { merged, add } = mergeRawCopies(empty, [JSON.parse(JSON.stringify(withWorkout())), 'junk', null], normalizeState);
    expect(merged.profiles[0].circuitLogs).toHaveLength(1);
    expect(describeAdded(add)).toBe('1 session');
  });

  it('shows the card only on an empty device in a Drive-enabled build', () => {
    const noop = () => {};
    const html = renderToStaticMarkup(<DriveRestoreCard state={createFreshState('Owner', 66, 70)} setState={noop} showToast={noop} />);
    if (isDriveRestoreConfigured()) expect(html).toContain('Bring back my log from Google Drive');
    else expect(html).toBe('');
    expect(renderToStaticMarkup(<DriveRestoreCard state={withWorkout()} setState={noop} showToast={noop} />)).toBe('');
  });
});
