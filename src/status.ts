import type { MindroomServer } from '@mindroom/client-sdk/server';

export type Destination = {
  id: string;
  recipientId: string;
  agentName: string;
  model: string;
  modelId: string;
  provider: string;
  endpointHost: string;
};

type Identity = { roomId: string; threadId: string | null; eventId: string };
export type PresentationTarget = Identity & { senderId: string };
export type Presentation = { text: string | null; showReceipt: boolean };
export type Note = {
  text: string;
  setter: { kind: 'self' | 'agent'; recipientId?: string | null; name?: string | null };
  createdAt: number;
  expiresAt: number;
};
export type StatusState = {
  revision: number;
  serverNow: number;
  automatic: boolean;
  canUndo: boolean;
  audience: string[];
  available: Destination[];
  timeZone: string;
  status: Note | null;
  receipt?: Identity & { canUndo: boolean };
  presentations?: PresentationTarget[];
};

export type Change =
  | { action: 'set'; text: string; expiresAt?: number }
  | { action: 'extend'; byMs: number }
  | { action: 'configure'; automatic: boolean; audience: string[]; timeZone?: string }
  | { action: 'clear' | 'undo' };
export type ChangeResult = 'saved' | 'conflict' | 'unverified' | 'rejected';
export type StatusSnapshot = { state?: StatusState; busy: boolean; generation: number };

const ROOT = '/api/plugins/right-now';
export const POLL_MS = 8_000;
const MISSING_ROUTE_POLL_MS = 60_000;
const LEASE_MS = 14_000;
const REQUEST_MS = 5_000;
export const HOUR = 3_600_000;
export const MAX_DURATION = 7 * 24 * HOUR;
export const MAX_TEXT = 2_000;
export const UNVERIFIED: StatusSnapshot = { busy: false, generation: 0 };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string';
const stamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
const arrayOf = <T>(value: unknown, valid: (element: unknown) => element is T): value is T[] =>
  Array.isArray(value) && value.every(valid);
const identity = (value: unknown): value is Record<string, unknown> & Identity =>
  record(value) &&
  string(value.roomId) &&
  string(value.eventId) &&
  (value.threadId === null || string(value.threadId));
const destination = (value: unknown): value is Destination =>
  record(value) &&
  ['id', 'recipientId', 'agentName', 'model', 'modelId', 'provider', 'endpointHost'].every((key) =>
    string(value[key])
  );
const target = (value: unknown): value is PresentationTarget =>
  identity(value) && string(value.senderId);
const validNote = (value: unknown): value is Note =>
  record(value) &&
  string(value.text) &&
  stamp(value.createdAt) &&
  stamp(value.expiresAt) &&
  value.expiresAt > value.createdAt &&
  record(value.setter) &&
  (value.setter.kind === 'self' || value.setter.kind === 'agent') &&
  (value.setter.name == null || string(value.setter.name)) &&
  (value.setter.recipientId == null || string(value.setter.recipientId));
const validState = (value: unknown): value is StatusState => {
  if (
    !record(value) ||
    !stamp(value.revision) ||
    !stamp(value.serverNow) ||
    typeof value.automatic !== 'boolean' ||
    typeof value.canUndo !== 'boolean' ||
    !arrayOf(value.audience, string) ||
    !arrayOf(value.available, destination) ||
    !string(value.timeZone) ||
    !(value.status === null || validNote(value.status)) ||
    !(
      value.receipt === undefined ||
      (identity(value.receipt) && typeof value.receipt.canUndo === 'boolean')
    ) ||
    !(value.presentations === undefined || arrayOf(value.presentations, target))
  )
    return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value.timeZone });
    return true;
  } catch {
    return false;
  }
};

export const sameEvent = (a: Identity, b: Identity) =>
  a.roomId === b.roomId && a.threadId === b.threadId && a.eventId === b.eventId;

export function matchesPresentation(state: StatusState, event: PresentationTarget) {
  return (
    !!(state.receipt && sameEvent(state.receipt, event)) ||
    !!state.presentations?.some(
      (item) => item.senderId === event.senderId && sameEvent(item, event)
    )
  );
}

const clock = () => ({ wall: Date.now(), monotonic: performance.now() });
const elapsed = (start: ReturnType<typeof clock>) =>
  Math.max(0, Date.now() - start.wall, performance.now() - start.monotonic);

/** One nonpersistent state subscription for this authenticated account and direct server. */
export function createStatusController(
  server: Pick<MindroomServer, 'send'>,
  connected: () => boolean
) {
  const listeners = new Set<() => void>();
  let listening = false;
  let pageHidden = false;
  let snapshot = UNVERIFIED;
  let sampled = clock();
  let highestRevision = -1;
  let generation = 0;
  let pending: AbortController | undefined;
  let writing: AbortController | undefined;
  let poll: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  const usable = () =>
    listening && !pageHidden && navigator.onLine && !document.hidden && connected();
  function publish(next: StatusSnapshot) {
    if (next === snapshot) return;
    snapshot = next;
    for (const notify of listeners) notify();
  }
  // Count from request start, bounding note expiry conservatively even on a slow response.
  const now = () => Math.ceil((snapshot.state?.serverNow ?? 0) + elapsed(sampled));
  const getSnapshot = () => {
    if (
      !usable() ||
      elapsed(sampled) >= LEASE_MS ||
      (snapshot.state?.status && snapshot.state.status.expiresAt <= now())
    )
      return UNVERIFIED;
    return snapshot;
  };
  function begin() {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    return request;
  }
  function forget() {
    clearTimeout(deadline);
    generation += 1;
    publish(UNVERIFIED);
  }
  function invalidate() {
    pending?.abort();
    pending = undefined;
    writing = undefined;
    forget();
    if (usable()) void refresh();
  }
  function accept(state: unknown, start: ReturnType<typeof clock>) {
    if (!validState(state) || state.revision < highestRevision || elapsed(start) >= LEASE_MS) {
      forget();
      return false;
    }
    highestRevision = state.revision;
    sampled = start;
    const remaining =
      Math.min(LEASE_MS, state.status ? state.status.expiresAt - state.serverNow : Infinity) -
      elapsed(start);
    clearTimeout(deadline);
    if (remaining <= 0) {
      forget();
      return false;
    }
    deadline = setTimeout(() => {
      forget();
      if (!writing) void refresh();
    }, remaining);
    publish({ state, busy: false, generation });
    return true;
  }
  async function send(
    route: 'state' | 'change' | 'presentation',
    signal: AbortSignal,
    body?: object
  ) {
    // Keep caller cancellation distinct from the deadline, including while reading JSON.
    signal.throwIfAborted();
    const request = new AbortController();
    const cancel = () => request.abort(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(
      () => request.abort(new DOMException('Status request timed out.', 'TimeoutError')),
      REQUEST_MS
    );
    try {
      const response = await server.send(`${ROOT}/${route}`, {
        signal: request.signal,
        cache: 'no-store',
        ...(body && {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      });
      request.signal.throwIfAborted();
      let value: unknown;
      if (response.ok || (route === 'change' && response.status === 409)) {
        value = await response.json();
        request.signal.throwIfAborted();
      } else {
        void response.body?.cancel().catch(() => undefined);
      }
      return { status: response.status, value };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  function pollEvery(delay: number) {
    clearInterval(poll);
    poll = setInterval(() => {
      void refresh();
    }, delay);
  }

  async function refresh() {
    if (!usable() || writing) return;
    const request = begin();
    const start = clock();
    pollEvery(POLL_MS);
    try {
      const { status, value } = await send('state', request.signal);
      if (!request.signal.aborted && usable()) {
        // A server without the plugin can be rechecked without probing it every eight seconds.
        if (status === 404) pollEvery(MISSING_ROUTE_POLL_MS);
        accept(value, start);
      }
    } catch {
      if (!request.signal.aborted) forget();
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  async function change(revision: number, mutation: Change): Promise<ChangeResult> {
    const current = getSnapshot();
    if (!current.state || writing) return 'unverified';
    if (revision !== current.state.revision) return 'conflict';
    const request = begin();
    writing = request;
    const start = clock();
    publish({ ...current, busy: true });
    try {
      const { status, value } = await send('change', request.signal, { ...mutation, revision });
      if (request.signal.aborted || !usable()) return 'unverified';
      if (status === 422 && getSnapshot().state === current.state) {
        publish({ ...current, busy: false });
        return 'rejected';
      }
      return accept(value, start) ? (status === 409 ? 'conflict' : 'saved') : 'unverified';
    } catch {
      if (!request.signal.aborted) forget();
      return 'unverified';
    } finally {
      if (writing === request) writing = undefined;
      if (pending === request) pending = undefined;
    }
  }

  async function presentation(
    state: StatusState,
    event: PresentationTarget,
    effectiveEventId: string,
    revisionProof: string | undefined,
    signal: AbortSignal
  ): Promise<Presentation | undefined> {
    if (signal.aborted || getSnapshot().state !== state || !matchesPresentation(state, event))
      return undefined;
    try {
      const { value } = await send('presentation', signal, {
        revision: state.revision,
        ...event,
        effectiveEventId,
        revisionProof,
      });
      if (
        !signal.aborted &&
        getSnapshot().state === state &&
        record(value) &&
        value.effectiveEventId === effectiveEventId &&
        (value.text === null || string(value.text)) &&
        typeof value.showReceipt === 'boolean'
      ) {
        return {
          text: value.text,
          showReceipt: value.showReceipt,
        };
      }
    } catch {
      // The native reply is the only fallback; never surface the private response or transport error.
    }
    return undefined;
  }

  const onPageShow = () => {
    pageHidden = false;
    invalidate();
  };
  const onPageHide = () => {
    pageHidden = true;
    invalidate();
  };
  const onFocus = () => {
    if (!pending && !getSnapshot().state) invalidate();
  };

  function start() {
    listening = true;
    window.addEventListener('offline', invalidate);
    window.addEventListener('online', invalidate);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', invalidate);
    if (usable()) void refresh();
    else pollEvery(POLL_MS);
    return () => {
      listening = false;
      clearInterval(poll);
      window.removeEventListener('offline', invalidate);
      window.removeEventListener('online', invalidate);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', invalidate);
      invalidate();
    };
  }

  return {
    start,
    now,
    change,
    getSnapshot,
    refresh,
    invalidate,
    presentation,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}

export type StatusController = ReturnType<typeof createStatusController>;
