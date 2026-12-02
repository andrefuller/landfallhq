import { useEffect, useState } from 'react';
import { getSettings, lastSettings } from '@/lib/settings';
import type { AiProvider } from '../../../shared/ai';

export type AskSettings = { provider: AiProvider; timeZone: string };

/** The `ask` task's provider and the DOL time zone: undefined while loading, null if that failed. */
export function useAskSettings(): AskSettings | null | undefined {
	// Settings already read (by the shell, say) show at once, without a render in the wrong zone.
	const [s, setS] = useState<AskSettings | null | undefined>(() => {
		const known = lastSettings();
		return known
			? { provider: known.ai.tasks.ask.provider, timeZone: known.dol.timeZone }
			: undefined;
	});
	useEffect(() => {
		let alive = true;
		getSettings().then(
			(r) => alive && setS({ provider: r.ai.tasks.ask.provider, timeZone: r.dol.timeZone }),
			() => alive && setS(null),
		);
		return () => {
			alive = false;
		};
	}, []);
	return s;
}
