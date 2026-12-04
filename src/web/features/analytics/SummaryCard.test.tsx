import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SummaryView } from '../../../shared/analytics';
import { json } from '../../test-api';
import { SummaryCard } from './SummaryCard';

afterEach(() => vi.restoreAllMocks());

const view = (over: Partial<SummaryView> = {}): SummaryView => ({
	at: 1_794_500_000_000,
	paragraphs: ['You logged 4 activities.'],
	dropped: 0,
	stale: false,
	...over,
});

describe('SummaryCard', () => {
	it('writes once when there is none, showing Writing… while it waits', async () => {
		let release: (r: Response) => void = () => {};
		const spy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(() => new Promise<Response>((r) => (release = r)));
		render(<SummaryCard summary={null} range="8w" />);
		expect(await screen.findByText('Writing…')).toBeInTheDocument();
		expect(spy).toHaveBeenCalledTimes(1);
		expect(spy.mock.calls[0]?.[0]).toBe('/api/analytics/summary');
		expect(JSON.parse(String(spy.mock.calls[0]?.[1]?.body))).toEqual({ range: '8w' });
		release(json(200, view({ paragraphs: ['Four this week.'] })));
		expect(await screen.findByText('Four this week.')).toBeInTheDocument();
		expect(
			screen.getByText("Written by AI from the numbers above. It describes, it doesn't advise."),
		).toBeInTheDocument();
		expect(spy).toHaveBeenCalledTimes(1);
	});

	it('says how many paragraphs were left out, only when some were', async () => {
		const { unmount } = render(<SummaryCard summary={view({ dropped: 2 })} range="8w" />);
		expect(
			screen.getByText("2 left out because they didn't stick to the numbers."),
		).toBeInTheDocument();
		unmount();
		render(<SummaryCard summary={view({ dropped: 1 })} range="8w" />);
		expect(
			screen.getByText("1 left out because it didn't stick to the numbers."),
		).toBeInTheDocument();
		render(<SummaryCard summary={view()} range="4w" />);
		expect(screen.getAllByText(/left out because/)).toHaveLength(1);
	});

	it('an error shows Couldn’t write a summary this time and Write again retries', async () => {
		const spy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(json(502, { error: 'ai_failed' }))
			.mockResolvedValueOnce(json(200, view({ paragraphs: ['Better.'] })));
		render(<SummaryCard summary={null} range="8w" />);
		expect(await screen.findByText("Couldn't write a summary this time")).toBeInTheDocument();
		await userEvent.click(screen.getByRole('button', { name: 'Write again' }));
		expect(await screen.findByText('Better.')).toBeInTheDocument();
		expect(spy).toHaveBeenCalledTimes(2);
	});

	it('an empty paragraph list reads as a failure', () => {
		render(<SummaryCard summary={view({ paragraphs: [] })} range="8w" />);
		expect(screen.getByText("Couldn't write a summary this time")).toBeInTheDocument();
	});

	it('stale shows the note', () => {
		const spy = vi.spyOn(globalThis, 'fetch');
		render(<SummaryCard summary={view({ stale: true })} range="8w" />);
		expect(screen.getByText('You logged 4 activities.')).toBeInTheDocument();
		expect(screen.getByText('Your numbers changed since this was written')).toBeInTheDocument();
		expect(spy).not.toHaveBeenCalled();
	});
	it('a refetch of the same range shows the summary it brought', () => {
		const spy = vi.spyOn(globalThis, 'fetch');
		const { rerender } = render(<SummaryCard summary={view()} range="8w" />);
		expect(screen.getByText('You logged 4 activities.')).toBeInTheDocument();
		rerender(
			<SummaryCard summary={view({ paragraphs: ['You logged 6.'], stale: true })} range="8w" />,
		);
		expect(screen.getByText('You logged 6.')).toBeInTheDocument();
		expect(screen.queryByText('You logged 4 activities.')).toBeNull();
		expect(screen.getByText('Your numbers changed since this was written')).toBeInTheDocument();
		expect(spy).not.toHaveBeenCalled();
	});

	it('a rewrite stays shown until the page brings a newer summary', async () => {
		const first = view();
		vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			json(200, view({ paragraphs: ['Rewritten.'] })),
		);
		const { rerender } = render(<SummaryCard summary={first} range="8w" />);
		await userEvent.click(screen.getByRole('button', { name: 'Write again' }));
		expect(await screen.findByText('Rewritten.')).toBeInTheDocument();
		// The same prop again (a re-render, not a refetch) keeps the rewrite.
		rerender(<SummaryCard summary={first} range="8w" />);
		expect(screen.getByText('Rewritten.')).toBeInTheDocument();
	});

	it('Write again flashes the new summary when it lands; the first write on its own does not', async () => {
		vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(json(200, view({ paragraphs: ['First.'] })))
			.mockResolvedValueOnce(json(200, view({ paragraphs: ['Again.'] })));
		render(<SummaryCard summary={null} range="8w" />);
		const first = await screen.findByText('First.');
		expect(first.closest('[data-pulse]')).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Write again' }));
		const again = await screen.findByText('Again.');
		expect(again.closest('[data-pulse]')).toHaveAttribute('data-pulse', 'ok');
	});
});
