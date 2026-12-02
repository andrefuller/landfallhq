import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { OffersResponse } from '../../../shared/api';

export function useOffers(): {
	data: OffersResponse | null;
	error: boolean;
	reload: () => Promise<void>;
} {
	const [data, setData] = useState<OffersResponse | null>(null);
	const [error, setError] = useState(false);
	// A response that lands after unmount is dropped.
	const live = useRef(true);
	const reload = useCallback(async () => {
		try {
			const next = await api.get<OffersResponse>('/api/offers');
			if (!live.current) return;
			setData(next);
			setError(false);
		} catch {
			if (live.current) setError(true);
		}
	}, []);
	useEffect(() => {
		live.current = true;
		void reload();
		return () => {
			live.current = false;
		};
	}, [reload]);
	return { data, error, reload };
}
