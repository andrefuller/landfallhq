import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { ChatError } from '../../../shared/ask';
import { mockRoutes } from '../../test-api';
import { Announcer } from '../moments/announce';
import { ChatView, STILL_ANSWERING_POLL } from './ChatView';
import { a, chat, q, settings } from './fixtures';

const mount = (chatId: number | null = null, onChatId = vi.fn()) =>
	render(
		<MemoryRouter>
			<Announcer>
				<ChatView chatId={chatId} onChatId={onChatId} />
			</Announcer>
		</MemoryRouter>,
	);
const input = () => screen.getByRole('textbox', { name: 'Ask about your search' });

describe('ChatView', () => {
	it('shows the waiting text and disables the input until the answer arrives', async () => {
		let reply: (v: unknown) => void = () => {};
		mockRoutes({
			'GET /api/settings': () => settings,
			'POST /api/ask/chats': () =>
				new Promise((r) => {
					reply = r;
				}),
		});
		const onChatId = vi.fn();
		mount(null, onChatId);
		await userEvent.type(input(), 'which jobs are quiet{Enter}');
		expect(await screen.findByText('Looking through your search…')).toBeInTheDocument();
		expect(screen.getByText('which jobs are quiet')).toBeInTheDocument();
		expect(input()).toBeDisabled();
		reply(chat(7, [q(1, 'which jobs are quiet'), a(2, 'None are quiet.')]));
		expect(await screen.findByText('None are quiet.')).toBeInTheDocument();
		expect(screen.queryByText('Looking through your search…')).toBeNull();
		expect(input()).toBeEnabled();
		expect(onChatId).toHaveBeenCalledWith(7);
		expect(screen.getByTestId('announcer')).toHaveTextContent('Answer ready.');
	});

	it('sends the page it is asked from with each question', async () => {
		const calls = mockRoutes({
			'GET /api/settings': () => settings,
			'POST /api/ask/chats': () => chat(7, [q(1, 'this job?'), a(2, 'Yes.')]),
			'POST /api/ask/chats/7/messages': () => chat(7, [q(1, 'this job?'), a(2, 'Yes.')]),
		});
		render(
			<MemoryRouter>
				<Announcer>
					<ChatView chatId={null} onChatId={vi.fn()} page="/pipeline?job=4" />
				</Announcer>
			</MemoryRouter>,
		);
		await userEvent.type(input(), 'this job?{Enter}');
		await screen.findByText('Yes.');
		await userEvent.type(input(), 'and?{Enter}');
		await waitFor(() => expect(calls).toHaveLength(2));
		expect(calls.map((c) => c.body)).toEqual([
			{ question: 'this job?', page: '/pipeline?job=4' },
			{ question: 'and?', page: '/pipeline?job=4' },
		]);
	});

	it('links chips to their href, and shows a chip without one as plain text', async () => {
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats/3': () =>
				chat(3, [
					q(1, 'quiet?'),
					a(2, 'Two jobs.', {
						sources: [
							{ kind: 'job', id: 4, label: 'Lumen Freight', href: '/pipeline?job=4' },
							{ kind: 'job', id: 5, label: 'Gone Corp', href: null },
						],
					}),
				]),
		});
		mount(3);
		const sources = await screen.findByRole('list', { name: 'Sources' });
		expect(within(sources).getByRole('link', { name: 'Lumen Freight' })).toHaveAttribute(
			'href',
			'/pipeline?job=4',
		);
		expect(within(sources).getByText('Gone Corp').closest('a')).toBeNull();
	});

	it.each<[ChatError, string]>([
		['unchecked', "Couldn't check this answer against your data."],
		['ai_no_tools', "This model couldn't look things up. Pick another in Settings → AI."],
		['ai_no_key', 'Add your Claude key in Settings'],
		['ai_unavailable', "Couldn't answer this. Try again."],
	])('shows the %s error with Try again, which retries', async (error, copy) => {
		const calls = mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats/3': () => chat(3, [q(1, 'quiet?'), a(2, '', { error })]),
			'POST /api/ask/chats/3/retry': () => chat(3, [q(1, 'quiet?'), a(2, 'All good now.')]),
		});
		mount(3);
		expect(await screen.findByText(copy)).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('All good now.')).toBeInTheDocument();
		expect(calls).toEqual([{ method: 'POST', url: '/api/ask/chats/3/retry', body: undefined }]);
	});

	it('sends on Enter, and Shift+Enter adds a line', async () => {
		const calls = mockRoutes({
			'GET /api/settings': () => settings,
			'POST /api/ask/chats': (body) =>
				chat(8, [q(1, (body as { question: string }).question), a(2, 'Done.')]),
		});
		mount();
		await userEvent.type(input(), 'line one{Shift>}{Enter}{/Shift}line two');
		expect(input()).toHaveValue('line one\nline two');
		expect(calls).toEqual([]);
		await userEvent.keyboard('{Enter}');
		expect(await screen.findByText('Done.')).toBeInTheDocument();
		expect(calls).toEqual([
			{ method: 'POST', url: '/api/ask/chats', body: { question: 'line one\nline two' } },
		]);
		expect(input()).toHaveValue('');
	});

	it('posts a follow-up to the open chat', async () => {
		const calls = mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats/3': () => chat(3, [q(1, 'quiet?'), a(2, 'Two.')]),
			'POST /api/ask/chats/3/messages': () =>
				chat(3, [q(1, 'quiet?'), a(2, 'Two.'), q(3, 'and offers?'), a(4, 'One offer.')]),
		});
		mount(3);
		await screen.findByText('Two.');
		await userEvent.type(input(), 'and offers?{Enter}');
		expect(await screen.findByText('One offer.')).toBeInTheDocument();
		expect(calls[0]).toMatchObject({ url: '/api/ask/chats/3/messages' });
	});

	it('names the provider of the ask task in the footer', async () => {
		mockRoutes({
			'GET /api/settings': () => ({
				...settings,
				ai: {
					...settings.ai,
					tasks: {
						...settings.ai.tasks,
						ask: { provider: 'openai', model: 'gpt-5', temperature: 0 },
					},
				},
			}),
		});
		mount();
		expect(
			await screen.findByText(
				/Answers use your jobs, rounds, tasks, DOL and offers, through OpenAI\./,
			),
		).toHaveTextContent(
			'Answers use your jobs, rounds, tasks, DOL and offers, through OpenAI. Never your email bodies. Change it in Settings → AI.',
		);
	});

	it('shows the chat as saved when a follow-up fails, with Try again on the stranded question', async () => {
		let saved = false;
		const calls = mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats/3': () =>
				chat(3, [q(1, 'quiet?'), a(2, 'Two.'), ...(saved ? [q(3, 'and offers?')] : [])]),
			'POST /api/ask/chats/3/messages': () => {
				saved = true;
				return new Response('{"error":"internal"}', { status: 500 });
			},
			'POST /api/ask/chats/3/retry': () =>
				chat(3, [q(1, 'quiet?'), a(2, 'Two.'), q(3, 'and offers?'), a(4, 'One offer.')]),
		});
		mount(3);
		await screen.findByText('Two.');
		await userEvent.type(input(), 'and offers?{Enter}');
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't send that. Try again.");
		expect(await screen.findByText("This question wasn't answered.")).toBeInTheDocument();
		expect(screen.getByText('and offers?')).toBeInTheDocument();
		expect(input()).toHaveValue('');
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByText('One offer.')).toBeInTheDocument();
		expect(screen.queryByText("This question wasn't answered.")).toBeNull();
		expect(calls.map((c) => c.url)).toEqual([
			'/api/ask/chats/3/messages',
			'/api/ask/chats/3/retry',
		]);
	});

	it('waits for a question the server is still answering, then shows the answer', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			let done = false;
			mockRoutes({
				'GET /api/settings': () => settings,
				'GET /api/ask/chats/3': () =>
					done
						? chat(3, [q(1, 'quiet?'), a(2, 'Two.')])
						: { ...chat(3, [q(1, 'quiet?')]), answering: true },
			});
			mount(3);
			expect(await screen.findByText('Still answering this question…')).toBeInTheDocument();
			expect(screen.queryByText("This question wasn't answered.")).toBeNull();
			expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
			done = true;
			await vi.advanceTimersByTimeAsync(STILL_ANSWERING_POLL);
			expect(await screen.findByText('Two.')).toBeInTheDocument();
			expect(screen.queryByText('Still answering this question…')).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('gives a follow-up back when the server never saved it', async () => {
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats/3': () => chat(3, [q(1, 'quiet?'), a(2, 'Two.')]),
			'POST /api/ask/chats/3/messages': () => new Response('{"error":"internal"}', { status: 500 }),
		});
		mount(3);
		await screen.findByText('Two.');
		await userEvent.type(input(), 'and offers?{Enter}');
		await screen.findByRole('alert');
		await waitFor(() => expect(input()).toHaveValue('and offers?'));
		expect(screen.queryByText("This question wasn't answered.")).toBeNull();
	});

	it('gives the question back when the send fails', async () => {
		mockRoutes({
			'GET /api/settings': () => settings,
			'POST /api/ask/chats': () => new Response('{"error":"busy"}', { status: 409 }),
		});
		mount();
		await userEvent.type(input(), 'quiet?{Enter}');
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'Still answering your last question.',
		);
		expect(input()).toHaveValue('quiet?');
	});
});
