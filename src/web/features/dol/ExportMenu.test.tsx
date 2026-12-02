import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ExportMenu } from './ExportMenu';

describe('ExportMenu', () => {
	const pick = (label: string, value: string) =>
		fireEvent.change(screen.getByLabelText(label), { target: { value } });

	it('links a range of exactly 400 days, counting both ends', () => {
		render(<ExportMenu week={{ start: '2026-11-02', end: '2026-11-08' }} />);
		pick('From', '2025-10-05');
		pick('To', '2026-11-08');
		expect(screen.getByRole('link', { name: 'CSV (date range)' })).toHaveAttribute(
			'href',
			'/api/dol/export.csv?from=2025-10-05&to=2026-11-08',
		);
	});

	it('refuses a range over 400 days with its own message', () => {
		render(<ExportMenu week={{ start: '2026-11-02', end: '2026-11-08' }} />);
		pick('From', '2025-10-04');
		pick('To', '2026-11-08');
		expect(screen.queryByRole('link', { name: 'CSV (date range)' })).toBeNull();
		expect(screen.queryByRole('link', { name: 'Audit packet (date range)' })).toBeNull();
		expect(screen.getByText('Pick a range of 400 days or less.')).toBeInTheDocument();
	});

	it('still asks for a start on or before the end', () => {
		render(<ExportMenu week={{ start: '2026-11-02', end: '2026-11-08' }} />);
		pick('From', '2026-11-09');
		expect(screen.getByText('Pick a start date on or before the end date.')).toBeInTheDocument();
	});
});
