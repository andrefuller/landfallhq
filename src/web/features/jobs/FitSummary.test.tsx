import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { FitBreakdown } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { FitSummary } from './FitSummary';

const req = (text: string, kind: 'must' | 'nice', result: 'met' | 'partial' | 'missing') => ({
	text,
	kind,
	result,
	factIds: [],
	note: '',
	downgraded: false,
});
const breakdown: FitBreakdown = {
	requirements: [
		req('TypeScript', 'must', 'met'),
		req('Postgres', 'must', 'partial'),
		req('On-call rota', 'must', 'missing'),
		req('Rust', 'nice', 'missing'),
		req('Kafka', 'nice', 'missing'),
		req('Go', 'nice', 'missing'),
		req('React', 'nice', 'met'),
	],
};
const mount = (
	job: { id: number; fitScore: number | null; fitBreakdown: FitBreakdown | null },
	onScored = vi.fn(async () => {}),
) =>
	render(
		<MemoryRouter>
			<FitSummary job={job} onScored={onScored} />
		</MemoryRouter>,
	);

describe('FitSummary', () => {
	it('sums it up: the score, how many of each were met, and the gaps', () => {
		mount({ id: 1, fitScore: 52, fitBreakdown: breakdown });
		const card = screen.getByRole('region', { name: 'Fit 52' });
		expect(within(card).getByText('1 of 3 met · 1 partly')).toBeInTheDocument();
		expect(within(card).getByText('1 of 4 met')).toBeInTheDocument();
		const gaps = within(card)
			.getAllByRole('listitem')
			.map((li) => li.textContent);
		// Missing must-haves first, three shown, then a count.
		expect(gaps).toEqual(['Must-have: On-call rota', 'Rust', 'Kafka', 'and 1 more']);
		expect(within(card).getByRole('button', { name: 'Rescore' })).toBeInTheDocument();
		// Brief: no notes or evidence here; those are on each requirement.
		expect(within(card).queryByText('TypeScript')).toBeNull();
	});

	it('says when it has not been scored, or there is nothing to score', () => {
		const view = mount({ id: 1, fitScore: null, fitBreakdown: null });
		expect(screen.getByText('Not scored yet.')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Score fit' })).toBeInTheDocument();
		view.unmount();
		mount({ id: 1, fitScore: null, fitBreakdown: { requirements: [] } });
		expect(screen.getByText('No requirements to score')).toBeInTheDocument();
	});

	it('scores on demand, then lets the page reload the job', async () => {
		const onScored = vi.fn(async () => {});
		const calls = mockRoutes({
			'POST /api/jobs/1/fit': () => ({ id: 1, fitScore: 55, fitBreakdown: breakdown }),
		});
		mount({ id: 1, fitScore: null, fitBreakdown: null }, onScored);
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(calls[0]?.url).toBe('/api/jobs/1/fit');
		expect(onScored).toHaveBeenCalled();
	});

	it('links to Profile when there is no profile', async () => {
		mockRoutes({ 'POST /api/jobs/1/fit': () => json(409, { error: 'no_profile' }) });
		mount({ id: 1, fitScore: null, fitBreakdown: null });
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(
			await screen.findByRole('link', { name: 'Import your profile to score fit' }),
		).toHaveAttribute('href', '/profile');
	});

	it('explains a 400, a missing key and other failures', async () => {
		const reply = { code: 400, error: 'bad_request', provider: undefined as string | undefined };
		mockRoutes({
			'POST /api/jobs/1/fit': () =>
				json(reply.code, { error: reply.error, provider: reply.provider }),
		});
		mount({ id: 1, fitScore: null, fitBreakdown: null });
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(
			await screen.findByText('Add a description or requirements to score fit'),
		).toBeInTheDocument();
		reply.code = 409;
		reply.error = 'ai_no_key';
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(
			await screen.findByRole('link', { name: 'Add your Claude key in Settings' }),
		).toHaveAttribute('href', '/settings/ai');
		reply.code = 502;
		reply.error = 'ai_unavailable';
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(await screen.findByText("Couldn't score fit. Try again.")).toBeInTheDocument();
	});
});
