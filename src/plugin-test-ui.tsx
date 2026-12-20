import { renderPluginComponent } from '@mindroom/client-sdk/testing';
import type { MessageDecorationProps } from '@mindroom/client-sdk/core';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { createClient, SyncState } from 'matrix-js-sdk';
import { beforeEach, vi } from 'vitest';
import { AccountControls, AccountRuntime } from './account';
import plugin from './plugin';
import { DecorateReply } from './receipt';
import type { StatusState } from './status';

vi.mock('./styles.css', () => ({ styles: {} }));
// Use the SDK's real focus trap with the same no-layout adjustment as Chat's jsdom tests.
vi.mock('focus-trap-react', async (original) => {
  const { FocusTrap } = await original<typeof import('focus-trap-react')>();
  return {
    FocusTrap: ({ focusTrapOptions, ...props }: ComponentProps<typeof FocusTrap>) => (
      <FocusTrap
        {...props}
        focusTrapOptions={{ ...focusTrapOptions, tabbableOptions: { displayCheck: 'none' } }}
      />
    ),
  };
});
const mockTransport = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('@mindroom/client-sdk/server', () => ({
  useMindroomDeploymentServer: () => ({ server: mockTransport, pending: false }),
}));
export const transport = mockTransport;
Object.assign(transport, { origin: 'https://example.org' });

export const userId = '@sample:example.org';
const displayName = 'صاحب الحساب بتسمية طويلة جداً '.repeat(5);
export const client = createClient({
  baseUrl: 'https://example.org',
  userId,
  deviceId: 'PLUGINTEST',
  accessToken: 'test-only',
});
vi.spyOn(client, 'getSyncState').mockReturnValue(SyncState.Syncing);
export const roomId = '!room:example.org';
export const threadId = '$topic';
export const eventId = '$reply';
export const senderId = '@guide:example.org';
export const state = (): StatusState => ({
  revision: 4,
  serverNow: Date.now(),
  automatic: false,
  canUndo: false,
  audience: [],
  available: [
    {
      id: 'choice',
      recipientId: 'guide',
      agentName: 'Guide',
      model: 'default',
      modelId: 'model-a',
      provider: 'Provider',
      endpointHost: 'model.example.org',
    },
  ],
  timeZone: 'America/Los_Angeles',
  status: null,
});

beforeEach(() => {
  transport.send.mockReset();
});

export const render = (ui: React.ReactElement, language = 'en', signedIn = client) =>
  renderPluginComponent(
    <MemoryRouter>
      <AccountRuntime />
      {ui}
    </MemoryRouter>,
    { id: 'right-now', plugin, client: signedIn, language }
  );
export const menu = () => (
  <AccountControls userId={userId} displayName={displayName} closeMenu={() => undefined} />
);

export const row = (
  conversationId: string | null = threadId,
  latest = true,
  body = 'Native safe reply',
  id = eventId,
  noReplaceableProse = false,
  effective: { id: string | undefined; revisionProof?: string } = { id }
) => {
  const native = noReplaceableProse ? null : <p>{body}</p>;
  // The host leaves unsettled or unproven rows native without mounting a decoration.
  if (effective.id === undefined) return <>{native}</>;
  const event = {
    roomId,
    eventId: id,
    effectiveEventId: effective.id,
    ...(effective.revisionProof !== undefined && { revisionProof: effective.revisionProof }),
    sender: senderId,
    type: 'm.room.message',
    content: { body },
  };
  const props: MessageDecorationProps = {
    event,
    conversation: {
      threadId: conversationId ?? undefined,
      latestEventId: latest ? id : '$next',
      isLatestInConversation: latest,
    },
    canReplaceWholeAnswer: !noReplaceableProse,
    children: native,
  };
  return <DecorateReply {...props} />;
};

export const savedReply = (): StatusState => {
  const now = Date.now();
  return {
    ...state(),
    canUndo: true,
    status: {
      text: 'Original status',
      setter: { kind: 'agent', name: 'Guide' },
      createdAt: now,
      expiresAt: now + 3_600_000,
    },
    receipt: { roomId, threadId, eventId, canUndo: true },
  };
};
