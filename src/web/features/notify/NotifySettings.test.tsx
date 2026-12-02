import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { NotifySettings } from './NotifySettings';

afterEach(() => vi.restoreAllMocks());

function setup(opts: { topic?: string; token?: boolean; test?: () => Response } = {}) {
	const { topic = '', token = false, test } = opts;
	const calls = mockRoutes({
		'GET /api/settings': () => ({
			...DEFAULT_SETTINGS,
			notify: { ...DEFAULT_SETTINGS.notify, topic },
		}),
		'GET /api/settings/secrets': () => ({
			secrets: [{ name: 'ntfy_token', set: token, readable: true }],
		}),
		'PUT /api/settings': () => DEFAULT_SETTINGS,
		'PUT /api/settings/secrets/ntfy_token': () => new Response(null, { status: 204 }),
		'DELETE /api/settings/secrets/ntfy_token': () => new Response(null, { status: 204 }),
		'POST /api/notify/test': test ?? (() => json(200, { ok: true })),
	});
	render(<NotifySettings />);
	return calls;
}

describe('NotifySettings', () => {
	it('shows the topic, token status (never its value), switches and times', async () => {
		setup({ topic: 'my-topic', token: true });
		expect(await screen.findByLabelText('Topic')).toHaveValue('my-topic');
		expect(screen.getByText('Set')).toBeInTheDocument();
		expect(screen.getByLabelText('Access token')).toHaveValue('');
		expect(screen.getByRole('switch', { name: 'Interview reminders' })).toBeChecked();
		expect(screen.getByRole('switch', { name: 'DOL shortfall' })).toBeChecked();
		expect(screen.getByLabelText('Evening before at')).toHaveValue('19:00');
		expect(screen.getByLabelText('Also before it starts')).toHaveValue('60');
		expect(screen.getByLabelText('Check on')).toHaveValue('4');
		expect(screen.getByLabelText('at', { selector: '#notify-dol-time' })).toHaveValue('18:00');
		expect(screen.getByText(/never the text/)).toBeInTheDocument();
	});

	it('says Loading… until the settings arrive', async () => {
		setup();
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByLabelText('Topic')).toBeInTheDocument();
	});

	it('failed settings offer Try again, which loads them', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => (fails ? json(500, { error: 'boom' }) : DEFAULT_SETTINGS),
			'GET /api/settings/secrets': () => ({ secrets: [] }),
		});
		render(<NotifySettings />);
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't load notification settings.",
		);
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByLabelText('Topic')).toBeInTheDocument();
	});

	it('failed secrets offer Try again, which loads the token status', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => DEFAULT_SETTINGS,
			'GET /api/settings/secrets': () =>
				fails
					? json(500, { error: 'boom' })
					: { secrets: [{ name: 'ntfy_token', set: true, readable: true }] },
		});
		render(<NotifySettings />);
		await screen.findByRole('alert');
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('Set')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('shows the load-failure copy, not "Not set", and disables Remove and Send test', async () => {
		mockRoutes({
			'GET /api/settings': () => ({
				...DEFAULT_SETTINGS,
				notify: { ...DEFAULT_SETTINGS.notify, topic: 'a' },
			}),
			'GET /api/settings/secrets': () => json(500, { error: 'boom' }),
		});
		render(<NotifySettings />);
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't load your notification settings.",
		);
		expect(screen.queryByText('Not set')).not.toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Remove token' })).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Send test' })).toBeDisabled();
	});

	it('shows no token status, and no "Not set", while the secrets load', async () => {
		let release: (r: Response) => void = () => {};
		const pending = new Promise<Response>((r) => {
			release = r;
		});
		mockRoutes({
			'GET /api/settings': () => ({
				...DEFAULT_SETTINGS,
				notify: { ...DEFAULT_SETTINGS.notify, topic: 'a' },
			}),
			'GET /api/settings/secrets': () => pending,
		});
		render(<NotifySettings />);
		await screen.findByLabelText('Topic');
		expect(screen.queryByText('Not set')).not.toBeInTheDocument();
		expect(screen.queryByText('Set')).not.toBeInTheDocument();
		release(json(200, { secrets: [{ name: 'ntfy_token', set: true, readable: true }] }));
		expect(await screen.findByText('Set')).toBeInTheDocument();
		expect(screen.queryByText('Not set')).not.toBeInTheDocument();
	});

	it('when the secrets fail to load, Send test is described by the load-failure copy on the page', async () => {
		mockRoutes({
			'GET /api/settings': () => ({
				...DEFAULT_SETTINGS,
				notify: { ...DEFAULT_SETTINGS.notify, topic: 'a' },
			}),
			'GET /api/settings/secrets': () => json(500, { error: 'boom' }),
		});
		render(<NotifySettings />);
		await screen.findByRole('alert');
		const btn = screen.getByRole('button', { name: 'Send test' });
		const copy = "Couldn't load your notification settings.";
		expect(btn).toHaveAccessibleDescription(copy);
		const ids = (btn.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
		expect(ids.length).toBeGreaterThan(0);
		for (const id of ids) expect(document.getElementById(id)).not.toBeNull();
		expect(screen.queryByText('Add a topic and token first')).not.toBeInTheDocument();
		expect(btn.parentElement).toHaveAccessibleName(copy);
	});

	it('lists Monday first and Sunday last', async () => {
		setup();
		const select = await screen.findByLabelText('Check on');
		const opts = Array.from(select.querySelectorAll('option')).map((o) => o.value);
		expect(opts).toEqual(['1', '2', '3', '4', '5', '6', '0']);
	});

	it('saves only notify, then stores a typed token', async () => {
		const user = userEvent.setup();
		const calls = setup({ topic: 'a' });
		const topic = await screen.findByLabelText('Topic');
		await user.clear(topic);
		await user.type(topic, 'b-topic');
		await user.selectOptions(screen.getByLabelText('Also before it starts'), '30');
		await user.type(screen.getByLabelText('Access token'), 'tk_secret');
		await user.click(screen.getByRole('button', { name: 'Save notifications' }));
		await screen.findByText('Notifications saved.');
		expect(calls[0]).toEqual({
			method: 'PUT',
			url: '/api/settings',
			body: { notify: { ...DEFAULT_SETTINGS.notify, topic: 'b-topic', leadMinutes: 30 } },
		});
		expect(calls[1]).toMatchObject({
			method: 'PUT',
			url: '/api/settings/secrets/ntfy_token',
			body: { value: 'tk_secret' },
		});
	});

	it('disables Send test with a tip until a topic and token exist', async () => {
		setup();
		const btn = await screen.findByRole('button', { name: 'Send test' });
		expect(btn).toBeDisabled();
		expect(btn).toHaveAccessibleDescription('Add a topic and token first');
		// The focusable wrapper that carries the tip says why when focus lands on it.
		expect(btn.parentElement).toHaveAccessibleName('Add a topic and token first');
		await userEvent.hover(btn.parentElement as HTMLElement);
		expect(await screen.findByRole('tooltip')).toHaveTextContent('Add a topic and token first');
	});

	it('Send test reports success', async () => {
		const user = userEvent.setup();
		const calls = setup({ topic: 'a', token: true });
		const btn = await screen.findByRole('button', { name: 'Send test' });
		await waitFor(() => expect(btn).toBeEnabled());
		await user.click(btn);
		expect(await screen.findByText('Sent. Check your phone.')).toBeInTheDocument();
		expect(calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/notify/test' });
	});

	it.each([
		['unreachable', "Couldn't reach ntfy. Is the notify profile running?"],
		['rejected', 'ntfy refused the token.'],
	])('Send test explains %s', async (code, message) => {
		const user = userEvent.setup();
		setup({ topic: 'a', token: true, test: () => json(502, { error: code }) });
		const btn = await screen.findByRole('button', { name: 'Send test' });
		await waitFor(() => expect(btn).toBeEnabled());
		await user.click(btn);
		expect(await screen.findByRole('alert')).toHaveTextContent(message);
	});
	it('Send test answered 409 (not set up on the server) says to add a topic and token', async () => {
		const user = userEvent.setup();
		setup({ topic: 'a', token: true, test: () => json(409, { error: 'not_configured' }) });
		const btn = await screen.findByRole('button', { name: 'Send test' });
		await waitFor(() => expect(btn).toBeEnabled());
		await user.click(btn);
		expect(await screen.findByRole('alert')).toHaveTextContent('Add a topic and token first');
		expect(btn).toBeEnabled();
	});

	it('Remove token deletes the stored token', async () => {
		const user = userEvent.setup();
		const calls = setup({ topic: 'a', token: true });
		await user.click(await screen.findByRole('button', { name: 'Remove token' }));
		await waitFor(() =>
			expect(calls).toContainEqual(
				expect.objectContaining({ method: 'DELETE', url: '/api/settings/secrets/ntfy_token' }),
			),
		);
	});
});
