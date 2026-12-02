import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { WrapUp, WrapUpApplyResponse } from '../../../shared/api';
import { json, mockRoutes } from '../../test-api';
import { wrapUpItem } from './fixtures';
import { WrapUpList } from './WrapUpList';

const ok = (over: Partial<WrapUpApplyResponse> = {}): WrapUpApplyResponse => ({
	withdrew: 0,
	closed: false,
	skipped: [],
	paused: false,
	done: [],
	...over,
});

function mount(item: WrapUp = wrapUpItem(), reply: () => unknown = () => ok()) {
	const calls = mockRoutes({ 'POST /api/wrapup/7/apply': reply });
	render(
		<>
			<h2 id="wrap">To wrap up your search</h2>
			<WrapUpList item={item} labelledBy="wrap" />
		</>,
	);
	return calls;
}

const WS5 = '/api/dol/weeks/2026-11-09/ws5.pdf';

/** jsdom has no object URLs and would navigate on a click: stub both. */
function stubDownload() {
	Object.assign(URL, { createObjectURL: () => 'blob:ws5', revokeObjectURL: () => {} });
	return { click: vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {}) };
}

const box = (name: string | RegExp) => screen.getByRole('checkbox', { name });
const wrapUp = () => screen.getByRole('button', { name: 'Wrap up' });

describe('WrapUpList', () => {
	it('starts with every item unticked and Wrap up disabled', () => {
		mount();
		expect(screen.getByRole('list', { name: 'To wrap up your search' })).toBeInTheDocument();
		expect(box('Withdraw from your 2 other open jobs')).not.toBeChecked();
		expect(box('Pause new matches')).not.toBeChecked();
		expect(box("Download this week's DOL form")).not.toBeChecked();
		expect(wrapUp()).toBeDisabled();
	});

	it('ticking Pause enables Wrap up, which sends only { pause: true }', async () => {
		const calls = mount(wrapUpItem(), () => ok({ paused: true, done: ['pause'] }));
		await userEvent.click(box('Pause new matches'));
		expect(wrapUp()).toBeEnabled();
		await userEvent.click(wrapUp());
		expect(calls).toEqual([{ method: 'POST', url: '/api/wrapup/7/apply', body: { pause: true } }]);
		expect(await screen.findByText('Paused matches.')).toBeInTheDocument();
		expect(box('Pause new matches Done')).toBeChecked();
		expect(box('Pause new matches Done')).toBeDisabled();
	});

	it('Withdraw sends every listed job with its statusId', async () => {
		const calls = mount(wrapUpItem(), () => ok({ withdrew: 2, done: ['withdraw'] }));
		await userEvent.click(box('Withdraw from your 2 other open jobs'));
		await userEvent.click(wrapUp());
		expect(calls[0]?.body).toEqual({
			withdraw: [
				{ jobId: 11, statusId: 2 },
				{ jobId: 12, statusId: 3 },
			],
		});
		expect(await screen.findByText('Withdrew 2 jobs.')).toBeInTheDocument();
	});

	it('Show lists the jobs, all ticked with the item; an unticked one is not sent', async () => {
		const calls = mount();
		await userEvent.click(screen.getByRole('button', { name: 'Show' }));
		expect(box(/Platform Engineer/)).not.toBeChecked();
		await userEvent.click(box('Withdraw from your 2 other open jobs'));
		expect(box(/Platform Engineer/)).toBeChecked();
		expect(box(/Data Engineer/)).toBeChecked();
		await userEvent.click(box(/Platform Engineer/));
		await userEvent.click(wrapUp());
		expect(calls[0]?.body).toEqual({ withdraw: [{ jobId: 12, statusId: 3 }] });
	});

	it('hides Withdraw when there are no other open jobs', () => {
		mount(wrapUpItem({ open: [] }));
		expect(screen.queryByRole('checkbox', { name: /Withdraw/ })).toBeNull();
		expect(screen.getAllByRole('checkbox')).toHaveLength(2);
	});

	it('names a skipped job in the result line', async () => {
		mount(wrapUpItem(), () =>
			ok({
				withdrew: 1,
				skipped: [{ jobId: 12, title: 'Data Engineer' }],
				paused: true,
				done: ['withdraw', 'pause'],
			}),
		);
		await userEvent.click(box('Withdraw from your 2 other open jobs'));
		await userEvent.click(box('Pause new matches'));
		await userEvent.click(wrapUp());
		expect(await screen.findByText(/Withdrew 1 job, paused matches\./)).toBeInTheDocument();
		expect(screen.getByText(/Skipped Data Engineer/)).toBeInTheDocument();
	});

	it("downloads the week's WS5 first, then applies with dol", async () => {
		const pdf = stubDownload();
		const order: string[] = [];
		const calls = mockRoutes({
			[`GET ${WS5}`]: () => {
				order.push('ws5');
				return new Response(new Blob(['%PDF']), { status: 200 });
			},
			'POST /api/wrapup/7/apply': () => {
				order.push('apply');
				return ok({ done: ['dol'] });
			},
		});
		render(<WrapUpList item={wrapUpItem()} labelledBy="wrap" />);
		await userEvent.click(box("Download this week's DOL form"));
		await userEvent.click(wrapUp());
		await screen.findByText(/DOL form/, { selector: 'p' });
		expect(order).toEqual(['ws5', 'apply']);
		expect(calls[0]?.body).toEqual({ dol: true });
		expect(pdf.click).toHaveBeenCalledTimes(1);
		const a = pdf.click.mock.contexts[0] as HTMLAnchorElement;
		expect(a.getAttribute('href')).toBe('blob:ws5');
		expect(a.getAttribute('download')).toBe('ws5-2026-11-09.pdf');
	});

	it('a failed download sends no apply with only DOL ticked, and says so', async () => {
		const pdf = stubDownload();
		const calls = mockRoutes({
			[`GET ${WS5}`]: () => json(500, { error: 'boom' }),
			'POST /api/wrapup/7/apply': () => ok({ done: ['dol'] }),
		});
		render(<WrapUpList item={wrapUpItem()} labelledBy="wrap" />);
		await userEvent.click(box("Download this week's DOL form"));
		await userEvent.click(wrapUp());
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"The app couldn't make this week's DOL form, so it isn't marked done. Try again later.",
		);
		expect(calls).toEqual([]);
		expect(pdf.click).not.toHaveBeenCalled();
		expect(box("Download this week's DOL form")).toBeChecked();
		expect(screen.queryByText('Done')).toBeNull();
	});

	it('a failed download still applies the other ticked items, without dol', async () => {
		stubDownload();
		const calls = mockRoutes({
			[`GET ${WS5}`]: () => {
				throw new TypeError('offline');
			},
			'POST /api/wrapup/7/apply': () => ok({ paused: true, done: ['pause'] }),
		});
		render(<WrapUpList item={wrapUpItem()} labelledBy="wrap" />);
		await userEvent.click(box('Pause new matches'));
		await userEvent.click(box("Download this week's DOL form"));
		await userEvent.click(wrapUp());
		expect(await screen.findByText('Paused matches.')).toBeInTheDocument();
		expect(calls).toEqual([{ method: 'POST', url: '/api/wrapup/7/apply', body: { pause: true } }]);
		expect(screen.getByRole('alert')).toHaveTextContent("Couldn't download this week's DOL form");
		expect(box("Download this week's DOL form")).toBeChecked();
		expect(box("Download this week's DOL form")).toBeEnabled();
	});

	it('a download that never reached the server says to try again', async () => {
		stubDownload();
		mockRoutes({
			[`GET ${WS5}`]: () => {
				throw new TypeError('offline');
			},
		});
		render(<WrapUpList item={wrapUpItem()} labelledBy="wrap" />);
		await userEvent.click(box("Download this week's DOL form"));
		await userEvent.click(wrapUp());
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't download this week's DOL form. Try again.",
		);
	});

	it('when the download and the apply both fail, it says both', async () => {
		stubDownload();
		mockRoutes({
			[`GET ${WS5}`]: () => json(500, { error: 'boom' }),
			'POST /api/wrapup/7/apply': () => json(500, { error: 'boom' }),
		});
		render(<WrapUpList item={wrapUpItem()} labelledBy="wrap" />);
		await userEvent.click(box('Pause new matches'));
		await userEvent.click(box("Download this week's DOL form"));
		await userEvent.click(wrapUp());
		const alert = await screen.findByRole('alert');
		expect(alert).toHaveTextContent("The app couldn't make this week's DOL form");
		expect(alert).toHaveTextContent("Couldn't wrap up. Try again.");
		expect(box('Pause new matches')).toBeChecked();
		expect(box("Download this week's DOL form")).toBeChecked();
	});

	it('409 no_withdrawn_status says to set a Withdrawn status', async () => {
		mount(wrapUpItem(), () => json(409, { error: 'no_withdrawn_status' }));
		await userEvent.click(box('Withdraw from your 2 other open jobs'));
		await userEvent.click(wrapUp());
		expect(await screen.findByRole('alert')).toHaveTextContent(
			"Couldn't withdraw: there's no status with the Withdrawn role. Set one in Settings, then try again.",
		);
	});

	it('renders done items as done: checked, disabled and labelled Done', () => {
		mount(wrapUpItem({ done: ['pause', 'dol'] }));
		for (const name of ['Pause new matches', "Download this week's DOL form"]) {
			expect(box(new RegExp(name))).toBeChecked();
			expect(box(new RegExp(name))).toBeDisabled();
		}
		expect(screen.getAllByText('Done')).toHaveLength(2);
		expect(box(/Withdraw/)).toBeEnabled();
	});

	it('a failed apply says so and keeps the ticks', async () => {
		mount(wrapUpItem(), () => json(500, { error: 'boom' }));
		await userEvent.click(box('Pause new matches'));
		await userEvent.click(wrapUp());
		expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't wrap up");
		expect(box('Pause new matches')).toBeChecked();
	});
});
