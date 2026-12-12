import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApplicationCard } from './ApplicationCard';

describe('ApplicationCard', () => {
	it("links each pinned version's print page and PDF", () => {
		render(
			<ApplicationCard
				application={{
					date: '2026-11-01',
					method: 'Email',
					resume: { versionId: 11, n: 2, hasPdf: true },
					cover: { versionId: 21, n: 1, hasPdf: false },
					answers: { versionId: 31, n: 3, hasPdf: false },
					standardAnswers: null,
				}}
			/>,
		);
		expect(screen.getByText('Applied Nov 1 · Email')).toBeInTheDocument();
		const r = screen.getByRole('link', { name: 'Resume v2 (opens in a new tab)' });
		expect(r).toHaveAttribute('href', '/api/versions/11/print');
		expect(r).toHaveAttribute('target', '_blank');
		expect(screen.getByRole('link', { name: 'Resume v2 PDF' })).toHaveAttribute(
			'href',
			'/api/versions/11/pdf',
		);
		expect(
			screen.getByRole('link', { name: 'Cover letter v1 (opens in a new tab)' }),
		).toHaveAttribute('href', '/api/versions/21/print');
		expect(screen.queryByRole('link', { name: 'Cover letter v1 PDF' })).toBeNull();
		expect(
			screen.getByRole('link', { name: 'Answers v3 (opens in a new tab)' }),
		).toBeInTheDocument();
		expect(screen.queryByText('Standard answers shown')).toBeNull();
	});

	it('lists the standard answers Apply showed when no answers version was sent', () => {
		render(
			<ApplicationCard
				application={{
					date: '2026-11-01',
					method: null,
					resume: { versionId: 11, n: 2, hasPdf: false },
					cover: null,
					answers: null,
					standardAnswers: [{ label: 'Salary expectations', text: '$180k' }],
				}}
			/>,
		);
		expect(screen.getByText('Standard answers shown')).toBeInTheDocument();
		expect(screen.getByText('Salary expectations')).toBeInTheDocument();
		expect(screen.getByText('$180k')).toBeInTheDocument();
	});

	it('leaves the standard answers out when asked, as the job page does', () => {
		render(
			<ApplicationCard
				answers={false}
				application={{
					date: '2026-11-01',
					method: null,
					resume: { versionId: 11, n: 2, hasPdf: false },
					cover: null,
					answers: null,
					standardAnswers: [{ label: 'Salary expectations', text: '$180k' }],
				}}
			/>,
		);
		expect(screen.getByText('Applied Nov 1')).toBeInTheDocument();
		expect(
			screen.getByRole('link', { name: 'Resume v2 (opens in a new tab)' }),
		).toBeInTheDocument();
		expect(screen.queryByText('Standard answers shown')).toBeNull();
		expect(screen.queryByText('$180k')).toBeNull();
	});
});
