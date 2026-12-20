import { type FormEvent, type RefObject, useId, useLayoutEffect, useRef } from 'react';
import { Button, DateField, SheetActions, TextAreaField } from '@mindroom/client-sdk/ui';
import {
  HOUR,
  MAX_DURATION,
  MAX_TEXT,
  type ChangeResult,
  type StatusController,
  type StatusSnapshot,
  type StatusState,
} from './status';
import type { Draft, DraftStore, Duration } from './draft';
import { Feedback, StatusCard, formatTime, useLocale, useStrings } from './status-view';
import { styles } from './styles.css';
import { deviceZone, nextMidnight, parseLocalTime } from './time';

export function Editor({
  state,
  now,
  busy,
  onClose,
  onSave,
  draft,
  onDraft,
  modalInput,
}: {
  state: StatusState;
  now: number;
  busy: boolean;
  onClose: () => void;
  onSave: (text: string, expiresAt: number) => void;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  modalInput?: RefObject<HTMLTextAreaElement | null> | undefined;
}) {
  const t = useStrings();
  const locale = useLocale();
  const durationLabel = useId();
  const textArea = useRef<HTMLTextAreaElement>(null);
  const { text, duration, midnight, custom } = draft;
  const timeZone = deviceZone();
  const end =
    duration === 'keep'
      ? state.status?.expiresAt
      : duration === 'tonight'
        ? midnight
        : duration === 'custom'
          ? parseLocalTime(custom, timeZone)
          : now + (duration === 'halfHour' ? HOUR / 2 : 2 * HOUR);
  const count = Array.from(text).length;
  const valid = end !== undefined && end > now && end <= now + MAX_DURATION;
  const canSave = !busy && valid && !!text.trim() && count <= MAX_TEXT && !text.includes('\0');
  const choices: Duration[] = state.status
    ? ['keep', 'halfHour', 'twoHours', 'tonight', 'custom']
    : ['halfHour', 'twoHours', 'tonight', 'custom'];
  useLayoutEffect(() => {
    if (!modalInput) textArea.current?.focus();
  }, [modalInput]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canSave && end !== undefined) onSave(text, end);
  }

  return (
    <form className={styles.stack} onSubmit={submit}>
      <TextAreaField
        ref={modalInput ?? textArea}
        label={t('draft')}
        rows={3}
        dir="auto"
        autoComplete="off"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
            event.stopPropagation();
            event.preventDefault();
            if (!busy) onClose();
          }
        }}
        placeholder={t('placeholder')}
        value={text}
        onChange={(event) => onDraft({ ...draft, text: event.currentTarget.value })}
        readOnly={busy}
        count={{
          text: `${new Intl.NumberFormat(locale).format(count)} / ${new Intl.NumberFormat(locale).format(MAX_TEXT)}`,
          overLimit: count > MAX_TEXT,
        }}
      />
      <div id={durationLabel} className={styles.meta}>
        {t('clearAutomatically')}
      </div>
      <div role="group" aria-labelledby={durationLabel} className={styles.actions}>
        {choices.map((value) => (
          <Button
            type="button"
            key={value}
            size="sm"
            aria-pressed={duration === value}
            tone={duration === value ? 'success' : 'neutral'}
            disabled={busy}
            onClick={() => {
              onDraft({
                ...draft,
                duration: value,
                midnight: value === 'tonight' ? nextMidnight(now, timeZone) : undefined,
              });
            }}
          >
            {t(value)}
          </Button>
        ))}
      </div>
      {duration === 'custom' && (
        <DateField
          mode="datetime"
          label={t('custom')}
          ariaLabel={t('custom')}
          value={custom}
          onChange={(value) => onDraft({ ...draft, custom: value })}
          disabled={busy}
          hint={t('zone', { zone: timeZone })}
          error={custom && !valid ? t('invalidTime') : undefined}
        />
      )}
      {end !== undefined && (
        <p className={styles.meta}>
          {t('clearsAt', { time: formatTime(end, timeZone, locale, true) })}
        </p>
      )}
      {duration === 'tonight' && !valid && <p className={styles.meta}>{t('invalidTime')}</p>}
      <SheetActions>
        <Button onClick={onClose} disabled={busy}>
          {t('cancel')}
        </Button>
        <Button tone="primary" type="submit" disabled={!canSave}>
          {t('save')}
        </Button>
      </SheetActions>
    </form>
  );
}

/** The draft survives lease loss, but its DOM and submit action do not. */
export function DraftEditor({
  draft,
  store,
  view,
  controller,
  onClose,
  showLatest,
  modalInput,
  onFailure,
}: {
  draft: Draft;
  store: DraftStore;
  showLatest?: boolean;
  modalInput?: RefObject<HTMLTextAreaElement | null>;
  view: Pick<StatusSnapshot, 'state' | 'busy'>;
  onFailure?: (result: ChangeResult) => void;
  controller: StatusController;
  onClose: () => void;
}) {
  const t = useStrings();
  const { state, busy } = view;
  const now = controller.now();
  const feedback = <Feedback result={draft.result} />;
  if (!state || draft.revision !== state.revision || draft.result === 'conflict') {
    return (
      <div className={styles.stack}>
        <p role="status" className={styles.meta}>
          {t(state ? 'reviewDraft' : 'unverified')}
        </p>
        {draft.result !== 'conflict' && feedback}
        {state && showLatest && <StatusCard state={state} now={now} />}
        <SheetActions>
          <Button onClick={onClose}>{t('cancel')}</Button>
          {state && (
            <Button
              tone="primary"
              disabled={busy}
              onClick={() =>
                store.set({
                  ...draft,
                  revision: state.revision,
                  result: undefined,
                  duration:
                    draft.duration === 'keep' && !state.status ? 'twoHours' : draft.duration,
                })
              }
            >
              {t('continueEditing')}
            </Button>
          )}
        </SheetActions>
      </div>
    );
  }
  return (
    <>
      {feedback}
      <Editor
        state={state}
        now={now}
        busy={busy}
        draft={draft}
        modalInput={modalInput}
        onDraft={(value) => store.set(value)}
        onClose={onClose}
        onSave={(text, expiresAt) => {
          // An async acknowledgement cannot revive a discarded draft or a previous login.
          const submitted = { ...draft, result: undefined };
          store.set(submitted);
          void controller
            .change(draft.revision, { action: 'set', text, expiresAt })
            .then((result) => {
              if (store.get() !== submitted) return;
              if (result === 'saved') onClose();
              else {
                store.set({ ...submitted, result });
                onFailure?.(result);
              }
            });
        }}
      />
    </>
  );
}
