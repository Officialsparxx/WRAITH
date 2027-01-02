import { describe, expect, it } from 'vitest';
import {
  advance,
  availableFaults,
  exercises,
  nextLabel,
  report,
  trial,
  type Exercise,
} from './writeLab';

describe('closed write rehearsal', () => {
  for (const exercise of Object.keys(exercises) as Exercise[]) {
    for (const fault of availableFaults(exercise)) {
      it(exercise + ' / ' + fault, () => {
        let value = trial(exercise, fault);
        const original = structuredClone(value.baseline);
        for (let i = 0; nextLabel(value) && i < 8; i++) {
          const before = structuredClone(value);
          const updated = advance(value);
          expect(value).toEqual(before);
          value = updated;
          expect(value.baseline).toEqual(original);
          const evidence = report(value);
          expect(evidence).toMatchObject({
            hardwareVerified: false,
            vehicleCommandsSent: 0,
            provenance: 'synthetic',
          });
          expect(evidence).not.toHaveProperty('actual');
          if (['uncertain', 'sent', 'restoring'].includes(value.phase)) {
            expect(evidence.observed).toBeNull();
            expect(nextLabel(value)).not.toMatch(/Apply|Restore/);
          }
          if (fault === 'interrupted' && value.phase === 'uncertain') {
            expect(value.actual).not.toEqual(original);
            expect(value.actual).not.toEqual(value.proposed);
          }
        }
        expect(nextLabel(value)).toBeNull();
        expect(advance(value)).toBe(value);
        if (['power', 'identity', 'backup'].includes(fault)) {
          expect(value.phase).toBe('blocked');
          expect(value.actual).toEqual(original);
        } else if (fault === 'refused') {
          expect(value.phase).toBe('refused');
          expect(value.actual).toEqual(original);
        } else if (fault === 'restore') {
          expect(value.phase).toBe('failed');
          expect(value.observed).not.toEqual(original);
        } else if (exercise === 'clear') {
          expect(value.phase).toBe(fault === 'mismatch' ? 'failed' : 'cleared');
          expect(value.observed).toMatchObject({ monitors: 'incomplete', freeze: null });
          expect(value.baseline.freeze).toBeTruthy();
        } else {
          expect(value.phase).toBe('recovered');
          expect(value.observed).toEqual(original);
          if (['mismatch', 'interrupted'].includes(fault))
            expect(value.journal.join(' ')).toMatch(/readback differs/);
        }
        if (fault === 'timeout')
          expect(value.journal.filter((line) => line.includes('No reply'))).toHaveLength(1);
      });
    }
  }
  it('blocks unexpected state changes before and after a mock operation', () => {
    const a = advance(trial('program'));
    a.proposed.cells[2]++;
    expect(advance(a).phase).toBe('blocked');
    const b = advance(advance(trial('setting')));
    b.actual.id = 'OTHER';
    expect(advance(b).phase).toBe('failed');
    const c = advance(advance(advance(trial('program'))));
    c.baseline.cells.pop();
    expect(advance(c).phase).toBe('failed');
    expect(() => trial('clear', 'restore')).toThrow();
  });
});
