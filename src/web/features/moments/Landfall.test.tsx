import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockRoutes } from '../../test-api';
import { wrapUpItem } from '../wrapup/fixtures';
import { Announcer } from './announce';
import { LANDFALL_MS, Landfall } from './Landfall';

const motion = vi.hoisted(() => ({ still: false }));
vi.mock('motion/react', async (original) => ({
	...(await original<typeof import('motion/react')>()),
	useReducedMotion: () => motion.still,
}));

afterEach(() => {
	motion.still = false;
	vi.useRealTimers();
});

const job = { id: 1, title: 'Staff Engineer', company: 'Acme' };

async function mount(items = [wrapUpItem()]) {
	mockRoutes({ 'GET /api/wrapup': () => ({ items }) });
	const onClose = vi.fn();
	const view = render(
		<Announcer>
			<Landfall job={job} onClose={onClose} />
		</Announcer>,
	);
	// Let the wrap-up list load.
	await act(async () => {});
	return { onClose, view };
}

const scene = () => screen.getByTestId('landfall-scene');
const state = () => screen.getByRole('dialog').getAttribute('data-moment');

describe('Landfall', () => {
	it('is a dialog named Landfall: focus on the heading, the line, the list and both buttons', async () => {
		await mount();
		const dialog = screen.getByRole('dialog', { name: 'Landfall' });
		expect(dialog).toHaveTextContent('You accepted Staff Engineer at Acme');
		expect(screen.getByRole('heading', { name: 'Landfall' })).toHaveFocus();
		expect(screen.getByText('To wrap up your search')).toBeInTheDocument();
		expect(screen.getByRole('checkbox', { name: 'Pause new matches' })).not.toBeChecked();
		expect(screen.getByRole('button', { name: 'Wrap up' })).toBeDisabled();
		expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
	});

	it('the result is read once, from the focused dialog: its description, not the Announcer', async () => {
		vi.useFakeTimers();
		await mount();
		const dialog = screen.getByRole('dialog', { name: 'Landfall' });
		expect(dialog).toHaveAccessibleDescription('You accepted Staff Engineer at Acme');
		// The modal hides the app's Announcer, and a second reading would double it: nothing is
		// said there all through the scene.
		await act(() => vi.advanceTimersByTimeAsync(LANDFALL_MS.end));
		expect(screen.getByTestId('announcer')).toBeEmptyDOMElement();
	});

	it('with no open wrap-up row it shows no wrap-up heading or list; Not now still closes', async () => {
		const { onClose } = await mount([]);
		expect(screen.queryByText('To wrap up your search')).toBeNull();
		expect(screen.queryByRole('list')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Wrap up' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('plays for about 2.6 s, then rests on the end state', async () => {
		vi.useFakeTimers();
		await mount();
		expect(state()).toBe('playing');
		// The scene plants the planted l: its stem and foot, and the flag unfurling from the pole.
		expect(scene().querySelector('rect[x="7.92"][height="104"]')).not.toBeNull();
		expect(scene().querySelector('[data-part="flag"]')).not.toBeNull();
		await act(() => vi.advanceTimersByTimeAsync(LANDFALL_MS.end));
		expect(state()).toBe('done');
		expect(LANDFALL_MS.end).toBeLessThanOrEqual(2600);
	});

	it('the first Escape skips the animation, the second closes', async () => {
		vi.useFakeTimers();
		const { onClose } = await mount();
		fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
		expect(state()).toBe('done');
		expect(onClose).not.toHaveBeenCalled();
		fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('a tap on the scene skips to the end state', async () => {
		vi.useFakeTimers();
		const { onClose } = await mount();
		fireEvent.click(scene());
		expect(state()).toBe('done');
		expect(onClose).not.toHaveBeenCalled();
	});

	it('with Reduce Motion shows the end state at once, text and buttons included', async () => {
		motion.still = true;
		await mount();
		expect(state()).toBe('done');
		expect(
			within(screen.getByRole('dialog')).getByText('You accepted Staff Engineer at Acme'),
		).toBeVisible();
		expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument();
	});

	it('Not now closes it', async () => {
		const { onClose } = await mount();
		fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it('plays once per accepted job on this device (accept:{jobId}); a re-render does not replay', async () => {
		const { view } = await mount();
		expect(state()).toBe('playing');
		expect(localStorage.getItem('lf_moment:accept:1')).not.toBeNull();
		view.rerender(
			<Announcer>
				<Landfall job={job} onClose={() => {}} />
			</Announcer>,
		);
		expect(state()).toBe('playing');
		view.unmount();
		await mount();
		expect(state()).toBe('done');
	});
});
