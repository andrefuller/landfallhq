import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { FitBreakdown } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { FitPanel } from './FitPanel';

const breakdown: FitBreakdown = {
	requirements: [
		{
			text: 'TypeScript',
			kind: 'must',
			result: 'met',
			factIds: [1],
			note: 'Used daily',
			downgraded: false,
		},
		{
			text: 'Postgres',
			kind: 'must',
			result: 'partial',
			factIds: [2],
			note: 'Some',
			downgraded: false,
		},
		{ text: 'Rust', kind: 'nice', result: 'missing', factIds: [], note: '', downgraded: true },
	],
};
const fact = (id: number, text: string) => ({ id, kind: 'bullet', text });
const profile = { facts: [fact(1, 'Built a TS monorepo'), fact(2, 'Tuned Postgres queries')] };
const mount = (
	job: { id: number; fitScore: number | null; fitBreakdown: FitBreakdown | null },
	onScored = vi.fn(),
) =>
	render(
		<MemoryRouter>
			<FitPanel job={job as never} onScored={onScored} />
		</MemoryRouter>,
	);

describe('FitPanel', () => {
	it('shows the score, each requirement and the cited facts', async () => {
		mockRoutes({ 'GET /api/profile': () => profile });
		mount({ id: 1, fitScore: 80, fitBreakdown: breakdown });
		expect(screen.getByText('Fit 80')).toBeInTheDocument();
		expect(screen.getByText('Met')).toBeInTheDocument();
		expect(screen.getByText('Partly')).toBeInTheDocument();
		expect(screen.getByText('Missing')).toBeInTheDocument();
		expect(await screen.findByText('Built a TS monorepo')).toBeInTheDocument();
		expect(screen.getByText('Tuned Postgres queries')).toBeInTheDocument();
		expect(screen.getByText('No evidence in your profile')).toBeInTheDocument();
		expect(screen.getByRole('button', { name: 'Rescore' })).toBeInTheDocument();
	});

	it('scores on demand', async () => {
		const onScored = vi.fn();
		const calls = mockRoutes({
			'GET /api/profile': () => profile,
			'POST /api/jobs/1/fit': () => ({
				id: 1,
				fitScore: 55,
				fitBreakdown: breakdown,
				fitScoredAt: 1,
			}),
		});
		mount({ id: 1, fitScore: null, fitBreakdown: null }, onScored);
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(await screen.findByText('Fit 55')).toBeInTheDocument();
		expect(calls[0]?.url).toBe('/api/jobs/1/fit');
		expect(onScored).toHaveBeenCalled();
	});

	it('says so when there are no requirements to score', async () => {
		mockRoutes({ 'GET /api/profile': () => profile });
		mount({ id: 1, fitScore: null, fitBreakdown: { requirements: [] } });
		expect(screen.getByText('No requirements to score')).toBeInTheDocument();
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
		reply.provider = 'openai';
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(
			await screen.findByRole('link', { name: 'Add your OpenAI key in Settings' }),
		).toHaveAttribute('href', '/settings/ai');
		reply.code = 502;
		reply.error = 'ai_unavailable';
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		expect(await screen.findByText("Couldn't score fit. Try again.")).toBeInTheDocument();
	});
});

describe('FitPanel across jobs', () => {
	it('does not carry a fresh score over to another job', async () => {
		mockRoutes({
			'GET /api/profile': () => profile,
			'POST /api/jobs/1/fit': () => ({
				id: 1,
				fitScore: 55,
				fitBreakdown: breakdown,
				fitScoredAt: 1,
			}),
		});
		const view = mount({ id: 1, fitScore: null, fitBreakdown: null });
		await userEvent.click(screen.getByRole('button', { name: 'Score fit' }));
		await screen.findByText('Fit 55');
		view.rerender(
			<MemoryRouter>
				<FitPanel job={{ id: 2, fitScore: null, fitBreakdown: null } as never} onScored={vi.fn()} />
			</MemoryRouter>,
		);
		expect(screen.queryByText('Fit 55')).not.toBeInTheDocument();
	});
});
