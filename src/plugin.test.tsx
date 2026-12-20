// @vitest-environment jsdom
import { render, screen } from '../.mindroom-chat/node_modules/@testing-library/react';
import { expect, it, vi } from 'vitest';
import manifest from '../package.json';
import plugin from './plugin';

const loaded = vi.hoisted(() => ({ account: vi.fn(), receipt: vi.fn() }));
vi.mock('./account', () => {
  loaded.account();
  return { AccountRuntime: () => null, AccountBadge: () => null, AccountControls: () => null };
});
vi.mock('./receipt', () => {
  loaded.receipt();
  return { DecorateReply: () => <p>Decorated reply</p> };
});

it('registers an opt-in plugin without evaluating its slot modules', () => {
  expect(manifest.mindroomClientPlugin.defaultEnabled).toBe(false);
  expect(plugin.accountSlot).toHaveLength(1);
  expect(plugin.messageDecoration).toHaveLength(1);
  expect(loaded.account).not.toHaveBeenCalled();
  expect(loaded.receipt).not.toHaveBeenCalled();
});

it('leaves the native answer visible until the enabled decoration loads', async () => {
  const Decoration = plugin.messageDecoration[0]!;
  render(
    <Decoration
      event={{
        roomId: '!room:example.org',
        eventId: '$reply',
        effectiveEventId: '$reply',
        sender: '@guide:example.org',
        type: 'm.room.message',
        content: { body: 'Native reply' },
      }}
      conversation={{ latestEventId: '$reply', isLatestInConversation: true }}
      canReplaceWholeAnswer
    >
      <p>Native reply</p>
    </Decoration>
  );
  expect(screen.getByText('Native reply')).toBeTruthy();
  expect(await screen.findByText('Decorated reply')).toBeTruthy();
});
