import { render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect } from 'vitest';
import type { JobListItem, StatusRow, TodayResponse } from '../shared/api';
import { todayIn } from '../shared/dates';
import { analyticsResponse } from './features/analytics/fixtures';
import { matchItem, reviewResponse } from './features/matches/fixtures';
import {
	initech,
	northwind,
	response as offersResponse,
	ridgeline,
} from './features/offers/fixtures';
import { ImportJobProvider } from './features/profile/import-job';
import { DolProvider } from './lib/dol';
import { ThemeProvider } from './lib/theme';
import { Analytics } from './pages/Analytics';
import { Contacts } from './pages/Contacts';
import { Dol } from './pages/Dol';
import { Offers } from './pages/Offers';
import { Pipeline } from './pages/Pipeline';
import { Profile } from './pages/Profile';
import { Review } from './pages/Review';
import { Settings } from './pages/Settings';
import { Today } from './pages/Today';
import { json, mockRoutes } from './test-api';

export type PageName =
	| 'Today'
	| 'Review'
	| 'Pipeline'
	| 'Contacts'
	| 'DOL'
	| 'Offers'
	| 'Analytics'
	| 'Profile'
	| 'Settings';

export const PAGES: PageName[] = [
	'Today',
	'Review',
	'Pipeline',
	'Contacts',
	'DOL',
	'Offers',
	'Analytics',
	'Profile',
	'Settings',
];

const TZ = 'America/New_York';

const st = (id: number, label: string, role: string | null): StatusRow =>
	({ id, label, role, position: id, isEnd: false, hidden: false }) as StatusRow;
const statuses = [st(1, 'Saved', 'saved'), st(2, 'Applied', 'applied')];

const job = {
	id: 1,
	companyId: 1,
	title: 'Staff Engineer',
	location: 'NYC',
	workMode: 'hybrid',
	salaryMin: null,
	salaryMax: null,
	description: null,
	applyMethod: 'web',
	applyTarget: 'https://acme.test/apply',
	source: null,
	sourceUrl: null,
	mustHaves: [],
	niceToHaves: [],
	fitScore: null,
	fitBreakdown: null,
	fitScoredAt: null,
	statusId: 1,
	createdAt: 0,
	updatedAt: 0,
	lastActivityAt: 0,
	status: statuses[0],
	company: { id: 1, name: 'Acme', logoUrl: null },
	nextStep: null,
	people: [],
	lastContact: '2026-11-01',
	daysQuiet: 1,
} as unknown as JobListItem;

const today = {
	today: '2026-11-05',
	timeZone: TZ,
	greetingName: 'casey',
	interviews: [],
	tomorrow: [],
	tasks: [],
	dol: {
		count: 0,
		required: 3,
		met: false,
		sameDay: false,
		deadline: 'ok',
		weekEnd: '2026-11-08',
		weekStart: '2026-11-02',
		earlier: { count: 0, latest: null },
		run: { weeks: [], inARow: 0 },
	},
	quiet: [],
	withdrawStatusId: 8,
	pastRounds: [],
	hasJobs: true,
} as TodayResponse;

const dolWeek = {
	week: { start: '2026-11-02', end: '2026-11-08' },
	deadline: 'due_soon',
	today: '2026-11-06',
	collapseRepeats: false,
	refusedOffers: [],
	rows: [],
	suggested: [],
	earlier: { count: 0, latest: null },
	run: { weeks: [], inARow: 0 },
	summary: {
		ws5Rows: [],
		count: 0,
		reportedWork: false,
		met: false,
		sameDay: false,
		repeats: [],
		suggested: [],
	},
};

const contact = {
	id: 1,
	name: 'Pat Lee',
	title: 'Recruiter',
	company: 'Acme',
	email: 'pat@acme.test',
	phone: null,
	linkedinUrl: null,
	bookingUrl: null,
	companyId: null,
	logoUrl: null,
	notes: null,
	createdAt: 0,
	jobs: [],
	lastInteractionDate: '2026-11-01',
};

type MockRoutes = Parameters<typeof mockRoutes>[0];

/** The answers each page needs to draw its loaded state, with as many title-row actions as it offers. */
export function loadedRoutes(page: PageName): MockRoutes {
	const common: MockRoutes = {
		'GET /api/settings': () => ({
			dol: { enabled: true, timeZone: TZ, required: 3 },
			matches: { paused: false },
		}),
		'GET /api/statuses': () => ({ statuses }),
		'POST /api/mail/sync-sent': () => ({ skipped: 'recent' }),
	};
	const own: Record<PageName, MockRoutes> = {
		Today: { 'GET /api/today': () => today },
		Review: {
			'GET /api/matches/facets': () => ({ facets: [] }),
			'GET /api/matches/review': () => reviewResponse([matchItem({ id: 1, title: 'Chef' })]),
		},
		Pipeline: { 'GET /api/jobs': () => ({ jobs: [job] }) },
		Contacts: { 'GET /api/contacts': () => ({ contacts: [contact] }) },
		DOL: { [`GET /api/dol/weeks/${todayIn(TZ)}`]: () => dolWeek },
		// Current and past offers, no baseline: Add offer, Set baseline and Show past all apply.
		Offers: {
			'GET /api/offers': () => offersResponse({ offers: [northwind, ridgeline, initech] }),
		},
		Analytics: {
			'GET /api/analytics?range=8w': () => analyticsResponse(),
			'GET /api/analytics?range=4w': () => ({ ...analyticsResponse(), range: '4w' }),
		},
		// No facts yet: the Add menu offers every kind, beside Import.
		Profile: { 'GET /api/profile': () => ({ facts: [] }) },
		// General, the section /settings opens on, needs only the settings and the version.
		Settings: { 'GET /api/version': () => ({ version: '1.0.0', commit: 'abc1234' }) },
	};
	return { ...common, ...own[page] };
}

/** The page's own first request never answering, so it stays in its loading state. */
export function pendingRoutes(page: PageName, key: string): MockRoutes {
	return { ...loadedRoutes(page), [key]: () => new Promise(() => {}) };
}

/** The page's own first request failing. */
export function failingRoutes(page: PageName, key: string): MockRoutes {
	return { ...loadedRoutes(page), [key]: () => json(500, { error: 'internal' }) };
}

const element: Record<PageName, () => ReactNode> = {
	Today: () => <Today />,
	Review: () => <Review />,
	Pipeline: () => <Pipeline />,
	Contacts: () => <Contacts />,
	DOL: () => <Dol />,
	Offers: () => <Offers />,
	Analytics: () => <Analytics />,
	// Profile's import status comes from the shell.
	Profile: () => (
		<ImportJobProvider>
			<Profile />
		</ImportJobProvider>
	),
	// Settings reads its section from the route.
	Settings: () => (
		<Routes>
			<Route path="/settings/:section?" element={<Settings />} />
		</Routes>
	),
};

export const PATH: Record<PageName, string> = {
	Today: '/',
	Review: '/review',
	Pipeline: '/pipeline',
	Contacts: '/contacts',
	DOL: '/dol',
	Offers: '/offers',
	Analytics: '/analytics',
	Profile: '/profile',
	Settings: '/settings',
};

/** Renders a page inside a stand-in for the app shell's <main>, which holds every page. */
export function renderPage(
	page: PageName,
	routes: MockRoutes = loadedRoutes(page),
	url = PATH[page],
) {
	mockRoutes(routes);
	render(
		<ThemeProvider>
			<MemoryRouter initialEntries={[url]}>
				<DolProvider>
					<main data-testid="main">{element[page]()}</main>
				</DolProvider>
			</MemoryRouter>
		</ThemeProvider>,
	);
	return screen.getByTestId('main');
}

/** Renders a page, waits for its title and for its first data to settle. */
export async function loadedPage(page: PageName) {
	const main = renderPage(page);
	const h1 = await screen.findByRole('heading', { level: 1 });
	// Give data-driven title-row actions (e.g. Offers' Show past) a chance to appear.
	await new Promise((r) => setTimeout(r, 20));
	await waitFor(() => expect(main.querySelector('[aria-busy="true"]')).toBeNull());
	return { main, h1 };
}

/** The page's outermost element: the one the shell's <main> holds. */
export function pageRoot(main: HTMLElement) {
	const root = main.firstElementChild;
	if (!root) throw new Error('page rendered nothing');
	return root as HTMLElement;
}

/** Class tokens that apply at every width: no `md:`, `hover:` … prefix. */
export const baseClasses = (el: Element) =>
	Array.from(el.classList).filter((c) => !c.includes(':'));

/** max-w-* tokens that apply at every width. */
export const maxWidths = (el: Element) => baseClasses(el).filter((c) => c.startsWith('max-w-'));

/**
 * The title row: the element holding the page's <h1> and what sits beside it. When the <h1>
 * sits straight in the page root, the row is the <h1> alone.
 */
export function titleRow(h1: HTMLElement, root: HTMLElement) {
	const parent = h1.parentElement;
	return parent && parent !== root ? parent : h1;
}

const TOUCH = [/^(min-)?h-(1[1-9]|[2-9]\d)$/, /^size-(1[1-9]|[2-9]\d)$/, /^(min-)?h-g55$/];

/** 44px or taller on a phone (the unprefixed size), on the control or the label wrapping it. */
export function isTouchSized(el: Element) {
	const targets = [el, el.closest('label')].filter((x): x is Element => x !== null);
	return targets.some((t) => baseClasses(t).some((c) => TOUCH.some((re) => re.test(c))));
}

/** Buttons, links and form fields a person can act on. */
export function interactive(container: Element) {
	return Array.from(container.querySelectorAll('button, a[href], input, select, textarea')).filter(
		(el) => !el.closest('[hidden]') && (el as HTMLInputElement).type !== 'hidden',
	);
}

/**
 * The separate controls in a container. The options of one switch (a radiogroup, or a set of
 * aria-pressed toggles sharing a parent) count once.
 */
export function controlCount(container: Element) {
	const groups = new Set<Element>();
	let count = 0;
	for (const el of interactive(container)) {
		const group =
			el.getAttribute('role') === 'radio' || el.hasAttribute('aria-pressed')
				? (el.closest('[role="radiogroup"],[role="group"]') ?? el.parentElement)
				: null;
		if (group) {
			if (groups.has(group)) continue;
			groups.add(group);
		}
		count++;
	}
	return count;
}

/** Filled primary buttons: the Button's default variant, or anything painted bg-primary. */
export function filledPrimaries(container: Element) {
	return interactive(container).filter((el) => {
		// A switch's selected option shows state; it is not a main action.
		if (el.getAttribute('role') === 'radio' || el.hasAttribute('aria-pressed')) return false;
		return el.getAttribute('data-variant') === 'default' || baseClasses(el).includes('bg-primary');
	});
}
