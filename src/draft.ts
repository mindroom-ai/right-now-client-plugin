import { useSyncExternalStore } from 'react';
import type { ChangeResult, StatusState } from './status';

export type Duration = 'keep' | 'halfHour' | 'twoHours' | 'tonight' | 'custom';
export type Draft = {
  revision: number;
  text: string;
  duration: Duration;
  midnight?: number | undefined;
  custom: string;
  result?: ChangeResult | undefined;
};

export function newDraft(state: StatusState): Draft {
  return {
    revision: state.revision,
    text: state.status?.text ?? '',
    duration: state.status ? 'keep' : 'twoHours',
    custom: '',
  };
}

export function createValueStore<T>() {
  let value: T | undefined;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T | undefined) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** A draft belongs to the mounted account, not to a leased view or timeline row. */
export const createDraftStore = () => createValueStore<Draft>();

export type DraftStore = ReturnType<typeof createDraftStore>;
const empty = createDraftStore();
export function useDraft(store = empty) {
  return useSyncExternalStore(store.subscribe, store.get);
}
