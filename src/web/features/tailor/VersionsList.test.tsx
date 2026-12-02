import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { VersionsList } from './VersionsList';

describe('VersionsList', () => {
	it('shows when each version was saved in the DOL time zone, not the browser one', () => {
		render(
			<VersionsList
				versions={[
					{
						id: 1,
						kind: 'resume',
						n: 1,
						cause: 'ai',
						restoredFrom: null,
						createdAt: Date.parse('2026-11-12T14:30:00Z'),
						approvedAt: null,
						hasPdf: false,
					},
				]}
				currentId={null}
				timeZone="Pacific/Kiritimati"
				onOpen={() => {}}
			/>,
		);
		// UTC+14: already the 13th there, whatever zone the test machine is in.
		expect(screen.getByText(/Nov 13, 2026, 4:30\sAM/)).toBeInTheDocument();
	});
});
