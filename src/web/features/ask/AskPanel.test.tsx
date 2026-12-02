import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { PasteBox } from '../../components/shell/PasteBox';
import { mockRoutes } from '../../test-api';
import { Announcer } from '../moments/announce';
import { AskPanel } from './AskPanel';
import { AskProvider, useAsk } from './AskProvider';
import { a, chat, q, settings } from './fixtures';

function Probe() {
	const { openAsk } = useAsk();
	return (
		<button type="button" onClick={() => openAsk({ question: 'which jobs are quiet' })}>
			probe
		</button>
	);
}

const routes = () =>
	mockRoutes({
		'GET /api/settings': () => settings,
		'POST /api/ask/chats': (b) =>
			chat(7, [q(1, (b as { question: string }).question), a(2, 'Two are quiet.')]),
		'POST /api/ask/chats/7/messages': (b) =>
			chat(7, [
				q(1, 'which jobs are quiet'),
				a(2, 'Two are quiet.'),
				q(3, (b as { question: string }).question),
				a(4, 'One offer.'),
			]),
		'GET /api/ask/chats': () => ({
			chats: [{ id: 5, title: 'Old chat', firstQuestion: 'old question', updatedAt: Date.now() }],
		}),
		'GET /api/ask/chats/5': () => chat(5, [q(1, 'old question'), a(2, 'Old answer.')], 'Old chat'),
	});

const mount = () =>
	render(
		<MemoryRouter>
			<Announcer>
				<AskProvider>
					<PasteBox />
					<Probe />
					<Routes>
						<Route path="/" element={<Link to="/pipeline">to pipeline</Link>} />
						<Route path="/pipeline" element={<p>pipeline page</p>} />
					</Routes>
					<AskPanel />
				</AskProvider>
			</Announcer>
		</MemoryRouter>,
	);
const panel = () => screen.getByRole('complementary', { name: 'Ask' });

describe('AskPanel', () => {
	it('opens the 440px panel and posts the question', async () => {
		const calls = routes();
		mount();
		expect(screen.queryByRole('complementary', { name: 'Ask' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'probe' }));
		expect(panel()).toHaveClass('w-[440px]');
		expect(await within(panel()).findByText('Two are quiet.')).toBeInTheDocument();
		expect(calls).toEqual([
			{
				method: 'POST',
				url: '/api/ask/chats',
				body: { question: 'which jobs are quiet', page: '/' },
			},
		]);
		expect(within(panel()).getByRole('heading', { name: 'Quiet jobs' })).toBeInTheDocument();
	});

	it('closes on Escape and on Close', async () => {
		routes();
		mount();
		await userEvent.click(screen.getByRole('button', { name: 'probe' }));
		await within(panel()).findByText('Two are quiet.');
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('complementary', { name: 'Ask' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'probe' }));
		await userEvent.click(within(panel()).getByRole('button', { name: 'Close' }));
		expect(screen.queryByRole('complementary', { name: 'Ask' })).toBeNull();
	});

	it('switches to past chats, and choosing one loads it', async () => {
		routes();
		mount();
		await userEvent.click(screen.getByRole('button', { name: 'probe' }));
		await within(panel()).findByText('Two are quiet.');
		await userEvent.click(within(panel()).getByRole('button', { name: 'Past chats' }));
		await userEvent.click(await within(panel()).findByRole('button', { name: /^Old chat/ }));
		expect(await within(panel()).findByText('Old answer.')).toBeInTheDocument();
		expect(within(panel()).getByRole('heading', { name: 'Old chat' })).toBeInTheDocument();
	});

	it('stays open across a route change, and asks from the new page', async () => {
		const calls = routes();
		mount();
		await userEvent.click(screen.getByRole('button', { name: 'probe' }));
		await within(panel()).findByText('Two are quiet.');
		await userEvent.click(screen.getByRole('link', { name: 'to pipeline' }));
		expect(screen.getByText('pipeline page')).toBeInTheDocument();
		expect(within(panel()).getByText('Two are quiet.')).toBeInTheDocument();
		await userEvent.type(screen.getByRole('combobox'), 'and offers{Enter}');
		await within(panel()).findByText('One offer.');
		expect(calls.at(-1)).toMatchObject({
			url: '/api/ask/chats/7/messages',
			body: { question: 'and offers', page: '/pipeline' },
		});
	});

	it('sends a header box question to the open chat, and New chat starts a fresh one', async () => {
		const calls = routes();
		mount();
		const box = screen.getByRole('combobox');
		await userEvent.type(box, 'which jobs are quiet{Enter}');
		await within(panel()).findByText('Two are quiet.');
		await userEvent.type(box, 'and offers{Enter}');
		expect(await within(panel()).findByText('One offer.')).toBeInTheDocument();
		await userEvent.click(within(panel()).getByRole('button', { name: 'New chat' }));
		expect(within(panel()).queryByText('One offer.')).toBeNull();
		await userEvent.type(box, 'fresh one{Enter}');
		await within(panel()).findByText('fresh one');
		expect(calls.map((c) => c.url)).toEqual([
			'/api/ask/chats',
			'/api/ask/chats/7/messages',
			'/api/ask/chats',
		]);
	});

	it('Escape on the header box menu keeps the panel open; Escape elsewhere closes it', async () => {
		routes();
		mount();
		const box = screen.getByRole('combobox');
		await userEvent.type(box, 'which jobs are quiet{Enter}');
		await within(panel()).findByText('Two are quiet.');
		await userEvent.type(box, 'and offers');
		expect(screen.getByRole('listbox')).toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('listbox')).toBeNull();
		expect(panel()).toBeInTheDocument();
		await userEvent.keyboard('{Escape}');
		expect(screen.queryByRole('complementary', { name: 'Ask' })).toBeNull();
	});

	it("keeps a new chat's first answer when closed before it arrives", async () => {
		let reply: (v: unknown) => void = () => {};
		const calls = mockRoutes({
			'GET /api/settings': () => settings,
			'POST /api/ask/chats': () =>
				new Promise((r) => {
					reply = r;
				}),
			'GET /api/ask/chats/7': () => chat(7, [q(1, 'which jobs are quiet'), a(2, 'Two are quiet.')]),
		});
		mount();
		await userEvent.click(screen.getByRole('button', { name: 'probe' }));
		await within(panel()).findByText('Looking through your search…');
		await userEvent.click(within(panel()).getByRole('button', { name: 'Close' }));
		expect(screen.queryByRole('complementary', { name: 'Ask' })).toBeNull();
		reply(chat(7, [q(1, 'which jobs are quiet'), a(2, 'Two are quiet.')]));
		await waitFor(() => expect(screen.getByTestId('announcer')).toHaveTextContent('Answer ready.'));
		await userEvent.click(screen.getByRole('button', { name: 'Open chat' }));
		expect(await within(panel()).findByText('Two are quiet.')).toBeInTheDocument();
		expect(within(panel()).getByRole('heading', { name: 'Quiet jobs' })).toBeInTheDocument();
		expect(calls).toHaveLength(1);
	});

	it('reloads the chat on reopen, for changes made in another tab', async () => {
		let later = false;
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats': () => ({
				chats: [{ id: 5, title: 'Old chat', firstQuestion: 'old question', updatedAt: Date.now() }],
			}),
			'GET /api/ask/chats/5': () =>
				chat(
					5,
					[
						q(1, 'old question'),
						a(2, 'Old answer.'),
						...(later ? [q(3, 'from the phone'), a(4, 'Phone answer.')] : []),
					],
					'Old chat',
				),
		});
		mount();
		await userEvent.click(screen.getByRole('button', { name: 'Open chat' }));
		await userEvent.click(within(panel()).getByRole('button', { name: 'Past chats' }));
		await userEvent.click(await within(panel()).findByRole('button', { name: /^Old chat/ }));
		await within(panel()).findByText('Old answer.');
		await userEvent.click(within(panel()).getByRole('button', { name: 'Close' }));
		later = true;
		await userEvent.click(screen.getByRole('button', { name: 'Open chat' }));
		expect(await within(panel()).findByText('Phone answer.')).toBeInTheDocument();
		expect(within(panel()).getByText('Old answer.')).toBeInTheDocument();
	});

	it('the ✦ button opens the panel without asking, and reopens the last chat', async () => {
		const calls = routes();
		mount();
		await userEvent.click(screen.getByRole('button', { name: 'Open chat' }));
		expect(within(panel()).getByRole('heading', { name: 'New chat' })).toBeInTheDocument();
		expect(calls).toEqual([]);
		await userEvent.click(within(panel()).getByRole('button', { name: 'Past chats' }));
		await userEvent.click(await within(panel()).findByRole('button', { name: /^Old chat/ }));
		await within(panel()).findByText('Old answer.');
		await userEvent.click(within(panel()).getByRole('button', { name: 'Close' }));
		expect(screen.queryByRole('complementary', { name: 'Ask' })).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Open chat' }));
		expect(await within(panel()).findByText('Old answer.')).toBeInTheDocument();
		expect(calls).toEqual([]);
	});
});
