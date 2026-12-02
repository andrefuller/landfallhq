import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
	ANALYTICS_RANGES,
	type AnalyticsRange,
	type AnalyticsResponse,
} from '../../../shared/analytics';
import { loadFilter, saveFilter } from '../../lib/chips';

const KEY = 'analytics.range';

export function useAnalytics(): {
	range: AnalyticsRange;
	setRange: (r: AnalyticsRange) => void;
	data: AnalyticsResponse | null;
	error: boolean;
	retry: () => void;
} {
	const [range, setRangeState] = useState<AnalyticsRange>(() => {
		const saved = loadFilter<string>(KEY, '8w');
		return (ANALYTICS_RANGES as readonly string[]).includes(saved)
			? (saved as AnalyticsRange)
			: '8w';
	});
	const [data, setData] = useState<AnalyticsResponse | null>(null);
	const [error, setError] = useState(false);
	const [tick, setTick] = useState(0);
	// Only the latest request's answer is used.
	const latest = useRef(0);
	useEffect(() => {
		const mine = ++latest.current;
		void tick;
		setError(false);
		api
			.get<AnalyticsResponse>(`/api/analytics?range=${range}`)
			.then((next) => {
				if (latest.current !== mine) return;
				setData(next);
				setError(false);
				// While DOL is off the server answers "Since layoff" as 8 weeks; follow it.
				if (!next.dolOn && next.range !== range) setRangeState(next.range);
			})
			.catch(() => {
				if (latest.current === mine) setError(true);
			});
		return () => {
			latest.current++;
		};
	}, [range, tick]);
	const setRange = (r: AnalyticsRange) => {
		setRangeState(r);
		saveFilter(KEY, r);
	};
	return { range, setRange, data, error, retry: () => setTick((t) => t + 1) };
}
