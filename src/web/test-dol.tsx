import type { ReactNode } from 'react';
import { DolContext } from './lib/dol';

/** Renders its children as the app does while DOL tracking is off. */
export function DolOff({ children }: { children: ReactNode }) {
	return (
		<DolContext.Provider value={{ enabled: false, loaded: true, setEnabled: () => {} }}>
			{children}
		</DolContext.Provider>
	);
}
