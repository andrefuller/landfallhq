import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TailoredResume, TailorResponse, VersionView } from '../../../shared/resume';
import { json, mockRoutes } from '../../test-api';
import { ACME_RESPONSE, ACME_VERSION, CHOICES } from './acme-review';
import { TailorSheet } from './TailorSheet';

function mount(routes: Record<string, (body: unknown) => unknown> = {}, res = ACME_RESPONSE) {
	const calls = mockRoutes({
		'GET /api/jobs/7': () => ({ id: 7, title: 'Staff Engineer', company: { name: 'Acme' } }),
		'GET /api/jobs/7/resume': () => res,
		...routes,
	});
	const { unmount } = render(
		<MemoryRouter>
			<TailorSheet jobId={7} open onClose={() => {}} />
		</MemoryRouter>,
	);
	return Object.assign(calls, { unmount });
}

/** GETs of the job's resume made so far. */
const resumeGets = () =>
	vi
		.mocked(fetch)
		.mock.calls.filter(
			([u, init]) => u === '/api/jobs/7/resume' && (init?.method ?? 'GET') === 'GET',
		).length;
/** Clears the blocking swap and the blocked bullet, so Approve is enabled. */
async function resolveAll() {
	const swap = await bullet('Mapped care-navigation journeys');
	await userEvent.click(within(swap).getByRole('button', { name: 'Accept swap' }));
	const blocked = await bullet('using React and Kubernetes');
	await userEvent.click(within(blocked).getByRole('button', { name: 'Remove' }));
}
const postedContent = (calls: { body: unknown }[]) =>
	(calls.at(-1)?.body as { content: TailoredResume } | undefined)?.content;
const empty = (extra: Partial<TailorResponse> = {}): TailorResponse => ({
	...CHOICES,
	generating: false,
	error: null,
	noBase: false,
	latest: null,
	versions: [],
	docColor: { company: 'Acme', color: null, on: false },
	...extra,
});

afterEach(() => {
	vi.useRealTimers();
});

/** The bullet's list item, found by part of its text (a rewording splits it across tags). */
const bullet = (text: string) =>
	screen.findByText(
		(_, el) =>
			el instanceof HTMLLIElement && !!el.dataset.bullet && !!el.textContent?.includes(text),
	);
const approve = () => screen.getByRole('button', { name: 'Approve resume' });

describe('TailorSheet', () => {
	it('shows each state from the fixture', async () => {
		mount();
		expect(await screen.findByText('Tailor · Acme, Staff Engineer')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Versions (3)' })).toBeInTheDocument();

		const moved = await bullet('Built a design system');
		expect(within(moved).getByText('moved up from #2')).toBeInTheDocument();

		const reworded = await bullet('cutting drop-off 18%');
		expect(within(reworded).getByText('reworded')).toBeInTheDocument();
		expect(reworded.querySelector('del')).toHaveTextContent('onboarding');
		expect(reworded.querySelector('ins')).toHaveTextContent('patient intake');
		expect(within(reworded).getByText('cites fact #111')).toBeInTheDocument();

		const swap = await bullet('Mapped care-navigation journeys');
		expect(within(swap).getByText('swap-in · LinkedIn')).toBeInTheDocument();
		expect(within(swap).getByText('replaces "Ran weekly usability sessions"')).toBeInTheDocument();
		expect(within(swap).getByRole('button', { name: 'Accept swap' })).toBeInTheDocument();
		expect(within(swap).getByRole('button', { name: 'Reject' })).toBeInTheDocument();

		const blocked = await bullet('using React and Kubernetes');
		expect(within(blocked).getByText('blocked')).toBeInTheDocument();
		expect(within(blocked).getByText('"Kubernetes" isn\'t in your profile')).toBeInTheDocument();
		expect(within(blocked).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
		expect(
			within(blocked).getByRole('button', { name: "It's true, add to profile" }),
		).toBeInTheDocument();

		const dropped = await bullet('Shipped the billing settings page');
		expect(within(dropped).getByText('dropped')).toBeInTheDocument();
		expect(within(dropped).getByRole('button', { name: 'Keep' })).toBeInTheDocument();

		expect(screen.getByRole('tab', { name: 'Cover letter' })).not.toHaveAttribute('aria-disabled');
		expect(screen.getByRole('tab', { name: 'Answers' })).not.toHaveAttribute('aria-disabled');
		// The PDF is a section under the resume, as for the cover letter, not a tab.
		expect(screen.queryByRole('tab', { name: 'Preview PDF' })).toBeNull();
	});

	it('Apply (no job) is an unavailable tab that does nothing', async () => {
		mount({}, empty());
		expect(await screen.findByRole('button', { name: 'Draft resume' })).toBeInTheDocument();
		const resume = screen.getByRole('tab', { name: 'Resume' });
		const tab = screen.getByRole('tab', { name: 'Apply' });
		// Disabled for real: out of the tab order and announced as unavailable.
		expect(tab).toBeDisabled();
		await userEvent.click(tab);
		expect(tab).toHaveAttribute('aria-selected', 'false');
		expect(resume).toHaveAttribute('aria-selected', 'true');
		// The others stay available.
		expect(screen.getByRole('tab', { name: 'Cover letter' })).toBeEnabled();
	});

	it('Approve is disabled until the swap is decided and the blocked bullet removed', async () => {
		const calls = mount({
			'POST /api/versions/31/approve': () => ({
				...ACME_VERSION,
				id: 32,
				n: 4,
				cause: 'edit',
				approvedAt: 1,
			}),
		});
		const swap = await bullet('Mapped care-navigation journeys');
		expect(approve()).toBeDisabled();
		expect(screen.getByText('2 issues to resolve')).toBeInTheDocument();
		await userEvent.click(within(swap).getByRole('button', { name: 'Accept swap' }));
		expect(approve()).toBeDisabled();
		const blocked = await bullet('using React and Kubernetes');
		await userEvent.click(within(blocked).getByRole('button', { name: 'Remove' }));
		expect(approve()).toBeEnabled();
		await userEvent.click(approve());
		const body = calls.at(-1)?.body as { content: TailoredResume };
		expect(calls.at(-1)?.url).toBe('/api/versions/31/approve');
		expect(body.content.roles[0]?.bullets[2]?.swap).toBe('accepted');
		expect(body.content.roles[0]?.bullets[3]?.text).toBe('Cut checkout drop-off 30% using React');
	});

	it('Remove on a reworded bullet restores base text', async () => {
		mount();
		const reworded = await bullet('cutting drop-off 18%');
		await userEvent.click(within(reworded).getByRole('button', { name: 'Remove' }));
		expect(
			await screen.findByText('Led the redesign of the onboarding flow, cutting drop-off 18%'),
		).toBeInTheDocument();
		expect(screen.queryByText('patient intake')).toBeNull();
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
	});

	it("It's true posts a manual fact, then the bullet cites it", async () => {
		const calls = mount({
			'POST /api/profile/facts': () => json(201, { id: 500, kind: 'bullet', parentId: 101 }),
		});
		const blocked = await bullet('using React and Kubernetes');
		await userEvent.click(
			within(blocked).getByRole('button', { name: "It's true, add to profile" }),
		);
		expect(calls[0]).toMatchObject({
			method: 'POST',
			url: '/api/profile/facts',
			body: {
				draft: { kind: 'bullet', text: 'Cut checkout drop-off 30% using React and Kubernetes' },
				parentId: 101,
			},
		});
		const after = await bullet('using React and Kubernetes');
		expect(await within(after).findByText('cites fact #500')).toBeInTheDocument();
		expect(within(after).queryByText('blocked')).toBeNull();
		expect(screen.getByText('1 issue to resolve')).toBeInTheDocument();
	});

	it('Projects: tick one to show it, edit its text, and Save posts it', async () => {
		const withProjects: VersionView = {
			...ACME_VERSION,
			review: {
				...ACME_VERSION.review,
				projects: [
					{
						factId: 56,
						name: 'Landfall HQ',
						text: 'A self-hosted job search app.',
						baseText: 'A self-hosted job search app.',
						included: false,
						issues: [],
					},
				],
			},
		};
		const calls = mount(
			{ 'POST /api/versions/31/save': () => ({ ...withProjects, id: 32, n: 4, cause: 'edit' }) },
			{ ...ACME_RESPONSE, latest: withProjects },
		);
		const list = await screen.findByRole('list', { name: 'Projects' });
		expect(within(list).getByText('not shown')).toBeInTheDocument();
		await userEvent.click(within(list).getByRole('checkbox', { name: 'Landfall HQ' }));
		await userEvent.click(within(list).getByRole('button', { name: 'Edit' }));
		const box = within(list).getByRole('textbox', { name: 'Landfall HQ description' });
		await userEvent.clear(box);
		await userEvent.type(box, 'A job search app.');
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(postedContent(calls)?.projects).toEqual([{ factId: 56, text: 'A job search app.' }]);
	});

	it('a role can be left off this resume: its bullets hide and Save posts it', async () => {
		const calls = mount({
			'POST /api/versions/31/save': () => ({ ...ACME_VERSION, id: 32, n: 4, cause: 'edit' }),
		});
		const box = await screen.findByRole('checkbox', {
			name: 'Brightline, Frontend Engineer on this resume',
		});
		expect(box).toBeChecked();
		await userEvent.click(box);
		expect(screen.queryByRole('list', { name: 'Brightline bullets' })).toBeNull();
		expect(screen.getByText('Left off this resume.')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(postedContent(calls)?.omittedRoles).toEqual([201]);
	});

	it('Save and open print page saves the edits, then opens the new version in the tab it opened', async () => {
		const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
		const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
		const saved: VersionView = { ...ACME_VERSION, id: 32, n: 4, cause: 'edit' };
		const calls = mount({ 'POST /api/versions/31/save': () => saved });
		const moved = await bullet('Built a design system');
		await userEvent.click(within(moved).getByRole('button', { name: 'Edit' }));
		await userEvent.type(within(moved).getByRole('textbox', { name: 'Bullet text' }), '!');
		expect(
			screen.getByText(
				'The print page shows your last saved version. Save your changes to see them.',
			),
		).toBeInTheDocument();
		await userEvent.click(
			screen.getByRole('button', { name: 'Save and open print page (opens in a new tab)' }),
		);
		expect(open).toHaveBeenCalledWith('about:blank', '_blank');
		await waitFor(() => expect(tab.location.href).toBe('/api/versions/32/print'));
		expect(tab.opener).toBeNull();
		expect(calls.some((c) => c.url === '/api/versions/31/save')).toBe(true);
		expect(await screen.findByText('Saved as v4')).toBeInTheDocument();
		open.mockRestore();
	});

	it('Save and open print page closes its tab when saving fails', async () => {
		const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
		const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
		mount({ 'POST /api/versions/31/save': () => json(500, { error: 'internal' }) });
		const moved = await bullet('Built a design system');
		await userEvent.click(within(moved).getByRole('button', { name: 'Edit' }));
		await userEvent.type(within(moved).getByRole('textbox', { name: 'Bullet text' }), '!');
		await userEvent.click(
			screen.getByRole('button', { name: 'Save and open print page (opens in a new tab)' }),
		);
		await waitFor(() => expect(tab.close).toHaveBeenCalled());
		expect(tab.location.href).toBe('');
		expect(await screen.findByText("Couldn't save your changes. Try again.")).toBeInTheDocument();
		open.mockRestore();
	});

	it('Save changes posts content and shows the new version', async () => {
		const saved: VersionView = { ...ACME_VERSION, id: 32, n: 4, cause: 'edit' };
		const calls = mount({ 'POST /api/versions/31/save': () => saved });
		const moved = await bullet('Built a design system');
		await userEvent.click(within(moved).getByRole('button', { name: 'Edit' }));
		const box = within(moved).getByRole('textbox', { name: 'Bullet text' });
		await userEvent.clear(box);
		await userEvent.type(box, 'Built a design system used by 5 teams');
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(calls.at(-1)?.url).toBe('/api/versions/31/save');
		const content = (calls.at(-1)?.body as { content: TailoredResume } | undefined)?.content;
		expect(content?.roles[0]?.bullets[0]?.text).toBe('Built a design system used by 5 teams');
		expect(await screen.findByText('Saved as v4')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Versions (4)' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
	});

	it('Restore posts restore', async () => {
		const old: VersionView = { ...ACME_VERSION, id: 29, n: 1, approvedAt: 5 };
		const restored: VersionView = {
			...ACME_VERSION,
			id: 33,
			n: 4,
			cause: 'restore',
			restoredFrom: 1,
		};
		const calls = mount({
			'GET /api/versions/29': () => old,
			'POST /api/versions/29/restore': () => restored,
		});
		await userEvent.click(await screen.findByRole('button', { name: 'Versions (3)' }));
		const list = screen.getByRole('list', { name: 'Versions' });
		expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('v3 · AI tailor');
		const v1 = within(list).getAllByRole('listitem')[2] as HTMLElement;
		expect(v1).toHaveTextContent('v1 · AI tailor');
		expect(v1).toHaveTextContent('Approved');
		await userEvent.click(within(v1).getByRole('button', { name: 'Open' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Restore' }));
		expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/versions/29/restore' });
		expect(await screen.findByText('Restored as v4')).toBeInTheDocument();
	});

	it('noBase shows the import link', async () => {
		const empty: TailorResponse = {
			headlineOptions: [],
			baseSummary: null,
			generating: false,
			error: null,
			noBase: true,
			docColor: { company: 'Acme', color: null, on: false },
			latest: null,
			versions: [],
		};
		mount({}, empty);
		const link = await screen.findByRole('link', { name: 'Import your resume to tailor it' });
		expect(link).toHaveAttribute('href', '/profile');
	});

	it("a 409 blocked approval shows the server's review", async () => {
		const edited: VersionView = {
			...ACME_VERSION,
			id: 32,
			n: 4,
			cause: 'edit',
			review: {
				...ACME_VERSION.review,
				roles: ACME_VERSION.review.roles.map((r, i) =>
					i === 1
						? {
								...r,
								bullets: r.bullets.map((b) =>
									b.factId === 211
										? { ...b, issues: [{ kind: 'unknown_term' as const, term: 'Terraform' }] }
										: b,
								),
							}
						: r,
				),
				blocking: 1,
			},
		};
		let gets = 0;
		const calls = mount({
			'GET /api/jobs/7/resume': () =>
				gets++ === 0 ? ACME_RESPONSE : { ...ACME_RESPONSE, latest: edited },
			'POST /api/versions/31/approve': () => json(409, { error: 'blocked', review: edited.review }),
		});
		await resolveAll();
		await userEvent.click(approve());
		expect(calls.at(-1)?.url).toBe('/api/versions/31/approve');
		expect(
			await screen.findByText('Not approved. Resolve the issues marked blocked.'),
		).toBeInTheDocument();
		expect(await screen.findByText('"Terraform" isn\'t in your profile')).toBeInTheDocument();
		expect(screen.getByText('1 issue to resolve')).toBeInTheDocument();
		expect(approve()).toBeDisabled();
	});

	it('polls every 2 s while generating, stops when it clears and on unmount', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let generating = true;
		const sheet = mount({
			'GET /api/jobs/7/resume': () =>
				generating ? empty({ generating: true }) : { ...ACME_RESPONSE },
		});
		expect(await screen.findByText('Drafting your resume…')).toBeInTheDocument();
		await waitFor(() => expect(resumeGets()).toBe(1));
		vi.advanceTimersByTime(2000);
		await waitFor(() => expect(resumeGets()).toBe(2));
		generating = false;
		vi.advanceTimersByTime(2000);
		await bullet('Built a design system');
		expect(resumeGets()).toBe(3);
		expect(screen.queryByText('Drafting your resume…')).toBeNull();
		vi.advanceTimersByTime(6000);
		expect(resumeGets()).toBe(3);

		sheet.unmount();
		generating = true;
		const again = mount({ 'GET /api/jobs/7/resume': () => empty({ generating: true }) });
		await waitFor(() => expect(resumeGets()).toBe(4));
		again.unmount();
		vi.advanceTimersByTime(6000);
		expect(resumeGets()).toBe(4);
	});

	it('a failed poll shows its error until a later poll works', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let answer: 'generating' | 'fail' | 'done' = 'generating';
		mount({
			'GET /api/jobs/7/resume': () =>
				answer === 'fail'
					? json(500, { error: 'internal' })
					: answer === 'generating'
						? empty({ generating: true })
						: { ...ACME_RESPONSE },
		});
		await waitFor(() => expect(resumeGets()).toBe(1));
		answer = 'fail';
		vi.advanceTimersByTime(2000);
		expect(await screen.findByText("Couldn't load the tailored resume.")).toBeInTheDocument();
		answer = 'done';
		vi.advanceTimersByTime(2000);
		await bullet('Built a design system');
		expect(screen.queryByText("Couldn't load the tailored resume.")).toBeNull();
	});

	it('Approve is disabled while a save is in flight', async () => {
		let release = () => {};
		const calls = mount({
			'POST /api/versions/31/save': () =>
				new Promise((done) => {
					release = () => done({ ...ACME_VERSION, id: 32, n: 4, cause: 'edit' });
				}),
		});
		await resolveAll();
		expect(approve()).toBeEnabled();
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(calls.at(-1)?.url).toBe('/api/versions/31/save');
		expect(approve()).toBeDisabled();
		release();
		expect(await screen.findByText('Saved as v4')).toBeInTheDocument();
	});

	it('Keep returns a dropped bullet to its base position', async () => {
		const calls = mount({
			'POST /api/versions/31/save': () => ({ ...ACME_VERSION, id: 32, n: 4 }),
		});
		const dropped = await bullet('Ran the frontend guild');
		await userEvent.click(within(dropped).getByRole('button', { name: 'Keep' }));
		expect(within(await bullet('Ran the frontend guild')).getByText('kept')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(postedContent(calls)?.roles[1]?.bullets.map((b) => b.factId)).toEqual([213, 211]);
	});

	it('Tailor in the empty state posts the tailor route and shows the banner', async () => {
		const calls = mount(
			{ 'POST /api/jobs/7/resume/tailor': () => json(202, { generating: true }) },
			empty(),
		);
		await userEvent.click(await screen.findByRole('button', { name: 'Draft resume' }));
		expect(calls.at(-1)).toMatchObject({
			method: 'POST',
			url: '/api/jobs/7/resume/tailor',
			body: {},
		});
		expect(await screen.findByText('Drafting your resume…')).toBeInTheDocument();
		// As on the cover letter: the button stays, working, until the draft lands.
		const button = screen.getByRole('button', { name: 'Drafting resume…' });
		expect(button).toBeDisabled();
		expect(button.querySelector('svg.motion-safe\\:animate-spin')).not.toBeNull();
	});

	it('Tailor again in the menu posts the tailor route', async () => {
		const calls = mount({
			'POST /api/jobs/7/resume/tailor': () => json(202, { generating: true }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'More resume actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again…' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Draft again' }));
		expect(calls.at(-1)).toMatchObject({
			method: 'POST',
			url: '/api/jobs/7/resume/tailor',
			body: {},
		});
		expect(await screen.findByText('Drafting your resume…')).toBeInTheDocument();
		expect(screen.getByText('Drafting…')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'More resume actions' })).toBeNull();
	});

	it('Draft again with unsaved edits asks first, as on the cover letter', async () => {
		const calls = mount({
			'POST /api/jobs/7/resume/tailor': () => json(202, { generating: true }),
		});
		await resolveAll();
		const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
		await userEvent.click(screen.getByRole('button', { name: 'More resume actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again…' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Draft again' }));
		expect(ask).toHaveBeenCalledWith('Draft again? Your unsaved edits will be replaced.');
		expect(calls.some((c) => c.url.endsWith('/tailor'))).toBe(false);
		ask.mockRestore();
	});

	it('Tailor again sends what they typed', async () => {
		const calls = mount({
			'POST /api/jobs/7/resume/tailor': () => json(202, { generating: true }),
		});
		await userEvent.click(await screen.findByRole('button', { name: 'More resume actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again…' }));
		await userEvent.type(
			await screen.findByRole('textbox', { name: 'What should change? (optional)' }),
			'Put the Kafka work first.',
		);
		await userEvent.click(screen.getByRole('button', { name: 'Draft again' }));
		expect(calls.at(-1)).toMatchObject({
			url: '/api/jobs/7/resume/tailor',
			body: { instructions: 'Put the Kafka work first.' },
		});
	});

	it('an old version open read-only cannot be approved or saved', async () => {
		mount({ 'GET /api/versions/29': () => ({ ...ACME_VERSION, id: 29, n: 1 }) });
		await resolveAll();
		expect(approve()).toBeEnabled();
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Versions (3)' }));
		const list = screen.getByRole('list', { name: 'Versions' });
		const v1 = within(list).getAllByRole('listitem')[2] as HTMLElement;
		await userEvent.click(within(v1).getByRole('button', { name: 'Open' }));
		expect(await screen.findByRole('button', { name: 'Restore' })).toBeInTheDocument();
		expect(approve()).toBeDisabled();
		expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
		// No Edit button here, so the fix line points to Restore instead.
		expect(screen.getByText('"Kubernetes" isn\'t in your profile')).toBeInTheDocument();
		expect(screen.getByText('Restore this version to change it.')).toBeInTheDocument();
		expect(screen.queryByText(/with Edit/)).toBeNull();
	});

	it('the headline is a select over the options; picking one clears its block', async () => {
		const bad: VersionView = {
			...ACME_VERSION,
			content: { ...ACME_VERSION.content, headline: 'Principal Engineer' },
			review: {
				...ACME_VERSION.review,
				headline: { text: 'Principal Engineer', allowed: false },
				blocking: 3,
			},
		};
		const calls = mount(
			{ 'POST /api/versions/31/save': () => ({ ...ACME_VERSION, id: 32, n: 4 }) },
			{ ...ACME_RESPONSE, latest: bad },
		);
		const select = await screen.findByRole('combobox', { name: 'Headline' });
		expect(select).toHaveValue('Principal Engineer');
		expect(screen.getByText('Not one of your titles or headline facts')).toBeInTheDocument();
		expect(screen.getByText('3 issues to resolve')).toBeInTheDocument();
		await userEvent.selectOptions(select, 'Frontend Engineer');
		expect(screen.queryByText('Not one of your titles or headline facts')).toBeNull();
		expect(screen.getByText('2 issues to resolve')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(postedContent(calls)?.headline).toBe('Frontend Engineer');
	});

	it('a span in the summary is measured against all their roles, and says so', async () => {
		const text = 'Frontend engineer with 20 years building health products.';
		const long: VersionView = {
			...ACME_VERSION,
			content: { ...ACME_VERSION.content, summary: { text, factIds: [301] } },
			review: {
				...ACME_VERSION.review,
				summary: {
					text,
					baseText: ACME_VERSION.review.summary?.baseText ?? null,
					issues: [{ kind: 'bad_span', term: '20 years', months: 100 }],
				},
				blocking: ACME_VERSION.review.blocking + 1,
			},
		};
		mount({}, { ...ACME_RESPONSE, latest: long });
		const card = await screen.findByRole('region', { name: 'Summary' });
		expect(
			within(card).getByText('"20 years" is longer than your time in your roles (about 8 years)'),
		).toBeInTheDocument();
	});

	it('Remove on the summary restores the base summary', async () => {
		const calls = mount({
			'POST /api/versions/31/save': () => ({ ...ACME_VERSION, id: 32, n: 4 }),
		});
		const card = await screen.findByRole('region', { name: 'Summary' });
		await userEvent.click(within(card).getByRole('button', { name: 'Remove' }));
		expect(
			within(card).getByText('Frontend engineer with 8 years building health products.'),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(postedContent(calls)?.summary).toEqual({
			text: 'Frontend engineer with 8 years building health products.',
			factIds: [300],
		});
	});

	it('switching to another job starts fresh', async () => {
		mockRoutes({
			'GET /api/jobs/7': () => ({ id: 7, title: 'Staff Engineer', company: { name: 'Acme' } }),
			'GET /api/jobs/7/resume': () => ACME_RESPONSE,
			'GET /api/jobs/8': () => ({ id: 8, title: 'Designer', company: { name: 'Globex' } }),
			'GET /api/jobs/8/resume': () => empty(),
		});
		const { rerender } = render(
			<MemoryRouter>
				<TailorSheet jobId={7} open onClose={() => {}} />
			</MemoryRouter>,
		);
		await bullet('Built a design system');
		rerender(
			<MemoryRouter>
				<TailorSheet jobId={8} open onClose={() => {}} />
			</MemoryRouter>,
		);
		expect(await screen.findByText('Tailor · Globex, Designer')).toBeInTheDocument();
		expect(await screen.findByRole('button', { name: 'Draft resume' })).toBeInTheDocument();
		expect(screen.queryByText('Built a design system', { exact: false })).toBeNull();
	});
});

describe('the resume header', () => {
	it('shows Approve resume and Versions on the Resume tab only, under the header', async () => {
		mount({
			'GET /api/jobs/7/cover': () => ({
				generating: false,
				error: null,
				noProfile: false,
				latest: null,
				versions: [],
			}),
			'GET /api/pdf/status': () => ({ available: false }),
		});
		await bullet('Built a design system');
		const approve = screen.getByRole('button', { name: 'Approve resume' });
		// In the tab, as on the cover letter, not in the sheet's header.
		expect(screen.getByRole('tabpanel', { name: 'Resume' })).toContainElement(approve);
		await userEvent.click(screen.getByRole('tab', { name: 'Cover letter' }));
		expect(screen.queryByRole('button', { name: 'Approve resume' })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Versions \(/ })).toBeNull();
		expect(screen.queryByText('Ready to approve')).toBeNull();
		await userEvent.click(screen.getByRole('tab', { name: 'Resume' }));
		expect(screen.getByRole('button', { name: 'Approve resume' })).toBeInTheDocument();
	});
});

describe('versions and a new version landing', () => {
	const openV1 = async () => {
		await userEvent.click(await screen.findByRole('button', { name: 'Versions (3)' }));
		const list = screen.getByRole('list', { name: 'Versions' });
		const v1 = within(list).getAllByRole('listitem')[2] as HTMLElement;
		await userEvent.click(within(v1).getByRole('button', { name: 'Open' }));
		await screen.findByRole('button', { name: 'Restore' });
	};

	it('a new version landing closes the old one open read-only and shows the new one', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const V4: VersionView = { ...ACME_VERSION, id: 32, n: 4, cause: 'ai' };
		let state: TailorResponse = ACME_RESPONSE;
		mount({
			'GET /api/jobs/7/resume': () => state,
			'GET /api/versions/29': () => ({ ...ACME_VERSION, id: 29, n: 1 }),
			'POST /api/jobs/7/resume/tailor': () => {
				state = { ...ACME_RESPONSE, generating: true };
				return json(202, { generating: true });
			},
		});
		await bullet('Built a design system');
		await openV1();
		expect(
			screen.getByText('Viewing v1 read-only. Choose Back to approve v3.'),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'More resume actions' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Draft again…' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Draft again' }));
		state = {
			...ACME_RESPONSE,
			latest: V4,
			versions: [{ ...ACME_RESPONSE.versions[0], id: 32, n: 4 }, ...ACME_RESPONSE.versions],
		} as TailorResponse;
		vi.advanceTimersByTime(2000);
		expect(await screen.findByText('v4 is ready')).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
		expect(screen.queryByText(/read-only/)).toBeNull();
		expect(screen.getByText('v4 · AI tailor ·')).toBeInTheDocument();
	});

	it('the latest version in the list says Edit and goes back to it, not read-only', async () => {
		mount();
		await bullet('Built a design system');
		await userEvent.click(screen.getByRole('button', { name: 'Versions (3)' }));
		const list = screen.getByRole('list', { name: 'Versions' });
		const [latest, older] = within(list).getAllByRole('listitem') as HTMLElement[];
		expect(within(older as HTMLElement).getByRole('button', { name: 'Open' })).toBeInTheDocument();
		await userEvent.click(within(latest as HTMLElement).getByRole('button', { name: 'Edit' }));
		expect(screen.queryByRole('list', { name: 'Versions' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
		expect(await bullet('Built a design system')).toBeInTheDocument();
	});
});

describe('an approved resume whose profile changed', () => {
	// No issues, so only the changed profile stands between it and Approve.
	const CLEAN: VersionView = {
		...ACME_VERSION,
		approvedAt: 1,
		profileChanged: true,
		review: { ...ACME_VERSION.review, blocking: 0, roles: [] },
		content: { ...ACME_VERSION.content, roles: [] },
	};

	it('says so and offers Approve again, which lands a new approved version', async () => {
		const calls = mount(
			{
				'POST /api/versions/31/approve': () => ({
					...CLEAN,
					id: 32,
					n: 4,
					approvedAt: 2,
					profileChanged: false,
				}),
			},
			{ ...ACME_RESPONSE, latest: CLEAN },
		);
		expect(
			await screen.findByText('Your profile changed since you approved this'),
		).toBeInTheDocument();
		const again = screen.getByRole('button', { name: 'Approve again' });
		expect(again).toBeEnabled();
		await userEvent.click(again);
		expect(calls.at(-1)?.url).toBe('/api/versions/31/approve');
		expect(await screen.findByText('Approved v4')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Approve resume' })).toBeDisabled();
	});
});

describe('resolving blocked issues', () => {
	it('a blocked bullet says how to fix it and highlights the term', async () => {
		mount();
		const blocked = await bullet('using React and Kubernetes');
		expect(
			within(blocked).getByText(
				'Remove it, take "Kubernetes" out with Edit, or add it to your profile if it\'s true.',
			),
		).toBeInTheDocument();
		expect(blocked.querySelector('mark')).toHaveTextContent('Kubernetes');
		const swap = await bullet('Mapped care-navigation journeys');
		expect(within(swap).getByText('Accept or reject this swap to approve.')).toBeInTheDocument();
	});

	it('the count says what to do, and Show next walks the blocked parts in order', async () => {
		const scrolled: string[] = [];
		const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (
			this: Element,
		) {
			scrolled.push(this.textContent ?? '');
		});
		mount();
		await bullet('using React and Kubernetes');
		expect(screen.getByText('Fix the 2 issues below to approve.')).toBeInTheDocument();
		const next = screen.getByRole('button', { name: 'Show next' });
		await userEvent.click(next);
		await userEvent.click(next);
		await userEvent.click(next);
		expect(scrolled[0]).toContain('Mapped care-navigation journeys');
		expect(scrolled[1]).toContain('using React and Kubernetes');
		expect(scrolled[2]).toContain('Mapped care-navigation journeys');
		spy.mockRestore();
	});

	it('Show next from the versions list goes back to the changes', async () => {
		const spy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
		mount();
		await bullet('Built a design system');
		await userEvent.click(screen.getByRole('button', { name: 'Versions (3)' }));
		expect(screen.getByRole('list', { name: 'Versions' })).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Show next' }));
		await waitFor(() => expect(spy).toHaveBeenCalled());
		expect(screen.queryByRole('list', { name: 'Versions' })).toBeNull();
		spy.mockRestore();
	});

	it('Not a claim, keep it clears the flag, can be undone, and is saved with the version', async () => {
		const calls = mount({
			'POST /api/versions/31/save': (b) => ({
				...ACME_VERSION,
				id: 32,
				n: 4,
				content: (b as { content: TailoredResume }).content,
			}),
		});
		const blocked = await bullet('using React and Kubernetes');
		expect(screen.getByText('2 issues to resolve')).toBeInTheDocument();
		await userEvent.click(within(blocked).getByRole('button', { name: 'Not a claim, keep it' }));
		expect(screen.getByText('1 issue to resolve')).toBeInTheDocument();
		expect(within(blocked).getByText('"Kubernetes" kept as not a claim')).toBeInTheDocument();
		expect(within(blocked).queryByText('"Kubernetes" isn\'t in your profile')).toBeNull();
		await userEvent.click(within(blocked).getByRole('button', { name: 'Undo' }));
		expect(screen.getByText('2 issues to resolve')).toBeInTheDocument();
		await userEvent.click(within(blocked).getByRole('button', { name: 'Not a claim, keep it' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
		expect(postedContent(calls)?.notClaims).toEqual([
			{ text: 'Cut checkout drop-off 30% using React and Kubernetes', term: 'Kubernetes' },
		]);
	});

	it('an edited blocked bullet keeps its issue crossed out until saved', async () => {
		mount();
		const blocked = await bullet('using React and Kubernetes');
		await userEvent.click(within(blocked).getByRole('button', { name: 'Edit' }));
		await userEvent.type(within(blocked).getByRole('textbox', { name: 'Bullet text' }), '!');
		const old = within(blocked).getByText('"Kubernetes" isn\'t in your profile');
		expect(old.closest('s')).not.toBeNull();
		expect(within(blocked).getByText('Edited. Checked again when you save.')).toBeInTheDocument();
	});
});

describe('Preview PDF', () => {
	const APPROVED: VersionView = { ...ACME_VERSION, approvedAt: Date.UTC(2026, 10, 9) };
	const withLatest = (latest: VersionView) => ({ ...ACME_RESPONSE, latest });
	/** The PDF section, under the resume. */
	const openPreview = async () => {
		await bullet('Built a design system');
	};
	const printLink = () =>
		screen.getByRole('link', { name: 'Open print page (opens in a new tab)' });

	it('Preview shows the fallback when unavailable', async () => {
		const calls = mount(
			{
				'GET /api/pdf/status': () => ({ available: false }),
				'POST /api/versions/31/pdf/upload': () => ({
					...APPROVED,
					hasPdf: true,
					pdfSource: 'upload',
				}),
			},
			withLatest(APPROVED),
		);
		await openPreview();
		expect(
			await screen.findByText(
				"PDF service isn't running. Use Print → Save as PDF, then upload it.",
			),
		).toBeInTheDocument();
		expect(printLink()).toHaveAttribute('href', '/api/versions/31/print');
		expect(printLink()).toHaveAttribute('target', '_blank');
		expect(screen.queryByRole('button', { name: 'Make PDF' })).toBeNull();
		// No inline frame: the CSP forbids framing (R20).
		expect(document.querySelector('iframe')).toBeNull();

		const file = new File(['%PDF-1.7'], 'resume.pdf', { type: 'application/pdf' });
		await userEvent.upload(screen.getByLabelText('Upload PDF'), file);
		expect(calls.at(-1)?.url).toBe('/api/versions/31/pdf/upload');
		expect((calls.at(-1)?.body as FormData | undefined)?.get('file')).toBeInstanceOf(File);
		expect(await screen.findByText('Uploaded')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Download PDF' })).toHaveAttribute(
			'href',
			'/api/versions/31/pdf',
		);
	});

	it('Make PDF, then Download PDF, when the service is up', async () => {
		const calls = mount(
			{
				'GET /api/pdf/status': () => ({ available: true }),
				'POST /api/versions/31/pdf': () => ({
					...APPROVED,
					hasPdf: true,
					pdfSource: 'gotenberg',
				}),
			},
			withLatest(APPROVED),
		);
		await openPreview();
		await userEvent.click(await screen.findByRole('button', { name: 'Make PDF' }));
		expect(calls.at(-1)?.url).toBe('/api/versions/31/pdf');
		expect(await screen.findByText('Made by the PDF service')).toBeInTheDocument();
		expect(screen.getByRole('link', { name: 'Download PDF' })).toHaveAttribute(
			'href',
			'/api/versions/31/pdf',
		);
		expect(screen.queryByLabelText('Upload PDF')).toBeNull();
	});

	it('Upload PDF shows it is working until the upload lands', async () => {
		let finish: (v: unknown) => void = () => {};
		mount(
			{
				'GET /api/pdf/status': () => ({ available: false }),
				'POST /api/versions/31/pdf/upload': () =>
					new Promise((r) => {
						finish = r;
					}),
			},
			withLatest(APPROVED),
		);
		await openPreview();
		const file = new File(['%PDF-1.7'], 'resume.pdf', { type: 'application/pdf' });
		await userEvent.upload(await screen.findByLabelText('Upload PDF'), file);
		expect(screen.getByRole('button', { name: 'Uploading…' })).toBeDisabled();
		expect(screen.getByRole('status')).toHaveTextContent('Uploading the PDF…');
		finish({ ...APPROVED, hasPdf: true, pdfSource: 'upload' });
		expect(await screen.findByText('Uploaded')).toBeInTheDocument();
		expect(screen.queryByRole('status')).toBeNull();
	});

	it('Make PDF shows it is working until the PDF is ready', async () => {
		let finish: (v: unknown) => void = () => {};
		mount(
			{
				'GET /api/pdf/status': () => ({ available: true }),
				'POST /api/versions/31/pdf': () =>
					new Promise((r) => {
						finish = r;
					}),
			},
			withLatest(APPROVED),
		);
		await openPreview();
		await userEvent.click(await screen.findByRole('button', { name: 'Make PDF' }));
		const working = screen.getByRole('button', { name: 'Making PDF…' });
		expect(working).toBeDisabled();
		expect(working.querySelector('svg.motion-safe\\:animate-spin')).not.toBeNull();
		expect(screen.getByRole('status')).toHaveTextContent(
			'Making the PDF. This takes a few seconds.',
		);
		finish({ ...APPROVED, hasPdf: true, pdfSource: 'gotenberg' });
		expect(await screen.findByRole('button', { name: 'Make PDF again' })).toBeEnabled();
		expect(screen.queryByText('Making the PDF. This takes a few seconds.')).toBeNull();
	});

	it.each([
		[
			'profile_changed',
			'Your profile changed since this was approved. Approve it again in the Resume tab to make a new PDF.',
		],
		['pdf_sent', 'This version was sent with your application, so its PDF stays as it was sent.'],
	])('a 409 %s on Make PDF says why', async (error, text) => {
		mount(
			{
				'GET /api/pdf/status': () => ({ available: true }),
				'POST /api/versions/31/pdf': () => json(409, { error }),
			},
			withLatest(APPROVED),
		);
		await openPreview();
		await userEvent.click(await screen.findByRole('button', { name: 'Make PDF' }));
		expect(await screen.findByText(text)).toBeInTheDocument();
	});

	it('a 503 on Make PDF falls back to print and upload', async () => {
		mount(
			{
				'GET /api/pdf/status': () => ({ available: true }),
				'POST /api/versions/31/pdf': () => json(503, { error: 'pdf_unavailable' }),
			},
			withLatest(APPROVED),
		);
		await openPreview();
		await userEvent.click(await screen.findByRole('button', { name: 'Make PDF' }));
		expect(
			await screen.findByText(
				"PDF service isn't running. Use Print → Save as PDF, then upload it.",
			),
		).toBeInTheDocument();
		expect(screen.getByLabelText('Upload PDF')).toBeInTheDocument();
	});

	it('an unapproved version asks for approval and offers only the draft print page', async () => {
		mount({ 'GET /api/pdf/status': () => ({ available: true }) });
		await openPreview();
		expect(await screen.findByText('Approve the resume to make a PDF.')).toBeInTheDocument();
		expect(printLink()).toHaveAttribute('href', '/api/versions/31/print');
		expect(screen.queryByRole('button', { name: 'Make PDF' })).toBeNull();
		expect(screen.queryByLabelText('Upload PDF')).toBeNull();
	});
});

describe('TailorSheet: unsaved edits', () => {
	function mountClosable(routes: Record<string, (body: unknown) => unknown> = {}) {
		const onClose = vi.fn();
		mockRoutes({
			'GET /api/jobs/7': () => ({ id: 7, title: 'Staff Engineer', company: { name: 'Acme' } }),
			'GET /api/jobs/7/resume': () => ACME_RESPONSE,
			...routes,
		});
		render(
			<MemoryRouter>
				<TailorSheet jobId={7} open onClose={onClose} />
			</MemoryRouter>,
		);
		return onClose;
	}
	const closeX = () =>
		userEvent.click(screen.getAllByRole('button', { name: 'Close' })[0] as HTMLElement);

	it('X asks before dropping unsaved resume edits, and closes straight away without any', async () => {
		const onClose = mountClosable();
		await bullet('cutting drop-off 18%');
		const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
		await closeX();
		expect(ask).not.toHaveBeenCalled();
		expect(onClose).toHaveBeenCalledTimes(1);
		const reworded = await bullet('cutting drop-off 18%');
		await userEvent.click(within(reworded).getByRole('button', { name: 'Remove' }));
		await closeX();
		expect(ask).toHaveBeenCalledWith('Discard unsaved edits?');
		expect(onClose).toHaveBeenCalledTimes(1);
		ask.mockReturnValue(true);
		await closeX();
		expect(onClose).toHaveBeenCalledTimes(2);
		ask.mockRestore();
	});

	it('X asks before dropping an unsaved cover letter edit', async () => {
		const cover = {
			id: 50,
			kind: 'cover_letter',
			n: 1,
			cause: 'ai',
			restoredFrom: null,
			createdAt: 1,
			approvedAt: null,
			hasPdf: false,
			pdfSource: null,
			content: { opening: 'Hello', proofs: [], close: 'Thanks' },
			review: {
				opening: { text: 'Hello', issues: [], fromJob: [] },
				proofs: [],
				close: { text: 'Thanks', issues: [], fromJob: [] },
				words: 2,
				blocking: 0,
			},
		};
		const onClose = mountClosable({
			'GET /api/jobs/7/cover': () => ({
				generating: false,
				error: null,
				noProfile: false,
				latest: cover,
				versions: [],
			}),
		});
		await userEvent.click(await screen.findByRole('tab', { name: 'Cover letter' }));
		await userEvent.type(await screen.findByRole('textbox', { name: 'Close' }), '!');
		await userEvent.click(screen.getByRole('tab', { name: 'Resume' }));
		const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
		await closeX();
		expect(ask).toHaveBeenCalledWith('Discard unsaved edits?');
		expect(onClose).not.toHaveBeenCalled();
		ask.mockRestore();
	});
});

describe("Use the company's color", () => {
	const withColor = (color: string | null, on = false): TailorResponse => ({
		...ACME_RESPONSE,
		docColor: { company: 'Acme', color, on },
	});
	const colorSwitch = () => screen.findByRole('switch', { name: "Use Acme's color" });

	it('is off by default and says what it accents', async () => {
		mount({}, withColor('#7a005d'));
		const sw = await colorSwitch();
		expect(sw).not.toBeChecked();
		expect(sw).toBeEnabled();
		expect(
			screen.getByText('Accents the section rules, your title and the contact icons.'),
		).toBeInTheDocument();
	});

	it('turning it on PATCHes the job, then reloads the resume and its stale state', async () => {
		// Approved with no issues, so only the stale state shows in the header.
		const approved: VersionView = {
			...ACME_VERSION,
			approvedAt: 1,
			review: { ...ACME_VERSION.review, blocking: 0, roles: [] },
			content: { ...ACME_VERSION.content, roles: [] },
		};
		let res = { ...withColor('#7a005d'), latest: approved };
		const calls = mount({
			'GET /api/jobs/7/resume': () => res,
			'PATCH /api/jobs/7': () => {
				res = {
					...withColor('#7a005d', true),
					latest: { ...approved, profileChanged: true },
				};
				return {};
			},
		});
		const sw = await colorSwitch();
		expect(await screen.findByText('Approved')).toBeInTheDocument();
		const before = resumeGets();
		await userEvent.click(sw);
		expect([...calls]).toEqual([
			{ method: 'PATCH', url: '/api/jobs/7', body: { useCompanyColor: true } },
		]);
		await waitFor(() => expect(sw).toBeChecked());
		expect(resumeGets()).toBe(before + 1);
		expect(
			await screen.findByText('Your profile changed since you approved this'),
		).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Approve again' })).toBeInTheDocument();
	});

	it.each([null, ''])('is disabled with a hint when the company has no color (%j)', async (c) => {
		mount({}, withColor(c));
		expect(await colorSwitch()).toBeDisabled();
		expect(screen.getByText("Set a document color on Acme's card first")).toBeInTheDocument();
	});
});
