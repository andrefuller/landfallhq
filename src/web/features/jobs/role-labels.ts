import type { JobContactRole } from '../../../shared/api';

/** How a person's role on a job reads: the People tab, contact panel, drafts and threads. */
export const ROLE_LABELS: Record<JobContactRole, string> = {
	recruiter: 'Recruiter',
	hiring_manager: 'Hiring manager',
	interviewer: 'Interviewer',
	other: 'Other',
};
