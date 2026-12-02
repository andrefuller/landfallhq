import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AI_DEFAULTS, DEFAULT_OLLAMA_URL } from '../../../../shared/ai';
import { json, mockHoverNone, mockRoutes, openTaskRow } from '../../../test-api';
import { AiSettings } from './AiSettings';
import { holdSettingsPut, list, routes, settings, usage } from './ai-settings-fixtures';

describe('AiSettings: provider keys', () => {
	it('has a key row per provider: Connected or Not set, add a key, save, then the field closes', async () => {
		const { calls } = routes({ keys: { openrouter: true } });
		render(<AiSettings />);
		const keys = within(await screen.findByRole('region', { name: 'Provider keys' }));
		await waitFor(() => expect(keys.getAllByText('Not set')).toHaveLength(2));
		expect(keys.getAllByText('Connected')).toHaveLength(1);
		await userEvent.click(keys.getByRole('button', { name: 'Add key for OpenAI' }));
		const input = keys.getByLabelText('OpenAI API key');
		expect(input).toHaveAttribute('type', 'password');
		await userEvent.click(input);
		await userEvent.paste('sk-secret');
		await userEvent.click(keys.getByRole('button', { name: 'Save OpenAI key' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PUT',
				url: '/api/settings/secrets/openai_api_key',
				body: { value: 'sk-secret' },
			}),
		);
		await waitFor(() => expect(keys.queryByLabelText('OpenAI API key')).toBeNull());
		expect(screen.queryByDisplayValue('sk-secret')).toBeNull();
		expect(screen.queryByText('sk-secret')).toBeNull();
	});

	it('Cancel closes the key field without saving', async () => {
		const { calls } = routes({ keys: { openrouter: true } });
		render(<AiSettings />);
		await userEvent.click(
			await screen.findByRole('button', { name: 'Replace key for OpenRouter' }),
		);
		await userEvent.type(screen.getByLabelText('OpenRouter API key'), 'sk-or-x');
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		expect(screen.queryByLabelText('OpenRouter API key')).toBeNull();
		expect(calls.some((c) => c.method === 'PUT' && c.url.includes('secrets'))).toBe(false);
	});

	it('removes only that provider key, from the menu', async () => {
		const { calls } = routes({ keys: { openrouter: true } });
		render(<AiSettings />);
		await screen.findByText('Connected');
		expect(screen.queryByRole('button', { name: 'Actions for Claude key' })).toBeNull();
		expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Actions for OpenRouter key' }));
		await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'DELETE',
				url: '/api/settings/secrets/openrouter_api_key',
				body: undefined,
			}),
		);
	});

	it('on touch, one menu holds Replace and Remove', async () => {
		mockHoverNone();
		routes({ keys: { openrouter: true } });
		render(<AiSettings />);
		await screen.findByText('Connected');
		expect(screen.queryByRole('button', { name: 'Replace key for OpenRouter' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Actions for OpenRouter key' }));
		expect(await screen.findByRole('button', { name: 'Replace' })).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
	});

	it('shows the Ollama address in the keys card, with no key', async () => {
		routes();
		render(<AiSettings />);
		const keys = within(await screen.findByRole('region', { name: 'Provider keys' }));
		expect(await keys.findByText(DEFAULT_OLLAMA_URL)).toBeInTheDocument();
		expect(keys.queryByLabelText('Ollama API key')).toBeNull();
	});

	it('saving the Ollama address sends the last saved ai with only the URL, and keeps task edits unsaved', async () => {
		const { calls } = routes();
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		expect(screen.getByRole('status')).toHaveTextContent('1 unsaved change');
		const keys = within(screen.getByRole('region', { name: 'Provider keys' }));
		await userEvent.click(keys.getByRole('button', { name: 'Edit Ollama address' }));
		const field = keys.getByLabelText('Ollama base URL');
		await userEvent.clear(field);
		await userEvent.type(field, 'http://10.0.0.5:11434/api');
		await userEvent.click(keys.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PUT',
				url: '/api/settings',
				body: { ai: { tasks: AI_DEFAULTS, ollamaBaseUrl: 'http://10.0.0.5:11434/api' } },
			}),
		);
		expect(await keys.findByText('http://10.0.0.5:11434/api')).toBeInTheDocument();
		expect(screen.getByRole('status')).toHaveTextContent('1 unsaved change');
		// The task save that follows carries the new address too.
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls.at(-1)?.body).toEqual({
				ai: {
					tasks: { ...AI_DEFAULTS, fit_score: { ...AI_DEFAULTS.fit_score, provider: 'openai' } },
					ollamaBaseUrl: 'http://10.0.0.5:11434/api',
				},
			}),
		);
	});

	it('shows a failed Ollama save next to the keys card', async () => {
		routes({ putFails: true });
		render(<AiSettings />);
		const card = await screen.findByRole('region', { name: 'Provider keys' });
		await userEvent.click(await within(card).findByRole('button', { name: 'Edit Ollama address' }));
		await userEvent.click(within(card).getByRole('button', { name: 'Save' }));
		const alert = await screen.findByRole('alert');
		expect(alert).toHaveTextContent("Couldn't save the Ollama address.");
		expect(card.nextElementSibling).toBe(alert);
	});

	it('re-fetches the Ollama list after the address is saved', async () => {
		const { calls, gets } = routes();
		render(<AiSettings />);
		const keys = within(await screen.findByRole('region', { name: 'Provider keys' }));
		await userEvent.click(await keys.findByRole('button', { name: 'Edit Ollama address' }));
		const field = keys.getByLabelText('Ollama base URL');
		await userEvent.clear(field);
		await userEvent.type(field, 'http://10.0.0.5:11434/api');
		await userEvent.click(keys.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(gets).toContain('/api/ai/models?provider=ollama&refresh=1'));
		const put = calls.find((c) => c.method === 'PUT' && c.url === '/api/settings');
		expect(put?.body).toEqual({
			ai: { tasks: AI_DEFAULTS, ollamaBaseUrl: 'http://10.0.0.5:11434/api' },
		});
		expect(await screen.findByText('http://10.0.0.5:11434/api')).toBeInTheDocument();
	});

	it('shows no key status while the keys load', async () => {
		let release: (r: Response) => void = () => {};
		const pending = new Promise<Response>((r) => {
			release = r;
		});
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/settings/secrets': () => pending,
			'GET /api/ai/usage': () => usage,
			'GET /api/ai/models?provider=anthropic': () => list('anthropic'),
			'GET /api/ai/models?provider=openai': () => list('openai'),
			'GET /api/ai/models?provider=openrouter': () => list('openrouter'),
		});
		render(<AiSettings />);
		await screen.findByText('Provider keys');
		expect(screen.queryByText('Not set')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /Add key/ })).not.toBeInTheDocument();
		release(json(200, { secrets: [] }));
		expect((await screen.findAllByText('Not set')).length).toBeGreaterThan(0);
	});

	it('says Loading… until the settings arrive', async () => {
		routes();
		render(<AiSettings />);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByRole('region', { name: 'Provider keys' })).toBeInTheDocument();
	});

	it('failed settings offer Try again, which loads them', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => (fails ? json(500, { error: 'boom' }) : settings),
			'GET /api/settings/secrets': () => ({ secrets: [] }),
			'GET /api/ai/usage': () => usage,
			'GET /api/ai/models?provider=anthropic': () => list('anthropic'),
			'GET /api/ai/models?provider=openai': () => list('openai'),
			'GET /api/ai/models?provider=openrouter': () => list('openrouter'),
		});
		render(<AiSettings />);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load AI settings.");
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByRole('region', { name: 'Provider keys' })).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('shows the keys copy, and no false "Not set", when the keys fail to load; Try again loads them', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/settings/secrets': () => (fails ? json(500, { error: 'boom' }) : { secrets: [] }),
			'GET /api/ai/usage': () => usage,
			'GET /api/ai/models?provider=anthropic': () => list('anthropic'),
			'GET /api/ai/models?provider=openai': () => list('openai'),
			'GET /api/ai/models?provider=openrouter': () => list('openrouter'),
		});
		render(<AiSettings />);
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your keys.");
		expect(screen.queryByText('Not set')).not.toBeInTheDocument();
		expect(screen.queryByRole('button', { name: /Add key/ })).not.toBeInTheDocument();
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect((await screen.findAllByText('Not set')).length).toBeGreaterThan(0);
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	/** The keys load once (OpenRouter set), then every reload fails. */
	function keysThenFail(put: () => Response) {
		let n = 0;
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/settings/secrets': () =>
				n++ === 0
					? { secrets: [{ name: 'openrouter_api_key', set: true, readable: true }] }
					: json(500, { error: 'boom' }),
			'GET /api/ai/usage': () => usage,
			'GET /api/ai/models?provider=anthropic': () => list('anthropic'),
			'GET /api/ai/models?provider=openai': () => list('openai'),
			'GET /api/ai/models?provider=openrouter': () => list('openrouter'),
			'PUT /api/settings/secrets/openai_api_key': put,
		});
	}
	async function saveOpenAiKey() {
		const keys = within(await screen.findByRole('region', { name: 'Provider keys' }));
		await waitFor(() => expect(keys.getAllByText('Not set')).toHaveLength(2));
		await userEvent.click(keys.getByRole('button', { name: 'Add key for OpenAI' }));
		await userEvent.click(keys.getByLabelText('OpenAI API key'));
		await userEvent.paste('sk-secret');
		await userEvent.click(keys.getByRole('button', { name: 'Save OpenAI key' }));
		return keys;
	}

	it('a key reload failing right after a save keeps the rows, with the saved key Connected', async () => {
		keysThenFail(() => json(204, null));
		render(<AiSettings />);
		const keys = await saveOpenAiKey();
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your keys.");
		expect(keys.getAllByText('Connected')).toHaveLength(2);
		expect(keys.getAllByText('Not set')).toHaveLength(1);
	});

	it('a failed key save and a failed reload show both messages', async () => {
		keysThenFail(() => json(500, { error: 'boom' }));
		render(<AiSettings />);
		const keys = await saveOpenAiKey();
		await waitFor(() =>
			expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
				"Couldn't save the key.",
				"Couldn't load your keys.Try again",
			]),
		);
		// The rows stay as last loaded (the key wasn't saved), and the OpenAI field stays open.
		expect(keys.getAllByText('Connected')).toHaveLength(1);
		expect(keys.getAllByText('Not set')).toHaveLength(1);
		expect(keys.getByLabelText('OpenAI API key')).toBeInTheDocument();
	});

	it('the key field saves on Enter and cancels on Escape', async () => {
		const { calls } = routes();
		render(<AiSettings />);
		const keys = within(await screen.findByRole('region', { name: 'Provider keys' }));
		await userEvent.click(await keys.findByRole('button', { name: 'Add key for OpenAI' }));
		await userEvent.type(keys.getByLabelText('OpenAI API key'), 'sk-x{Escape}');
		expect(keys.queryByLabelText('OpenAI API key')).toBeNull();
		await userEvent.click(keys.getByRole('button', { name: 'Add key for OpenAI' }));
		await userEvent.type(keys.getByLabelText('OpenAI API key'), 'sk-y{Enter}');
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PUT',
				url: '/api/settings/secrets/openai_api_key',
				body: { value: 'sk-y' },
			}),
		);
		await waitFor(() => expect(keys.queryByLabelText('OpenAI API key')).toBeNull());
	});

	it('while a task save is in flight, Remove key is disabled and the page does not count as unsaved', async () => {
		const dirty: boolean[] = [];
		const { calls } = routes({ keys: { openrouter: true } });
		const release = holdSettingsPut();
		render(<AiSettings onDirtyChange={(d) => dirty.push(d)} />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		expect(dirty.at(-1)).toBe(true);
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(dirty.at(-1)).toBe(false));
		await userEvent.click(screen.getByRole('button', { name: 'Actions for OpenRouter key' }));
		const remove = await screen.findByRole('menuitem', { name: 'Remove' });
		expect(remove).toHaveAttribute('aria-disabled', 'true');
		await userEvent.click(remove);
		await userEvent.keyboard('{Escape}');
		release();
		expect(await screen.findByRole('status')).toHaveTextContent('All changes saved');
		expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
	});
});
