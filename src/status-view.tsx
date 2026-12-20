import { useId, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import { Button, Surface } from '@mindroom/client-sdk/ui';
import { HOUR, MAX_DURATION, type Change, type ChangeResult, type StatusState } from './status';
import { deviceZone } from './time';
import { styles } from './styles.css';

export const useStrings = () => usePluginTranslation('right-now');
export const useLocale = () => useTranslation().i18n.resolvedLanguage ?? 'en';

export function Leaf() {
  return (
    <svg
      className={styles.leaf}
      viewBox="0 0 20 20"
      aria-hidden
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 16c3-4 6-6 10-9M5 14C1 5 11 3 17 3c0 9-5 14-12 11Z" />
    </svg>
  );
}

export function formatTime(time: number, timeZone: string, locale: string, date = false) {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    timeStyle: 'short',
    ...(date && { dateStyle: 'medium' }),
  }).format(time);
}

export function Feedback({ result }: { result: ChangeResult | undefined }) {
  const t = useStrings();
  if (result === undefined || result === 'saved') return null;
  return (
    <p role="status" className={styles.meta}>
      {t(result === 'unverified' ? 'notConfirmed' : result)}
    </p>
  );
}

export function StatusCard({
  state,
  now,
  actions,
  receipt,
  children,
}: {
  state: StatusState;
  now: number;
  actions?: ReactNode;
  receipt?: boolean;
  children?: ReactNode;
}) {
  const t = useStrings();
  const locale = useLocale();
  const heading = useId();
  const note = state.status;
  const zone = deviceZone();
  const age = note ? Math.max(0, Math.floor((now - note.createdAt) / 60_000)) : 0;
  const relativeAge = new Intl.RelativeTimeFormat(locale, { style: 'short' });
  const setter = note?.setter.kind === 'self' ? t('you') : note?.setter.name || t('agent');
  return (
    <Surface
      as="section"
      level="panel"
      aria-labelledby={heading}
      className={`${styles.card}${receipt ? ` ${styles.receipt}` : ''}`}
    >
      <div className={styles.headline}>
        <strong id={heading} className={styles.title}>
          <Leaf />
          {t('title')}
        </strong>
        {note && <span className={styles.meta}>{t('private')}</span>}
      </div>
      {note ? (
        <>
          <p className={styles.note} dir="auto">
            {note.text}
          </p>
          <p className={styles.meta}>
            {t('setter', {
              name: `\u2068${setter}\u2069`,
              time: formatTime(note.createdAt, zone, locale),
              age:
                age === 0
                  ? t('justNow')
                  : age < 60
                    ? relativeAge.format(-age, 'minutes')
                    : relativeAge.format(-Math.floor(age / 60), 'hours'),
            })}
          </p>
          <p className={styles.meta}>
            {t('clearsAt', { time: formatTime(note.expiresAt, zone, locale, true) })}
          </p>
        </>
      ) : (
        receipt && <p className={styles.meta}>{t('cleared')}</p>
      )}
      {actions && <div className={styles.actions}>{actions}</div>}
      {children}
    </Surface>
  );
}

export function StatusActions({
  state,
  now,
  busy,
  edit,
  editRef,
  resumeDraft,
  allowSet,
  change,
  undo,
}: {
  state: StatusState;
  now: number;
  busy: boolean;
  edit: () => void;
  editRef?: Ref<HTMLButtonElement>;
  resumeDraft?: boolean;
  allowSet?: boolean;
  change: (change: Change) => void;
  undo?: boolean;
}) {
  const t = useStrings();
  return (
    <>
      {(state.status || allowSet) && (
        <Button size="sm" fill="None" disabled={busy} ref={editRef} onClick={edit}>
          {t(resumeDraft ? 'resumeDraft' : state.status ? 'edit' : 'set')}
        </Button>
      )}
      {state.status && (
        <>
          <Button
            size="sm"
            fill="None"
            disabled={busy || state.status.expiresAt + HOUR > now + MAX_DURATION}
            onClick={() => change({ action: 'extend', byMs: HOUR })}
          >
            {t('extend')}
          </Button>
          <Button
            size="sm"
            fill="None"
            tone="critical"
            disabled={busy}
            onClick={() => change({ action: 'clear' })}
          >
            {t('clear')}
          </Button>
        </>
      )}
      {undo && (
        <Button size="sm" fill="None" disabled={busy} onClick={() => change({ action: 'undo' })}>
          {t('undo')}
        </Button>
      )}
    </>
  );
}
