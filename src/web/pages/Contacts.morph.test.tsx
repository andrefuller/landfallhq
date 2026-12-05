import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContactDetail, ContactListItem } from '../../shared/api';
import { CONTACT_MORPH } from '../features/contacts/ContactPanel';
import { mockRoutes } from '../test-api';
import { Contacts } from './Contacts';

const motion = vi.hoisted(() => ({ still: false }));
vi.mock('motion/react', async (original) => ({
	...(await original<typeof import('motion/react')>()),
	useReducedMotion: () => motion.still,
}));

const person = (id: number, name: string): ContactListItem => ({
	id,
	name,
	title: 'Recruiter',
	company: 'Acme',
	email: null,
	phone: null,
	linkedinUrl: null,
	bookingUrl: null,
	companyId: null,
	logoUrl: null,
	notes: null,
	createdAt: 0,
	jobs: [],
	lastInteractionDate: null,
});
const pat = person(1, 'Pat Lee');
const sam = person(2, 'Sam Roe');

function setup() {
	const detail = ({ lastInteractionDate: _, ...rest }: ContactListItem): ContactDetail => ({
		...rest,
		interactions: [],
		tasks: [],
	});
	mockRoutes({
		'GET /api/contacts': () => ({ contacts: [pat, sam] }),
		'GET /api/contacts/1': () => detail(pat),
		'GET /api/settings': () => ({ dol: { timeZone: 'America/New_York' } }),
	});
	render(
		<MemoryRouter>
			<Contacts />
		</MemoryRouter>,
	);
}

/** What carries the shared name: `li#1` for contact 1's row, `dialog` for the open panel. */
const morphing = () =>
	Array.from(document.querySelectorAll<HTMLElement>('li, [role="dialog"]'))
		.filter((el) => el.style.viewTransitionName === CONTACT_MORPH)
		.map((el) => (el.dataset.contactId ? `li#${el.dataset.contactId}` : 'dialog'));

/** A stand-in for the browser's view transitions: what carries the name at each capture. */
function fakeViewTransitions() {
	const seen: { old: string[]; new: string[] }[] = [];
	const start = vi.fn((update: () => Promise<void> | void) => {
		const shot = { old: morphing(), new: [] as string[] };
		seen.push(shot);
		const done = Promise.resolve()
			.then(update)
			.then(() => {
				shot.new = morphing();
			});
		return { finished: done, ready: done, updateCallbackDone: done, skipTransition: () => {} };
	});
	Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
	return { start, seen };
}

afterEach(() => {
	delete (document as { startViewTransition?: unknown }).startViewTransition;
	motion.still = false;
});

describe("growing a contact's row into their panel", () => {
	it('opening a contact morphs their row into the panel, and closing morphs it back', async () => {
		const { start, seen } = fakeViewTransitions();
		setup();
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		expect(start).toHaveBeenCalledTimes(1);
		// Only the clicked row is named in the old view; only the panel in the new one.
		await waitFor(() => expect(seen[0]).toEqual({ old: ['li#1'], new: ['dialog'] }));
		// It grows out of the row instead of sliding in from the edge.
		expect(panel.style.animation).toBe('none');

		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(start).toHaveBeenCalledTimes(2);
		await waitFor(() => expect(seen[1]).toEqual({ old: ['dialog'], new: ['li#1'] }));
		// Once it has played, the row gives the name up, and focus is back on it.
		await waitFor(() => expect(morphing()).toEqual([]));
		expect(screen.getByRole('button', { name: /Pat Lee/ })).toHaveFocus();
	});

	it('with Reduce Motion on, the panel slides in as before, with no transition', async () => {
		motion.still = true;
		const { start } = fakeViewTransitions();
		setup();
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		expect(panel.style.animation).toBe('');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(start).not.toHaveBeenCalled();
	});

	it('without view transitions in the browser, the panel opens and closes as before', async () => {
		setup();
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		expect(panel.style.animation).toBe('');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await waitFor(() => expect(screen.getByRole('button', { name: /Pat Lee/ })).toHaveFocus());
		expect(morphing()).toEqual([]);
	});
});
