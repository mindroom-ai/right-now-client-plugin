// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
} from '../.mindroom-chat/node_modules/@testing-library/react';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { createClient, HttpApiEvent, MatrixError, SyncState } from 'matrix-js-sdk';
import { it, expect, vi } from 'vitest';
import { client, menu, render, row, savedReply, state, transport } from './plugin-test-ui';
import { AccountControls, AccountRuntime } from './account';
import plugin from './plugin';
import type { StatusState } from './status';

const accountTree = (open: boolean) => (
  <>
    <AccountRuntime />
    {open && menu()}
  </>
);

function mockDeviceZone(timeZone: string) {
  const resolved = Intl.DateTimeFormat.prototype.resolvedOptions;
  return vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (
    this: Intl.DateTimeFormat
  ) {
    return { ...resolved.call(this), timeZone };
  });
}

it('names the exact model destination before enabling it and saves verbatim with a kept expiry', async () => {
  const available: StatusState = {
    ...state(),
    status: {
      text: '  Cooking metaphors  ',
      setter: { kind: 'self' },
      createdAt: Date.now(),
      expiresAt: Date.now() + 3_600_000,
    },
  };
  const saves: unknown[] = [];
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(available);
    const body: unknown = JSON.parse(String(init.body));
    saves.push(body);
    return Response.json({
      ...available,
      revision: available.revision + saves.length,
      audience: ['choice'],
      status: {
        text: '  Cooking metaphors  ',
        setter: { kind: 'self' },
        createdAt: available.serverNow,
        expiresAt: available.serverNow + 3_600_000,
      },
    });
  });
  await render(menu());
  expect(
    (await screen.findByRole('switch', { name: 'Let agents set my status' })).hasAttribute(
      'disabled'
    )
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Audience and models' }));
  expect(screen.getByText('model.example.org', { exact: false })).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: /Guide/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Save audience' }));
  expect(await screen.findByText('Cooking metaphors')).toBeTruthy();
  await waitFor(() =>
    expect(
      screen.getByRole('switch', { name: 'Let agents set my status' }).hasAttribute('disabled')
    ).toBe(false)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const text = screen.getByRole('textbox', { name: 'Status for your agents' });
  expect(document.activeElement).toBe(text);
  expect(text).toBeInstanceOf(HTMLTextAreaElement);
  if (text instanceof HTMLTextAreaElement) expect(text.value).toBe('  Cooking metaphors  ');
  fireEvent.change(text, { target: { value: '  Start with one thing.\nThen pause.  ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save status' }));
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  expect(saves).toEqual([
    { action: 'configure', revision: 4, automatic: false, audience: ['choice'] },
    {
      action: 'set',
      revision: 5,
      text: '  Start with one thing.\nThen pause.  ',
      expiresAt: available.serverNow + 3_600_000,
    },
  ]);
});

it('keeps SDK field semantics and restores the opener after cancel in an RTL account menu', async () => {
  transport.send.mockImplementation(async () => Response.json(state()));
  await render(<div dir="rtl">{menu()}</div>, 'ar');
  const set = await screen.findByRole('button', { name: 'إضافة حالة' });
  fireEvent.click(set);
  const text = screen.getByRole('textbox', { name: 'حالة لوكلائك' });
  expect(document.activeElement).toBe(text);
  expect(text.getAttribute('dir')).toBe('auto');
  fireEvent.keyDown(text, { key: 'Escape' });
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'إضافة حالة' }));
});

it.each([
  { action: 'Edit', leave: false },
  { action: 'Set a status', leave: false },
  { action: 'Edit', leave: true },
])(
  'restores focus after offline cancel and reconnect to $action only if it did not move away ($leave)',
  async ({ action, leave }) => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    let stored = savedReply();
    try {
      transport.send.mockImplementation(async () => Response.json(stored));
      await render(
        <>
          {menu()}
          <button type="button">Other account control</button>
        </>
      );
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Unsent draft' } });
      online.mockReturnValue(false);
      fireEvent(window, new Event('offline'));
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByText('Original status')).toBeNull();
      const refresh = screen.getByRole('button', { name: 'Check again' });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(document.activeElement).toBe(refresh);

      const other = screen.getByRole('button', { name: 'Other account control' });
      if (leave) other.focus();
      if (action === 'Set a status') stored = { ...stored, status: null };
      online.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      const opener = await screen.findByRole('button', { name: action });
      expect(document.activeElement).toBe(leave ? other : opener);
      expect(screen.queryByRole('button', { name: 'Resume status draft' })).toBeNull();

      fireEvent.click(opener);
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
      expect(document.activeElement).toBe(screen.getByRole('button', { name: action }));
    } finally {
      online.mockRestore();
    }
  }
);

it('uses device-local Tonight before the first audience choice, without changing the server zone', async () => {
  const serverNow = Date.parse('2026-03-08T08:30:00Z');
  const fresh = { ...state(), timeZone: 'UTC', serverNow };
  const writes: unknown[] = [];
  const device = mockDeviceZone('America/Los_Angeles');
  try {
    transport.send.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith('/state')) return Response.json(fresh);
      writes.push(JSON.parse(String(init.body)));
      return Response.json(fresh);
    });
    await render(menu());
    fireEvent.click(await screen.findByRole('button', { name: 'Set a status' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'A small step' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tonight' }));
    expect(screen.getByText(/Clears at Mar 9, 2026.*12:00 AM/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save status' }));
    await waitFor(() =>
      expect(writes).toEqual([
        {
          action: 'set',
          revision: 4,
          text: 'A small step',
          expiresAt: Date.parse('2026-03-09T07:00:00Z'),
        },
      ])
    );
  } finally {
    device.mockRestore();
  }
});

it('keeps the account draft private while hidden and requires explicit review on a newer revision', async () => {
  let stored = savedReply();
  const writes: unknown[] = [];
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(stored);
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ ...state(), revision: 6 });
  });
  await render(menu());
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const hiddenSpy = vi.spyOn(document, 'hidden', 'get');
  const setVisibility = async (hidden: boolean) => {
    hiddenSpy.mockReturnValue(hidden);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
  };
  try {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My unfinished words' } });
    fireEvent.click(screen.getByRole('button', { name: '30 minutes' }));
    await setVisibility(true);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('Original status')).toBeNull();
    await setVisibility(false);
    expect(await screen.findByDisplayValue('My unfinished words')).toBeTruthy();
    expect(screen.getByRole('button', { name: '30 minutes' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    await setVisibility(true);
    stored = {
      ...state(),
      revision: 5,
      status: { ...stored.status!, text: 'Changed on another device' },
    };
    await setVisibility(false);
    expect(await screen.findByText('Changed on another device')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save status' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    expect(await screen.findByDisplayValue('My unfinished words')).toBeTruthy();
    expect(screen.getByRole('button', { name: '30 minutes' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save status' }));
    await waitFor(() =>
      expect(writes).toEqual([
        expect.objectContaining({ action: 'set', revision: 5, text: 'My unfinished words' }),
      ])
    );
  } finally {
    hiddenSpy.mockRestore();
  }
});

it('keeps a draft when the same owner closes the menu, but never carries it into another account', async () => {
  transport.send.mockImplementation(async () => Response.json(state()));
  const view = await renderPluginComponent(accountTree(true), { id: 'right-now', plugin, client });
  fireEvent.click(await screen.findByRole('button', { name: 'Set a status' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Private unsaved note' } });
  view.rerender(accountTree(false));
  view.rerender(accountTree(true));
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Resume status draft' }));
  expect(screen.getByDisplayValue('Private unsaved note')).toBeTruthy();
  await act(async () => {
    client.emit(HttpApiEvent.SessionLoggedOut, new MatrixError({ errcode: 'M_UNKNOWN_TOKEN' }));
    await Promise.resolve();
  });
  expect(screen.queryByRole('textbox')).toBeNull();
  view.unmount();
  const nextUser = '@another:example.org';
  const nextClient = createClient({
    baseUrl: 'https://example.org',
    userId: nextUser,
    deviceId: 'OTHER',
    accessToken: 'test-only',
  });
  vi.spyOn(nextClient, 'getSyncState').mockReturnValue(SyncState.Syncing);
  await render(
    <AccountControls userId={nextUser} displayName="Another" closeMenu={() => undefined} />,
    'en',
    nextClient
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Set a status' }));
  expect(screen.getByDisplayValue('')).toBeTruthy();
  expect(screen.queryByDisplayValue('Private unsaved note')).toBeNull();
});

it('a parked draft does not replace live Extend or Clear, and cannot save its stale revision', async () => {
  let live = savedReply();
  const requests: unknown[] = [];
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(live);
    const body = JSON.parse(String(init.body)) as { action: string };
    requests.push(body);
    live = {
      ...live,
      revision: live.revision + 1,
      status:
        body.action === 'extend' && live.status
          ? { ...live.status, expiresAt: live.status.expiresAt + 3_600_000 }
          : null,
    };
    return Response.json(live);
  });
  const view = await renderPluginComponent(accountTree(true), { id: 'right-now', plugin, client });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep these draft words' } });
  view.rerender(accountTree(false));
  view.rerender(accountTree(true));
  expect(screen.getByRole('button', { name: 'Resume status draft' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Extend 1h' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Clear' }).hasAttribute('disabled')).toBe(false)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  await waitFor(() => expect(screen.queryByText('Original status')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Resume status draft' }));
  expect(screen.getByText(/Review the latest status/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save status' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
  expect(screen.getByDisplayValue('Keep these draft words')).toBeTruthy();
  expect(requests).toEqual([
    { action: 'extend', byMs: 3_600_000, revision: 4 },
    { action: 'clear', revision: 5 },
  ]);
});

it('keeps unsubmitted audience edits when only the chat zone is saved', async () => {
  const first = state().available[0]!;
  const second = { ...first, id: 'other', agentName: 'Another guide' };
  const saved = {
    ...state(),
    automatic: true,
    available: [first, second],
    audience: ['choice', 'other'],
    timeZone: 'UTC',
  };
  const writes: unknown[] = [];
  const device = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
    ...Intl.DateTimeFormat().resolvedOptions(),
    timeZone: 'Asia/Tokyo',
  });
  try {
    transport.send.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith('/state')) return Response.json(saved);
      writes.push(JSON.parse(String(init.body)));
      return Response.json({
        ...saved,
        revision: 4 + writes.length,
        timeZone: 'Asia/Tokyo',
        audience: writes.length === 1 ? ['other', 'choice'] : ['other'],
      });
    });
    await render(menu());
    fireEvent.click(await screen.findByRole('button', { name: 'Audience and models' }));
    const guide = () => screen.getByRole('checkbox', { name: /^Guide/ });
    fireEvent.click(guide());
    fireEvent.click(screen.getByRole('button', { name: /Use.*Asia\/Tokyo.*for chat times/ }));
    await screen.findByText(/Chat time zone:.*Asia\/Tokyo/);
    expect(guide().matches(':checked')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Save audience' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save audience' })).toBeNull());
    expect(writes).toEqual([
      {
        action: 'configure',
        revision: 4,
        automatic: true,
        audience: ['choice', 'other'],
        timeZone: 'Asia/Tokyo',
      },
      { action: 'configure', revision: 5, automatic: true, audience: ['other'] },
    ]);
  } finally {
    device.mockRestore();
  }
});

it('allows disabling immediately but makes the user save a changed audience before reenabling', async () => {
  const first = state().available[0]!;
  const second = { ...first, id: 'other', agentName: 'Another guide' };
  let saved: StatusState = {
    ...state(),
    automatic: true,
    available: [first, second],
    audience: ['choice', 'other'],
  };
  const writes: unknown[] = [];
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(saved);
    const body = JSON.parse(String(init.body)) as { audience: string[]; automatic: boolean };
    writes.push(body);
    saved = {
      ...saved,
      revision: saved.revision + 1,
      audience: body.audience,
      automatic: body.automatic,
    };
    return Response.json(saved);
  });
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  try {
    await render(menu());
    const automatic = () => screen.getByRole('switch', { name: 'Let agents set my status' });
    const audience = () => screen.getByRole('button', { name: 'Audience and models' });
    const other = () => screen.getByRole('checkbox', { name: /^Another guide/ });
    await screen.findByRole('switch', { name: 'Let agents set my status' });
    fireEvent.click(audience());
    fireEvent.click(other());
    fireEvent.click(automatic());
    await waitFor(() => expect(automatic().getAttribute('aria-checked')).toBe('false'));
    expect(writes).toEqual([
      { action: 'configure', revision: 4, automatic: false, audience: ['choice', 'other'] },
    ]);
    fireEvent.click(automatic());
    expect(writes).toHaveLength(1);
    expect(automatic().hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/Save your audience changes before turning this on/)).toBeTruthy();

    fireEvent.click(audience());
    expect(screen.queryByRole('checkbox', { name: /^Another guide/ })).toBeNull();
    online.mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    expect(await screen.findByText('Status unverified')).toBeTruthy();
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    await screen.findByRole('switch', { name: 'Let agents set my status' });
    fireEvent.click(audience());
    expect(other().matches(':checked')).toBe(false);
    expect(automatic().hasAttribute('disabled')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Save audience' }));
    await waitFor(() => expect(automatic().hasAttribute('disabled')).toBe(false));
    fireEvent.click(automatic());
    await waitFor(() => expect(automatic().getAttribute('aria-checked')).toBe('true'));
    expect(writes.slice(1)).toEqual([
      { action: 'configure', revision: 5, automatic: false, audience: ['choice'] },
      { action: 'configure', revision: 6, automatic: true, audience: ['choice'] },
    ]);
  } finally {
    online.mockRestore();
  }
});

it.each([
  { language: 'en', cleared: false, action: 'Edit', undo: 'Undo' },
  { language: 'de', cleared: true, action: 'Status setzen', undo: 'Rückgängig' },
])(
  'offers account Undo without a receipt in $language when cleared=$cleared',
  async ({ language, cleared, action, undo }) => {
    const latest = savedReply();
    const writes: unknown[] = [];
    let finish: ((reply: Response) => void) | undefined;
    transport.send.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith('/state'))
        return Response.json({ ...state(), canUndo: true, status: cleared ? null : latest.status });
      writes.push(JSON.parse(String(init.body)));
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    await render(
      <>
        {row()}
        {menu()}
      </>,
      language
    );
    const undoButton = () => screen.getByRole('button', { name: undo });
    await screen.findByRole('button', { name: action });
    expect(undoButton()).toBeTruthy();
    expect(screen.getByText('Native safe reply')).toBeTruthy();
    expect(screen.getAllByRole('region')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(screen.queryByRole('button', { name: undo })).toBeNull();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    fireEvent.click(undoButton());
    expect(undoButton().matches(':disabled')).toBe(true);
    expect(screen.getByRole('button', { name: action }).matches(':disabled')).toBe(true);
    expect(Boolean(screen.queryByText('Original status'))).toBe(!cleared);
    expect(screen.queryByText('Restored previous status')).toBeNull();
    await act(async () =>
      finish?.(
        Response.json({
          ...state(),
          revision: 5,
          status: { ...latest.status!, text: 'Restored previous status' },
        })
      )
    );
    expect(await screen.findByText('Restored previous status')).toBeTruthy();
    expect(screen.queryByRole('button', { name: undo })).toBeNull();
    expect(writes).toEqual([{ action: 'undo', revision: 4 }]);
    expect(transport.send.mock.calls.map(([path]) => path)).toEqual([
      '/api/plugins/right-now/state',
      '/api/plugins/right-now/change',
    ]);
  }
);

it('does not use the receipt as authority for account Undo', async () => {
  transport.send.mockResolvedValue(Response.json({ ...savedReply(), canUndo: false }));
  await render(menu());
  await screen.findByRole('button', { name: 'Edit' });
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

it('changes conversational time only by choice and reviews a parked draft after a stale preference update', async () => {
  const destination = state().available[0]!;
  const other = { ...destination, id: 'other', agentName: 'Another guide' };
  let live: StatusState = {
    ...savedReply(),
    timeZone: 'UTC',
    automatic: true,
    audience: [destination.id],
    available: [destination, other],
  };
  const requests: unknown[] = [];
  const device = mockDeviceZone('Asia/Tokyo');
  try {
    transport.send.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith('/state')) return Response.json(live);
      requests.push(JSON.parse(String(init.body)));
      if (requests.length === 1) {
        live = {
          ...live,
          revision: 5,
          timeZone: 'Europe/Berlin',
          automatic: false,
          audience: [other.id],
        };
        return Response.json(live, { status: 409 });
      }
      live = { ...live, revision: 6, timeZone: 'Asia/Tokyo' };
      return Response.json(live);
    });
    const view = await renderPluginComponent(accountTree(true), {
      id: 'right-now',
      plugin,
      client,
    });
    const expiry = (await screen.findByText(/^Clears at /)).textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Parked words' } });
    view.rerender(accountTree(false));
    view.rerender(accountTree(true));
    fireEvent.click(screen.getByRole('button', { name: 'Audience and models' }));
    expect(screen.getByText(/Chat time zone:.*UTC/)).toBeTruthy();
    const updateZone = /Use.*Asia\/Tokyo.*for chat times/;
    fireEvent.click(screen.getByRole('checkbox', { name: /Another guide/ }));
    expect(requests).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: updateZone }));
    expect(await screen.findByText(/Your status changed/)).toBeTruthy();
    expect(screen.getByText(/Chat time zone:.*Europe\/Berlin/)).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /^Guide/ }).matches(':checked')).toBe(false);
    expect(screen.getByRole('checkbox', { name: /Another guide/ }).matches(':checked')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save audience' })).toBeNull();
    expect(requests).toEqual([
      {
        action: 'configure',
        revision: 4,
        automatic: true,
        audience: [destination.id],
        timeZone: 'Asia/Tokyo',
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: updateZone }));
    await waitFor(() => expect(screen.queryByRole('button', { name: updateZone })).toBeNull());
    expect(screen.getByText(/Chat time zone:.*Asia\/Tokyo/)).toBeTruthy();
    expect(requests[1]).toEqual({
      action: 'configure',
      revision: 5,
      automatic: false,
      audience: [other.id],
      timeZone: 'Asia/Tokyo',
    });
    expect(screen.getByText(/^Clears at /).textContent).toBe(expiry);
    fireEvent.click(screen.getByRole('button', { name: 'Resume status draft' }));
    expect(screen.getByText(/Review the latest status/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save status' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    expect(screen.getByDisplayValue('Parked words')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep time' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(requests).toHaveLength(2);
  } finally {
    device.mockRestore();
  }
});

it('keeps RTL chat-time settings account-scoped if an old zone save completes after sign-out', async () => {
  const saved = { ...state(), timeZone: 'UTC' };
  const otherUser = '@other-device-account:example.org';
  const other = createClient({
    baseUrl: 'https://example.org',
    userId: otherUser,
    deviceId: 'OTHER-ZONE',
    accessToken: 'test-only',
  });
  vi.spyOn(other, 'getSyncState').mockReturnValue(SyncState.Syncing);
  const device = mockDeviceZone('Asia/Tokyo');
  try {
    let current = saved;
    let acknowledge: ((response: Response) => void) | undefined;
    transport.send.mockImplementation(async (path: string) =>
      path.endsWith('/state')
        ? Response.json(current)
        : new Promise<Response>((resolve) => {
            acknowledge = resolve;
          })
    );
    const previous = await render(<div dir="rtl">{menu()}</div>, 'ar');
    const openAudience = async () =>
      fireEvent.click(await screen.findByRole('button', { name: 'الجمهور والنماذج' }));
    await openAudience();
    expect(screen.getByText(/المنطقة الزمنية للمحادثة:.*UTC/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /استخدام.*Asia\/Tokyo.*لأوقات المحادثة/ }));
    await waitFor(() => expect(acknowledge).toBeDefined());
    await act(async () => {
      client.emit(HttpApiEvent.SessionLoggedOut, new MatrixError({ errcode: 'M_UNKNOWN_TOKEN' }));
      await Promise.resolve();
    });
    previous.unmount();
    current = { ...saved, timeZone: 'America/Toronto' };
    await render(
      <AccountControls userId={otherUser} displayName="Other" closeMenu={() => undefined} />,
      'ar',
      other
    );
    await openAudience();
    await act(async () => {
      acknowledge?.(Response.json({ ...saved, revision: 5, timeZone: 'Asia/Tokyo' }));
      await Promise.resolve();
    });
    expect(screen.getByText(/المنطقة الزمنية للمحادثة:.*America\/Toronto/)).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /استخدام.*Asia\/Tokyo.*لأوقات المحادثة/ })
    ).toBeTruthy();
  } finally {
    device.mockRestore();
  }
});

it.each([0, 4])(
  'seeds a device zone on initial consent only for a pristine account (revision %s)',
  async (revision) => {
    const saved = { ...state(), revision, timeZone: 'UTC' };
    const writes: unknown[] = [];
    const device = mockDeviceZone('Asia/Tokyo');
    try {
      transport.send.mockImplementation(async (path: string, init: RequestInit) => {
        if (path.endsWith('/state')) return Response.json(saved);
        const body = JSON.parse(String(init.body)) as { timeZone?: string };
        writes.push(body);
        return Response.json({
          ...saved,
          revision: revision + 1,
          audience: ['choice'],
          timeZone: body.timeZone ?? saved.timeZone,
        });
      });
      await render(menu());
      fireEvent.click(await screen.findByRole('button', { name: 'Audience and models' }));
      expect(screen.getByText(/Chat time zone:.*UTC/)).toBeTruthy();
      expect(writes).toHaveLength(0);
      fireEvent.click(screen.getByRole('checkbox', { name: /Guide/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Save audience' }));
      await waitFor(() =>
        expect(writes).toEqual([
          {
            action: 'configure',
            revision,
            automatic: false,
            audience: ['choice'],
            ...(revision === 0 && { timeZone: 'Asia/Tokyo' }),
          },
        ])
      );
      expect(
        await screen.findByText(
          revision === 0 ? /Chat time zone:.*Asia\/Tokyo/ : /Chat time zone:.*UTC/
        )
      ).toBeTruthy();
    } finally {
      device.mockRestore();
    }
  }
);
