import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContactDetail, ContactListItem } from '../../shared/api';
import { SHEET_OUT_MS } from '../components/ui/sheet';
import { mockRoutes } from '../test-api';
import { Contacts } from './Contacts';

const person = (id: number, name: string): ContactListItem => ({
	id,
	name,
	title: 'Recruiter',
	company: 'Acme',
	email: null,
	otherEmails: [],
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

/** The browser's Back and Forward, and where it is. */
function History() {
	const navigate = useNavigate();
	const l = useLocation();
	return (
		<>
			<button type="button" onClick={() => navigate(-1)}>
				Browser back
			</button>
			<button type="button" onClick={() => navigate(1)}>
				Browser forward
			</button>
			<output data-testid="at">{l.pathname + l.search}</output>
		</>
	);
}

function setup(entries = ['/contacts']) {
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
		<MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
			<Contacts />
			<History />
		</MemoryRouter>,
	);
}
const at = () => screen.getByTestId('at').textContent;

/** Anything carrying a view-transition name: none should, now that panels slide in. */
const named = () =>
	Array.from(document.querySelectorAll<HTMLElement>('*')).filter(
		(el) => el.style.viewTransitionName,
	);

/** Says the browser has view transitions, and counts any that start (none should). */
function viewTransitionsAvailable() {
	const start = vi.fn((update: () => void) => {
		update();
		const done = Promise.resolve();
		return { finished: done, ready: done, updateCallbackDone: done, skipTransition: () => {} };
	});
	Object.defineProperty(document, 'startViewTransition', { value: start, configurable: true });
	return start;
}

/**
 * jsdom runs no CSS animations, so Radix would remove a closing panel at once. Report one, as a
 * browser would: an entrance while the panel is open, an exit once it is closed.
 */
function reportAnimations() {
	const real = window.getComputedStyle;
	vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
		const style = real(el, pseudo);
		if (!(el instanceof HTMLElement) || el.getAttribute('role') !== 'dialog') return style;
		// Radix keeps the style it read at mount and reads it again later: answer live, like a browser.
		return new Proxy(style, {
			get: (t, p) => {
				if (p === 'animationName') return el.dataset.state === 'closed' ? 'exit' : 'enter';
				const v = Reflect.get(t, p);
				return typeof v === 'function' ? v.bind(t) : v;
			},
		});
	});
}

afterEach(() => {
	delete (document as { startViewTransition?: unknown }).startViewTransition;
	vi.restoreAllMocks();
});

describe("a contact's panel", () => {
	it('slides in when a contact opens, without morphing out of their row', async () => {
		const start = viewTransitionsAvailable();
		setup(['/', '/contacts']);
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		// Its own slide plays; no transition runs and nothing is named for one.
		expect(panel.style.animation).toBe('');
		expect(panel).toHaveClass('data-[state=open]:slide-in-from-right');
		expect(start).not.toHaveBeenCalled();
		expect(named()).toEqual([]);
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(start).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.getByRole('button', { name: /Pat Lee/ })).toHaveFocus());
	});

	it('slides out when it closes, instead of vanishing', async () => {
		reportAnimations();
		setup(['/', '/contacts']);
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(at()).toBe('/contacts'));
		// Still there, closed and sliding out to the right, with focus already back on the row.
		expect(panel).toBeInTheDocument();
		expect(panel).toHaveAttribute('data-state', 'closed');
		expect(panel).toHaveClass('data-[state=closed]:slide-out-to-right');
		// (The dialog still hides the page from assistive tech until it has gone.)
		expect(screen.getByRole('button', { name: /Pat Lee/, hidden: true })).toHaveFocus();
		// Once the slide ends it goes, and focus stays on the row.
		fireEvent.animationEnd(panel, { animationName: 'exit' });
		await waitFor(() => expect(panel).not.toBeInTheDocument());
		expect(screen.getByRole('button', { name: /Pat Lee/ })).toHaveFocus();
	});

	it('a panel opened from a link also slides out, leaving focus on the row', async () => {
		reportAnimations();
		setup(['/', '/contacts?contact=1']);
		const panel = await screen.findByRole('dialog');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(at()).toBe('/contacts'));
		expect(panel).toHaveAttribute('data-state', 'closed');
		fireEvent.animationEnd(panel, { animationName: 'exit' });
		await waitFor(() => expect(panel).not.toBeInTheDocument());
		// Once it has gone, focus is still on the row (nothing had it before the panel opened).
		expect(screen.getByRole('button', { name: /Pat Lee/ })).toHaveFocus();
	});

	it('lets go of a closed panel shortly after its slide, even if the slide never reports its end', async () => {
		setup(['/', '/contacts']);
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		await screen.findByRole('dialog');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), {
			timeout: SHEET_OUT_MS + 500,
		});
		// Reopening right after works, with a fresh panel.
		await userEvent.click(screen.getByRole('button', { name: /Pat Lee/ }));
		expect(await screen.findByRole('dialog')).toHaveAttribute('data-state', 'open');
	});

	it("the browser's Back closes the panel, and focus goes back to the row", async () => {
		setup(['/', '/contacts']);
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		await screen.findByRole('dialog');
		expect(at()).toBe('/contacts?contact=1');
		// The browser's own button: outside the page, so the open dialog doesn't block it.
		fireEvent.click(screen.getByRole('button', { name: 'Browser back', hidden: true }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		expect(at()).toBe('/contacts');
		await waitFor(() => expect(screen.getByRole('button', { name: /Pat Lee/ })).toHaveFocus());
	});

	it("the browser's Forward reopens the panel", async () => {
		setup(['/', '/contacts']);
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		await screen.findByRole('dialog');
		fireEvent.click(screen.getByRole('button', { name: 'Browser back', hidden: true }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		// Back to the list's own entry, not out of Contacts.
		expect(at()).toBe('/contacts');
		await userEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
		await screen.findByRole('dialog');
		expect(at()).toBe('/contacts?contact=1');
	});

	it('closing the panel steps back to the list, so Back then leaves Contacts', async () => {
		setup(['/', '/contacts']);
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		await screen.findByRole('dialog');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(at()).toBe('/contacts'));
		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await waitFor(() => expect(at()).toBe('/'));
	});

	it('switching tabs in the panel keeps Back closing it', async () => {
		setup(['/', '/contacts']);
		await userEvent.click(await screen.findByRole('button', { name: /Pat Lee/ }));
		const panel = await screen.findByRole('dialog');
		await userEvent.click(within(panel).getByRole('tab', { name: 'Notes' }));
		expect(at()).toBe('/contacts?contact=1&tab=notes');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(at()).toBe('/contacts'));
		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await waitFor(() => expect(at()).toBe('/'));
	});

	it('a panel opened from a link swaps itself for the list when closed', async () => {
		setup(['/', '/contacts?contact=1']);
		await screen.findByRole('dialog');
		await userEvent.keyboard('{Escape}');
		await waitFor(() => expect(at()).toBe('/contacts'));
		await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
		await waitFor(() => expect(at()).toBe('/'));
	});
});
