import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { FitBreakdown, JobDetail } from '../../../shared/api';
import { mockRoutes } from '../../test-api';
import { Requirements } from './Requirements';

const breakdown: FitBreakdown = {
	requirements: [
		{
			text: 'TypeScript',
			kind: 'must',
			result: 'met',
			factIds: [1, 1],
			note: 'Used daily',
			downgraded: false,
		},
		{ text: 'Rust', kind: 'nice', result: 'missing', factIds: [], note: '', downgraded: true },
		{
			text: 'On-call',
			kind: 'must',
			result: 'partial',
			factIds: [2],
			note: 'Some',
			downgraded: false,
		},
	],
};
const job = (extra: Partial<JobDetail> = {}) =>
	({
		id: 1,
		mustHaves: ['TypeScript', 'Kafka'],
		niceToHaves: ['Rust'],
		fitBreakdown: breakdown,
		...extra,
	}) as JobDetail;
const profile = {
	facts: [
		{ id: 1, kind: 'bullet', text: 'Built a TS monorepo' },
		{ id: 2, kind: 'bullet', text: 'Ran the pager' },
	],
};
function mount(j = job()) {
	const calls = mockRoutes({
		'GET /api/profile': () => profile,
		'PATCH /api/jobs/1': () => ({}),
	});
	const onSaved = vi.fn(async () => {});
	render(<Requirements job={j} onSaved={onSaved} />);
	return { calls, onSaved };
}

describe('Requirements', () => {
	it('is one list, each line marked; opening one shows why', async () => {
		mount();
		const list = screen.getByRole('region', { name: 'Requirements' });
		const must = within(list).getAllByRole('list')[0] as HTMLElement;
		expect(
			within(must)
				.getAllByRole('listitem')
				.map((li) => li.textContent),
		).toEqual([
			expect.stringMatching(/^✓Met: TypeScript›/),
			expect.stringMatching(/^Kafka/),
			expect.stringMatching(/^◐Partly: On-call›/),
		]);
		// The note and each cited fact once, out of sight until it's opened.
		const ts = within(must).getByText('TypeScript').closest('details') as HTMLDetailsElement;
		expect(ts.open).toBe(false);
		await userEvent.click(within(ts).getByText('TypeScript'));
		expect(ts.open).toBe(true);
		expect(within(ts).getByText('Used daily')).toBeInTheDocument();
		expect(await within(ts).findAllByText('Built a TS monorepo')).toHaveLength(1);
		// Bulleted: the clamp is on the text inside each item, so the item keeps its bullet.
		const fact = within(ts).getByText('Built a TS monorepo');
		expect(fact).toHaveClass('line-clamp-3');
		const item = fact.closest('li') as HTMLElement;
		expect(item.className).not.toMatch(/line-clamp|flex|grid|block/);
		expect(item.closest('ul')).toHaveClass('list-disc');
		const rust = screen.getByText('Rust').closest('details') as HTMLElement;
		expect(within(rust).getByText('No evidence in your profile')).toBeInTheDocument();
	});

	it('a line only the scoring found can be read, not removed; a new line asks for a rescore', () => {
		mount();
		const onCall = screen.getByText('On-call').closest('li') as HTMLElement;
		expect(within(onCall).getByText('Found by the fit check in the description.')).toBeTruthy();
		expect(within(onCall).queryByRole('button', { name: /^Remove/ })).toBeNull();
		expect(screen.getByRole('button', { name: 'Remove Kafka' })).toBeInTheDocument();
		expect(screen.getByText(/Rescore to check them/)).toBeInTheDocument();
	});

	it('without a score, has no marks and no legend', () => {
		mount(job({ fitBreakdown: null }));
		expect(screen.queryByText('✓')).toBeNull();
		expect(screen.queryByText(/missing$/)).toBeNull();
		expect(screen.queryByText(/Rescore to check them/)).toBeNull();
		expect(screen.getByText('Kafka')).toBeInTheDocument();
	});

	it('adds and removes lines, saving each straight away', async () => {
		const { calls, onSaved } = mount();
		await userEvent.type(screen.getByRole('textbox', { name: 'Add a nice-to-have' }), 'Go{Enter}');
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: '/api/jobs/1',
				body: { niceToHaves: ['Rust', 'Go'] },
			}),
		);
		await userEvent.click(screen.getByRole('button', { name: 'Remove Kafka' }));
		await waitFor(() =>
			expect(calls).toContainEqual({
				method: 'PATCH',
				url: '/api/jobs/1',
				body: { mustHaves: ['TypeScript'] },
			}),
		);
		expect(onSaved).toHaveBeenCalledTimes(2);
	});
});
