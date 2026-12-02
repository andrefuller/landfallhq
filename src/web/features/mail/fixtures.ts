import type { GoogleStatus } from '../../../shared/google';
import type {
	EmailCard,
	MailProgressResponse,
	MailRef,
	PendingItem,
	ProposalItem,
} from '../../../shared/mail';

/** 2026-11-08 15:00 UTC (10:00 AM in New York). */
export const NOV_8 = Date.UTC(2026, 10, 8, 15);

export const mailRef = (over: Partial<MailRef> = {}): MailRef => ({
	id: 1,
	gmailId: 'g1',
	threadId: 'thread-1',
	fromName: 'Recruiting',
	fromEmail: 'recruiting@northwind.example',
	subject: 'Re: Staff Software Engineer: next steps',
	date: NOV_8,
	summary: 'Asks for a 30-minute phone screen and offers Thursday afternoon.',
	...over,
});

export const proposal = (over: Partial<ProposalItem> = {}): ProposalItem =>
	({
		id: 1,
		kind: 'status',
		payload: { statusRole: 'rejected' },
		state: 'open',
		jobId: 7,
		job: { title: 'Staff Software Engineer', company: 'Northwind Robotics' },
		mail: mailRef(),
		createdAt: NOV_8,
		decidedAt: null,
		...over,
	}) as ProposalItem;

export const pendingItem = (over: Partial<PendingItem> = {}): PendingItem => ({
	...mailRef({ id: 9, subject: 'Re: Following up on my application', summary: null }),
	jobId: 8,
	job: { title: 'Staff Full Stack Engineer', company: 'Kestrel Ads' },
	failed: false,
	...over,
});

export const idleProgress: MailProgressResponse = {
	running: false,
	kind: null,
	total: 0,
	done: 0,
	skipped: 0,
	read: 0,
	found: 0,
	current: null,
	last: null,
};

export const running = (done: number, total: number, skipped: number): MailProgressResponse => ({
	...idleProgress,
	running: true,
	kind: 'check',
	done,
	total,
	skipped,
});

export const googleStatus = (over: Partial<GoogleStatus> = {}): GoogleStatus => ({
	configured: true,
	connected: true,
	needsReconnect: false,
	email: 'casey@example.com',
	redirectUri: 'http://localhost:8090/api/google/callback',
	scopes: [],
	lastRuns: [],
	ollamaReady: true,
	...over,
});

const cardJob = { id: 7, title: 'Staff Software Engineer', company: 'Northwind Robotics' };

/** A card: one email on Today with what was done and what waits. */
export const emailCard = (over: Partial<EmailCard> = {}): EmailCard => ({
	mail: { ...mailRef(), interviewId: null },
	job: { ...cardJob, logoUrl: null },
	round: null,
	done: [],
	ask: [],
	...over,
});
