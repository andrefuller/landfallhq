import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { getSettings } from '@/lib/settings';
import type { ClosedQuiet, JobListItem, StatusRow } from '../../../shared/api';

const DEFAULT_TZ = 'America/New_York';

/**
 * Loads jobs, statuses, the DOL time zone and what closed jobs' badges count; `refresh` refetches the jobs, `retry` the jobs and
 * the statuses (after a failed load).
 */
export function useJobs() {
	const [jobs, setJobs] = useState<JobListItem[]>([]);
	const [statuses, setStatuses] = useState<StatusRow[]>([]);
	const [timeZone, setTimeZone] = useState(DEFAULT_TZ);
	const [closedQuiet, setClosedQuiet] = useState<ClosedQuiet>('last_contact');
	const [jobsError, setJobsError] = useState(false);
	const [statusesError, setStatusesError] = useState(false);
	const [loaded, setLoaded] = useState(false);
	// Only the latest /api/jobs answer is shown: an older one landing late is dropped.
	const latest = useRef(0);

	const refresh = useCallback(async () => {
		const mine = ++latest.current;
		try {
			const next = (await api.get<{ jobs: JobListItem[] }>('/api/jobs')).jobs;
			if (latest.current !== mine) return;
			setJobs(next);
			setJobsError(false);
		} catch {
			if (latest.current !== mine) return;
			setJobsError(true);
		}
		setLoaded(true);
	}, []);

	const loadStatuses = useCallback(
		() =>
			api.get<{ statuses: StatusRow[] }>('/api/statuses').then(
				(r) => {
					setStatuses(r.statuses);
					setStatusesError(false);
				},
				() => setStatusesError(true),
			),
		[],
	);

	const retry = useCallback(
		() => Promise.all([refresh(), loadStatuses()]).then(() => {}),
		[refresh, loadStatuses],
	);

	useEffect(() => {
		void retry();
		getSettings().then(
			(s) => {
				setTimeZone(s.dol.timeZone);
				// An answer without it keeps the default.
				if (s.pipeline?.closedQuiet) setClosedQuiet(s.pipeline.closedQuiet);
			},
			() => {},
		);
	}, [retry]);

	return {
		jobs,
		statuses,
		timeZone,
		closedQuiet,
		error: jobsError || statusesError,
		loaded,
		refresh,
		retry,
	};
}
