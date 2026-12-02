/**
 * Made-up demo data for the README screenshots, put in through the app's own API. Dates are
 * relative to today in New York, so Today, the DOL week and Analytics always look current.
 */
import { addDays, todayIn } from '../src/shared/dates.js';

const ZONE = 'America/New_York';

/** The instant `hh:mm` on `date` in New York. */
function nyAt(date: string, hh: number, mm = 0): string {
	const guess = new Date(
		`${date}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00Z`,
	);
	const name = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'longOffset' })
		.formatToParts(guess)
		.find((p) => p.type === 'timeZoneName')?.value;
	const [, sign = '-', h = '5', m = '0'] = /GMT([+-])(\d\d):(\d\d)/.exec(name ?? '') ?? [];
	const offsetMin = (sign === '-' ? -1 : 1) * (Number(h) * 60 + Number(m));
	return new Date(guess.getTime() - offsetMin * 60_000).toISOString();
}

const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** `date`, or the Monday after it when it falls on a weekend. */
const onWeekday = (date: string) =>
	weekday(date) === 6 ? addDays(date, 2) : weekday(date) === 0 ? addDays(date, 1) : date;

export async function seedDemo(base: string, user: { username: string; password: string }) {
	let cookie = '';
	async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
		const r = await fetch(base + path, {
			method,
			headers: { 'content-type': 'application/json', origin: base, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const set = r.headers.get('set-cookie');
		if (set) cookie = set.split(';')[0] ?? '';
		const text = await r.text();
		if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${text}`);
		return (text ? JSON.parse(text) : null) as T;
	}

	const now = new Date();
	const today = todayIn(ZONE, now);
	const day = (n: number) => addDays(today, n);
	// Today's two rounds: 10 AM and 3:30 PM, or later in the day when 10 AM has passed.
	const nyHour = Number(
		new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hour: 'numeric', hourCycle: 'h23' }).format(
			now,
		),
	);
	const first = Math.max(10, nyHour + 1);

	await call('POST', '/api/auth/login', user);
	// A new install has DOL off; the screenshots show it on. The name lives in Profile → Contact details.
	await call('PUT', '/api/settings', {
		theme: 'system',
		dol: { enabled: true },
		contact: { firstName: 'Alex', lastName: 'Rivera', name: 'Alex Rivera' },
	});

	const { statuses } = await call<{ statuses: { id: number; role: string | null }[] }>(
		'GET',
		'/api/statuses',
	);
	const status = (role: string) => statuses.find((s) => s.role === role)?.id;

	// company, title, location, work mode, salary range, status role, applied (days ago)
	const jobs: [string, string, string, string, number, number, string | null, number | null][] = [
		[
			'Northwind Labs',
			'Staff Frontend Engineer',
			'Remote (US)',
			'remote',
			210000,
			245000,
			'interviewing',
			20,
		],
		[
			'Harborline',
			'Senior Software Engineer, Web',
			'New York, NY',
			'hybrid',
			185000,
			215000,
			'interviewing',
			15,
		],
		[
			'Copperleaf',
			'Staff Engineer, Design Systems',
			'Remote (US)',
			'remote',
			200000,
			230000,
			'offer',
			28,
		],
		[
			'Bluefin Analytics',
			'Principal Frontend Engineer',
			'Queens, NY',
			'hybrid',
			220000,
			260000,
			'offer',
			26,
		],
		[
			'Tidewater Systems',
			'Senior Frontend Engineer',
			'Remote (US)',
			'remote',
			170000,
			195000,
			'applied',
			8,
		],
		[
			'Quillstack',
			'Staff Software Engineer',
			'New York, NY',
			'onsite',
			205000,
			240000,
			'screen',
			7,
		],
		['Lumen Freight', 'Frontend Lead', 'Jersey City, NJ', 'hybrid', 180000, 205000, 'applied', 1],
		['Meridian Health', 'Senior UI Engineer', 'Remote (US)', 'remote', 160000, 185000, null, null],
		['Pinecrest Media', 'Staff Web Engineer', 'Remote (US)', 'remote', 190000, 220000, null, null],
	];
	const ids: Record<string, number> = {};
	for (const [company, title, location, workMode, salaryMin, salaryMax, role, daysAgo] of jobs) {
		const j = await call<{ id: number }>('POST', '/api/jobs', {
			company,
			title,
			location,
			workMode,
			salaryMin,
			salaryMax,
			source: 'LinkedIn',
		});
		ids[company] = j.id;
		if (daysAgo !== null)
			await call('POST', `/api/jobs/${j.id}/applied`, { date: day(-daysAgo), method: 'Web site' });
		if (role && role !== 'applied')
			await call('POST', `/api/jobs/${j.id}/status`, {
				statusId: status(role) ?? status('interviewing'),
			});
	}

	const people: [string, string, string, string, string][] = [
		['Maya Ortiz', 'Technical Recruiter', 'Northwind Labs', 'maya@northwind.example', 'recruiter'],
		[
			'Sam Whitfield',
			'Engineering Manager',
			'Northwind Labs',
			'sam@northwind.example',
			'interviewer',
		],
		['Priya Raman', 'Talent Partner', 'Harborline', 'priya@harborline.example', 'recruiter'],
		['Leo Chen', 'Staff Engineer', 'Harborline', 'leo@harborline.example', 'interviewer'],
		['Jordan Hale', 'Recruiting Lead', 'Copperleaf', 'jordan@copperleaf.example', 'recruiter'],
		[
			'Ava Brooks',
			'Director of Engineering',
			'Bluefin Analytics',
			'ava@bluefin.example',
			'hiring_manager',
		],
		['Noah Kim', 'Recruiter', 'Quillstack', 'noah@quillstack.example', 'recruiter'],
	];
	const pid: Record<string, number> = {};
	for (const [name, title, company, email, role] of people) {
		const c = await call<{ id: number }>('POST', '/api/contacts', { name, title, company, email });
		pid[name] = c.id;
		await call('PUT', `/api/jobs/${ids[company]}/contacts/${c.id}`, { role });
	}

	// A few past conversations, so the Contacts list shows when you last spoke. None count for DOL.
	const talks: [string, string, 'call' | 'email' | 'message', number, string][] = [
		['Maya Ortiz', 'Northwind Labs', 'call', -2, 'Final round logistics'],
		['Priya Raman', 'Harborline', 'email', -4, 'Confirmed the technical interview'],
		['Jordan Hale', 'Copperleaf', 'call', -1, 'Walked through the offer'],
		['Ava Brooks', 'Bluefin Analytics', 'email', -6, 'Offer details and start date'],
		['Noah Kim', 'Quillstack', 'message', -9, 'Asked about the comp range'],
	];
	for (const [name, company, kind, n, summary] of talks)
		await call('POST', '/api/interactions', {
			contactId: pid[name],
			jobId: ids[company],
			kind,
			date: day(n),
			summary,
			countsForDol: false,
		});

	const rounds: [string, string, string, number, string | null][] = [
		['Northwind Labs', 'phone_screen', nyAt(onWeekday(day(-13)), 10), 30, 'passed'],
		['Northwind Labs', 'technical', nyAt(today, first), 60, null],
		['Northwind Labs', 'final', nyAt(onWeekday(day(4)), 13), 180, null],
		['Harborline', 'phone_screen', nyAt(onWeekday(day(-7)), 11), 30, 'passed'],
		['Harborline', 'technical', nyAt(today, first + 5, 30), 60, null],
		['Quillstack', 'phone_screen', nyAt(onWeekday(day(1)), 9), 30, null],
	];
	for (const [company, kind, startsAt, durationMin, outcome] of rounds) {
		const r = await call<{ id: number }>('POST', `/api/jobs/${ids[company]}/interviews`, {
			kind,
			startsAt,
			durationMin,
			location: 'https://meet.google.com/abc-defg-hij',
			people: kind === 'technical' && company === 'Harborline' ? 'Leo Chen' : undefined,
		});
		if (outcome) await call('PATCH', `/api/interviews/${r.id}`, { outcome });
	}

	const tasks = [
		{ title: 'Send Sam the portfolio link', dueDate: today, jobId: ids['Northwind Labs'] },
		{ title: 'Prep system design notes', dueDate: day(2), jobId: ids['Northwind Labs'] },
		{ title: 'Follow up with Noah on comp range', dueDate: today, contactId: pid['Noah Kim'] },
	];
	for (const t of tasks) await call('POST', '/api/tasks', t);

	// One activity on the first day of this DOL week (weeks start Monday), besides the applications.
	const weekStart = day(-((weekday(today) + 6) % 7));
	// Last week holds a filled-in log (two employer contacts on different days and one other
	// activity), which the README's log screenshot shows.
	const dolRows = [
		{ type: 'other', date: weekStart, activity: 'Attended a virtual career fair (TechNY)' },
		{
			type: 'employer_contact',
			date: addDays(weekStart, -6),
			employer: 'Copperleaf',
			position: 'Staff Engineer, Design Systems',
			personNameTitle: 'Jordan Hale, Recruiting Lead',
			method: 'Email',
			contactInfo: 'jordan@copperleaf.example',
			result: 'Offer call scheduled',
		},
		{
			type: 'employer_contact',
			date: addDays(weekStart, -4),
			employer: 'Harborline',
			position: 'Senior Software Engineer, Web',
			personNameTitle: 'Priya Raman, Talent Partner',
			method: 'Phone',
			contactInfo: 'priya@harborline.example',
			result: 'Technical interview booked',
		},
		{
			type: 'other',
			date: addDays(weekStart, -3),
			activity: 'Met a career counselor at the Workforce1 Career Center',
		},
	];
	for (const r of dolRows) await call('POST', '/api/dol', r);

	const offers = [
		{
			kind: 'offer',
			jobId: ids.Copperleaf,
			baseSalary: 215000,
			signingBonus: 20000,
			bonusTargetPct: 10,
			equityGrant: 320000,
			vestYears: 4,
			cliffMonths: 12,
			matchPct: 4,
			matchCap: 9000,
			healthPremiumMonthly: 180,
			ptoDays: 20,
			workMode: 'remote',
			startDate: onWeekday(day(20)),
			answerBy: onWeekday(day(4)),
		},
		{
			kind: 'offer',
			jobId: ids['Bluefin Analytics'],
			baseSalary: 235000,
			signingBonus: 0,
			bonusTargetPct: 15,
			equityGrant: 240000,
			vestYears: 4,
			cliffMonths: 12,
			matchPct: 3,
			matchCap: 7000,
			healthPremiumMonthly: 240,
			ptoDays: 25,
			workMode: 'hybrid',
			workNote: '2 days in office',
			startDate: onWeekday(day(27)),
			answerBy: onWeekday(day(7)),
		},
		{
			kind: 'baseline',
			label: 'Last job',
			baseSalary: 190000,
			bonusTargetPct: 10,
			equityGrant: 160000,
			vestYears: 4,
			matchPct: 4,
			matchCap: 9000,
			healthPremiumMonthly: 200,
			ptoDays: 20,
		},
	];
	for (const o of offers) await call('POST', '/api/offers', o);
}
