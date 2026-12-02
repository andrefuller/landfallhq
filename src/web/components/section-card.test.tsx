import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SectionCard, SettingRow } from './section-card';

describe('SectionCard', () => {
	it('is a region named by its title, with info, meta, actions and footer', async () => {
		render(
			<SectionCard
				title="Provider keys"
				info="Stored encrypted."
				meta="November"
				actions={<button type="button">Refresh</button>}
				footer={<span>Footer text</span>}
			>
				<p>Body</p>
			</SectionCard>,
		);
		const card = screen.getByRole('region', { name: 'Provider keys' });
		expect(within(card).getByRole('heading', { level: 2, name: 'Provider keys' })).toBeVisible();
		expect(within(card).getByText('November')).toBeVisible();
		expect(within(card).getByRole('button', { name: 'Refresh' })).toBeVisible();
		expect(within(card).getByText('Footer text')).toBeVisible();
		await userEvent.hover(within(card).getByRole('button', { name: 'About provider keys' }));
		expect(await screen.findByRole('tooltip')).toHaveTextContent('Stored encrypted.');
	});

	it('takes its own ⓘ name, and has no ⓘ or footer without them', () => {
		const { unmount } = render(
			<SectionCard title="Usage" info="x" infoLabel="About this month's usage">
				<p>Body</p>
			</SectionCard>,
		);
		expect(screen.getByRole('button', { name: "About this month's usage" })).toBeInTheDocument();
		unmount();
		const { container } = render(
			<SectionCard title="Usage">
				<p>Body</p>
			</SectionCard>,
		);
		expect(screen.queryByRole('button')).toBeNull();
		expect(container.querySelectorAll('section > div')).toHaveLength(1);
	});
});

describe('SettingRow', () => {
	it('names its ⓘ after a plain-text label', () => {
		render(<SettingRow label="Backups" info="Nightly." />);
		expect(screen.getByRole('button', { name: 'About backups' })).toBeInTheDocument();
	});

	it("takes the ⓘ name from infoLabel when the label isn't plain text", () => {
		render(
			<SettingRow
				label={<label htmlFor="t">Access token</label>}
				info="From ntfy."
				infoLabel="About the access token"
			>
				<input id="t" />
			</SettingRow>,
		);
		expect(screen.getByRole('button', { name: 'About the access token' })).toBeInTheDocument();
		expect(screen.queryByRole('button', { name: 'About this setting' })).toBeNull();
		expect(screen.getByLabelText('Access token')).toBeInTheDocument();
	});

	it('shows its control and actions', () => {
		render(
			<SettingRow label="Theme" actions={<button type="button">Reset</button>}>
				<span>Dark</span>
			</SettingRow>,
		);
		expect(screen.getByText('Dark')).toBeVisible();
		expect(screen.getByRole('button', { name: 'Reset' })).toBeVisible();
		expect(screen.queryByRole('button', { name: /About/ })).toBeNull();
	});
});
