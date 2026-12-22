import { describe, it, expect } from 'vitest';
import { computeAttendancePercents, type PercentDay } from './attendance-percent';

const entry = { present: true, modifiedBy: 'a@b.c', modifiedAt: '2026-01-01T00:00:00.000Z' };

describe('computeAttendancePercents', () => {
  it('returns 0 for every student when there are no days', () => {
    expect(computeAttendancePercents([], ['s1', 's2'])).toEqual(
      new Map([
        ['s1', 0],
        ['s2', 0],
      ]),
    );
  });

  it('ignores days that are not accounted even if they have checkmarks', () => {
    const days: PercentDay[] = [
      { accounted: false, attendance: { s1: { '8:30': entry } } },
      { attendance: { s1: { '10:15': entry } } },
    ];
    expect(computeAttendancePercents(days, ['s1', 's2'])).toEqual(
      new Map([
        ['s1', 0],
        ['s2', 0],
      ]),
    );
  });

  it('counts only pairs with checkmarks, not all active pairs of a day', () => {
    const days: PercentDay[] = [
      { accounted: true, attendance: { s1: { '8:30': entry } }, transferred: true },
      { accounted: true, attendance: {} },
    ];
    expect(computeAttendancePercents(days, ['s1', 's2'])).toEqual(
      new Map([
        ['s1', 100],
        ['s2', 0],
      ]),
    );
  });

  it('excludes disabled time slots from numerator and denominator', () => {
    const days: PercentDay[] = [
      {
        accounted: true,
        disabledTimeSlots: ['10:15', '12:10', '14:00', '15:45'],
        attendance: { s1: { '8:30': entry, '15:45': entry } },
      },
    ];
    expect(computeAttendancePercents(days, ['s1'])).toEqual(new Map([['s1', 100]]));
  });

  it('does not treat a pair as held when checkmarks are only in disabled slots', () => {
    const days: PercentDay[] = [
      {
        accounted: true,
        disabledTimeSlots: ['8:30'],
        attendance: { s1: { '8:30': entry } },
      },
    ];
    expect(computeAttendancePercents(days, ['s1'])).toEqual(new Map([['s1', 0]]));
  });

  it('does not count checkmarks of students outside the group', () => {
    const days: PercentDay[] = [{ accounted: true, attendance: { deleted: { '8:30': entry } } }];
    expect(computeAttendancePercents(days, ['s1'])).toEqual(new Map([['s1', 0]]));
  });

  it('rounds to nearest integer across multiple days and pairs', () => {
    const days: PercentDay[] = [
      {
        accounted: true,
        attendance: { s1: { '8:30': entry, '10:15': entry }, s2: { '8:30': entry } },
      },
      { accounted: true, attendance: { s1: { '12:10': entry }, s2: {} } },
    ];
    expect(computeAttendancePercents(days, ['s1', 's2'])).toEqual(
      new Map([
        ['s1', 100],
        ['s2', 33],
      ]),
    );
  });

  it('ignores entries marked as present: false or null', () => {
    const days: PercentDay[] = [
      {
        accounted: true,
        attendance: {
          s1: { '8:30': { present: false }, '10:15': null, '12:10': entry },
        },
      },
    ];
    expect(computeAttendancePercents(days, ['s1'])).toEqual(new Map([['s1', 100]]));
  });
});
