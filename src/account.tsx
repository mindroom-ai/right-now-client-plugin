import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { AccountAvatarBadgeProps, AccountMenuSlotProps } from '@mindroom/client-sdk/core';
import { useMatrixClient } from '@mindroom/client-sdk/matrix';
import { useMindroomDeploymentServer } from '@mindroom/client-sdk/server';
import { Button, Checkbox, Switch } from '@mindroom/client-sdk/ui';
import {
  ClientEvent,
  HttpApiEvent,
  RoomStateEvent,
  SyncState,
  type MatrixClient,
  type MatrixEvent,
} from 'matrix-js-sdk';
import { createDraftStore, createValueStore, newDraft, useDraft, type DraftStore } from './draft';
import { DraftEditor } from './editor';
import {
  createStatusController,
  UNVERIFIED,
  type Change,
  type ChangeResult,
  type StatusController,
  type StatusState,
} from './status';
import { Feedback, Leaf, StatusActions, StatusCard, useStrings } from './status-view';
import { styles } from './styles.css';
import { deviceZone } from './time';

// Each verified account state names at most one receipt event, even if its row is shown twice.
export type ReceiptOwnerStore = ReturnType<
  typeof createValueStore<{ id: symbol; yielding: boolean }>
>;

type LiveAccount = {
  client: MatrixClient;
  userId: string;
  device: string;
  origin: string;
  controller: StatusController;
  drafts: DraftStore;
  receiptOwner: ReceiptOwnerStore;
};

// The host mounts accountSlot exactly once for the current signed-in account. The rail, menu and
// timeline are separate React branches, so these consumers share only that mounted subscription.
const accounts = createValueStore<LiveAccount>();
const noStatus = () => UNVERIFIED;
const noSubscription = () => () => undefined;

export function useAccountStatus() {
  const client = useMatrixClient();
  const { server, pending } = useMindroomDeploymentServer();
  const current = useSyncExternalStore(accounts.subscribe, accounts.get);
  const account =
    !pending &&
    server &&
    current?.client === client &&
    current.origin === server.origin &&
    current.userId === client.getUserId() &&
    current.device === client.getDeviceId()
      ? current
      : undefined;
  const view = useSyncExternalStore(
    account?.controller.subscribe ?? noSubscription,
    account?.controller.getSnapshot ?? noStatus
  );
  return { account, view };
}

export function AccountRuntime() {
  const client = useMatrixClient();
  const { server, pending } = useMindroomDeploymentServer();
  const userId = client.getUserId();
  const device = client.getDeviceId();
  useEffect(() => {
    if (pending || !server || !userId || !device) return undefined;
    const connected = () =>
      client.isLoggedIn() &&
      client.getUserId() === userId &&
      client.getDeviceId() === device &&
      [SyncState.Syncing, SyncState.Prepared].some((state) => state === client.getSyncState());
    const controller = createStatusController(server, connected);
    const mounted: LiveAccount = {
      client,
      userId,
      device,
      origin: server.origin,
      controller,
      drafts: createDraftStore(),
      receiptOwner: createValueStore(),
    };
    const stop = controller.start();
    accounts.set(mounted);
    let wasConnected = connected();
    const onSync = () => {
      const next = connected();
      if (next !== wasConnected) controller.invalidate();
      wasConnected = next;
    };
    const onLogout = () => {
      mounted.drafts.set(undefined);
      stop();
      if (accounts.get() === mounted) accounts.set(undefined);
    };
    const onRoomState = (event: MatrixEvent) => {
      const roomId = event.getRoomId();
      const state = controller.getSnapshot().state;
      if (
        roomId &&
        (state?.receipt?.roomId === roomId ||
          state?.presentations?.some((item) => item.roomId === roomId))
      ) {
        controller.invalidate();
      }
    };
    client.on(ClientEvent.Sync, onSync);
    client.on(HttpApiEvent.SessionLoggedOut, onLogout);
    client.on(RoomStateEvent.Events, onRoomState);
    return () => {
      client.removeListener(ClientEvent.Sync, onSync);
      client.removeListener(HttpApiEvent.SessionLoggedOut, onLogout);
      client.removeListener(RoomStateEvent.Events, onRoomState);
      onLogout();
    };
  }, [client, device, pending, server, userId]);

  return null;
}

export function AccountBadge({ userId }: AccountAvatarBadgeProps) {
  const { account, view } = useAccountStatus();
  const t = useStrings();
  return account?.userId === userId && view.state?.status ? (
    <span className={styles.badge} title={t('active')}>
      <Leaf />
    </span>
  ) : null;
}

function Audience({
  state,
  busy,
  change,
}: {
  state: StatusState;
  busy: boolean;
  change: (change: Change) => void;
}) {
  const t = useStrings();
  const local = deviceZone();
  const zoneLabel = (zone: string) => `\u2068${zone}\u2069`;
  const [selected, setSelected] = useState(state.audience);
  const prefix = useId();
  const choice = state.available.filter(({ id }) => selected.includes(id)).map(({ id }) => id);
  const unchanged =
    choice.length === state.audience.length && choice.every((id) => state.audience.includes(id));
  return (
    <div className={styles.stack}>
      <p className={styles.meta}>{t('audienceHint')}</p>
      {state.available.length === 0 && <p className={styles.meta}>{t('noDestinations')}</p>}
      {state.available.map((destination, index) => (
        <label className={styles.switchRow} key={destination.id} htmlFor={`${prefix}-${index}`}>
          <Checkbox
            id={`${prefix}-${index}`}
            checked={selected.includes(destination.id)}
            disabled={busy}
            onChange={(event) =>
              setSelected(
                event.currentTarget.checked
                  ? [...selected, destination.id]
                  : selected.filter((id) => id !== destination.id)
              )
            }
          />
          <span className={styles.stack}>
            <strong dir="auto">{destination.agentName}</strong>
            <span className={styles.meta} dir="auto">
              <bdi>{destination.model}</bdi> · <bdi>{destination.modelId}</bdi> ·{' '}
              <bdi>{destination.provider}</bdi> · <bdi>{destination.endpointHost}</bdi>
            </span>
          </span>
        </label>
      ))}
      {!unchanged && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            change({
              action: 'configure',
              automatic: state.automatic && choice.length > 0,
              audience: choice,
              // Only a pristine account is known not to have made an explicit zone choice.
              ...(state.revision === 0 &&
                state.timeZone === 'UTC' &&
                !state.audience.length &&
                choice.length > 0 && { timeZone: local }),
            })
          }
        >
          {t('saveAudience')}
        </Button>
      )}
      <div className={styles.stack}>
        <p className={styles.meta}>{t('chatZone', { zone: zoneLabel(state.timeZone) })}</p>
        {state.timeZone !== local && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              change({
                action: 'configure',
                automatic: state.automatic,
                audience: state.audience,
                timeZone: local,
              })
            }
          >
            {t('useDeviceZone', { zone: zoneLabel(local) })}
          </Button>
        )}
      </div>
    </div>
  );
}

export function AccountControls({ userId }: AccountMenuSlotProps) {
  const t = useStrings();
  const { account, view } = useAccountStatus();
  const activeDraft = useDraft(account?.drafts);
  const [editing, setEditing] = useState(false);
  const draft = editing ? activeDraft : undefined;
  const [audience, showAudience] = useState(false);
  const [result, setResult] = useState<ChangeResult>();
  const focusTarget = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const refreshTarget = useCallback((button: HTMLButtonElement | null) => {
    focusTarget.current = button;
    if (!button) return undefined;
    return () => {
      // Read focus before the refresh button is removed, not after it falls to the body.
      restore.current ||= button.ownerDocument.activeElement === button;
      focusTarget.current = null;
    };
  }, []);
  const switchId = useId();
  const helpId = useId();
  const { state, busy } = view;
  useLayoutEffect(() => {
    if (!restore.current) return;
    restore.current = false;
    if (!draft) focusTarget.current?.focus();
  });

  if (!account || account.userId !== userId) return null;
  const { controller } = account;
  const stopEditing = () => {
    restore.current = true;
    setEditing(false);
    account.drafts.set(undefined);
  };
  const editor = draft && (
    <DraftEditor
      draft={draft}
      store={account.drafts}
      view={view}
      controller={controller}
      onClose={stopEditing}
    />
  );
  if (!state)
    return (
      <div className={styles.stack}>
        <strong className={styles.title}>
          <Leaf />
          {t('title')}
        </strong>
        {editor ?? (
          <p className={styles.meta} role="status">
            {t('unverified')}
          </p>
        )}
        <Feedback result={result} />
        <Button
          size="sm"
          fill="None"
          ref={refreshTarget}
          onClick={() => {
            void controller.refresh();
          }}
        >
          {t('refresh')}
        </Button>
      </div>
    );

  const change = (mutation: Change) => {
    setResult(undefined);
    void controller.change(state.revision, mutation).then((answer) => {
      setResult(answer);
    });
  };
  const startEditing = () => {
    setResult(undefined);
    if (!activeDraft) account.drafts.set(newDraft(state));
    setEditing(true);
  };
  const now = controller.now();

  return (
    <div className={styles.stack} data-testid="right-now-account-controls">
      <StatusCard
        state={state}
        now={now}
        actions={
          !draft && (
            <StatusActions
              state={state}
              now={now}
              busy={busy}
              edit={startEditing}
              editRef={focusTarget}
              resumeDraft={!!activeDraft}
              allowSet
              change={change}
              undo={state.canUndo}
            />
          )
        }
      >
        {editor}
      </StatusCard>
      <div className={styles.switchRow}>
        <span className={styles.stack}>
          <span id={switchId}>{t('automatic')}</span>
          <span id={helpId} className={styles.meta}>
            {t('whenEmpty')}
          </span>
        </span>
        <Switch
          checked={state.automatic}
          aria-labelledby={switchId}
          aria-describedby={helpId}
          disabled={busy || (!state.automatic && state.audience.length === 0)}
          onChange={(automatic) =>
            change({ action: 'configure', automatic, audience: state.audience })
          }
        />
      </div>
      <Button
        size="sm"
        fill="None"
        aria-expanded={audience}
        onClick={() => showAudience(!audience)}
      >
        {t('audience')}
      </Button>
      {audience && (
        <Audience
          key={JSON.stringify([
            account.origin,
            account.userId,
            account.device,
            [...state.audience].sort(),
          ])}
          state={state}
          busy={busy}
          change={change}
        />
      )}
      <Feedback result={result} />
    </div>
  );
}
