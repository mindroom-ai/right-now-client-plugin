const DAY = 86_400_000;

/** An ISO wall time in the account zone, independent of the browser's configured zone. */
export function localTime(epoch: number, timeZone: string) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    calendar: 'iso8601',
    numberingSystem: 'latn',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(epoch).map(({ type, value }) => [type, value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

const offsetAt = (epoch: number, zone: string) => Date.parse(`${localTime(epoch, zone)}Z`) - epoch;

function wallTime(isoMinute: string, zone: string, allowGap = false) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(isoMinute)) return undefined;
  const naive = Date.parse(`${isoMinute}:00Z`);
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 16) !== isoMinute)
    return undefined;
  // Offset on each side of a potential transition. With an overlap, take the first occurrence.
  const offsets = new Set([offsetAt(naive - DAY, zone), offsetAt(naive + DAY, zone)]);
  const candidates = [...offsets].map((offset) => naive - offset).sort((a, b) => a - b);
  return (
    candidates.find((time) => localTime(time, zone).slice(0, 16) === isoMinute) ??
    (allowGap ? candidates.find((time) => localTime(time, zone) > isoMinute) : undefined)
  );
}

export const parseLocalTime = (isoMinute: string, zone: string) => wallTime(isoMinute, zone);

export function nextMidnight(now: number, zone: string) {
  const today = Date.parse(`${localTime(now, zone).slice(0, 10)}T00:00:00Z`);
  const tomorrow = new Date(today + DAY).toISOString().slice(0, 16);
  // A midnight skipped by a DST change means the first local hour of the new calendar day.
  return wallTime(tomorrow, zone, true);
}

export const deviceZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
