import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AI_DEFAULTS, DEFAULT_OLLAMA_URL } from '../../shared/ai';
import type { Settings as SettingsBody, StatusRow } from '../../shared/api';
import { googleSettings } from '../../shared/google';
import { dataSettings, notifySettings } from '../../shared/notify';

import { DolProvider, useDol } from '../lib/dol';
import { ThemeProvider } from '../lib/theme';
import { json, mockRoutes, openTaskRow } from '../test-api';
import { Settings } from './Settings';

const st = (id: number, label: string, role: string | null, extra: Partial<StatusRow> = {}) => ({
	id,
	label,
	role,
	position: id - 1,
	isEnd: false,
	hidden: false,
	...extra,
});

const settings: SettingsBody = {
	theme: 'dark',
	pipeline: { startStatusId: null, closedQuiet: 'last_contact' },
	dol: {
		enabled: true,
		required: 3,
		timeZone: 'America/New_York',
		idKind: 'none',
		laidOffOn: null,
	},
	ai: { tasks: AI_DEFAULTS, ollamaBaseUrl: DEFAULT_OLLAMA_URL },
	contact: {
		firstName: 'Renée',
		lastName: 'Ellis',
		name: '',
		location: '',
		email: '',
		website: '',
		websiteUrl: '',
		linkedin: '',
		linkedinUrl: '',
	},
	answers: { workAuthorization: '', salary: '', startDate: '', relocation: '' },
	google: googleSettings.parse({}),
	notify: notifySettings.parse({}),
	data: dataSettings.parse({}),
	matches: { paused: false },
};

function Nav() {
	return <p data-testid="nav-dol">{String(useDol().enabled)}</p>;
}

function setup(
	path: string,
	routes: Record<string, (body: unknown) => unknown> = {},
	shared: SettingsBody = settings,
) {
	let statuses = [st(1, 'Saved', 'saved'), st(2, 'Applied', 'applied'), st(3, 'Phone call', null)];
	let ssnSet = false;
	const calls = mockRoutes({
		'GET /api/statuses': () => ({ statuses }),
		'PUT /api/statuses/order': (body) => {
			const ids = (body as { ids: number[] }).ids;
			statuses = ids.map((id, position) => ({
				...(statuses.find((s) => s.id === id) as StatusRow),
				position,
			}));
			return { statuses };
		},
		'GET /api/settings': () => shared,
		'PUT /api/settings': (body) => ({ ...shared, ...(body as object) }),
		'GET /api/settings/secrets': () => ({
			secrets: [
				{ name: 'dol_nys_id', set: false, readable: false },
				{ name: 'dol_ssn_last4', set: ssnSet, readable: ssnSet },
			],
		}),
		'PUT /api/settings/secrets/dol_ssn_last4': () => {
			ssnSet = true;
			return json(204, null);
		},
		...routes,
	});
	render(
		<ThemeProvider>
			<MemoryRouter initialEntries={[path]}>
				<DolProvider>
					<Nav />
					<Routes>
						<Route path="/settings/:section?" element={<Settings />} />
					</Routes>
				</DolProvider>
			</MemoryRouter>
		</ThemeProvider>,
	);
	return calls;
}

describe('Settings: frame', () => {
	it('/settings shows General with theme and log out; the side menu lists every section', async () => {
		setup('/settings');
		const nav = screen.getByRole('navigation', { name: 'Settings' });
		expect(
			within(nav)
				.getAllByRole('link')
				.map((l) => l.textContent),
		).toEqual([
			'General',
			'AI',
			'Pipeline statuses',
			'DOL',
			'Standard answers',
			'Google',
			'Matches',
			'Notifications',
			'Data',
		]);
		expect(screen.getByRole('radio', { name: 'Light' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument();
		expect(screen.queryByRole('heading', { name: 'Provider keys' })).toBeNull();
	});

	it('names the theme control once: the visible row label is hidden from screen readers', () => {
		setup('/settings');
		expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument();
		const visible = screen.getAllByText('Theme');
		expect(visible).toHaveLength(1);
		expect(visible[0]?.closest('[aria-hidden="true"]')).not.toBeNull();
	});

	it('General shows the version and the commit the build came from', async () => {
		setup('/settings', { 'GET /api/version': () => ({ version: '0.2.0', commit: 'a6e23e2' }) });
		expect(await screen.findByText('a6e23e2')).toBeInTheDocument();
		expect(screen.getByText(/^0\.2\.0/)).toBeInTheDocument();
	});

	it('General says when the build has no commit', async () => {
		setup('/settings', { 'GET /api/version': () => ({ version: '0.2.0', commit: null }) });
		expect(await screen.findByText(/not a Docker build/)).toBeInTheDocument();
	});

	it('General says when the version fails to load', async () => {
		setup('/settings', { 'GET /api/version': () => json(500, { error: 'x' }) });
		expect(await screen.findByText("Couldn't load")).toBeInTheDocument();
	});

	it('redirects an unknown section to General', async () => {
		setup('/settings/nope');
		expect(await screen.findByRole('button', { name: 'Log out' })).toBeInTheDocument();
	});

	it('shows a Standard answers section at /settings/answers', async () => {
		setup('/settings/answers');
		const region = await screen.findByRole('region', { name: 'Standard answers' });
		expect(within(region).getByLabelText('Work authorization')).toBeInTheDocument();
		expect(within(region).getByLabelText('Relocation')).toBeInTheDocument();
	});

	it('/settings also lists every section for phones, each linking to its own page', () => {
		setup('/settings');
		const list = screen.getByRole('navigation', { name: 'Settings sections' });
		const links = within(list).getAllByRole('link');
		expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
			['General', '/settings/general'],
			['AI', '/settings/ai'],
			['Pipeline statuses', '/settings/statuses'],
			['DOL', '/settings/dol'],
			['Standard answers', '/settings/answers'],
			['Google', '/settings/google'],
			['Matches', '/settings/matches'],
			['Notifications', '/settings/notifications'],
			['Data', '/settings/data'],
		]);
	});

	it('a section page has a back link to the list instead, and shows General at /settings/general', async () => {
		setup('/settings/general');
		expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
		expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
		expect(screen.getByRole('button', { name: 'Log out' })).toBeInTheDocument();
	});

	it('the back link also asks before leaving AI with unsaved changes', async () => {
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
		setup('/settings/ai');
		await openTaskRow('Company details');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		await userEvent.click(screen.getByRole('link', { name: 'Settings' }));
		expect(confirm).toHaveBeenCalledWith('Discard unsaved AI changes?');
		expect(screen.getByRole('heading', { name: 'Models per task' })).toBeInTheDocument();
	});

	it('shows the AI section at /settings/ai', async () => {
		setup('/settings/ai');
		expect(await screen.findByRole('heading', { name: 'AI' })).toBeInTheDocument();
	});

	it('asks before leaving AI with unsaved changes, and stays when cancelled', async () => {
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
		setup('/settings/ai');
		await openTaskRow('Company details');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		await userEvent.click(screen.getByRole('link', { name: 'DOL' }));
		expect(confirm).toHaveBeenCalledWith('Discard unsaved AI changes?');
		expect(screen.getByRole('heading', { name: 'Models per task' })).toBeInTheDocument();
	});

	it('asks before leaving Standard answers with unsaved changes, and not once they are saved', async () => {
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
		setup('/settings/answers');
		await userEvent.type(await screen.findByLabelText('Salary expectations'), '$150k');
		await userEvent.click(screen.getByRole('link', { name: 'DOL' }));
		expect(confirm).toHaveBeenCalledWith('Discard unsaved standard answers?');
		expect(screen.getByLabelText('Salary expectations')).toHaveValue('$150k');
		confirm.mockClear();
		await userEvent.click(screen.getByRole('button', { name: 'Save standard answers' }));
		await screen.findByText('Standard answers saved.');
		await userEvent.click(screen.getByRole('link', { name: 'DOL' }));
		expect(confirm).not.toHaveBeenCalled();
		expect(await screen.findByRole('region', { name: 'DOL' })).toBeInTheDocument();
	});

	it('leaves AI without asking while its Save is in flight', async () => {
		const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
		setup('/settings/ai', { 'PUT /api/settings': () => new Promise(() => {}) });
		await openTaskRow('Company details');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await userEvent.click(screen.getByRole('link', { name: 'DOL' }));
		expect(confirm).not.toHaveBeenCalled();
		expect(await screen.findByRole('region', { name: 'DOL' })).toBeInTheDocument();
	});

	it('leaves AI without asking when nothing is unsaved', async () => {
		const confirm = vi.spyOn(window, 'confirm');
		setup('/settings/ai');
		await screen.findByRole('button', { name: 'Company details' });
		await userEvent.click(screen.getByRole('link', { name: 'DOL' }));
		expect(confirm).not.toHaveBeenCalled();
		expect(await screen.findByRole('region', { name: 'DOL' })).toBeInTheDocument();
	});
});

describe('Settings: statuses', () => {
	it('status editor up/down sends a full permutation', async () => {
		const calls = setup('/settings/statuses');
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await userEvent.click(await within(region).findByRole('button', { name: 'Move Applied up' }));
		await vi.waitFor(() =>
			expect(calls).toEqual([
				{ method: 'PUT', url: '/api/statuses/order', body: { ids: [2, 1, 3] } },
			]),
		);
		const names = within(region)
			.getAllByRole('textbox', { name: /^Name of / })
			.map((i) => (i as HTMLInputElement).value);
		expect(names).toEqual(['Applied', 'Saved', 'Phone call']);
		expect(within(region).getByRole('button', { name: 'Move Applied up' })).toBeDisabled();
		await userEvent.click(within(region).getByRole('button', { name: 'Move Applied down' }));
		await vi.waitFor(() =>
			expect(calls.at(-1)).toEqual({
				method: 'PUT',
				url: '/api/statuses/order',
				body: { ids: [1, 2, 3] },
			}),
		);
	});

	it('two quick moves while the first is saving send one order, not two that undo each other', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const calls = setup('/settings/statuses', {
			'PUT /api/statuses/order': async () => {
				await held;
				return {};
			},
		});
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		const up = await within(region).findByRole('button', { name: 'Move Phone call up' });
		fireEvent.click(up);
		fireEvent.click(within(region).getByRole('button', { name: 'Move Phone call up' }));
		expect(within(region).getByRole('button', { name: 'Move Phone call up' })).toBeDisabled();
		release();
		await vi.waitFor(() =>
			expect(within(region).getByRole('button', { name: 'Move Phone call up' })).toBeEnabled(),
		);
		expect(calls).toEqual([
			{ method: 'PUT', url: '/api/statuses/order', body: { ids: [1, 3, 2] } },
		]);
	});

	it('Closed jobs show: defaults to days quiet, and saving Nothing sends only that choice', async () => {
		let saved = settings;
		const calls = setup('/settings/statuses', {
			'GET /api/settings': () => saved,
			'PUT /api/settings': (body) => {
				const pipeline = (body as Pick<SettingsBody, 'pipeline'>).pipeline;
				saved = { ...saved, pipeline: { ...saved.pipeline, ...pipeline } };
				return saved;
			},
		});
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		const select = await within(region).findByLabelText('Closed jobs show');
		expect(select).toHaveValue('last_contact');
		expect(
			within(select).getByRole('option', { name: 'Days quiet (since last contact)' }),
		).toBeInTheDocument();
		expect(within(select).getByRole('option', { name: 'Days since closed' })).toBeInTheDocument();
		await userEvent.selectOptions(select, 'Nothing');
		await vi.waitFor(() =>
			expect(calls.at(-1)).toEqual({
				method: 'PUT',
				url: '/api/settings',
				body: { pipeline: { closedQuiet: 'off' } },
			}),
		);
		expect(select).toHaveValue('off');
	});

	it('a double-submitted Add status posts once', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const calls = setup('/settings/statuses', {
			'POST /api/statuses': async () => {
				await held;
				return json(201, {});
			},
		});
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await userEvent.type(within(region).getByLabelText('New status'), 'Take-home');
		const add = within(region).getByRole('button', { name: 'Add status' });
		fireEvent.click(add);
		fireEvent.click(add);
		release();
		await vi.waitFor(() => expect(within(region).getByLabelText('New status')).toHaveValue(''));
		expect(calls.filter((c) => c.url === '/api/statuses')).toHaveLength(1);
	});

	it('a failed Add status keeps the typed name', async () => {
		setup('/settings/statuses', {
			'POST /api/statuses': () => json(500, { error: 'boom' }),
		});
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await userEvent.type(within(region).getByLabelText('New status'), 'Take-home');
		await userEvent.click(within(region).getByRole('button', { name: 'Add status' }));
		expect(await within(region).findByRole('alert')).toHaveTextContent("Couldn't add that status.");
		expect(within(region).getByLabelText('New status')).toHaveValue('Take-home');
	});

	it("delete shows the server's 409 message", async () => {
		setup('/settings/statuses', {
			'DELETE /api/statuses/3': () => json(409, { error: 'status_in_use' }),
		});
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await userEvent.click(await within(region).findByRole('button', { name: 'Delete Phone call' }));
		expect(await within(region).findByRole('alert')).toHaveTextContent(
			/Some jobs are in Phone call, or new jobs start there/,
		);
	});

	it('offers "New jobs start here" only on visible, non-end statuses other than Applied', async () => {
		setup('/settings/statuses', {
			'GET /api/statuses': () => ({
				statuses: [
					st(1, 'Saved', 'saved'),
					st(2, 'Applied', 'applied'),
					st(3, 'Phone call', null),
					st(4, 'Rejected', 'rejected', { isEnd: true }),
					st(5, 'Parked', null, { hidden: true }),
				],
			}),
			// Chosen before Parked was hidden: new jobs now start in Saved instead.
			'GET /api/settings': () => ({ ...settings, pipeline: { startStatusId: 5 } }),
		});
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await within(region).findByRole('textbox', { name: 'Name of Parked' });
		const radioOf = (label: string) => {
			const row = within(region)
				.getByRole('textbox', { name: `Name of ${label}` })
				.closest('li');
			return within(row as HTMLElement).queryByRole('radio', { name: 'New jobs start here' });
		};
		expect(radioOf('Saved')).toBeChecked();
		expect(radioOf('Phone call')).not.toBeChecked();
		expect(radioOf('Applied')).toBeNull();
		expect(radioOf('Rejected')).toBeNull();
		expect(radioOf('Parked')).toBeNull();
	});

	it('built-in statuses offer hide, not delete', async () => {
		setup('/settings/statuses');
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await within(region).findByRole('button', { name: 'Delete Phone call' });
		expect(within(region).queryByRole('button', { name: 'Delete Saved' })).toBeNull();
		expect(within(region).queryByRole('button', { name: 'Delete Applied' })).toBeNull();
	});
});

describe('Settings: DOL', () => {
	it('ID input posts to secrets and never renders the value', async () => {
		const calls = setup('/settings/dol');
		const region = await screen.findByRole('region', { name: 'DOL' });
		await userEvent.selectOptions(
			await within(region).findByLabelText('ID on the form'),
			'ssn_last4',
		);
		expect(within(region).getByText('Not set')).toBeInTheDocument();
		const id = within(region).getByLabelText('SSN last 4');
		expect(id).toHaveValue('');
		await userEvent.type(id, '1234');
		await userEvent.click(within(region).getByRole('button', { name: 'Save DOL settings' }));

		expect(await within(region).findByText('Saved')).toBeInTheDocument();
		expect(id).toHaveValue('');
		expect(document.body.textContent).not.toContain('1234');
		expect(calls).toEqual([
			{
				method: 'PUT',
				url: '/api/settings',
				body: { dol: { ...settings.dol, idKind: 'ssn_last4' } },
			},
			{ method: 'PUT', url: '/api/settings/secrets/dol_ssn_last4', body: { value: '1234' } },
		]);
	});

	it('rejects an ID the WS5 could not print, without saving anything', async () => {
		const calls = setup('/settings/dol');
		const region = await screen.findByRole('region', { name: 'DOL' });
		await userEvent.selectOptions(
			await within(region).findByLabelText('ID on the form'),
			'ssn_last4',
		);
		await userEvent.type(within(region).getByLabelText('SSN last 4'), '12a4');
		await userEvent.click(within(region).getByRole('button', { name: 'Save DOL settings' }));
		expect(await within(region).findByRole('alert')).toHaveTextContent('Enter exactly 4 digits.');
		expect(calls).toEqual([]);
	});

	it('saves the whole DOL object so unchanged fields keep their values', async () => {
		const calls = setup('/settings/dol');
		const region = await screen.findByRole('region', { name: 'DOL' });
		const required = await within(region).findByLabelText('Activities required per week');
		await userEvent.clear(required);
		await userEvent.type(required, '4');
		await userEvent.click(within(region).getByRole('button', { name: 'Save DOL settings' }));
		await vi.waitFor(() =>
			expect(calls).toEqual([
				{ method: 'PUT', url: '/api/settings', body: { dol: { ...settings.dol, required: 4 } } },
			]),
		);
	});

	it('Laid off on saves the date and clearing it saves null', async () => {
		const calls = setup('/settings/dol');
		const region = await screen.findByRole('region', { name: 'DOL' });
		const input = await within(region).findByLabelText('Laid off on');
		await userEvent.type(input, '2026-09-01');
		await userEvent.click(within(region).getByRole('button', { name: 'Save DOL settings' }));
		await vi.waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toEqual({ dol: { ...settings.dol, laidOffOn: '2026-09-01' } });
		await userEvent.clear(input);
		await userEvent.click(within(region).getByRole('button', { name: 'Save DOL settings' }));
		await vi.waitFor(() => expect(calls).toHaveLength(2));
		expect(calls[1]?.body).toEqual({ dol: { ...settings.dol, laidOffOn: null } });
	});
});

describe('Settings: the name lives in Profile', () => {
	it('Settings → DOL has no name fields, and says the WS5 name comes from Profile', async () => {
		setup('/settings/dol');
		const region = await screen.findByRole('region', { name: 'DOL' });
		expect(await within(region).findByLabelText('Laid off on')).toBeInTheDocument();
		expect(within(region).queryByLabelText('First name')).toBeNull();
		expect(within(region).queryByLabelText('Last name')).toBeNull();
		expect(
			within(region).getByText(/prints your name from Profile → Contact details/),
		).toBeInTheDocument();
	});
});

describe('Settings: DOL switch', () => {
	const off: SettingsBody = { ...settings, dol: { ...settings.dol, enabled: false } };
	const hidden = ['Activities required per week', 'Laid off on', 'ID on the form'];

	it('while off shows only the switch, time zone and the note', async () => {
		setup('/settings/dol', {}, off);
		const region = await screen.findByRole('region', { name: 'DOL' });
		expect(
			await within(region).findByRole('switch', { name: 'Track NY DOL work search' }),
		).not.toBeChecked();
		expect(
			within(region).getByText(
				'For New York unemployment claims: log the three work search activities a week and fill the WS 5.',
			),
		).toBeInTheDocument();
		expect(within(region).getByLabelText('Time zone')).toBeInTheDocument();
		expect(within(region).queryByLabelText('Week starts on')).not.toBeInTheDocument();
		expect(
			within(region).getByText(
				'The time zone applies to the whole app. Weeks run Monday to Sunday, as NY DOL weeks do.',
			),
		).toBeInTheDocument();
		for (const l of hidden) expect(within(region).queryByLabelText(l)).toBeNull();
	});

	it('while on shows every field', async () => {
		setup('/settings/dol');
		const region = await screen.findByRole('region', { name: 'DOL' });
		expect(
			await within(region).findByRole('switch', { name: 'Track NY DOL work search' }),
		).toBeChecked();
		for (const l of [...hidden, 'Time zone'])
			expect(within(region).getByLabelText(l)).toBeInTheDocument();
		expect(
			within(region).getByText(
				'The time zone applies to the whole app. Weeks run Monday to Sunday, as NY DOL weeks do.',
			),
		).toBeInTheDocument();
		expect(within(region).getByText(/The WS5 prints your name from Profile/)).toBeInTheDocument();
	});

	it('saving while off keeps enabled and the hidden fields', async () => {
		const calls = setup('/settings/dol', {}, off);
		const region = await screen.findByRole('region', { name: 'DOL' });
		await userEvent.selectOptions(
			await within(region).findByLabelText('Time zone'),
			'America/Chicago',
		);
		await userEvent.click(within(region).getByRole('button', { name: 'Save DOL settings' }));
		await within(region).findByRole('status');
		expect(calls[0]?.body).toEqual({ dol: { ...off.dol, timeZone: 'America/Chicago' } });
	});

	it('turning it on saves enabled: true at once and updates the nav', async () => {
		const calls = setup('/settings/dol', {}, off);
		const region = await screen.findByRole('region', { name: 'DOL' });
		await userEvent.click(
			await within(region).findByRole('switch', { name: 'Track NY DOL work search' }),
		);
		await waitFor(() => expect(screen.getByTestId('nav-dol')).toHaveTextContent('true'));
		expect(calls[0]).toMatchObject({
			method: 'PUT',
			url: '/api/settings',
			body: { dol: { enabled: true } },
		});
		expect(await within(region).findByLabelText('Laid off on')).toBeInTheDocument();
	});

	it('flipping the switch sends only the switch, not unsaved edits', async () => {
		const calls = setup('/settings/dol', {}, off);
		const region = await screen.findByRole('region', { name: 'DOL' });
		await userEvent.selectOptions(
			await within(region).findByLabelText('Time zone'),
			'America/Chicago',
		);
		await userEvent.click(within(region).getByRole('switch', { name: 'Track NY DOL work search' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]?.body).toEqual({ dol: { enabled: true } });
		expect(within(region).getByLabelText('Time zone')).toHaveValue('America/Chicago');
		expect(within(region).getByRole('switch')).toHaveAccessibleDescription(
			/work search activities/,
		);
	});
});

describe('Settings respond at once and confirm', () => {
	/** A route that answers only when `release` is called. */
	function held(answer: () => unknown = () => ({})) {
		let release: () => void = () => {};
		const gate = new Promise<void>((r) => {
			release = r;
		});
		return {
			route: async () => {
				await gate;
				return answer();
			},
			release: () => release(),
		};
	}
	const rowOf = (region: HTMLElement, label: string) =>
		within(region)
			.getByRole('textbox', { name: `Name of ${label}`, hidden: true })
			.closest('li') as HTMLElement;
	const names = (region: HTMLElement) =>
		within(region)
			.getAllByRole('textbox', { name: /^Name of / })
			.map((i) => (i as HTMLInputElement).value);

	it('a moved status shows in its new place at once, and flashes once saved', async () => {
		const order = held();
		setup('/settings/statuses', { 'PUT /api/statuses/order': order.route });
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await userEvent.click(
			await within(region).findByRole('button', { name: 'Move Phone call up' }),
		);
		expect(names(region)).toEqual(['Saved', 'Phone call', 'Applied']);
		order.release();
		await waitFor(() => expect(rowOf(region, 'Phone call')).toHaveAttribute('data-pulse', 'ok'));
	});

	it('Hidden ticks at once and the row flashes once saved', async () => {
		const save = held();
		setup('/settings/statuses', { 'PATCH /api/statuses/3': save.route });
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await screen.findByDisplayValue('Phone call');
		const hidden = within(rowOf(region, 'Phone call')).getByRole('checkbox', { name: 'Hidden' });
		fireEvent.click(hidden);
		expect(hidden).toBeChecked();
		save.release();
		await waitFor(() => expect(rowOf(region, 'Phone call')).toHaveAttribute('data-pulse', 'ok'));
	});

	it('Delete takes a status away at once, and brings it back with the reason if it fails', async () => {
		const gone = held(() => json(409, { error: 'in_use', jobs: 2 }));
		setup('/settings/statuses', { 'DELETE /api/statuses/3': gone.route });
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		fireEvent.click(await within(region).findByRole('button', { name: 'Delete Phone call' }));
		const row = rowOf(region, 'Phone call');
		expect(row).toHaveAttribute('aria-hidden', 'true');
		expect(
			within(row).getByRole('button', { name: 'Delete Phone call', hidden: true }),
		).toBeDisabled();
		gone.release();
		expect(await within(region).findByRole('alert')).toBeInTheDocument();
		expect(rowOf(region, 'Phone call')).not.toHaveAttribute('aria-hidden');
	});

	it('a new status flashes when it shows up', async () => {
		let added = false;
		const all = () => [
			st(1, 'Saved', 'saved'),
			st(2, 'Applied', 'applied'),
			st(3, 'Phone call', null),
			...(added ? [st(4, 'Take-home', null)] : []),
		];
		setup('/settings/statuses', {
			'GET /api/statuses': () => ({ statuses: all() }),
			'POST /api/statuses': () => {
				added = true;
				return json(201, st(4, 'Take-home', null));
			},
		});
		const region = await screen.findByRole('region', { name: 'Pipeline statuses' });
		await userEvent.type(await within(region).findByLabelText('New status'), 'Take-home');
		await userEvent.click(within(region).getByRole('button', { name: 'Add status' }));
		await waitFor(() => expect(rowOf(region, 'Take-home')).toHaveAttribute('data-pulse', 'ok'));
		expect(rowOf(region, 'Phone call')).not.toHaveAttribute('data-pulse');
	});

	it('Save DOL settings says Saving… while it saves, and the confirmation flashes', async () => {
		const save = held(() => settings);
		setup('/settings/dol', { 'PUT /api/settings': save.route });
		const region = await screen.findByRole('region', { name: 'DOL' });
		await userEvent.click(await within(region).findByRole('button', { name: 'Save DOL settings' }));
		expect(within(region).getByRole('button', { name: 'Saving…' })).toBeDisabled();
		save.release();
		expect(await within(region).findByText('DOL settings saved.')).toHaveAttribute(
			'data-pulse',
			'ok',
		);
	});

	it('Save standard answers says Saving… while it saves, and the confirmation flashes', async () => {
		const save = held(() => settings);
		setup('/settings/answers', { 'PUT /api/settings': save.route });
		const box = await screen.findByLabelText('Salary expectations');
		await userEvent.type(box, '$150k');
		await userEvent.click(screen.getByRole('button', { name: 'Save standard answers' }));
		expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
		save.release();
		expect(await screen.findByText('Standard answers saved.')).toHaveAttribute('data-pulse', 'ok');
	});
});
