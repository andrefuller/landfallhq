import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AI_DEFAULTS, DEFAULT_OLLAMA_URL } from '../../../../shared/ai';
import { AI_TASK_LABELS, PROVIDER_NAMES } from '../../../../shared/ai-values';
import { openTaskRow } from '../../../test-api';
import { AiSettings } from './AiSettings';
import { list, routes, rowOf, withTask } from './ai-settings-fixtures';

describe('AiSettings: save', () => {
	it('counts unsaved tasks; Discard restores provider and model and clears the chip', async () => {
		const dirty: boolean[] = [];
		routes({ models: { openai: list('openai', { models: [{ id: 'gpt-y' }] }) } });
		render(<AiSettings onDirtyChange={(d) => dirty.push(d)} />);
		await openTaskRow('Fit score');
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		expect(screen.getByRole('status')).toHaveTextContent('1 unsaved change');
		expect(await screen.findByText("Not in OpenAI's list")).toBeInTheDocument();
		expect(dirty.at(-1)).toBe(true);
		await openTaskRow('Company details');
		await userEvent.click(screen.getByRole('radio', { name: 'Ollama' }));
		expect(screen.getByRole('status')).toHaveTextContent('2 unsaved changes');
		await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
		expect(
			screen.getByRole('radio', { name: PROVIDER_NAMES[AI_DEFAULTS.company_details.provider] }),
		).toHaveAttribute('aria-checked', 'true');
		// Fit score reverts too, not only the open row.
		await openTaskRow('Fit score');
		expect(
			screen.getByRole('radio', { name: PROVIDER_NAMES[AI_DEFAULTS.fit_score.provider] }),
		).toHaveAttribute('aria-checked', 'true');
		expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue(
			AI_DEFAULTS.fit_score.model,
		);
		expect(within(rowOf('Fit score')).getByText(/^Anthropic$/)).toBeVisible();
		expect(screen.queryByText("Not in OpenAI's list")).toBeNull();
		expect(screen.getByRole('status')).not.toHaveTextContent(/unsaved/);
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
		expect(dirty.at(-1)).toBe(false);
	});

	it('Save sends the full ai object, then the footer says saved', async () => {
		const { calls } = routes();
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'Ollama' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PUT',
				url: '/api/settings',
				body: {
					ai: {
						ollamaBaseUrl: DEFAULT_OLLAMA_URL,
						tasks: { ...AI_DEFAULTS, fit_score: { ...AI_DEFAULTS.fit_score, provider: 'ollama' } },
					},
				},
			}),
		);
		expect(await screen.findByRole('status')).toHaveTextContent('All changes saved');
		expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
	});

	it('shows a failed task save as an alert in the Models card', async () => {
		routes({ putFails: true });
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'Ollama' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		const models = within(screen.getByRole('region', { name: 'Models per task' }));
		expect(await models.findByRole('alert')).toHaveTextContent("Couldn't save AI settings.");
		expect(screen.getByRole('status')).toHaveTextContent('1 unsaved change');
	});

	it('a typed model outside the list saves, with a quiet chip', async () => {
		const { calls } = routes({
			ai: withTask('fit_score', { provider: 'openrouter', model: 'a/b' }),
			models: { openrouter: list('openrouter', { models: [{ id: 'x/y' }] }) },
		});
		render(<AiSettings />);
		expect(await screen.findByText("Not in OpenRouter's list")).toBeInTheDocument();
		await openTaskRow('Fit score');
		const input = screen.getByRole('combobox', { name: 'Model' });
		await userEvent.clear(input);
		await userEvent.type(input, 'my/custom');
		expect(screen.getByText("Not in OpenRouter's list")).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PUT',
				url: '/api/settings',
				body: {
					ai: {
						ollamaBaseUrl: DEFAULT_OLLAMA_URL,
						tasks: {
							...AI_DEFAULTS,
							fit_score: { provider: 'openrouter', model: 'my/custom', temperature: 0 },
						},
					},
				},
			}),
		);
		// A listed model carries no chip.
		await userEvent.clear(input);
		await userEvent.type(input, 'x/y');
		expect(screen.queryByText("Not in OpenRouter's list")).toBeNull();
	});

	it('warns before unload only while there are unsaved changes', async () => {
		routes();
		render(<AiSettings />);
		const fire = () => {
			const e = new Event('beforeunload', { cancelable: true });
			window.dispatchEvent(e);
			return e.defaultPrevented;
		};
		await openTaskRow('Fit score');
		expect(fire()).toBe(false);
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		expect(fire()).toBe(true);
		await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
		expect(fire()).toBe(false);
	});

	const puts = (calls: { method: string; url: string }[]) =>
		calls.filter((c) => c.method === 'PUT' && c.url === '/api/settings');

	it('a closed row with an empty model blocks Save, opens that row and names the task', async () => {
		const { calls } = routes();
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.clear(screen.getByRole('combobox', { name: 'Model' }));
		await openTaskRow('Company details');
		expect(screen.getByRole('button', { name: 'Fit score' })).toHaveAttribute(
			'aria-expanded',
			'false',
		);
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		const models = within(screen.getByRole('region', { name: 'Models per task' }));
		expect(await models.findByRole('alert')).toHaveTextContent('Fit score: enter a model.');
		expect(screen.getByRole('button', { name: 'Fit score' })).toHaveAttribute(
			'aria-expanded',
			'true',
		);
		expect(puts(calls)).toHaveLength(0);
	});

	it('a closed row with an out-of-range temperature blocks Save and names the task', async () => {
		const { calls } = routes({
			ai: withTask('thread_paste', { provider: 'ollama', model: 'llama3' }),
		});
		render(<AiSettings />);
		await openTaskRow(AI_TASK_LABELS.thread_paste);
		const temp = screen.getByLabelText('Temperature');
		await userEvent.clear(temp);
		await userEvent.type(temp, '5');
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			`${AI_TASK_LABELS.thread_paste}: temperature must be between 0 and 1.`,
		);
		expect(screen.getByRole('button', { name: AI_TASK_LABELS.thread_paste })).toHaveAttribute(
			'aria-expanded',
			'true',
		);
		expect(puts(calls)).toHaveLength(0);
	});

	it('while a task save is in flight, Save key, Ollama Save, Discard and Save are disabled', async () => {
		const { calls } = routes();
		const fetchMock = vi.mocked(globalThis.fetch);
		const impl = fetchMock.getMockImplementation();
		let release = () => {};
		fetchMock.mockImplementation(async (input, init) => {
			if (init?.method === 'PUT' && String(input) === '/api/settings')
				await new Promise<void>((r) => {
					release = r;
				});
			return (impl as typeof fetch)(input, init);
		});
		render(<AiSettings />);
		const keys = within(await screen.findByRole('region', { name: 'Provider keys' }));
		await userEvent.click(await keys.findByRole('button', { name: 'Add key for OpenAI' }));
		await userEvent.type(keys.getByLabelText('OpenAI API key'), 'sk-x');
		await userEvent.click(keys.getByRole('button', { name: 'Edit Ollama address' }));
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		const models = within(screen.getByRole('region', { name: 'Models per task' }));
		await userEvent.click(models.getByRole('button', { name: 'Save' }));
		// While it saves, the button says so.
		await waitFor(() => expect(models.getByRole('button', { name: 'Saving…' })).toBeDisabled());
		expect(models.getByRole('button', { name: 'Discard' })).toBeDisabled();
		expect(keys.getByRole('button', { name: 'Save OpenAI key' })).toBeDisabled();
		expect(keys.getByRole('button', { name: 'Save' })).toBeDisabled();
		release();
		expect(await screen.findByRole('status')).toHaveTextContent('All changes saved');
		expect(keys.getByRole('button', { name: 'Save OpenAI key' })).toBeEnabled();
		expect(puts(calls)).toHaveLength(1);
	});

	it('while dirty on phones, the bottom room for the floating footer is on the whole section', async () => {
		routes();
		const { container } = render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		const section = container.querySelector('section') as HTMLElement;
		expect(section.className).toContain('max-md:pb-20');
		expect(section.querySelector('form')?.className ?? '').not.toContain('max-md:pb-20');
	});

	it('the unload warning also sets returnValue', async () => {
		const add = vi.spyOn(window, 'addEventListener');
		routes();
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		const handler = add.mock.calls.findLast((c) => c[0] === 'beforeunload')?.[1] as (
			e: Partial<BeforeUnloadEvent>,
		) => void;
		const e = { preventDefault: vi.fn(), returnValue: undefined as unknown as string };
		handler(e);
		expect(e.preventDefault).toHaveBeenCalled();
		expect(e.returnValue).toBe('');
		add.mockRestore();
	});
	it('trims a typed model id before saving', async () => {
		const { calls } = routes();
		render(<AiSettings />);
		await openTaskRow('Fit score');
		const input = screen.getByRole('combobox', { name: 'Model' });
		await userEvent.clear(input);
		await userEvent.type(input, '  my/custom  ');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/settings')?.body).toEqual({
				ai: {
					ollamaBaseUrl: DEFAULT_OLLAMA_URL,
					tasks: { ...AI_DEFAULTS, fit_score: { ...AI_DEFAULTS.fit_score, model: 'my/custom' } },
				},
			}),
		);
	});

	it('an out-of-range temperature left on a model that hides it is clamped, and does not block Save', async () => {
		const { calls } = routes({
			ai: withTask('thread_paste', { provider: 'ollama', model: 'llama3' }),
		});
		render(<AiSettings />);
		await openTaskRow(AI_TASK_LABELS.thread_paste);
		const temp = screen.getByLabelText('Temperature');
		await userEvent.clear(temp);
		await userEvent.type(temp, '5');
		await userEvent.click(screen.getByRole('radio', { name: 'Claude' }));
		const model = screen.getByRole('combobox', { name: 'Model' });
		await userEvent.clear(model);
		await userEvent.type(model, 'claude-sonnet-5-5');
		expect(screen.queryByLabelText('Temperature')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'PUT' && c.url === '/api/settings')?.body).toEqual({
				ai: {
					ollamaBaseUrl: DEFAULT_OLLAMA_URL,
					tasks: {
						...AI_DEFAULTS,
						thread_paste: { provider: 'anthropic', model: 'claude-sonnet-5-5', temperature: 1 },
					},
				},
			}),
		);
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('two Save clicks in one tick send one request', async () => {
		const { calls } = routes();
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		const save = screen.getByRole('button', { name: 'Save' });
		act(() => {
			save.click();
			save.click();
		});
		expect(await screen.findByRole('status')).toHaveTextContent('All changes saved');
		expect(calls.filter((c) => c.method === 'PUT' && c.url === '/api/settings')).toHaveLength(1);
	});
});

describe('AiSettings: save confirms', () => {
	it('All changes saved flashes once the save lands', async () => {
		routes({ models: { openai: list('openai', { models: [{ id: 'gpt-y' }] }) } });
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('All changes saved'));
		expect(screen.getByRole('status')).toHaveAttribute('data-pulse', 'ok');
	});
});
