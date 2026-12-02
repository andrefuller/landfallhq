import { describe, expect, it } from 'vitest';
import { dataSettings, notifySettings } from './notify';

const ok = (patch: object) => notifySettings.safeParse(patch).success;
const okData = (patch: object) => dataSettings.safeParse(patch).success;

describe('notifySettings bounds', () => {
	it('topic: up to 64 of [A-Za-z0-9_-], empty allowed', () => {
		expect(ok({ topic: '' })).toBe(true);
		expect(ok({ topic: 'a'.repeat(64) })).toBe(true);
		expect(ok({ topic: 'A-z_09' })).toBe(true);
		expect(ok({ topic: 'a'.repeat(65) })).toBe(false);
		for (const bad of ['a b', 'a/b', 'a.b', 'é', '../x']) expect(ok({ topic: bad })).toBe(false);
	});

	it('times: 00:00 to 23:59 as HH:MM', () => {
		for (const key of ['eveningTime', 'dolTime']) {
			for (const good of ['00:00', '09:05', '23:59']) expect(ok({ [key]: good })).toBe(true);
			for (const bad of ['24:00', '23:60', '9:00', '09:00:00', ''])
				expect(ok({ [key]: bad }), `${key} ${bad}`).toBe(false);
		}
	});

	it('leadMinutes: whole minutes from 0 (off) to 1440', () => {
		for (const good of [0, 1, 1440]) expect(ok({ leadMinutes: good })).toBe(true);
		for (const bad of [-1, 1441, 1.5]) expect(ok({ leadMinutes: bad })).toBe(false);
	});

	it('dolDay: 0 (Sunday) to 6', () => {
		for (const good of [0, 6]) expect(ok({ dolDay: good })).toBe(true);
		for (const bad of [-1, 7, 2.5]) expect(ok({ dolDay: bad })).toBe(false);
	});
});

describe('dataSettings bounds', () => {
	it('keepDays: whole days from 1 to 365', () => {
		for (const good of [1, 365]) expect(okData({ keepDays: good })).toBe(true);
		for (const bad of [0, 366, 1.5]) expect(okData({ keepDays: bad })).toBe(false);
	});

	it('backupTime: 00:00 to 23:59 as HH:MM', () => {
		for (const good of ['00:00', '23:59']) expect(okData({ backupTime: good })).toBe(true);
		for (const bad of ['24:00', '3:00']) expect(okData({ backupTime: bad })).toBe(false);
	});
});
