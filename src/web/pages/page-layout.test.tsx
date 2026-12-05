import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
	baseClasses,
	controlCount,
	failingRoutes,
	filledPrimaries,
	isTouchSized,
	loadedPage,
	loadedRoutes,
	maxWidths,
	PAGES,
	type PageName,
	pageRoot,
	pendingRoutes,
	renderPage,
	titleRow,
} from '../test-pages';

/**
 * The main pages (and Settings) share one layout: centred at the widest page's width in every state, and
 * opening with the same title row, which keeps to Hick's and Fitts's laws.
 */
/** The widest page today (Today, DOL, Offers and Analytics) sets the width for all of them. */
const WIDEST = 'max-w-6xl';

/** Each page's own first request, for its loading and error states. */
const FIRST_REQUEST: Partial<Record<PageName, string>> = {
	Today: 'GET /api/today',
	Pipeline: 'GET /api/jobs',
	Contacts: 'GET /api/contacts',
	Offers: 'GET /api/offers',
	Analytics: 'GET /api/analytics?range=8w',
	Profile: 'GET /api/profile',
};

describe('every page shares one layout width', () => {
	it.each(PAGES)('%s is centred at the widest page width', async (page) => {
		const { main } = await loadedPage(page);
		const root = pageRoot(main);
		expect(baseClasses(root)).toContain('mx-auto');
		expect(maxWidths(root)).toEqual([WIDEST]);
	});

	it('every page ends up with the same max width', async () => {
		const widths = new Set<string>();
		for (const page of PAGES) {
			const { main, h1 } = await loadedPage(page);
			widths.add(maxWidths(pageRoot(main)).join(' '));
			h1.ownerDocument.body.innerHTML = '';
		}
		expect([...widths]).toEqual([WIDEST]);
	});

	it.each(Object.entries(FIRST_REQUEST) as [PageName, string][])(
		'%s keeps that width while loading',
		async (page, key) => {
			const main = renderPage(page, pendingRoutes(page, key));
			await waitFor(() => expect(main.firstElementChild).not.toBeNull());
			const root = pageRoot(main);
			expect(baseClasses(root)).toContain('mx-auto');
			expect(maxWidths(root)).toEqual([WIDEST]);
		},
	);

	it.each(Object.entries(FIRST_REQUEST) as [PageName, string][])(
		'%s keeps that width when its first load fails',
		async (page, key) => {
			const main = renderPage(page, failingRoutes(page, key));
			await screen.findByRole('button', { name: /try again|retry/i });
			const root = pageRoot(main);
			expect(baseClasses(root)).toContain('mx-auto');
			expect(maxWidths(root)).toEqual([WIDEST]);
		},
	);

	it('Settings keeps the same width and title row on a section page', async () => {
		const main = renderPage('Settings', loadedRoutes('Settings'), '/settings/ai');
		const h1 = await screen.findByRole('heading', { level: 1 });
		const root = pageRoot(main);
		expect(baseClasses(root)).toContain('mx-auto');
		expect(maxWidths(root)).toEqual([WIDEST]);
		const row = titleRow(h1, root);
		expect(baseClasses(row)).toEqual(expect.arrayContaining(['flex', 'justify-between']));
		const first = Array.from(root.children).find((c) => c.textContent?.trim());
		expect(first?.contains(row)).toBe(true);
	});

	it('Pipeline keeps the same width with a job panel open', async () => {
		const main = renderPage('Pipeline', loadedRoutes('Pipeline'), '/pipeline?job=1');
		await waitFor(() => expect(main.firstElementChild).not.toBeNull());
		expect(maxWidths(pageRoot(main))).toEqual([WIDEST]);
	});
});

describe('every page opens with the same title row', () => {
	it.each(PAGES)('%s has one page title, styled like the others', async (page) => {
		await loadedPage(page);
		const titles = screen.getAllByRole('heading', { level: 1 });
		expect(titles).toHaveLength(1);
		expect(baseClasses(titles[0] as HTMLElement)).toEqual(
			expect.arrayContaining(['text-heading', 'font-semibold']),
		);
	});

	it.each(PAGES)('%s puts its title row first on the page', async (page) => {
		const { main, h1 } = await loadedPage(page);
		const root = pageRoot(main);
		const row = titleRow(h1, root);
		const first = Array.from(root.children).find((c) => c.textContent?.trim());
		expect(first?.contains(row)).toBe(true);
	});

	it.each(PAGES)('%s lays its title row out as a single row', async (page) => {
		const { main, h1 } = await loadedPage(page);
		const row = titleRow(h1, pageRoot(main));
		expect(baseClasses(row)).toEqual(expect.arrayContaining(['flex', 'justify-between']));
	});
});

/** Hick's law: one main action and at most three controls in the title row. */
const MAX_PRIMARY = 1;
const MAX_CONTROLS = 3;

async function row(page: (typeof PAGES)[number]) {
	const { main, h1 } = await loadedPage(page);
	return titleRow(h1, pageRoot(main));
}

describe('title row: Hick’s law', () => {
	it.each(PAGES)('%s has at most one filled primary button', async (page) => {
		expect(filledPrimaries(await row(page)).length).toBeLessThanOrEqual(MAX_PRIMARY);
	});

	it.each(PAGES)('%s offers at most three controls beside its title', async (page) => {
		// The primary button is one of the controls: counted once, not again on top.
		expect(controlCount(await row(page))).toBeLessThanOrEqual(MAX_CONTROLS);
	});

	it('a switch counts as one control however many options it has', () => {
		const { container } = render(
			<div>
				<div role="radiogroup" aria-label="View">
					{/* biome-ignore lint/a11y/useSemanticElements: mirrors the Segmented switch */}
					<button type="button" role="radio" aria-checked="true">
						Week
					</button>
					{/* biome-ignore lint/a11y/useSemanticElements: mirrors the Segmented switch */}
					<button type="button" role="radio" aria-checked="false">
						Audit
					</button>
				</div>
				<div>
					<button type="button" aria-pressed="true">
						4 weeks
					</button>
					<button type="button" aria-pressed="false">
						8 weeks
					</button>
					<button type="button" aria-pressed="false">
						Since layoff
					</button>
				</div>
				<button type="button">Export</button>
			</div>,
		);
		expect(controlCount(container)).toBe(3);
	});
});

describe('title row: Fitts’s law', () => {
	it.each(PAGES)('%s gives every title-row button a 44px target on phones', async (page) => {
		const r = await row(page);
		const small = Array.from(r.querySelectorAll('button')).filter((el) => !isTouchSized(el));
		expect(small.map((el) => el.textContent?.trim() || el.outerHTML)).toEqual([]);
	});
});
