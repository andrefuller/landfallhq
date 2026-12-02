import { describe, expect, it } from 'vitest';
import { emailTypo } from './email-typo';

describe('emailTypo', () => {
	it.each([
		['pat@gmial.com', 'pat@gmail.com'],
		['pat@gamil.com', 'pat@gmail.com'],
		['pat@gmai.com', 'pat@gmail.com'],
		['pat@gnail.com', 'pat@gmail.com'],
		['pat@gmail.con', 'pat@gmail.com'],
		['Pat.Lee@GMIAL.COM', 'Pat.Lee@gmail.com'],
		['pat@hotmial.com', 'pat@hotmail.com'],
		['pat@yahooo.com', 'pat@yahoo.com'],
		['pat@outlok.com', 'pat@outlook.com'],
		['pat@iclod.com', 'pat@icloud.com'],
		['pat@acme.cmo', 'pat@acme.com'],
		['pat@acme.comm', 'pat@acme.com'],
		['pat@gmal.cm', 'pat@gmail.com'],
	])('%s → %s', (typed, fix) => {
		expect(emailTypo(typed)).toBe(fix);
	});

	it.each(['pat@gmail.com', 'pat@acme.co', 'pat@yahoo.co.uk', 'Pat@Gmail.com', '', 'pat', 'pat@'])(
		'no suggestion for %j',
		(typed) => {
			expect(emailTypo(typed)).toBeNull();
		},
	);
});
