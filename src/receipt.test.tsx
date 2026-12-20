// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from '../.mindroom-chat/node_modules/@testing-library/react';
import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import { Activity, StrictMode } from 'react';
import { MemoryRouter, RouterProvider, createMemoryRouter } from 'react-router-dom';
import { MatrixEvent, RoomState, RoomStateEvent } from 'matrix-js-sdk';
import { describe, it, expect, vi } from 'vitest';
import {
  client,
  eventId,
  menu,
  render,
  roomId,
  row,
  savedReply,
  senderId,
  state,
  threadId,
  transport,
  userId,
} from './plugin-test-ui';
import { AccountBadge, AccountRuntime } from './account';
import plugin from './plugin';
import { DecorateReply } from './receipt';
import { POLL_MS, type StatusState } from './status';

function emitRoomState(type: string, content: Record<string, unknown>, stateKey = '') {
  client.emit(
    RoomStateEvent.Events,
    new MatrixEvent({
      type,
      room_id: roomId,
      sender: userId,
      state_key: stateKey,
      content,
    }),
    new RoomState(roomId),
    null
  );
}

function emitGuestInvite() {
  emitRoomState('m.room.member', { membership: 'invite' }, '@guest:example.org');
}

describe('private reply decorations on the real plugin surface', () => {
  it('rechecks a byte-identical edit but not pagination, and ignores a late abandoned rendition', async () => {
    const now = Date.now();
    const stored: StatusState = {
      ...state(),
      status: {
        text: 'A private note',
        setter: { kind: 'agent', name: 'A very long guide name '.repeat(8) },
        createdAt: now,
        expiresAt: now + 3_600_000,
      },
      canUndo: true,
      receipt: { roomId, eventId, threadId, canUndo: true },
      presentations: [{ roomId, eventId, threadId, senderId }],
    };
    const payloads: unknown[] = [];
    const release = new Map<number, (response: Response) => void>();
    transport.send.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith('/state')) return Response.json(stored);
      payloads.push(JSON.parse(String(init.body)));
      if (payloads.length === 1)
        return Response.json({
          text: '<b>Private rendition</b>',
          showReceipt: true,
          effectiveEventId: eventId,
        });
      const index = payloads.length;
      return new Promise<Response>((resolve) => {
        release.set(index, resolve);
      });
    });
    const tree = (hasNewMessage: boolean, effective: string | undefined, thread = threadId) => (
      <>
        <AccountRuntime />
        {row(threadId, true, 'An earlier page', '$older')}
        {row(thread, !hasNewMessage, 'Native safe reply', eventId, false, { id: effective })}
      </>
    );
    const view = await renderPluginComponent(tree(false, eventId), {
      id: 'right-now',
      plugin,
      client,
    });
    expect(await screen.findByText('<b>Private rendition</b>')).toBeTruthy();
    expect(screen.queryByText('Private rendition')).toBeNull();
    const receipt = screen.getByRole('region', { name: 'Right now' });
    expect(within(receipt).getByText('A private note')).toBeTruthy();
    expect(within(receipt).getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(screen.getByText('An earlier page')).toBeTruthy();
    view.rerender(tree(false, eventId)); // The host cloned its JSON during an unchanged page render.
    expect(screen.getByText('<b>Private rendition</b>')).toBeTruthy();
    expect(payloads).toHaveLength(1);
    view.rerender(tree(false, '$edit1')); // The body bytes did not change.
    expect(screen.getByText('Native safe reply')).toBeTruthy();
    expect(screen.queryByText('<b>Private rendition</b>')).toBeNull();
    view.rerender(tree(false, undefined)); // No proven identity for a live answer.
    expect(payloads).toHaveLength(2);
    view.rerender(tree(false, '$edit2'));
    const request = { revision: 4, roomId, eventId, threadId, senderId };
    expect(payloads).toEqual([
      { ...request, effectiveEventId: eventId },
      { ...request, effectiveEventId: '$edit1' },
      { ...request, effectiveEventId: '$edit2' },
    ]);
    await act(async () => {
      release.get(2)?.(
        Response.json({
          text: 'Abandoned private response',
          showReceipt: true,
          effectiveEventId: '$edit1',
        })
      );
      await Promise.resolve();
    });
    expect(screen.queryByText('Abandoned private response')).toBeNull();
    expect(screen.getByText('Native safe reply')).toBeTruthy();
    await act(async () => {
      release.get(3)?.(
        Response.json({
          text: '<b>Private rendition</b>',
          showReceipt: true,
          effectiveEventId: '$edit2',
        })
      );
      await Promise.resolve();
    });
    expect(await screen.findByText('<b>Private rendition</b>')).toBeTruthy();
    view.rerender(tree(true, '$edit2'));
    expect(screen.getByText('Status updated')).toBeTruthy();
    expect(screen.queryByText('A private note')).toBeNull();
    view.rerender(tree(false, '$edit2', '$unrelated'));
    expect(screen.getByText('Native safe reply')).toBeTruthy();
    expect(screen.queryByText('<b>Private rendition</b>')).toBeNull();
    expect(payloads).toHaveLength(3);
  });

  it('binds an encrypted rendition to the supplied proof and discards it on proof change or loss', async () => {
    const stored = savedReply();
    const first = 'A'.repeat(43);
    const second = 'B'.repeat(42) + 'A';
    const sends: unknown[] = [];
    const pending = new Map<number, (response: Response) => void>();
    const terminal = '$encrypted-edit';
    const verified = (text: string) =>
      Response.json({ text, showReceipt: true, effectiveEventId: terminal });
    const native = 'Rendered native answer';
    transport.send.mockImplementation(async (path: string, init: RequestInit) => {
      if (path.endsWith('/state')) return Response.json(stored);
      sends.push(JSON.parse(String(init.body)));
      if (sends.length === 1) return verified('First private rendition');
      const index = sends.length;
      return new Promise<Response>((resolve) => {
        pending.set(index, resolve);
      });
    });
    const tree = (revisionProof?: string) => (
      <>
        <AccountRuntime />
        {row(threadId, true, native, eventId, false, {
          id: revisionProof === undefined ? undefined : terminal,
          ...(revisionProof !== undefined && { revisionProof }),
        })}
      </>
    );
    const view = await renderPluginComponent(tree(first), { id: 'right-now', plugin, client });
    expect(await screen.findByText('First private rendition')).toBeTruthy();
    expect(screen.queryByText(native)).toBeNull();
    expect(screen.getByRole('region', { name: 'Right now' })).toBeTruthy();
    view.rerender(tree(first));
    expect(sends).toHaveLength(1);
    view.rerender(tree(second));
    expect(screen.getByText(native)).toBeTruthy();
    expect(screen.queryByText('First private rendition')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Right now' })).toBeNull();
    view.rerender(tree());
    expect(screen.getByText(native)).toBeTruthy();
    await act(async () => {
      pending.get(2)?.(verified('Obsolete encrypted rendition'));
      await Promise.resolve();
    });
    expect(screen.queryByText('Obsolete encrypted rendition')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Right now' })).toBeNull();
    view.rerender(tree(first));
    expect(screen.queryByText('First private rendition')).toBeNull();
    const request = {
      revision: 4,
      roomId,
      eventId,
      threadId,
      senderId,
      effectiveEventId: terminal,
    };
    expect(sends).toEqual([
      { ...request, revisionProof: first },
      { ...request, revisionProof: second },
      { ...request, revisionProof: first },
    ]);
    await act(async () => {
      pending.get(3)?.(verified('Newly verified rendition'));
      await Promise.resolve();
    });
    expect(await screen.findByText('Newly verified rendition')).toBeTruthy();
  });

  it('falls back on a membership change, even if the account revision did not change', async () => {
    let verified = true;
    const live = { ...state(), presentations: [{ roomId, eventId, threadId, senderId }] };
    transport.send.mockImplementation(async (path: string) =>
      Response.json(
        path.endsWith('/state')
          ? live
          : {
              text: verified ? 'Only while eligible' : null,
              showReceipt: false,
              effectiveEventId: eventId,
            }
      )
    );
    await render(row());
    expect(await screen.findByText('Only while eligible')).toBeTruthy();
    verified = false;
    await act(async () => {
      emitGuestInvite();
      await Promise.resolve();
    });
    expect(screen.getByText('Native safe reply')).toBeTruthy();
    expect(screen.queryByText('Only while eligible')).toBeNull();
  });

  it('drops a previously rendered answer and avatar leaf immediately when the connection is lost', async () => {
    const live: StatusState = {
      ...state(),
      presentations: [{ roomId, eventId, threadId, senderId }],
      status: {
        text: 'Private status',
        setter: { kind: 'self' },
        createdAt: Date.now(),
        expiresAt: Date.now() + 3_600_000,
      },
    };
    transport.send.mockImplementation(async (path: string) =>
      Response.json(
        path.endsWith('/state')
          ? live
          : {
              text: 'Verified reply',
              showReceipt: false,
              effectiveEventId: eventId,
            }
      )
    );
    await render(
      <>
        {row()}
        <AccountBadge userId={userId} displayName="Sample" />
        {menu()}
      </>
    );
    expect(await screen.findByText('Verified reply')).toBeTruthy();
    expect(screen.getByTitle('Status active')).toBeTruthy();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      act(() => {
        window.dispatchEvent(new Event('offline'));
      });
      expect(screen.getByText('Native safe reply')).toBeTruthy();
      expect(screen.getByText('Status unverified')).toBeTruthy();
      expect(screen.queryByTitle('Status active')).toBeNull();
      expect(screen.queryByText('Private status')).toBeNull();
    } finally {
      online.mockRestore();
    }
  });
});

it('keeps Undo conflict feedback after the server withdraws the originating receipt', async () => {
  const stored = savedReply();
  const writes: unknown[] = [];
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(stored);
    if (path.endsWith('/presentation'))
      return Response.json({ showReceipt: true, text: null, effectiveEventId: eventId });
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ ...state(), revision: 5 }, { status: 409 });
  });
  await render(row());
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(await screen.findByText(/Open your account menu to review/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(writes).toEqual([{ action: 'undo', revision: 4 }]);
});

it('preserves the draft and explains a rejected receipt edit after its receipt disappears', async () => {
  const original = savedReply();
  const writes: unknown[] = [];
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(original);
    if (path.endsWith('/presentation'))
      return Response.json({ showReceipt: true, text: null, effectiveEventId: eventId });
    writes.push(JSON.parse(String(init.body)));
    return Response.json(
      {
        ...original,
        revision: 5,
        canUndo: false,
        receipt: undefined,
        status: { ...original.status!, text: 'Another device won' },
      },
      { status: 409 }
    );
  });
  await render(
    <>
      <div data-testid="originating-reply">{row()}</div>
      {menu()}
    </>
  );
  const receipt = within(screen.getByTestId('originating-reply'));
  fireEvent.click(await receipt.findByRole('button', { name: 'Edit' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Edit status' }));
  fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'My proposed edit' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Save status' }));
  expect(await screen.findByText(/Open your account menu to review/)).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(screen.getByText('Another device won')).toBeTruthy();
  expect(writes).toEqual([
    expect.objectContaining({ action: 'set', revision: 4, text: 'My proposed edit' }),
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Resume status draft' }));
  expect(screen.getByText(/Review the latest status/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Save status' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
  expect(screen.getByDisplayValue('My proposed edit')).toBeTruthy();
  expect(writes).toHaveLength(1);
});

it('allows an anchored receipt without duplicating an answer whose native controls are not replaceable', async () => {
  const stored = savedReply();
  transport.send.mockImplementation(async (path: string) =>
    Response.json(
      path.endsWith('/state')
        ? stored
        : {
            showReceipt: true,
            text: 'Do not add a second answer',
            effectiveEventId: eventId,
          }
    )
  );
  await render(
    <>
      <a href="https://example.org">Native linked answer</a>
      {row(threadId, true, 'Native linked answer', eventId, true)}
    </>
  );
  expect(await screen.findByText('Original status')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Native linked answer' })).toBeTruthy();
  expect(screen.queryByText('Do not add a second answer')).toBeNull();
});

it('preserves a native checklist and prose suffix despite a verified whole rendition', async () => {
  const stored = savedReply();
  const rendition = '- [ ] Pack the charger\n\nKeep it in the outside pocket.';
  transport.send.mockImplementation(async (path: string) =>
    Response.json(
      path.endsWith('/state')
        ? stored
        : { showReceipt: true, text: rendition, effectiveEventId: eventId }
    )
  );
  await render(
    <>
      <input type="checkbox" aria-label="Pack the charger" disabled />
      <DecorateReply
        event={{
          roomId,
          eventId,
          effectiveEventId: eventId,
          sender: senderId,
          type: 'm.room.message',
          content: { body: '- [ ] Pack the charger\n\nKeep essentials handy.' },
        }}
        conversation={{ threadId, latestEventId: eventId, isLatestInConversation: true }}
        canReplaceWholeAnswer={false}
      >
        <p>Keep essentials handy.</p>
      </DecorateReply>
    </>
  );
  const receipt = await screen.findByRole('region', { name: 'Right now' });
  expect(within(receipt).getByRole('button', { name: 'Undo' })).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: 'Pack the charger' })).toBeTruthy();
  expect(screen.getByText('Keep essentials handy.')).toBeTruthy();
  expect(screen.queryByText(rendition)).toBeNull();
});

it.each(['Back', 'PUSH', 'row leaves the route'])(
  '%s dismisses the receipt editor without reopening it, and the account explicitly resumes its draft',
  async (navigation) => {
    transport.send.mockImplementation(async (path: string) =>
      Response.json(
        path.endsWith('/state')
          ? savedReply()
          : {
              text: null,
              showReceipt: true,
              effectiveEventId: eventId,
            }
      )
    );
    // The host can keep the old timeline mounted when another route is selected.
    const router = createMemoryRouter([{ path: '*', element: row() }], {
      initialEntries: ['/other', '/receipt'],
      initialIndex: 1,
    });
    const tree = (screen: 'receipt' | 'other' | 'menu') => (
      <>
        <AccountRuntime />
        {screen === 'receipt' ? <RouterProvider router={router} /> : <p>Another conversation</p>}
        {screen === 'menu' && menu()}
      </>
    );
    const view = await renderPluginComponent(tree('receipt'), { id: 'right-now', plugin, client });
    const edit = await screen.findByRole('button', { name: 'Edit' });
    edit.focus();
    fireEvent.click(edit);
    const input = screen.getByRole('textbox');
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: 'Keep this draft, not the overlay' } });
    if (navigation !== 'row leaves the route') {
      await act(async () => {
        if (navigation === 'Back') await router.navigate(-1);
        else await router.navigate('/other');
      });
      expect(screen.queryByRole('dialog')).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(edit));
      await act(async () => {
        await router.navigate(navigation === 'Back' ? 1 : -1);
      });
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    view.rerender(tree('other'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Another conversation')).toBeTruthy();
    view.rerender(tree('receipt'));
    expect(screen.queryByRole('dialog')).toBeNull();
    view.rerender(tree('menu'));
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Resume status draft' }));
    expect(screen.getByDisplayValue('Keep this draft, not the overlay')).toBeTruthy();
  }
);

it('an effective edit closes its visible receipt dialog and a matching reply does not reopen it', async () => {
  let effectiveEventId = eventId;
  transport.send.mockImplementation(async (path: string) =>
    Response.json(
      path.endsWith('/state')
        ? savedReply()
        : {
            text: null,
            showReceipt: true,
            effectiveEventId,
          }
    )
  );
  const tree = () => (
    <MemoryRouter>
      <AccountRuntime />
      {row(threadId, true, 'Native safe reply', eventId, false, { id: effectiveEventId })}
    </MemoryRouter>
  );
  const view = await renderPluginComponent(tree(), { id: 'right-now', plugin, client });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  effectiveEventId = '$identicalReplacement';
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each([undefined, null, '$newerTerminal'])(
  'does not use a response with an absent or mismatched terminal (%s)',
  async (effectiveEventId) => {
    const stored = savedReply();
    let reply: ((response: Response) => void) | undefined;
    transport.send.mockImplementation(async (path: string) => {
      if (path.endsWith('/state')) return Response.json(stored);
      return new Promise<Response>((resolve) => {
        reply = resolve;
      });
    });
    await render(row());
    await waitFor(() => expect(reply).toBeDefined());
    await act(async () => {
      reply?.(
        Response.json({
          text: 'Private but not for this revision',
          showReceipt: true,
          effectiveEventId,
        })
      );
      await Promise.resolve();
    });
    expect(screen.getByText('Native safe reply')).toBeTruthy();
    expect(screen.queryByText('Private but not for this revision')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Right now' })).toBeNull();
  }
);

it('a kept row dismisses its editor when Activity disconnects it, without reopening on restore', async () => {
  const stored = savedReply();
  transport.send.mockImplementation(async (path: string) =>
    Response.json(
      path.endsWith('/state')
        ? stored
        : {
            text: null,
            showReceipt: true,
            effectiveEventId: eventId,
          }
    )
  );
  const tree = (hidden: boolean, showMenu = false) => (
    <StrictMode>
      <MemoryRouter>
        <AccountRuntime />
        <Activity mode={hidden ? 'hidden' : 'visible'}>{row()}</Activity>
        {showMenu && menu()}
      </MemoryRouter>
    </StrictMode>
  );
  const view = await renderPluginComponent(tree(false), { id: 'right-now', plugin, client });
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  const input = await screen.findByRole('textbox');
  await waitFor(() => expect(document.activeElement).toBe(input));
  fireEvent.change(input, { target: { value: 'Draft in a folded pane' } });
  view.rerender(tree(true));
  expect(screen.queryByRole('dialog')).toBeNull();
  view.rerender(tree(false));
  expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  view.rerender(tree(true, true));
  fireEvent.click(await screen.findByRole('button', { name: 'Resume status draft' }));
  expect(screen.getByDisplayValue('Draft in a folded pane')).toBeTruthy();
});

it('keeps an open receipt draft and its save alive during ordinary room state updates', async () => {
  const stored = savedReply();
  let pending: RequestInit | undefined;
  let finish: ((reply: Response) => void) | undefined;
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(stored);
    if (path.endsWith('/presentation'))
      return Response.json({ text: null, showReceipt: true, effectiveEventId: eventId });
    pending = init;
    return new Promise<Response>((resolve) => {
      finish = resolve;
    });
  });
  await render(
    <>
      <section aria-label="Originating reply">{row()}</section>
      {menu()}
    </>
  );
  const reply = within(screen.getByRole('region', { name: 'Originating reply' }));
  fireEvent.click(await reply.findByRole('button', { name: 'Edit' }));
  const input = await screen.findByRole('textbox');
  fireEvent.change(input, { target: { value: 'A new note' } });
  act(() => emitRoomState('io.mindroom.active_runs', { runs: [] }));
  expect(screen.getByDisplayValue('A new note')).toBe(input);
  fireEvent.click(screen.getByRole('button', { name: 'Save status' }));
  await waitFor(() => expect(finish).toBeDefined());
  act(() => emitRoomState('io.mindroom.active_runs', { runs: [] }));
  expect(pending?.signal?.aborted).toBe(false);
  await act(async () =>
    finish?.(
      Response.json({
        ...stored,
        revision: 5,
        receipt: undefined,
        status: { ...stored.status!, text: 'A new note' },
      })
    )
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('A new note')).toBeTruthy();
});

it.each(['invite', 'unknown router', 'presentation denial'])(
  '%s withdraws an open receipt and revalidation never reopens its draft',
  async (reason) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let eligible = true;
      const stored = savedReply();
      transport.send.mockImplementation(async (path: string) =>
        Response.json(
          path.endsWith('/state')
            ? reason !== 'presentation denial' && !eligible
              ? { ...stored, receipt: undefined }
              : stored
            : eligible
              ? { text: null, showReceipt: true, effectiveEventId: eventId }
              : { text: null, showReceipt: false }
        )
      );
      await render(row());
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: 'Draft excluded from this room' },
      });
      eligible = false;
      if (reason !== 'presentation denial') {
        await act(async () => {
          if (reason === 'invite') emitGuestInvite();
          else emitRoomState('io.mindroom.router', {});
        });
      } else {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(POLL_MS);
        });
      }
      expect(screen.getByText('Native safe reply')).toBeTruthy();
      expect(screen.queryByRole('region', { name: 'Right now' })).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByDisplayValue('Draft excluded from this room')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save status' })).toBeNull();
      eligible = true;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(POLL_MS);
      });
      expect(await screen.findByRole('button', { name: 'Edit' })).toBeTruthy();
      expect(screen.queryByRole('dialog')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  }
);

it('keeps the original room-level proof when the answer becomes a thread root, not a reply in another thread', async () => {
  const initial = savedReply();
  const stored: StatusState = {
    ...initial,
    receipt: { roomId, eventId, threadId: null, canUndo: true },
    presentations: [{ roomId, eventId, threadId: null, senderId }],
  };
  const requests: unknown[] = [];
  transport.send.mockImplementation(async (path: string, init: RequestInit) => {
    if (path.endsWith('/state')) return Response.json(stored);
    requests.push(JSON.parse(String(init.body)));
    return Response.json({
      text: 'Verified room-level answer',
      showReceipt: true,
      effectiveEventId: eventId,
    });
  });
  const tree = (thread: string | null, latest: boolean) => (
    <>
      <AccountRuntime />
      {row(thread, latest)}
    </>
  );
  const view = await renderPluginComponent(tree(null, true), { id: 'right-now', plugin, client });
  expect(await screen.findByText('Verified room-level answer')).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Right now' })).toBeTruthy();
  view.rerender(tree(eventId, false));
  expect(screen.getByText('Verified room-level answer')).toBeTruthy();
  expect(screen.getByText('Status updated')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Right now' })).toBeNull();
  view.rerender(tree('$some-other-root', false));
  expect(screen.getByText('Native safe reply')).toBeTruthy();
  expect(screen.queryByText('Verified room-level answer')).toBeNull();
  expect(requests).toEqual([
    { revision: 4, roomId, eventId, threadId: null, senderId, effectiveEventId: eventId },
  ]);
});

const roomReceipt = () => ({
  ...savedReply(),
  receipt: { roomId, eventId, threadId: null, canUndo: true },
});
const verifiedAnswer = () =>
  Response.json({ text: 'Verified answer', showReceipt: true, effectiveEventId: eventId });

it('gives a kept room reply and its thread root one receipt without sharing their proofs', async () => {
  const stored = roomReceipt();
  let checks = 0;
  let verifySide: (() => void) | undefined;
  transport.send.mockImplementation(async (path: string) => {
    if (path.endsWith('/state')) return Response.json(stored);
    if (++checks === 2)
      return new Promise<Response>((resolve) => {
        verifySide = () => resolve(verifiedAnswer());
      });
    return verifiedAnswer();
  });
  const tree = (mode: 'visible' | 'hidden', side = true, showMenu = false) => (
    <MemoryRouter>
      <AccountRuntime />
      <Activity mode={mode}>
        <section aria-label="Room">{row(null, true, 'Native room answer')}</section>
      </Activity>
      {side && <section aria-label="Thread">{row(eventId, false, 'Native thread answer')}</section>}
      {showMenu && menu()}
    </MemoryRouter>
  );
  const view = await renderPluginComponent(tree('visible', false), {
    id: 'right-now',
    plugin,
    client,
  });
  const room = within(screen.getByRole('region', { name: 'Room' }));
  const edit = await room.findByRole('button', { name: 'Edit' });
  view.rerender(tree('visible'));
  const side = within(screen.getByRole('region', { name: 'Thread' }));
  expect(side.getByText('Native thread answer')).toBeTruthy();
  expect(side.queryByRole('button', { name: 'Edit' })).toBeNull();
  await waitFor(() => expect(verifySide).toBeDefined());
  await act(async () => verifySide?.());
  expect(room.getByText('Verified answer')).toBeTruthy();
  expect(side.getByText('Verified answer')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Edit' })).toEqual([edit]);

  fireEvent.click(edit);
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Keep this draft' } });
  view.rerender(tree('hidden'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(await side.findByText('Status updated')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Edit' })).toEqual([
    side.getByRole('button', { name: 'Edit' }),
  ]);
  view.rerender(tree('visible'));
  expect(room.getByText('Verified answer')).toBeTruthy();
  expect(room.queryByRole('button', { name: 'Edit' })).toBeNull();
  view.rerender(tree('visible', false));
  expect(await room.findByRole('button', { name: 'Edit' })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  view.rerender(tree('visible', false, true));
  fireEvent.click(screen.getByRole('button', { name: 'Resume status draft' }));
  expect(screen.getByDisplayValue('Keep this draft')).toBeTruthy();
});

it('hands off an offscreen receipt only after its editor and restored focus leave', async () => {
  const observed = new Map<Element, (visible: boolean) => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    function (notify: (entries: { isIntersecting: boolean }[]) => void) {
      let observedNode: Element | undefined;
      return {
        observe(node: Element) {
          observedNode = node;
          observed.set(node, (visible) => notify([{ isIntersecting: visible }]));
        },
        disconnect() {
          if (observedNode) observed.delete(observedNode);
        },
      };
    }
  );
  const visibility = (pane: HTMLElement, visible: boolean) => {
    const observation = [...observed].find(([node]) => pane.contains(node));
    if (!observation) throw new Error('Expected a proven receipt in the pane');
    act(() => observation[1](visible));
  };
  try {
    const stored = roomReceipt();
    transport.send.mockImplementation(async (path: string) =>
      path.endsWith('/state') ? Response.json(stored) : verifiedAnswer()
    );
    await render(
      <>
        <a href="https://example.org">Other control</a>
        <section aria-label="Room">{row(null)}</section>
        <section aria-label="Thread">{row(eventId, false)}</section>
      </>
    );
    await waitFor(() => expect(screen.getAllByText('Verified answer')).toHaveLength(2));
    const room = screen.getByRole('region', { name: 'Room' });
    const side = screen.getByRole('region', { name: 'Thread' });
    visibility(room, true);
    visibility(side, true);
    const edit = within(room).getByRole('button', { name: 'Edit' });
    act(() => edit.focus());
    fireEvent.click(edit);
    const dialog = screen.getByRole('dialog', { name: 'Edit status' });
    const input = within(dialog).getByRole('textbox');
    await waitFor(() => expect(document.activeElement).toBe(input));
    visibility(room, false);
    expect(document.activeElement).toBe(input);
    expect(within(side).queryByRole('button', { name: 'Edit' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.activeElement).toBe(edit));
    expect(within(side).queryByRole('button', { name: 'Edit' })).toBeNull();
    act(() => screen.getByRole('link', { name: 'Other control' }).focus());
    expect(await within(side).findByText('Status updated')).toBeTruthy();
    visibility(room, true);
    expect(screen.getAllByRole('button', { name: 'Edit' })).toEqual([
      within(side).getByRole('button', { name: 'Edit' }),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
