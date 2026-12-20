import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import type { ClientPlugin } from '@mindroom/client-sdk/core';
import en from './locales/en.json';

// Chat imports every entry at startup, but only mounts the slots of enabled plugins.
function deferredSlot<Props extends object>(
  select: (slots: typeof import('./slots')) => ComponentType<Props>,
  fallback?: (props: Props) => ReactNode
) {
  const Slot = lazy(async () => ({ default: select(await import('./slots')) }));
  return function DeferredSlot(props: Props) {
    return (
      <Suspense fallback={fallback?.(props) ?? null}>
        <Slot {...props} />
      </Suspense>
    );
  };
}

export default {
  accountSlot: [deferredSlot((slots) => slots.AccountRuntime)],
  accountAvatarBadge: [deferredSlot((slots) => slots.AccountBadge)],
  accountMenuSlot: [deferredSlot((slots) => slots.AccountControls)],
  messageDecoration: [
    deferredSlot(
      (slots) => slots.DecorateReply,
      ({ children }) => children
    ),
  ],
  translations: {
    en,
    load: async (language) => {
      if (language === 'ar') return (await import('./locales/ar.json')).default;
      if (language === 'de') return (await import('./locales/de.json')).default;
      return undefined;
    },
  },
} satisfies ClientPlugin;
