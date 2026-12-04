import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChatSummary } from '../../../shared/ask';
import { json, mockHoverNone, mockRoutes } from '../../test-api';
import { settings } from './fixtures';
import { PastChats } from './PastChats';

const DAY = 86_400_000;
const chats = (): ChatSummary[] => [
	{
		id: 2,
		title: 'Compare my offers',
		firstQuestion: 'compare my two offers',
		updatedAt: Date.now(),
	},
	{
		id: 1,
		title: 'Quiet jobs',
		firstQuestion: 'which jobs are quiet',
		updatedAt: Date.now() - 5 * DAY,
	},
];

const mount = (props: Partial<Parameters<typeof PastChats>[0]> = {}) => {
	const calls = mockRoutes({
		'GET /api/settings': () => settings,
		'GET /api/ask/chats': () => ({ chats: chats() }),
		'DELETE /api/ask/chats/2': () => json(204, null),
	});
	const onPick = vi.fn();
	const onNew = vi.fn();
	const onDeleted = vi.fn();
	render(<PastChats onPick={onPick} onNew={onNew} onDeleted={onDeleted} {...props} />);
	return { calls, onPick, onNew, onDeleted };
};

const pt = (clientX: number) => [{ identifier: 1, clientX, clientY: 0 }];

describe('PastChats', () => {
	it('puts New chat first, then the chats under Today and Earlier', async () => {
		const { onPick, onNew } = mount();
		const today = await screen.findByRole('list', { name: 'Today' });
		const earlier = screen.getByRole('list', { name: 'Earlier' });
		const first = screen.getAllByRole('button')[0];
		expect(first).toHaveTextContent('New chat');
		expect(within(today).getByText('Compare my offers')).toBeInTheDocument();
		expect(within(today).getByText(/compare my two offers/)).toBeInTheDocument();
		expect(within(earlier).getByText('Quiet jobs')).toBeInTheDocument();
		const day = new Date(Date.now() - 5 * DAY).toLocaleDateString('en-US', {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			timeZone: 'America/New_York',
		});
		expect(within(earlier).getByText(`${day} · which jobs are quiet`)).toBeInTheDocument();
		await userEvent.click(first as HTMLElement);
		expect(onNew).toHaveBeenCalled();
		await userEvent.click(within(earlier).getByRole('button', { name: /^Quiet jobs/ }));
		expect(onPick).toHaveBeenCalledWith(1);
	});

	it('deletes a chat from its delete button and drops the row', async () => {
		const { calls, onDeleted } = mount();
		const del = await screen.findByRole('button', { name: 'Delete Compare my offers' });
		del.focus();
		expect(del).toHaveFocus();
		await userEvent.click(del);
		expect(calls).toEqual([{ method: 'DELETE', url: '/api/ask/chats/2', body: undefined }]);
		await vi.waitFor(() => expect(screen.queryByText('Compare my offers')).toBeNull());
		expect(onDeleted).toHaveBeenCalledWith(2);
	});

	it("a deleted chat folds away at once, and comes back with a note if it can't be deleted", async () => {
		let answer: (r: Response) => void = () => {};
		mount();
		mockRoutes({
			'GET /api/settings': () => settings,
			'GET /api/ask/chats': () => ({ chats: chats() }),
			'DELETE /api/ask/chats/2': () => new Promise<Response>((r) => (answer = r)),
		});
		const del = await screen.findByRole('button', { name: 'Delete Compare my offers' });
		const row = del.closest('li') as HTMLElement;
		await userEvent.click(del);
		expect(row).toHaveAttribute('aria-hidden', 'true');
		expect(del).toBeDisabled();
		await act(async () => answer(json(500, { error: 'boom' })));
		expect(
			await screen.findByText('Couldn\'t delete "Compare my offers". Try again.'),
		).toBeInTheDocument();
		expect(row).not.toHaveAttribute('aria-hidden');
	});

	it('reveals Delete on a swipe left on a touch screen', async () => {
		mockHoverNone();
		mount();
		const title = await screen.findByText('Compare my offers');
		const row = title.closest('li') as HTMLElement;
		expect(row).not.toHaveAttribute('data-revealed');
		fireEvent.touchStart(row, { touches: pt(300), changedTouches: pt(300) });
		fireEvent.touchMove(row, { touches: pt(150), changedTouches: pt(150), cancelable: true });
		fireEvent.touchEnd(row, { touches: [], changedTouches: pt(150) });
		expect(row).toHaveAttribute('data-revealed');
		expect(within(row).getByRole('button', { name: 'Delete Compare my offers' })).toBeVisible();
	});
});
