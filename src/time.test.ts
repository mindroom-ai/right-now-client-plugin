import { describe, expect, it } from 'vitest';
import { nextMidnight, parseLocalTime } from './time';

describe('the account’s calendar, not the host browser’s clock', () => {
  it('offers the next local midnight even on a short DST day', () => {
    expect(nextMidnight(Date.parse('2026-03-08T08:30:00Z'), 'America/Los_Angeles')).toBe(
      Date.parse('2026-03-09T07:00:00Z')
    );
  });

  it('takes the first valid time for a midnight skipped by a DST change', () => {
    expect(nextMidnight(Date.parse('2018-11-03T21:00:00Z'), 'America/Sao_Paulo')).toBe(
      Date.parse('2018-11-04T03:00:00Z')
    );
  });

  it('rejects nonexistent custom wall times and uses the first repeated time', () => {
    expect(parseLocalTime('2026-03-08T02:30', 'America/Los_Angeles')).toBeUndefined();
    expect(parseLocalTime('2026-11-01T01:30', 'America/Los_Angeles')).toBe(
      Date.parse('2026-11-01T08:30:00Z')
    );
  });
});
