// Zod-free: the browser imports these from here, not ./audit.js, so zod stays out of its bundle.

import type { AuditKind } from './audit.js';

export const AUDIT_KIND_LABELS: Record<AuditKind, string> = {
	sent: 'Sent email',
	confirmation: 'Application confirmation',
	interview: 'Interview',
};

export const SAME_EMPLOYER_WARNING = 'Same employer already logged this week';
