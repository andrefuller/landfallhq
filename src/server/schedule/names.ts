/**
 * The scheduled jobs' names (spec §5). Apart from jobs.ts so code that only names a job (to kick
 * it, or read its last run) doesn't import every job's code, which made an import cycle.
 */
export const JOB = {
	mail: 'mail',
	daily: 'daily',
	calendar: 'calendar',
	followups: 'followups',
	audit: 'audit',
	reminders: 'reminders',
	dolShortfall: 'dol_shortfall',
	backup: 'backup',
	boards: 'boards',
} as const;
export type JobName = (typeof JOB)[keyof typeof JOB];
export const JOB_NAMES: readonly JobName[] = Object.values(JOB);
