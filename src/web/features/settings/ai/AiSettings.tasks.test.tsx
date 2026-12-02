import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AI_DEFAULTS } from '../../../../shared/ai';
import { AI_TASK_LABELS, AI_TASKS, PROVIDER_LABELS } from '../../../../shared/ai-values';
import { json, mockRoutes, openTaskRow } from '../../../test-api';
import { AiSettings } from './AiSettings';
import { list, routes, rowOf, settings, usage, withTask } from './ai-settings-fixtures';

describe('AiSettings: task rows', () => {
	it('every task row shows its model and destination without opening it', async () => {
		const base = withTask('thread_paste', { provider: 'ollama', model: 'llama3' });
		const ai = {
			...base,
			tasks: {
				...base.tasks,
				fit_score: { provider: 'openrouter' as const, model: 'a/b', temperature: 0 },
				job_extract: { provider: 'openai' as const, model: 'gpt-5', temperature: 0 },
			},
		};
		routes({ ai });
		render(<AiSettings />);
		const expected: Partial<Record<string, string>> = {
			job_extract: 'OpenAI',
			fit_score: 'Via OpenRouter',
			thread_paste: 'This machine',
			alert_extract: 'This machine',
			audit_scan: 'This machine',
			analytics_summary: 'This machine',
		};
		for (const task of AI_TASKS) {
			const toggle = await screen.findByRole('button', { name: AI_TASK_LABELS[task] });
			expect(toggle).toHaveAttribute('aria-expanded', 'false');
			expect(within(toggle).getByText(ai.tasks[task].model)).toHaveClass('font-mono');
			const row = toggle.closest('[data-task-row]') as HTMLElement;
			const dest = within(row).getByText(/^(Anthropic|OpenAI|Via OpenRouter|This machine)$/);
			expect(dest).toBeVisible();
			expect(dest).toHaveTextContent(expected[task] ?? 'Anthropic');
		}
		for (const el of screen.getAllByText('This machine')) expect(el).toHaveClass('text-ok');
		expect(screen.queryByRole('radiogroup', { name: 'Provider' })).toBeNull();
	});

	it('opens one row at a time, by click or Enter', async () => {
		routes();
		render(<AiSettings />);
		const a = await screen.findByRole('button', { name: 'Fit score' });
		a.focus();
		await userEvent.keyboard('{Enter}');
		expect(a).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getByRole('radiogroup', { name: 'Provider' })).toBeInTheDocument();
		const b = screen.getByRole('button', { name: 'Company details' });
		await userEvent.click(b);
		expect(a).toHaveAttribute('aria-expanded', 'false');
		expect(b).toHaveAttribute('aria-expanded', 'true');
		expect(screen.getAllByRole('radiogroup', { name: 'Provider' })).toHaveLength(1);
		// A click elsewhere on the row toggles it too.
		await userEvent.click(within(rowOf('Company details')).getByTestId('chevron'));
		expect(b).toHaveAttribute('aria-expanded', 'false');
	});

	it('the destination tooltip gives the full provider label', async () => {
		routes({ ai: withTask('fit_score', { provider: 'openrouter', model: 'a/b' }) });
		render(<AiSettings />);
		await userEvent.hover(await screen.findByText('Via OpenRouter'));
		expect(await screen.findByRole('tooltip')).toHaveTextContent(PROVIDER_LABELS.openrouter);
		// The tooltip trigger doesn't open the row.
		await userEvent.click(screen.getByText('Via OpenRouter'));
		expect(screen.getByRole('button', { name: 'Fit score' })).toHaveAttribute(
			'aria-expanded',
			'false',
		);
	});

	it('offers all four providers in an open row', async () => {
		routes();
		render(<AiSettings />);
		await openTaskRow('Fit score');
		const group = screen.getByRole('radiogroup', { name: 'Provider' });
		expect(
			within(group)
				.getAllByRole('radio')
				.map((r) => r.textContent),
		).toEqual(['Claude', 'OpenAI', 'OpenRouter', 'Ollama']);
		expect(screen.getByRole('radio', { name: 'Claude' })).toHaveAttribute('aria-checked', 'true');
	});

	it('switching provider keeps the model and shows the "Not in list" chip', async () => {
		routes({
			models: {
				anthropic: list('anthropic', {
					models: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-opus-5-5' }],
				}),
				openai: list('openai', { models: [{ id: 'gpt-y' }] }),
			},
		});
		render(<AiSettings />);
		await openTaskRow('Fit score');
		await waitFor(() =>
			expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('claude-sonnet-5-5'),
		);
		expect(screen.queryByText(/^Not in/)).toBeNull();
		await userEvent.click(screen.getByRole('radio', { name: 'OpenAI' }));
		expect(screen.getByRole('combobox', { name: 'Model' })).toHaveValue('claude-sonnet-5-5');
		const row = within(rowOf('Fit score'));
		expect(await row.findByText("Not in OpenAI's list")).toBeInTheDocument();
		expect(row.getByText(/^OpenAI$/, { selector: 'button:not([role="radio"])' })).toBeVisible();
		await userEvent.hover(row.getByText("Not in OpenAI's list"));
		expect(await screen.findByRole('tooltip')).toHaveTextContent(
			"claude-sonnet-5-5 isn't in OpenAI's model list. It will still be sent as typed.",
		);
	});

	it('the open combobox lists the provider models with prices', async () => {
		routes({
			models: {
				anthropic: list('anthropic', {
					models: [
						{ id: 'claude-sonnet-5-5', inputPerMTok: 0.15, outputPerMTok: 0.6 },
						{ id: 'claude-haiku-5' },
					],
				}),
			},
		});
		render(<AiSettings />);
		await openTaskRow('Fit score');
		const input = screen.getByRole('combobox', { name: 'Model' });
		await userEvent.clear(input);
		await userEvent.type(input, 'claude');
		const options = within(screen.getByRole('listbox')).getAllByRole('option');
		expect(options.map((o) => o.textContent)).toEqual([
			'claude-sonnet-5-5$0.15 · $0.60 per M tokens',
			'claude-haiku-5',
			"Use 'claude' as typed",
		]);
	});

	it('shows "No key" and "Check key" chips, with the full message in the tooltip', async () => {
		routes({
			ai: withTask('fit_score', { provider: 'openai', model: 'gpt-5' }),
			models: {
				openai: list('openai', { error: 'ai_no_key' }),
				anthropic: list('anthropic', { error: 'ai_bad_key' }),
			},
		});
		render(<AiSettings />);
		await screen.findByRole('button', { name: 'Fit score' });
		const fit = within(rowOf('Fit score'));
		const noKey = await fit.findByText('No key');
		const chip = await within(rowOf(AI_TASK_LABELS.job_extract)).findByText('Check key');
		await userEvent.hover(chip);
		expect(await screen.findByRole('tooltip')).toHaveTextContent(
			'Check your Claude key in Settings',
		);
		await userEvent.unhover(chip);
		await userEvent.hover(noKey);
		await waitFor(() =>
			expect(screen.getByRole('tooltip')).toHaveTextContent(
				'Add your OpenAI key in Provider keys above.',
			),
		);
	});

	it('Refresh model lists re-fetches each provider in use, with refresh=1', async () => {
		const { gets } = routes({ ai: withTask('fit_score', { provider: 'openai', model: 'gpt-5' }) });
		render(<AiSettings />);
		await waitFor(() => expect(gets).toContain('/api/ai/models?provider=openai'));
		expect(gets.filter((g) => g.includes('refresh=1'))).toEqual([]);
		await userEvent.click(screen.getByRole('button', { name: 'Refresh model lists' }));
		await waitFor(() =>
			expect(gets.filter((g) => g.includes('refresh=1')).sort()).toEqual([
				'/api/ai/models?provider=anthropic&refresh=1',
				'/api/ai/models?provider=ollama&refresh=1',
				'/api/ai/models?provider=openai&refresh=1',
			]),
		);
	});

	it('a failed refresh keeps the list already shown', async () => {
		let n = 0;
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/settings/secrets': () => ({ secrets: [] }),
			'GET /api/ai/usage': () => usage,
			'GET /api/ai/models?provider=anthropic': () =>
				list('anthropic', { models: [{ id: 'claude-only-model' }] }),
			'GET /api/ai/models?provider=anthropic&refresh=1': () => {
				n++;
				return json(500, { error: 'boom' });
			},
		});
		render(<AiSettings />);
		// The default models aren't in this list, so every Claude row shows the chip once it arrives.
		const claudeRows = AI_TASKS.filter((t) => AI_DEFAULTS[t].provider === 'anthropic').length;
		await waitFor(() =>
			expect(screen.getAllByText("Not in Claude's list")).toHaveLength(claudeRows),
		);
		await userEvent.click(screen.getByRole('button', { name: 'Refresh model lists' }));
		// The button names itself again once every list is back, failed or not.
		expect(await screen.findByRole('button', { name: 'Refresh model lists' })).toBeEnabled();
		expect(n).toBe(1);
		expect(screen.getAllByText("Not in Claude's list")).toHaveLength(claudeRows);
		await openTaskRow('Fit score');
		const input = screen.getByRole('combobox', { name: 'Model' });
		await userEvent.clear(input);
		await userEvent.type(input, 'only');
		expect(screen.getByRole('option', { name: 'claude-only-model' })).toBeInTheDocument();
	});

	it('hides temperature for models that do not take it', async () => {
		routes({ ai: withTask('thread_paste', { provider: 'ollama', model: 'llama3' }) });
		render(<AiSettings />);
		await openTaskRow('Fit score');
		expect(screen.queryByLabelText('Temperature')).toBeNull();
		await openTaskRow(AI_TASK_LABELS.thread_paste);
		const temp = screen.getByLabelText('Temperature');
		await userEvent.clear(temp);
		await userEvent.type(temp, '0.4');
		expect(screen.getByRole('status')).toHaveTextContent('1 unsaved change');
		expect(screen.getByRole('button', { name: 'About temperature' })).toBeInTheDocument();
	});

	it('shows this month usage as figures with exact values in tooltips, and a row per model', async () => {
		routes();
		render(<AiSettings />);
		const usageCard = within(await screen.findByRole('region', { name: 'Usage' }));
		expect(await usageCard.findByText('November')).toBeInTheDocument();
		expect(usageCard.getByText('8')).toBeInTheDocument();
		expect(usageCard.getByText('567')).toBeInTheDocument();
		await userEvent.hover(usageCard.getByText('1.2k'));
		expect(await screen.findByRole('tooltip')).toHaveTextContent('1,234');
		const rows = within(screen.getByRole('table')).getAllByRole('row');
		expect(rows).toHaveLength(3);
		expect(rows[1]).toHaveTextContent('Claudeclaude-sonnet-5-551,000400');
		expect(rows[2]).toHaveTextContent('OpenAIgpt-5-mini3234167');
	});
	it("a task's toggle is described by its model and destination, and controls its panel only while open", async () => {
		routes();
		render(<AiSettings />);
		const toggle = await screen.findByRole('button', { name: 'Fit score' });
		expect(toggle).toHaveAccessibleDescription(`${AI_DEFAULTS.fit_score.model} · Anthropic`);
		expect(toggle).not.toHaveAttribute('aria-controls');
		await userEvent.click(toggle);
		const id = toggle.getAttribute('aria-controls');
		expect(id && document.getElementById(id)).toContainElement(
			screen.getByRole('radiogroup', { name: 'Provider' }),
		);
	});

	it('Refresh model lists shows it is working until the lists are back', async () => {
		let release: (r: Response) => void = () => {};
		const pending = new Promise<Response>((r) => {
			release = r;
		});
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/settings/secrets': () => ({ secrets: [] }),
			'GET /api/ai/usage': () => usage,
			'GET /api/ai/models?provider=anthropic': () => list('anthropic'),
			'GET /api/ai/models?provider=ollama': () => list('ollama'),
			'GET /api/ai/models?provider=anthropic&refresh=1': () => pending,
			'GET /api/ai/models?provider=ollama&refresh=1': () => list('ollama'),
		});
		render(<AiSettings />);
		await screen.findByRole('button', { name: 'Fit score' });
		await userEvent.click(screen.getByRole('button', { name: 'Refresh model lists' }));
		const busy = await screen.findByRole('button', { name: 'Refreshing model lists' });
		expect(busy).toBeDisabled();
		release(json(200, list('anthropic')));
		expect(await screen.findByRole('button', { name: 'Refresh model lists' })).toBeEnabled();
	});

	it('names each provider in the usage table, not only its mark', async () => {
		routes();
		render(<AiSettings />);
		const table = await screen.findByRole('table');
		const name = within(table).getByText('Claude');
		expect(name).toBeVisible();
		expect(name).not.toHaveClass('sr-only');
	});

	it('the cards are headings under the AI heading', async () => {
		routes();
		render(<AiSettings />);
		expect(await screen.findByRole('heading', { level: 2, name: 'AI' })).toBeInTheDocument();
		for (const name of ['Provider keys', 'Models per task', 'Usage'])
			expect(await screen.findByRole('heading', { level: 3, name })).toBeInTheDocument();
	});
});

describe('TaskRow layout', () => {
	it('with a chip, the chips take a third line on phones and sit in the row on desktop', async () => {
		routes({
			ai: withTask('fit_score', { provider: 'openai', model: 'gpt-x' }),
			models: { openai: list('openai', { models: [{ id: 'gpt-y' }] }) },
		});
		render(<AiSettings />);
		await screen.findByRole('button', { name: 'Fit score' });
		const chip = await within(rowOf('Fit score')).findByText("Not in OpenAI's list");
		const line = chip.closest('span.flex') as HTMLElement;
		expect(line.className.split(' ')).toEqual(
			expect.arrayContaining(['col-start-1', 'row-start-3', 'mt-g5', 'md:mt-0']),
		);
		expect(chip.closest('button')?.className).toContain('bg-warn/5');
		expect(within(rowOf('Fit score')).getByTestId('chevron').getAttribute('class')).toContain(
			'row-span-3',
		);
		// Without a chip: two lines, the destination at the end of the second.
		const plain = within(rowOf('Company details'))
			.getByText(/^Anthropic$/)
			.closest('span.flex') as HTMLElement;
		expect(plain.className.split(' ')).toEqual(
			expect.arrayContaining(['col-start-2', 'row-start-2']),
		);
		expect(within(rowOf('Company details')).getByTestId('chevron').getAttribute('class')).toContain(
			'row-span-2',
		);
	});
});
