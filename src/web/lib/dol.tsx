import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router';
import { getSettings } from './settings';

type DolState = { enabled: boolean; loaded: boolean; setEnabled: (on: boolean) => void };

const KEY = 'lfq.dolEnabled';

// Outside a provider (page tests) DOL counts as on and loaded, so those tests mean what they say.
const Ctx = createContext<DolState>({ enabled: true, loaded: true, setEnabled: () => {} });
/** Exported so a test can render a surface with DOL off without loading settings. */
export const DolContext = Ctx;

// Browser storage can be blocked; the last known answer only stops the nav flashing on reload.
const readCached = () => {
	try {
		return localStorage.getItem(KEY) === '1';
	} catch {
		return false;
	}
};
const cache = (on: boolean) => {
	try {
		localStorage.setItem(KEY, on ? '1' : '0');
	} catch {}
};

/** Loads `/api/settings` once and tells the nav and the /dol route whether DOL tracking is on. */
export function DolProvider({ children }: { children: ReactNode }) {
	const [enabled, setEnabledState] = useState(readCached);
	const [loaded, setLoaded] = useState(false);

	useEffect(() => {
		let live = true;
		getSettings().then(
			(s) => {
				// A body without `dol` (a bare mock, a bad answer) counts as no answer.
				if (!live || typeof s?.dol?.enabled !== 'boolean') return;
				setEnabledState(s.dol.enabled);
				cache(s.dol.enabled);
				setLoaded(true);
			},
			() => {},
		);
		return () => {
			live = false;
		};
	}, []);

	const value = useMemo<DolState>(
		() => ({
			enabled,
			loaded,
			setEnabled: (on) => {
				setEnabledState(on);
				cache(on);
			},
		}),
		[enabled, loaded],
	);
	return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useDol = () => useContext(Ctx);

/** Wraps the /dol page: once settings say DOL is off, go to Today. Until then, stay put. */
export function DolGate({ children }: { children: ReactNode }) {
	const { enabled, loaded } = useDol();
	return loaded && !enabled ? <Navigate to="/" replace /> : children;
}
