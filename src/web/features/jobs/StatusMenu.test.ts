import { describe, expect, it } from 'vitest';
import type { StatusRow } from '../../../shared/api';
import { menuOrder } from './StatusMenu';

const st = (id: number, label: string, isEnd = false): StatusRow =>
	({ id, label, role: null, position: id, isEnd, hidden: false }) as StatusRow;
const saved = st(1, 'Saved');
const applied = st(2, 'Applied');
const rejected = st(3, 'Rejected', true);
const ghosted = st(4, 'Ghosted', true);
// A custom open status added later goes last, after the end statuses.
const phone = st(5, 'Phone Screen');
const all = [saved, applied, rejected, ghosted, phone];
const labels = (o: { open: StatusRow[]; end: StatusRow[] }) => [
	...o.open.map((s) => s.label),
	'—',
	...o.end.map((s) => s.label),
];

describe('menuOrder', () => {
	it('promotes the next open status for an open job', () => {
		expect(labels(menuOrder(all, saved))).toEqual([
			'Applied',
			'Phone Screen',
			'—',
			'Rejected',
			'Ghosted',
		]);
	});

	it('promotes nothing for a closed job, even an open status placed after the end ones', () => {
		expect(labels(menuOrder(all, ghosted))).toEqual([
			'Saved',
			'Applied',
			'Phone Screen',
			'—',
			'Rejected',
		]);
	});
});
