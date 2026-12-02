import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { navFor } from '../components/shell/nav';
import { json } from '../test-api';
import { DolProvider, useDol } from './dol';

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

function Probe() {
	const d = useDol();
	return (
		<p>
			{String(d.enabled)} {String(d.loaded)}
		</p>
	);
}

describe('useDol', () => {
	it('outside a provider is on and loaded', () => {
		render(<Probe />);
		expect(screen.getByText('true true')).toBeInTheDocument();
	});

	it('starts off, then follows /api/settings', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { dol: { enabled: true } }));
		render(
			<DolProvider>
				<Probe />
			</DolProvider>,
		);
		expect(screen.getByText('false false')).toBeInTheDocument();
		expect(await screen.findByText('true true')).toBeInTheDocument();
		expect(localStorage.getItem('lfq.dolEnabled')).toBe('1');
	});

	it('survives blocked storage', async () => {
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { dol: { enabled: true } }));
		render(
			<DolProvider>
				<Probe />
			</DolProvider>,
		);
		expect(await screen.findByText('true true')).toBeInTheDocument();
	});
});

describe('navFor', () => {
	const labels = (l: { label: string }[]) => l.map((i) => i.label);
	it('keeps DOL, with Contacts under More, when on', () => {
		const n = navFor(true);
		expect(labels(n.tabsRight)).toEqual(['Pipeline', 'DOL']);
		expect(labels(n.sidebarTop)).toContain('DOL');
		expect(labels(n.more)).toContain('Contacts');
	});
	it('drops DOL and moves Contacts to the tab bar when off', () => {
		const n = navFor(false);
		expect(labels(n.sidebarTop)).not.toContain('DOL');
		expect(labels(n.sidebarTop)).toContain('Contacts');
		expect(labels(n.tabsRight)).toEqual(['Pipeline', 'Contacts']);
		expect(labels(n.more)).not.toContain('Contacts');
	});
});
