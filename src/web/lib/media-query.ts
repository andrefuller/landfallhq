import { useSyncExternalStore } from 'react';

type Shared = { mq: MediaQueryList; listeners: Set<() => void>; notify: () => void };

// One MediaQueryList and one listener per query for every component that asks, made when the
// first one mounts and dropped when the last one unmounts.
const shared = new Map<string, Shared>();

function subscribeTo(query: string) {
	return (listener: () => void) => {
		let entry = shared.get(query);
		if (!entry) {
			const listeners = new Set<() => void>();
			const notify = () => {
				for (const l of listeners) l();
			};
			const mq = window.matchMedia(query);
			mq.addEventListener?.('change', notify);
			entry = { mq, listeners, notify };
			shared.set(query, entry);
		}
		entry.listeners.add(listener);
		const mine = entry;
		return () => {
			mine.listeners.delete(listener);
			if (mine.listeners.size === 0 && shared.get(query) === mine) {
				mine.mq.removeEventListener?.('change', mine.notify);
				shared.delete(query);
			}
		};
	};
}

const subscribers = new Map<string, (listener: () => void) => () => void>();

/** Whether `query` matches now, re-rendering when it changes. `server` is the answer before the window exists. */
export function useMediaQuery(query: string, server = false): boolean {
	let subscribe = subscribers.get(query);
	if (!subscribe) {
		subscribe = subscribeTo(query);
		subscribers.set(query, subscribe);
	}
	return useSyncExternalStore(
		subscribe,
		() => (shared.get(query)?.mq ?? window.matchMedia(query)).matches,
		() => server,
	);
}
