import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { InterviewRow } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { InterviewForm } from './InterviewForm';

const baseRound: InterviewRow = {
	id: 5,
	jobId: 1,
	round: 1,
	kind: 'technical',
	startsAt: '2026-11-05T15:30:00Z',
	durationMin: 60,
	location: null,
	people: null,
	prepNotes: null,
	askedFor: null,
	outcome: 'pending',
	createdAt: 0,
};

const TZ = 'America/New_York';

const routes = {
	'GET /api/contacts': () => ({ contacts: [] }),
	'POST /api/jobs/1/interviews': () => ({ id: 9 }),
	'PATCH /api/interviews/5': () => ({}),
};

/** Renders the form (a new round, or `round` to edit) with my settings' lead time, if given. */
function mount(round?: InterviewRow, leadMinutes?: number) {
	const calls = mockRoutes(
		leadMinutes === undefined
			? routes
			: { ...routes, 'GET /api/settings': () => ({ notify: { leadMinutes } }) },
	);
	render(
		<InterviewForm jobId={1} timeZone={TZ} round={round} onSaved={() => {}} onCancel={() => {}} />,
	);
	return calls;
}

const submit = async () => {
	await userEvent.click(screen.getByRole('button', { name: 'Save round' }));
	await screen.findByRole('button', { name: 'Save round' });
};

describe('InterviewForm', () => {
	it('offers Portfolio review as a type', () => {
		render(<InterviewForm jobId={1} timeZone={TZ} onSaved={() => {}} onCancel={() => {}} />);
		expect(screen.getByRole('option', { name: 'Portfolio review' })).toHaveValue(
			'portfolio_review',
		);
	});

	it('They asked for is saved with the round', async () => {
		const calls = mount({ ...baseRound, askedFor: 'Send updated resume' });
		const box = screen.getByLabelText('They asked for');
		expect(box).toHaveValue('Send updated resume');
		await userEvent.clear(box);
		await userEvent.type(box, 'Send updated resume and two references');
		await submit();
		expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({
			askedFor: 'Send updated resume and two references',
		});
	});

	it('emptying They asked for clears it', async () => {
		const calls = mount({ ...baseRound, askedFor: 'Send updated resume' });
		await userEvent.clear(screen.getByLabelText('They asked for'));
		await submit();
		expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({ askedFor: null });
	});

	it('Reminders defaults to Use my settings and a new round sends neither field', async () => {
		const calls = mount();
		expect(screen.getByLabelText('Reminders')).toHaveDisplayValue('Use my settings');
		expect(screen.queryByLabelText('Evening before')).toBeNull();
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-05T10:30');
		await submit();
		const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/interviews'));
		expect(post?.body).not.toHaveProperty('remindEvening');
		expect(post?.body).not.toHaveProperty('remindMinutes');
	});

	it('Custom shows Evening before and Before it starts, and a new round sends both', async () => {
		const calls = mount();
		await userEvent.selectOptions(screen.getByLabelText('Reminders'), 'Custom');
		expect(screen.getByLabelText('Evening before')).toBeChecked();
		expect(screen.getByLabelText('Before it starts')).toHaveDisplayValue('1 hour');
		await userEvent.click(screen.getByLabelText('Evening before'));
		await userEvent.selectOptions(screen.getByLabelText('Before it starts'), '30 min');
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-05T10:30');
		await submit();
		const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/interviews'));
		expect(post?.body).toMatchObject({ remindEvening: false, remindMinutes: 30 });
	});

	it('editing a round with custom values shows them', async () => {
		mount({ ...baseRound, remindEvening: false, remindMinutes: 15 });
		expect(screen.getByLabelText('Reminders')).toHaveDisplayValue('Custom');
		expect(screen.getByLabelText('Evening before')).not.toBeChecked();
		expect(screen.getByLabelText('Before it starts')).toHaveDisplayValue('15 min');
	});

	it('a half-null round starts on Custom with defaults for the null one', async () => {
		mount({ ...baseRound, remindEvening: null, remindMinutes: 30 });
		expect(screen.getByLabelText('Reminders')).toHaveDisplayValue('Custom');
		expect(screen.getByLabelText('Evening before')).toBeChecked();
		expect(screen.getByLabelText('Before it starts')).toHaveDisplayValue('30 min');
	});

	it('Custom on a new round starts from my Notifications settings: evening on, my lead time', async () => {
		const calls = mount(undefined, 30);
		await userEvent.selectOptions(screen.getByLabelText('Reminders'), 'Custom');
		expect(screen.getByLabelText('Evening before')).toBeChecked();
		await waitFor(() => expect(screen.getByLabelText('Before it starts')).toHaveValue('30'));
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-05T10:30');
		await submit();
		const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/interviews'));
		expect(post?.body).toMatchObject({ remindEvening: true, remindMinutes: 30 });
	});

	it('an edited round keeps its own values and fills a null lead from my settings', async () => {
		mount({ ...baseRound, remindEvening: false, remindMinutes: null }, 15);
		expect(screen.getByLabelText('Evening before')).not.toBeChecked();
		await waitFor(() => expect(screen.getByLabelText('Before it starts')).toHaveValue('15'));
		cleanup();
		mount({ ...baseRound, remindEvening: null, remindMinutes: 120 }, 15);
		expect(screen.getByLabelText('Evening before')).toBeChecked();
		// Let the settings arrive: the round's own 120 stays.
		await new Promise((r) => setTimeout(r, 10));
		expect(screen.getByLabelText('Before it starts')).toHaveValue('120');
	});

	it('editing: staying on Use my settings sends neither; switching back sends both null', async () => {
		let calls = mount({ ...baseRound, remindEvening: null, remindMinutes: null });
		expect(screen.getByLabelText('Reminders')).toHaveDisplayValue('Use my settings');
		await submit();
		let patch = calls.find((c) => c.method === 'PATCH');
		expect(patch?.body).not.toHaveProperty('remindEvening');
		expect(patch?.body).not.toHaveProperty('remindMinutes');

		cleanup();
		calls = mount({ ...baseRound, remindEvening: true, remindMinutes: 15 });
		await userEvent.selectOptions(screen.getByLabelText('Reminders'), 'Use my settings');
		await submit();
		patch = calls.find((c) => c.method === 'PATCH');
		expect(patch?.body).toMatchObject({ remindEvening: null, remindMinutes: null });
	});
	it('editing a custom round without touching Reminders sends its values unchanged', async () => {
		const calls = mount({ ...baseRound, remindEvening: false, remindMinutes: 15 }, 60);
		// Let the settings arrive: they must not replace the round's own 15.
		await new Promise((r) => setTimeout(r, 10));
		await submit();
		const patch = calls.find((c) => c.method === 'PATCH');
		expect(patch?.body).toMatchObject({ remindEvening: false, remindMinutes: 15 });
	});
	it('Custom before my settings load: Save waits for them, then sends my lead time', async () => {
		let release: (r: Response) => void = () => {};
		const pending = new Promise<Response>((r) => {
			release = r;
		});
		const calls = mockRoutes({ ...routes, 'GET /api/settings': () => pending });
		render(<InterviewForm jobId={1} timeZone={TZ} onSaved={() => {}} onCancel={() => {}} />);
		await userEvent.selectOptions(screen.getByLabelText('Reminders'), 'Custom');
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-05T10:30');
		expect(screen.getByRole('button', { name: 'Save round' })).toBeDisabled();
		release(json(200, { notify: { leadMinutes: 30 } }));
		await waitFor(() => expect(screen.getByRole('button', { name: 'Save round' })).toBeEnabled());
		expect(screen.getByLabelText('Before it starts')).toHaveValue('30');
		await submit();
		const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/interviews'));
		expect(post?.body).toMatchObject({ remindEvening: true, remindMinutes: 30 });
	});

	it('Custom before my settings load: a lead they pick is sent as picked', async () => {
		const calls = mockRoutes({ ...routes, 'GET /api/settings': () => new Promise(() => {}) });
		render(<InterviewForm jobId={1} timeZone={TZ} onSaved={() => {}} onCancel={() => {}} />);
		await userEvent.selectOptions(screen.getByLabelText('Reminders'), 'Custom');
		await userEvent.selectOptions(screen.getByLabelText('Before it starts'), '15 min');
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-05T10:30');
		await submit();
		const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/interviews'));
		expect(post?.body).toMatchObject({ remindMinutes: 15 });
	});

	it('a lead time outside the offered list still shows, and is kept', async () => {
		const calls = mount(undefined, 45);
		await userEvent.selectOptions(screen.getByLabelText('Reminders'), 'Custom');
		await waitFor(() => expect(screen.getByLabelText('Before it starts')).toHaveValue('45'));
		expect(screen.getByLabelText('Before it starts')).toHaveDisplayValue('45 min');
		await userEvent.type(screen.getByLabelText('Starts'), '2026-11-05T10:30');
		await submit();
		const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/interviews'));
		expect(post?.body).toMatchObject({ remindMinutes: 45 });
		cleanup();
		mount({ ...baseRound, remindEvening: true, remindMinutes: 180 });
		expect(screen.getByLabelText('Before it starts')).toHaveDisplayValue('3 hours');
	});

	it("reads and sends Starts as wall time in the settings' zone, not the browser's", async () => {
		// A zone that isn't the test machine's, so the browser's zone can't pass by chance.
		const tz =
			Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Tokyo'
				? 'America/Chicago'
				: 'Asia/Tokyo';
		const calls = mockRoutes(routes);
		render(
			<InterviewForm
				jobId={1}
				round={baseRound}
				timeZone={tz}
				onSaved={() => {}}
				onCancel={() => {}}
			/>,
		);
		const starts = screen.getByLabelText('Starts');
		expect(starts).toHaveValue(tz === 'Asia/Tokyo' ? '2026-11-06T00:30' : '2026-11-05T09:30');
		await submit();
		expect(calls.find((c) => c.method === 'PATCH')?.body).toMatchObject({
			startsAt: '2026-11-05T15:30:00.000Z',
		});
	});
});
