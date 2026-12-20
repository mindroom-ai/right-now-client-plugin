import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import type { MessageDecorationProps } from '@mindroom/client-sdk/core';
import { ActionDialog, Button } from '@mindroom/client-sdk/ui';
import { useAccountStatus } from './account';
import { newDraft, useDraft, type DraftStore } from './draft';
import { DraftEditor } from './editor';
import { deviceZone } from './time';
import {
  matchesPresentation,
  sameEvent,
  type Change,
  type ChangeResult,
  type Presentation,
  type PresentationTarget,
  type StatusController,
  type StatusState,
  type StatusSnapshot,
} from './status';
import { Leaf, StatusActions, StatusCard, formatTime, useLocale, useStrings } from './status-view';
import { styles } from './styles.css';

// Retain only the currently mounted proof while reconnecting the next periodic check.
const PROOF_MS = 12_000;
type ReceiptResult = ChangeResult | 'draftExists';
type LiveReceiptProps = {
  state: StatusState;
  controller: StatusController;
  drafts: DraftStore;
  latest: boolean;
  busy: boolean;
  change: (mutation: Change) => void;
  report: (result?: ReceiptResult) => void;
};

function VerifiedReply({
  roomId,
  threadId,
  eventId,
  senderId,
  children,
  canReplaceWholeAnswer,
  effectiveEventId,
  revisionProof,
  ...receiptProps
}: PresentationTarget &
  LiveReceiptProps & {
    children: ReactNode;
    canReplaceWholeAnswer: boolean;
    effectiveEventId: string;
    revisionProof: string | undefined;
  }) {
  const { controller, state, busy } = receiptProps;
  const [proof, setProof] = useState<{ data: Presentation; until: number }>();
  useEffect(() => {
    const check = new AbortController();
    const until = Date.now() + PROOF_MS;
    void controller
      .presentation(
        state,
        { roomId, threadId, eventId, senderId },
        effectiveEventId,
        revisionProof,
        check.signal
      )
      .then((data) => {
        if (!check.signal.aborted) setProof(data ? { data, until } : undefined);
      });
    return () => check.abort();
  }, [controller, state, roomId, threadId, eventId, senderId, effectiveEventId, revisionProof]);
  useEffect(() => {
    if (!proof) return undefined;
    const expire = setTimeout(() => setProof(undefined), Math.max(0, proof.until - Date.now()));
    return () => clearTimeout(expire);
  }, [proof]);

  const data = proof && proof.until > Date.now() ? proof.data : undefined;
  const receipt =
    data?.showReceipt && state.receipt && sameEvent(state.receipt, { roomId, threadId, eventId })
      ? state.receipt
      : undefined;
  const { status } = state;
  return (
    <>
      {canReplaceWholeAnswer === true && children != null && !busy && data?.text != null ? (
        <p className={styles.plainText} dir="auto">
          {data.text}
        </p>
      ) : (
        children
      )}
      {receipt && (status || receipt.canUndo) && (
        <LiveReceipt {...receiptProps} undo={receipt.canUndo} />
      )}
    </>
  );
}

/** No live receipt, no dialog owner; the draft alone belongs to the account. */
function LiveReceipt({
  state,
  controller,
  drafts,
  latest,
  busy,
  undo,
  change,
  report,
}: LiveReceiptProps & { undo: boolean }) {
  const t = useStrings();
  const locale = useLocale();
  const { status } = state;
  const [editing, setEditing] = useState(false);
  const dismiss = useCallback(() => setEditing(false), []);
  // Activity disconnects layout effects but retains the row state; only retain the draft.
  useLayoutEffect(() => dismiss, [dismiss]);
  const edit = () => {
    if (drafts.get()) {
      report('draftExists');
      return;
    }
    report();
    drafts.set(newDraft(state));
    setEditing(true);
  };
  return (
    <>
      {latest ? (
        <StatusCard
          receipt
          state={state}
          now={controller.now()}
          actions={
            <StatusActions
              state={state}
              now={controller.now()}
              busy={busy}
              edit={edit}
              change={change}
              undo={undo}
            />
          }
        />
      ) : (
        <div className={styles.collapsed}>
          <Leaf />
          <span>{t(status ? 'edited' : 'cleared')}</span>
          {status && (
            <>
              <span>
                {t('until', { time: formatTime(status.expiresAt, deviceZone(), locale, true) })}
              </span>
              <Button size="sm" fill="None" disabled={busy} onClick={edit}>
                {t('edit')}
              </Button>
            </>
          )}
          {undo && (
            <Button
              size="sm"
              fill="None"
              disabled={busy}
              onClick={() => change({ action: 'undo' })}
            >
              {t('undo')}
            </Button>
          )}
        </div>
      )}
      {editing && (
        <ReceiptEditor
          controller={controller}
          drafts={drafts}
          view={{ state, busy }}
          dismiss={dismiss}
          report={report}
        />
      )}
    </>
  );
}

function ReceiptEditor({
  controller,
  drafts,
  view,
  dismiss,
  report,
}: Pick<LiveReceiptProps, 'controller' | 'drafts' | 'report'> & {
  view: Pick<StatusSnapshot, 'state' | 'busy'>;
  dismiss: () => void;
}) {
  const t = useStrings();
  const draft = useDraft(drafts);
  const input = useRef<HTMLTextAreaElement>(null);
  const { key: routeEntry } = useLocation();
  const [openedAt] = useState(routeEntry);
  // Parked timelines can retain the same row across both PUSH and POP navigation.
  useLayoutEffect(() => {
    if (routeEntry !== openedAt) dismiss();
  }, [dismiss, openedAt, routeEntry]);
  if (!draft || routeEntry !== openedAt) return null;
  const discard = () => {
    drafts.set(undefined);
    dismiss();
  };
  return (
    <ActionDialog
      label={t('editTitle')}
      busy={view.busy}
      onClose={discard}
      initialFocus={() => input.current ?? undefined}
    >
      <DraftEditor
        draft={draft}
        store={drafts}
        view={view}
        controller={controller}
        onClose={discard}
        modalInput={input}
        onFailure={report}
        showLatest
      />
    </ActionDialog>
  );
}

function ReceiptRow({
  target,
  effectiveEventId,
  revisionProof,
  view,
  controller,
  drafts,
  latest,
  children,
  canReplaceWholeAnswer,
}: {
  target: PresentationTarget;
  effectiveEventId: string;
  revisionProof: string | undefined;
  view: StatusSnapshot;
  controller: StatusController;
  drafts: DraftStore;
  latest: boolean;
  children: ReactNode;
  canReplaceWholeAnswer: boolean;
}) {
  const t = useStrings();
  const { state } = view;
  const [result, setResult] = useState<ReceiptResult>();
  // Remount the private proof subtree before paint, without placing the proof itself in a React key.
  const [binding, setBinding] = useState({ proof: revisionProof, generation: 0 });
  if (binding.proof !== revisionProof)
    setBinding({ proof: revisionProof, generation: binding.generation + 1 });
  return (
    <>
      {state && matchesPresentation(state, target) ? (
        <VerifiedReply
          key={JSON.stringify([view.generation, state.revision, binding.generation])}
          controller={controller}
          state={state}
          effectiveEventId={effectiveEventId}
          revisionProof={revisionProof}
          canReplaceWholeAnswer={canReplaceWholeAnswer}
          {...target}
          latest={latest}
          busy={view.busy}
          drafts={drafts}
          report={setResult}
          change={(mutation) => {
            setResult(undefined);
            void controller.change(state.revision, mutation).then((answer) => {
              if (answer !== 'saved') setResult(answer);
            });
          }}
        >
          {children}
        </VerifiedReply>
      ) : (
        children
      )}
      {result && (
        <p role="status" className={styles.meta}>
          {t(
            result === 'conflict'
              ? 'receiptConflict'
              : result === 'unverified'
                ? 'notConfirmed'
                : result === 'draftExists'
                  ? 'draftInMenu'
                  : 'rejected'
          )}
        </p>
      )}
    </>
  );
}

/** Keep only neutral feedback outside the proof of this exact rendered Matrix revision. */
export function DecorateReply(props: MessageDecorationProps) {
  const { event, conversation, children } = props;
  const { account, view } = useAccountStatus();
  if (!account || !event.effectiveEventId) return children;
  const target: PresentationTarget = {
    roomId: event.roomId,
    // Chat may promote this room-level message to its own thread root; it is not a reply.
    threadId: conversation.threadId === event.eventId ? null : (conversation.threadId ?? null),
    eventId: event.eventId,
    senderId: event.sender,
  };
  return (
    <ReceiptRow
      key={JSON.stringify([
        account.userId,
        account.device,
        account.origin,
        target,
        event.effectiveEventId,
      ])}
      target={target}
      effectiveEventId={event.effectiveEventId}
      revisionProof={event.revisionProof}
      canReplaceWholeAnswer={props.canReplaceWholeAnswer}
      view={view}
      controller={account.controller}
      drafts={account.drafts}
      latest={conversation.isLatestInConversation}
    >
      {children}
    </ReceiptRow>
  );
}
