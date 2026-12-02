import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BriefContent, BriefResponse } from '../../../shared/brief';
import { json, mockRoutes } from '../../test-api';
import { PrepBriefSheet } from './PrepBrief';

const URL = '/api/interviews/7/brief';

const content: BriefContent = {
	summary: 'Strong on leading a new team; be ready for growth-metrics questions.',
	people: [
		{ name: 'Sam Rivera', contactId: 3, known: true, summary: 'Joined from Shopify last year.' },
		{ name: 'Priya Shah', contactId: null, known: false, summary: '' },
	],
	roleNeeds: ['Lead a new PLG team', 'React and TypeScript'],
	matches: [
		{ requirement: 'Lead a new team', result: 'met', factIds: [11], note: '', downgraded: false },
		{ requirement: 'AdTech', result: 'met', factIds: [12], note: '', downgraded: false },
		{ requirement: 'TypeScript', result: 'met', factIds: [12], note: '', downgraded: false },
		{ requirement: 'Experiments', result: 'partial', factIds: [12], note: '', downgraded: false },
		{ requirement: 'Growth metrics', result: 'gap', factIds: [], note: '', downgraded: false },
	],
	questions: [
		{
			question: 'Tell me about leading through ambiguity.',
			story: 'The 2021 team.',
			factIds: [11],
		},
	],
	askThem: ['What does success look like in 6 months?'],
};

const header: BriefResponse['header'] = {
	company: 'Kestrel Ads',
	logoUrl: null,
	jobTitle: 'Staff Full Stack Engineer',
	round: 2,
	kind: 'technical',
	startsAt: '2026-11-09T15:30:00Z',
	location: 'Zoom',
	timeZone: 'America/New_York',
};

const res = (over: Partial<BriefResponse> = {}): BriefResponse => ({
	header,
	brief: {
		...content,
		createdAt: Date.now() - 2 * 3600_000,
		model: 'claude-opus-5-5',
		modelName: 'claude-opus-5-5',
	},
	stale: false,
	generating: false,
	startedAt: null,
	noProfile: false,
	facts: { 11: 'EM · Example Co · 2021–2023', 12: 'Infillion role' },
	...over,
});

function open(routes: Parameters<typeof mockRoutes>[0]) {
	const calls = mockRoutes(routes);
	render(
		<MemoryRouter>
			<PrepBriefSheet interviewId={7} onClose={() => {}} />
		</MemoryRouter>,
	);
	return calls;
}

const section = (name: RegExp) =>
	screen.getByText(name, { selector: 'summary *' }).closest('details') as HTMLDetailsElement;

afterEach(() => {
	vi.useRealTimers();
});

describe('PrepBriefSheet', () => {
	it('first open with no brief posts once, shows the banner while held, then the brief', async () => {
		let finish: (r: Response) => void = () => {};
		const calls = open({
			[`GET ${URL}`]: () => res({ brief: null }),
			[`POST ${URL}`]: () =>
				new Promise<Response>((r) => {
					finish = r;
				}),
		});
		expect(await screen.findByRole('status')).toHaveTextContent('Writing your prep brief…');
		expect(screen.getByRole('progressbar')).toBeInTheDocument();
		expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
		expect(calls[0]?.body).toEqual({});

		await act(async () => finish(json(200, res())));
		expect(await screen.findByText(content.summary)).toBeInTheDocument();
		expect(screen.getByText('In one line')).toBeInTheDocument();
		expect(screen.queryByRole('progressbar')).toBeNull();
		const match = section(/Your match/);
		expect(match.open).toBe(true);
		expect(within(match).getByText('3 met · 1 partly · 1 gap')).toBeInTheDocument();
		expect(section(/Who you're meeting/).open).toBe(false);
		expect(section(/What the role needs/).open).toBe(false);
		expect(section(/Likely questions/).open).toBe(false);
		expect(section(/Questions to ask them/).open).toBe(false);
		expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
	});

	it('opening with a stored brief does not POST, and shows the header and counts', async () => {
		const calls = open({ [`GET ${URL}`]: () => res() });
		expect(await screen.findByText(content.summary)).toBeInTheDocument();
		expect(calls).toHaveLength(0);
		expect(screen.getByRole('heading', { name: 'Round 2 · Technical' })).toBeInTheDocument();
		expect(screen.getByText(/Kestrel Ads/)).toHaveTextContent('10:30 AM');
		expect(screen.getByText(/Kestrel Ads/)).toHaveTextContent('Zoom');
		expect(within(section(/Who you're meeting/)).getByText('2 people')).toBeInTheDocument();
		expect(within(section(/What the role needs/)).getByText('2 points')).toBeInTheDocument();
		expect(within(section(/Likely questions/)).getByText('1 · with stories')).toBeInTheDocument();
		expect(within(section(/Questions to ask them/)).getByText('1')).toBeInTheDocument();
		expect(screen.getByText(/Made 2 hours ago with claude-opus-5-5/)).toBeInTheDocument();
		expect(screen.queryByText('Made before your latest notes or changes')).toBeNull();
	});

	it('shows every line when the AI repeats one, without React losing track of them', async () => {
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
		const repeated = res();
		if (repeated.brief) {
			repeated.brief.roleNeeds = ['React and TypeScript', 'React and TypeScript'];
			repeated.brief.askThem = ['Who would I work with?', 'Who would I work with?'];
			repeated.brief.questions = [
				{ question: 'Why us?', story: null, factIds: [11, 11] },
				{ question: 'Why us?', story: null, factIds: [] },
			];
		}
		open({ [`GET ${URL}`]: () => repeated });
		expect(await screen.findByText(content.summary)).toBeInTheDocument();
		expect(
			within(section(/What the role needs/)).getAllByText('React and TypeScript'),
		).toHaveLength(2);
		expect(
			within(section(/Questions to ask them/)).getAllByText('Who would I work with?'),
		).toHaveLength(2);
		expect(within(section(/Likely questions/)).getAllByText(/Why us\?/)).toHaveLength(2);
		const sameKey = errors.mock.calls.filter((c) => String(c[0]).includes('same key'));
		expect(sameKey).toEqual([]);
	});

	it("counts the wait from the server's start when another request is writing it", async () => {
		open({
			[`GET ${URL}`]: () => res({ brief: null, generating: true, startedAt: Date.now() - 40_000 }),
		});
		expect(await screen.findByRole('status')).toHaveTextContent('Writing your prep brief…');
		expect(screen.getByText(/^(4\d) s$/)).toBeInTheDocument();
	});

	it('links an http(s) meeting location, and shows any other as text', async () => {
		const link = 'https://zoom.example/j/123';
		open({ [`GET ${URL}`]: () => res({ header: { ...header, location: link } }) });
		expect(await screen.findByRole('link', { name: link })).toHaveAttribute('href', link);
		cleanup();
		open({
			[`GET ${URL}`]: () => res({ header: { ...header, location: 'javascript:alert(1)' } }),
		});
		expect(await screen.findByText(/javascript:alert\(1\)/)).toBeInTheDocument();
		expect(screen.queryByRole('link', { name: /javascript/ })).toBeNull();
	});

	it('a long meeting link wraps inside the sheet instead of widening it', async () => {
		const link = `https://us02web.zoom.us/j/81234567890?pwd=${'a'.repeat(40)}`;
		open({ [`GET ${URL}`]: () => res({ header: { ...header, location: link } }) });
		const a = await screen.findByRole('link', { name: link });
		expect(a.closest('p')).toHaveClass('[overflow-wrap:anywhere]');
	});

	it('names the model by its friendly name when there is one', async () => {
		open({
			[`GET ${URL}`]: () =>
				res({
					brief: {
						...content,
						createdAt: Date.now() - 2 * 3600_000,
						model: 'claude-opus-5-5',
						modelName: 'Claude Opus 5.5',
					},
				}),
		});
		expect(await screen.findByText('Made 2 hours ago with Claude Opus 5.5')).toBeInTheDocument();
	});

	it('leaves out the one-line box when there is no line to show', async () => {
		open({
			[`GET ${URL}`]: () =>
				res({
					brief: {
						...content,
						summary: '',
						createdAt: Date.now(),
						model: 'm',
						modelName: 'm',
					},
				}),
		});
		await screen.findByText(/Your match/);
		expect(screen.queryByText('In one line')).toBeNull();
	});

	it('a stale brief says so, and Regenerate POSTs', async () => {
		const calls = open({
			[`GET ${URL}`]: () => res({ stale: true }),
			[`POST ${URL}`]: () => res(),
		});
		expect(await screen.findByText('Made before your latest notes or changes')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
		expect(calls).toEqual([{ method: 'POST', url: URL, body: {} }]);
		expect(await screen.findByRole('button', { name: 'Regenerate' })).toBeEnabled();
		expect(screen.queryByText('Made before your latest notes or changes')).toBeNull();
	});

	it('without a profile, Your match and the stories point to the profile', async () => {
		open({
			[`GET ${URL}`]: () =>
				res({
					noProfile: true,
					facts: {},
					brief: {
						...content,
						matches: [],
						questions: [{ question: 'Why this team?', story: null, factIds: [] }],
						createdAt: Date.now(),
						model: 'claude-opus-5-5',
						modelName: 'claude-opus-5-5',
					},
				}),
		});
		await screen.findByText(content.summary);
		const links = screen.getAllByRole('link', { name: 'Import your profile to see matches' });
		expect(links).toHaveLength(2);
		expect(links[0]).toHaveAttribute('href', '/profile');
		expect(within(section(/Your match/)).getByRole('link')).toBeInTheDocument();
	});

	it('a gap says to prepare an honest answer, and a met match shows its fact chip', async () => {
		open({ [`GET ${URL}`]: () => res() });
		await screen.findByText(content.summary);
		const match = section(/Your match/);
		const gap = within(match).getByText('Growth metrics').closest('li') as HTMLElement;
		expect(gap).toHaveTextContent('No fact in your profile. Prepare an honest answer.');
		expect(within(gap).getByText('gap')).toBeInTheDocument();
		const met = within(match).getByText('Lead a new team').closest('li') as HTMLElement;
		expect(within(met).getByText('met')).toBeInTheDocument();
		expect(within(met).getByText('EM · Example Co · 2021–2023')).toBeInTheDocument();
		const story = within(section(/Likely questions/)).getByText(/The 2021 team/);
		expect(story.closest('li')).toHaveTextContent('EM · Example Co · 2021–2023');
	});

	it('an unknown non-contact gets the copy and is added only after confirming', async () => {
		let gets = 0;
		let added = false;
		// After the save, GET rebuilds people from contacts: Priya is a known contact, no summary yet.
		const currentPeople = () =>
			added
				? [content.people[0], { name: 'Priya Shah', contactId: 20, known: true, summary: '' }]
				: content.people;
		const calls = open({
			[`GET ${URL}`]: () => {
				gets++;
				return res({
					brief: {
						...content,
						people: currentPeople() as BriefContent['people'],
						createdAt: Date.now(),
						model: 'm',
						modelName: 'm',
					},
				});
			},
			'POST /api/interviews/7/bio': () => {
				added = true;
				return { id: 20, name: 'Priya Shah' };
			},
		});
		await screen.findByText(content.summary);
		const people = section(/Who you're meeting/);
		await userEvent.click(within(people).getByText("Who you're meeting"));
		const priya = within(people).getByText('Priya Shah').closest('li') as HTMLElement;
		expect(priya).toHaveTextContent(
			"Nothing known yet. The app doesn't look people up online. Add notes or paste their bio.",
		);
		await userEvent.type(within(priya).getByRole('textbox'), 'VP Eng, ex-Shopify.');
		await userEvent.click(within(priya).getByRole('button', { name: 'Add as a contact' }));
		expect(priya).toHaveTextContent(
			'Add Priya Shah as a contact, linked to this job as interviewer?',
		);
		expect(calls).toHaveLength(0);
		const before = gets;
		await userEvent.click(within(priya).getByRole('button', { name: 'Confirm' }));
		expect(calls).toEqual([
			{
				method: 'POST',
				url: '/api/interviews/7/bio',
				body: { name: 'Priya Shah', bio: 'VP Eng, ex-Shopify.' },
			},
		]);
		await vi.waitFor(() => expect(gets).toBe(before + 1));
		const after = within(section(/Who you're meeting/))
			.getByText('Priya Shah')
			.closest('li');
		expect(after).toHaveTextContent("Saved to Priya Shah's notes. Regenerate to use it.");
		expect(screen.queryByRole('button', { name: 'Add as a contact' })).toBeNull();
		expect(screen.queryByRole('textbox')).toBeNull();
	});

	it('a known contact with no summary and nothing saved is not told a save happened', async () => {
		open({
			[`GET ${URL}`]: () =>
				res({
					brief: {
						...content,
						people: [{ name: 'Sam Rivera', contactId: 3, known: true, summary: '' }],
						createdAt: Date.now(),
						model: 'm',
						modelName: 'm',
					},
				}),
		});
		await screen.findByText(content.summary);
		const people = section(/Who you're meeting/);
		await userEvent.click(within(people).getByText("Who you're meeting"));
		expect(
			within(people).getByText('Nothing summarised yet. Regenerate to include their notes.'),
		).toBeInTheDocument();
		expect(within(people).queryByText(/Saved to/)).toBeNull();
		expect(within(people).queryByRole('button', { name: 'Add as a contact' })).toBeNull();
	});

	it('a full contact note shows a friendly message', async () => {
		const calls = open({
			[`GET ${URL}`]: () =>
				res({
					brief: {
						...content,
						people: [{ name: 'Sam Rivera', contactId: 3, known: false, summary: '' }],
						createdAt: Date.now(),
						model: 'm',
						modelName: 'm',
					},
				}),
			'POST /api/interviews/7/bio': () => json(400, { error: 'notes_too_long' }),
		});
		await screen.findByText(content.summary);
		const people = section(/Who you're meeting/);
		await userEvent.click(within(people).getByText("Who you're meeting"));
		await userEvent.type(within(people).getByRole('textbox'), 'Bio');
		await userEvent.click(within(people).getByRole('button', { name: 'Save to their notes' }));
		expect(calls[0]?.body).toEqual({ contactId: 3, bio: 'Bio' });
		expect(await within(people).findByRole('alert')).toHaveTextContent(
			'Their notes are full. Shorten the bio or edit their notes first.',
		);
	});

	it("a contact's saved bio shows the new summary once regenerated", async () => {
		let summary = '';
		const brief = () =>
			res({
				brief: {
					...content,
					people: [{ name: 'Sam Rivera', contactId: 3, known: !!summary, summary }],
					createdAt: Date.now(),
					model: 'm',
					modelName: 'm',
				},
			});
		open({
			[`GET ${URL}`]: brief,
			'POST /api/interviews/7/bio': () => ({ id: 3, name: 'Sam Rivera' }),
			[`POST ${URL}`]: () => {
				summary = 'Leads the PLG team.';
				return brief();
			},
		});
		await screen.findByText(content.summary);
		const people = section(/Who you're meeting/);
		await userEvent.click(within(people).getByText("Who you're meeting"));
		await userEvent.type(within(people).getByRole('textbox'), 'Bio');
		await userEvent.click(within(people).getByRole('button', { name: 'Save to their notes' }));
		expect(
			await within(people).findByText("Saved to Sam Rivera's notes. Regenerate to use it."),
		).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
		expect(await within(people).findByText('Leads the PLG team.')).toBeInTheDocument();
		expect(within(people).queryByText(/Regenerate to use it/)).toBeNull();
	});

	it('while another request is writing it, shows the banner and polls every 5 seconds', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let gets = 0;
		const calls = open({
			[`GET ${URL}`]: () => {
				gets++;
				return gets < 3 ? res({ brief: null, generating: true }) : res();
			},
		});
		expect(await screen.findByRole('status')).toHaveTextContent('Writing your prep brief…');
		expect(gets).toBe(1);
		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(gets).toBe(2);
		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(await screen.findByText(content.summary)).toBeInTheDocument();
		expect(gets).toBe(3);
		await act(() => vi.advanceTimersByTimeAsync(10_000));
		expect(gets).toBe(3);
		expect(calls).toHaveLength(0);
	});

	it('a 409 on POST means it is already being written: banner, then poll', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let gets = 0;
		open({
			[`GET ${URL}`]: () => {
				gets++;
				return gets === 1 ? res({ brief: null }) : res();
			},
			[`POST ${URL}`]: () => json(409, { error: 'conflict' }),
		});
		expect(await screen.findByRole('status')).toHaveTextContent('Writing your prep brief…');
		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(await screen.findByText(content.summary)).toBeInTheDocument();
	});

	it('a missing key shows the AI error with a Settings link', async () => {
		open({
			[`GET ${URL}`]: () => res({ brief: null }),
			[`POST ${URL}`]: () => json(409, { error: 'ai_no_key', provider: 'anthropic' }),
		});
		const link = await screen.findByRole('link', { name: /Add your .* key in Settings/ });
		expect(link).toHaveAttribute('href', '/settings/ai');
		expect(screen.queryByRole('progressbar')).toBeNull();
	});

	it('a failed write offers a button that writes it again', async () => {
		let posts = 0;
		const calls = open({
			[`GET ${URL}`]: () => res({ brief: null }),
			[`POST ${URL}`]: () => (++posts === 1 ? json(502, { error: 'ai_unavailable' }) : res()),
		});
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't write the brief.");
		await userEvent.click(screen.getByRole('button', { name: 'Write the brief' }));
		expect(await screen.findByText(content.summary)).toBeInTheDocument();
		expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2);
		expect(screen.queryByRole('button', { name: 'Write the brief' })).toBeNull();
	});

	it('a poll that ends with no brief says so and offers to write it', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let gets = 0;
		open({
			[`GET ${URL}`]: () => {
				gets++;
				return res({ brief: null, generating: gets === 1 });
			},
		});
		expect(await screen.findByRole('status')).toHaveTextContent('Writing your prep brief…');
		await act(() => vi.advanceTimersByTimeAsync(5000));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"The brief wasn't written. Try again.",
		);
		expect(screen.getByRole('button', { name: 'Write the brief' })).toBeEnabled();
		expect(screen.queryByRole('progressbar')).toBeNull();
	});

	it('a failed load offers Try again', async () => {
		let gets = 0;
		open({ [`GET ${URL}`]: () => (++gets === 1 ? json(500, { error: 'x' }) : res()) });
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this brief.");
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText(content.summary)).toBeInTheDocument();
	});

	it('Regenerate is disabled while the brief is being written', async () => {
		let finish: (r: Response) => void = () => {};
		const calls = open({
			[`GET ${URL}`]: () => res({ stale: true }),
			[`POST ${URL}`]: () =>
				new Promise<Response>((r) => {
					finish = r;
				}),
		});
		const regen = await screen.findByRole('button', { name: 'Regenerate' });
		await userEvent.click(regen);
		expect(await screen.findByRole('status')).toHaveTextContent('Writing your prep brief…');
		expect(regen).toBeDisabled();
		await userEvent.click(regen);
		expect(calls).toHaveLength(1);
		await act(async () => finish(json(200, res())));
		expect(regen).toBeEnabled();
	});
});
