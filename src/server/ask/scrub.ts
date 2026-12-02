// Strips contact details from free text before it goes to an AI provider.
const EMAIL = /[\w.+%-]+@[\w-]+(?:\.[\w-]+)+/g;
// A scheme, www., or a bare host followed by a path.
const LINK = /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/)[^\s<>"']*/gi;
// Phone shapes: a plain run of 10-15 digits, up to 5 short groups with separators,
// or a bracketed area code. Never touching other digits.
const PHONE_SOURCE = [
	String.raw`\+?\d{10,15}`,
	String.raw`\+?(?:(?:\(\d{1,4}\)[\s.-]{0,2}|\d{1,4}[\s.-]{1,2}){1,4}\d{1,4})`,
	String.raw`\(\d{3}\)[\s.-]?\d{7}`,
].join('|');
const PHONE = new RegExp(String.raw`(?<!\d)(?:${PHONE_SOURCE})(?!\d)`, 'g');
const ISO_DATE = /\d{4}-\d{2}-\d{2}/;

export function scrub(text: string | null | undefined): string {
	if (!text) return '';
	return text
		.replace(EMAIL, '[email]')
		.replace(LINK, (m) => `[link]${m.match(/[.,;:!?)]+$/)?.[0] ?? ''}`)
		.replace(PHONE, (m) =>
			m.replace(/\D/g, '').length >= 10 && !ISO_DATE.test(m) ? '[phone]' : m,
		);
}
