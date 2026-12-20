import { style } from '@vanilla-extract/css';
import { color } from 'folds';

const wrap = { minInlineSize: 0, overflowWrap: 'anywhere' } as const;
const muted = { color: color.Surface.OnContainer, fontSize: '0.8125rem' } as const;
const green = { color: color.Success.OnContainer } as const;
const row = {
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '0.375rem',
  ...wrap,
} as const;
const leaf = style({ flex: 'none', inlineSize: '1em', blockSize: '1em', ...green });

export const styles = {
  leaf,
  badge: style({
    display: 'grid',
    placeItems: 'center',
    inlineSize: '1.125rem',
    blockSize: '1.125rem',
    borderRadius: '50%',
    fontSize: '0.8125rem',
    background: color.Success.Container,
    boxShadow: `0 0 0 0.125rem ${color.Surface.Container}`,
  }),
  stack: style({ display: 'grid', gap: '0.375rem', ...wrap }),
  card: style({
    display: 'grid',
    gap: '0.375rem',
    ...wrap,
    padding: '0.625rem',
    borderRadius: '0.75rem',
    background: `color-mix(in srgb, ${color.Success.Container} 35%, ${color.Surface.Container})`,
    border: `1px solid color-mix(in srgb, ${color.Success.OnContainer} 23%, transparent)`,
  }),
  receipt: style({ maxInlineSize: '27rem', marginBlock: '0.5rem' }),
  receiptMount: style({ display: 'contents' }),
  // Observe the insertion point, not a box whose size changes with ownership.
  receiptAnchor: style({
    position: 'absolute',
    inlineSize: '1px',
    blockSize: '1px',
    pointerEvents: 'none',
  }),
  headline: style({ ...row, justifyContent: 'space-between' }),
  title: style({ ...row, ...green, fontWeight: 650 }),
  actions: style({ ...row, marginBlockStart: '0.125rem', gap: '0.25rem' }),
  meta: style({ ...muted, ...wrap, marginBlock: 0 }),
  note: style({ ...wrap, whiteSpace: 'pre-wrap', fontWeight: 600, marginBlock: 0 }),
  plainText: style({ ...wrap, whiteSpace: 'pre-wrap', unicodeBidi: 'plaintext' }),
  switchRow: style({
    ...wrap,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
  }),
  collapsed: style({ ...row, ...muted, marginBlock: '0.25rem' }),
};
