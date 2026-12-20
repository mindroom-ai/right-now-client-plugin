import { bootFixturePage } from '@mindroom/client-sdk/fixtures';
import { SheetScrollArea } from '@mindroom/client-sdk/ui';
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { newDraft } from '../../src/draft';
import { Editor } from '../../src/editor';
import plugin from '../../src/plugin';
import { StatusActions, StatusCard } from '../../src/status-view';

const options = new URLSearchParams(location.search);
await bootFixturePage({
  id: 'right-now',
  plugin,
  appearance: options.get('theme') === 'dark' ? 'dark' : 'light',
  language: options.get('language') ?? 'en',
});
const now = Date.parse('2026-11-01T08:30:00Z');
const note = 'بدون استعجال. ' + 'Metaphors'.repeat(14);
const state = {
  revision: 1,
  serverNow: now,
  timeZone: 'America/Los_Angeles',
  automatic: false,
  canUndo: true,
  audience: [],
  available: [],
  status: {
    text: note,
    setter: { kind: 'agent' as const, name: 'دليل طويل '.repeat(12) },
    createdAt: now - 60_000,
    expiresAt: now + 7_200_000,
  },
};

function Layout() {
  const [editing, edit] = useState(false);
  const [draft, setDraft] = useState(() => newDraft(state));
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <div
      style={{
        maxInlineSize: '20rem',
        blockSize: '100dvb',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <SheetScrollArea>
        <div style={{ padding: '0.5rem' }}>
          <StatusCard
            receipt
            state={state}
            now={now}
            actions={
              <StatusActions
                state={state}
                now={now}
                busy={false}
                edit={() => edit(true)}
                editRef={opener}
                undo={state.canUndo}
                change={() => undefined}
              />
            }
          >
            {editing && (
              <Editor
                state={state}
                draft={draft}
                onDraft={setDraft}
                now={now}
                busy={false}
                onClose={() => {
                  edit(false);
                  opener.current?.focus();
                }}
                onSave={() => edit(false)}
              />
            )}
          </StatusCard>
        </div>
      </SheetScrollArea>
    </div>
  );
}
const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture root');
createRoot(root).render(<Layout />);
