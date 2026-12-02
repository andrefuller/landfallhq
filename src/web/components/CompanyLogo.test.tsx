import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CompanyLogo } from './CompanyLogo';

describe('CompanyLogo', () => {
	it('shows initials of the first two words', () => {
		const { rerender } = render(<CompanyLogo name="Northwind Ads" logoUrl={null} />);
		expect(screen.getByText('NA')).toBeInTheDocument();
		rerender(<CompanyLogo name="Acme" logoUrl={null} />);
		expect(screen.getByText('A')).toBeInTheDocument();
	});

	it('renders a decorative lazy img when it has a logoUrl, and falls back on error', () => {
		const { container } = render(<CompanyLogo name="Acme" logoUrl="/api/companies/1/logo?v=1" />);
		const img = container.querySelector('img');
		expect(img).toHaveAttribute('src', '/api/companies/1/logo?v=1');
		expect(img).toHaveAttribute('alt', '');
		expect(img).toHaveAttribute('loading', 'lazy');
		fireEvent.error(img as Element);
		expect(container.querySelector('img')).toBeNull();
		expect(screen.getByText('A')).toBeInTheDocument();
	});
});
