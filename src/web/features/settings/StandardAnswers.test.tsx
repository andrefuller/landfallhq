import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { StandardAnswers } from './StandardAnswers';

describe('StandardAnswers', () => {
	it('says Loading… until the answers arrive', async () => {
		mockRoutes({ 'GET /api/settings': () => DEFAULT_SETTINGS });
		render(<StandardAnswers />);
		expect(screen.getByText('Loading…')).toBeInTheDocument();
		expect(await screen.findByLabelText('Work authorization')).toBeInTheDocument();
	});

	it('a failed load offers Try again, which loads the answers', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/settings': () => (fails ? json(500, { error: 'boom' }) : DEFAULT_SETTINGS),
		});
		render(<StandardAnswers />);
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't load your standard answers.",
		);
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(await screen.findByLabelText('Work authorization')).toBeInTheDocument();
		expect(screen.queryByRole('alert')).not.toBeInTheDocument();
	});

	it('saves the four answers with PUT /api/settings', async () => {
		const calls = mockRoutes({
			'GET /api/settings': () => ({
				theme: 'dark',
				answers: { workAuthorization: 'US citizen', salary: '', startDate: '', relocation: '' },
			}),
			'PUT /api/settings': () => json(200, {}),
		});
		render(<StandardAnswers />);
		const wa = await screen.findByLabelText('Work authorization');
		expect(wa).toHaveValue('US citizen');
		await userEvent.type(screen.getByLabelText('Salary expectations'), '$150k');
		await userEvent.type(screen.getByLabelText('Start date'), 'Two weeks');
		await userEvent.type(screen.getByLabelText('Relocation'), 'Remote only');
		await userEvent.click(screen.getByRole('button', { name: 'Save standard answers' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		expect(calls[0]).toMatchObject({
			method: 'PUT',
			url: '/api/settings',
			body: {
				answers: {
					workAuthorization: 'US citizen',
					salary: '$150k',
					startDate: 'Two weeks',
					relocation: 'Remote only',
				},
			},
		});
		expect(await screen.findByText('Standard answers saved.')).toBeInTheDocument();
	});

	it('a failed save says so, keeps what they typed, and reports the edits as unsaved', async () => {
		mockRoutes({
			'GET /api/settings': () => ({
				theme: 'dark',
				answers: { workAuthorization: '', salary: '', startDate: '', relocation: '' },
			}),
			'PUT /api/settings': () => json(500, { error: 'unknown' }),
		});
		const dirty: boolean[] = [];
		render(<StandardAnswers onDirtyChange={(d) => dirty.push(d)} />);
		await userEvent.type(await screen.findByLabelText('Salary expectations'), '$1');
		expect(dirty.at(-1)).toBe(true);
		await userEvent.click(screen.getByRole('button', { name: 'Save standard answers' }));
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't save your standard answers.",
		);
		expect(screen.getByLabelText('Salary expectations')).toHaveValue('$1');
		expect(screen.queryByText('Standard answers saved.')).toBeNull();
		expect(dirty.at(-1)).toBe(true);
	});
});
