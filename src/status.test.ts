// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStatusController, POLL_MS, type StatusState } from './status';

const instant = Date.parse('2026-12-20T03:00:00Z');
const note = (text: string, revision = 1): StatusState => ({
  revision,
  serverNow: instant,
  automatic: false,
  canUndo: false,
  audience: [],
  available: [],
  timeZone: 'America/Los_Angeles',
  status: { text, setter: { kind: 'self' }, createdAt: instant, expiresAt: instant + 3_600_000 },
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const result = new Promise<T>((done) => {
    resolve = done;
  });
  return { result, resolve };
};

const response = (state: StatusState, status = 200) =>
  new Response(JSON.stringify(state), { status });
// A fetch that has returned headers but has not finished reading the body.
const stalledBody = (signal?: AbortSignal | null) =>
  new Response(
    new ReadableStream({
      start(stream) {
        signal?.addEventListener('abort', () => stream.error(signal.reason), { once: true });
      },
    })
  );
const stops: (() => void)[] = [];
const start = (send: (path: string, init?: RequestInit) => Promise<Response>) => {
  const controller = createStatusController({ send }, () => true);
  stops.push(controller.start());
  return controller;
};

beforeEach(() => {
  vi.useFakeTimers({ now: instant });
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  Object.defineProperty(AbortSignal, 'any', { configurable: true, value: undefined });
  return () => {
    if (descriptor) Object.defineProperty(AbortSignal, 'any', descriptor);
    else Reflect.deleteProperty(AbortSignal, 'any');
  };
});
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const tick = () => vi.advanceTimersByTimeAsync(0);

describe('the signed-in status subscription without AbortSignal.any', () => {
  it('cannot publish a previous account’s late response after switching accounts', async () => {
    const previous = deferred<Response>();
    const oldAccount = start(() => previous.result);
    stops.pop()?.();
    const newAccount = start(async () => response(note('Different account')));
    previous.resolve(response(note('Old account only')));
    await tick();
    expect(oldAccount.getSnapshot().state).toBeUndefined();
    expect(newAccount.getSnapshot().state?.status?.text).toBe('Different account');
  });

  it.each([undefined, 'true'])(
    'withdraws previously verified state for canUndo=%s',
    async (canUndo) => {
      let wire: unknown = { ...note('Private'), canUndo: true };
      const controller = start(async () => Response.json(wire));
      await tick();
      expect(controller.getSnapshot().state?.status?.text).toBe('Private');
      wire = { ...note('Private'), canUndo };
      await controller.refresh();
      expect(controller.getSnapshot().state).toBeUndefined();
      expect(await controller.change(1, { action: 'undo' })).toBe('unverified');
    }
  );

  it('keeps an acknowledged change when an older poll finishes afterward', async () => {
    const older = deferred<Response>();
    let reads = 0;
    const controller = start(async (path) => {
      if (path.endsWith('/change')) return response(note('I saved this', 2));
      return reads++ === 0 ? response(note('Old text')) : older.result;
    });
    await tick();
    const first = controller.refresh();
    expect(await controller.change(1, { action: 'set', text: 'I saved this' })).toBe('saved');
    older.resolve(response(note('Old text')));
    await first;
    expect(controller.getSnapshot().state?.status?.text).toBe('I saved this');
  });

  it('finishes an in-flight edit even if the displayed status lease expires', async () => {
    const write = deferred<Response>();
    const unfinished = deferred<Response>();
    let reads = 0;
    const controller = start(async (path) => {
      if (path.endsWith('/change')) return write.result;
      return reads++ === 0 ? response(note('Previous')) : unfinished.result;
    });
    await vi.advanceTimersByTimeAsync(13_000);
    const completion = controller.change(1, { action: 'set', text: 'Acknowledged' });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(controller.getSnapshot().state).toBeUndefined();
    write.resolve(response({ ...note('Acknowledged', 2), serverNow: Date.now() }));
    expect(await completion).toBe('saved');
    expect(controller.getSnapshot().state?.status?.text).toBe('Acknowledged');
  });

  it('withdraws verification when an edit body times out and allows a new edit after refresh', async () => {
    const send = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(async () =>
      response(note('Original'))
    );
    const controller = start(send);
    await tick();
    send.mockImplementationOnce(async (_, init) => stalledBody(init?.signal));
    const edit = controller.change(1, { action: 'clear' });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(controller.getSnapshot().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await edit).toBe('unverified');
    expect(controller.getSnapshot().busy).toBe(false);
    expect(controller.getSnapshot().state).toBeUndefined();

    await controller.refresh();
    send.mockResolvedValueOnce(response(note('Updated', 2)));
    expect(await controller.change(1, { action: 'set', text: 'Updated' })).toBe('saved');
  });

  it('cancels a presentation body without withdrawing verified state', async () => {
    const target = {
      roomId: '!room:example.org',
      threadId: null,
      eventId: '$event',
      senderId: '@helper:example.org',
    };
    const send = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(async () =>
      response({ ...note('Available'), presentations: [target] })
    );
    const controller = start(send);
    await tick();
    const { state } = controller.getSnapshot();
    if (!state) throw new Error('Expected verified status');
    const caller = new AbortController();
    const presentation = { text: 'Confirmed', showReceipt: true };
    send.mockResolvedValueOnce(Response.json({ ...presentation, effectiveEventId: '$edit' }));
    expect(await controller.presentation(state, target, '$edit', undefined, caller.signal)).toEqual(
      presentation
    );
    const finishedSignal = send.mock.lastCall?.[1]?.signal;

    let body: Response | undefined;
    send.mockImplementationOnce(async (_, init) => (body = stalledBody(init?.signal)));
    const pending = controller.presentation(state, target, '$edit', undefined, caller.signal);
    await tick();
    expect(body?.bodyUsed).toBe(true);
    caller.abort();
    expect(await pending).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(finishedSignal?.aborted).toBe(false);
    expect(controller.getSnapshot().state).toBe(state);
  });

  it('shows what another device saved without replaying the losing edit', async () => {
    const saves: unknown[] = [];
    const controller = start(async (path, init) => {
      if (path === '/api/plugins/right-now/state') return response(note('Original'));
      saves.push(JSON.parse(String(init?.body)));
      return response(note('Changed on phone', 2), 409);
    });
    await tick();
    expect(await controller.change(1, { action: 'set', text: 'Computer edit' })).toBe('conflict');
    expect(controller.getSnapshot().state?.status?.text).toBe('Changed on phone');
    expect(await controller.change(1, { action: 'clear' })).toBe('conflict');
    expect(saves).toEqual([{ revision: 1, action: 'set', text: 'Computer edit' }]);
  });

  it('withdraws details offline and does not queue an edit on reconnect', async () => {
    let online = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    const paths: string[] = [];
    const controller = start(async (path) => {
      paths.push(path);
      return response(note('Private'));
    });
    await tick();
    online = false;
    window.dispatchEvent(new Event('offline'));
    expect(controller.getSnapshot().state).toBeUndefined();
    expect(await controller.change(1, { action: 'clear' })).toBe('unverified');
    online = true;
    window.dispatchEvent(new Event('online'));
    await tick();
    expect(controller.getSnapshot().state?.status?.text).toBe('Private');
    expect(paths).toEqual(['/api/plugins/right-now/state', '/api/plugins/right-now/state']);
  });

  it('rechecks a missing state route slowly, then restores normal polling when it works', async () => {
    const send = vi.fn(async () => new Response(null, { status: 404 }));
    const controller = start(send);
    await tick();
    expect(controller.getSnapshot().state).toBeUndefined();
    expect(await controller.change(0, { action: 'clear' })).toBe('unverified');

    await vi.advanceTimersByTimeAsync(59_999);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce(response(note('Available')));
    await vi.advanceTimersByTimeAsync(1);
    expect(controller.getSnapshot().state?.status?.text).toBe('Available');

    send.mockImplementation(async () => response({ ...note('Refreshed'), serverNow: Date.now() }));
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(send).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().state?.status?.text).toBe('Refreshed');
  });

  it('allows manual refresh and reconnect during backoff and cancels polling on stop', async () => {
    const send = vi.fn(async () => new Response(null, { status: 404 }));
    const controller = start(send);
    await tick();
    await controller.refresh();
    expect(send).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().state).toBeUndefined();

    window.dispatchEvent(new Event('online'));
    await tick();
    expect(send).toHaveBeenCalledTimes(3);
    stops.pop()?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('never exposes an expired note when browser timers were suspended', async () => {
    const state = note('Brief');
    if (state.status) state.status.expiresAt = instant + 1_000;
    const controller = start(async () => response(state));
    await tick();
    expect(controller.getSnapshot().state?.status?.text).toBe('Brief');
    vi.setSystemTime(instant + 2_000); // Resume before suspended callbacks have executed.
    expect(controller.getSnapshot().state?.status).toBeFalsy();
  });
});
