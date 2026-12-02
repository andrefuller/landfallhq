import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { strFromU8, strToU8, unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { afterEach, describe, expect, it } from 'vitest';
import type { DolRow } from '../../shared/api.js';
import { createApp } from '../app.js';
import { createLoginLimiter } from '../auth/rate-limit.js';
import { createUser } from '../auth/users.js';
import { loadConfig } from '../config.js';
import { openDb } from '../db/client.js';
import { attachment } from '../db/schema.js';
import { ws5Input } from '../routes/dol.js';
import { createSecretStore } from '../secrets.js';
import { enableDol, keyA } from '../test/helpers.js';
import { CSV_HEADER, toCsv } from './csv.js';
import { auditPacket } from './packet.js';
import { recordDol } from './record.js';

const row = (over: Partial<DolRow> = {}): DolRow => ({
	id: 1,
	type: 'employer_contact',
	state: 'logged',
	date: '2027-01-12',
	position: 'Engineer',
	employer: 'Acme',
	personNameTitle: '',
	method: 'Email',
	contactInfo: '',
	result: '',
	activity: '',
	origin: 'manual',
	originId: null,
	jobId: null,
	// 9 PM in New York on the row's date: already the 13th in UTC.
	loggedAt: Date.parse('2027-01-13T02:00:00Z'),
	createdAt: 0,
	updatedAt: 0,
	...over,
});

const TZ = 'America/New_York';

/** Minimal RFC 4180 parser, enough to read back what toCsv writes. Drops the BOM, like Excel. */
function parseCsv(csv: string): string[][] {
	const text = csv.replace(/^\uFEFF/, '');
	const out: string[][] = [];
	let rowCells: string[] = [];
	let cell = '';
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quoted) {
			if (ch === '"' && text[i + 1] === '"') {
				cell += '"';
				i++;
			} else if (ch === '"') quoted = false;
			else cell += ch;
		} else if (ch === '"') quoted = true;
		else if (ch === ',') {
			rowCells.push(cell);
			cell = '';
		} else if (ch === '\r' && text[i + 1] === '\n') {
			rowCells.push(cell);
			out.push(rowCells);
			rowCells = [];
			cell = '';
			i++;
		} else cell += ch;
	}
	if (cell !== '' || rowCells.length > 0) out.push([...rowCells, cell]);
	return out;
}

describe('toCsv', () => {
	it('csv escapes quotes, commas, newlines and leading =', () => {
		const csv = toCsv(
			[
				row({
					employer: 'Acme, "Inc"',
					result: 'line one\nline two',
					position: '=HYPERLINK("http://evil")',
					personNameTitle: '+1 555',
					contactInfo: '@cmd',
				}),
				row({
					id: 2,
					type: 'other',
					employer: '',
					method: '',
					position: '',
					activity: '-negative',
					loggedAt: null,
				}),
			],
			TZ,
		);
		expect(csv.startsWith(`\uFEFF${CSV_HEADER.join(',')}\r\n`)).toBe(true);
		const [header, first, second] = parseCsv(csv);
		expect(header).toEqual([...CSV_HEADER]);
		const col = (r: string[] | undefined, name: string) => r?.[CSV_HEADER.indexOf(name as never)];
		expect(col(first, 'employer')).toBe('Acme, "Inc"');
		expect(col(first, 'result')).toBe('line one\nline two');
		expect(col(first, 'position_applied_for')).toBe(`'=HYPERLINK("http://evil")`);
		expect(col(first, 'person_contacted_name_title')).toBe(`'+1 555`);
		expect(col(first, 'contact_information')).toBe(`'@cmd`);
		expect(col(first, 'type')).toBe('employer_contact');
		expect(col(first, 'origin')).toBe('manual');
		expect(col(first, 'logged_at')).toBe('2027-01-12T21:00:00-05:00');
		expect(col(second, 'activity')).toBe(`'-negative`);
		expect(col(second, 'logged_at')).toBe('');
		expect(csv).toContain('"Acme, ""Inc"""');
		expect(csv).not.toMatch(/undefined|null/);
	});

	it('starts with a UTF-8 BOM so Excel reads accented names right', () => {
		const csv = toCsv([row({ personNameTitle: 'José Núñez, Recruiter' })], TZ);
		expect(csv.charCodeAt(0)).toBe(0xfeff);
		expect(csv.indexOf('\uFEFF', 1)).toBe(-1);
		const [, first] = parseCsv(csv);
		expect(first?.[CSV_HEADER.indexOf('person_contacted_name_title')]).toBe(
			'José Núñez, Recruiter',
		);
	});

	it('guards a formula behind leading spaces or a line break, and leaves other text alone', () => {
		const at = (activity: string) =>
			parseCsv(toCsv([row({ activity })], TZ))[1]?.[CSV_HEADER.indexOf('activity')];
		expect(at(' =1+1')).toBe(`' =1+1`);
		expect(at('   @cmd')).toBe(`'   @cmd`);
		expect(at('\n=1+1')).toBe(`'\n=1+1`);
		expect(at('\nplain')).toBe(`'\nplain`);
		expect(at('\tplain')).toBe(`'\tplain`);
		expect(at(' plain text')).toBe(' plain text');
		expect(at('a = b')).toBe('a = b');
	});

	it('writes logged_at as local time with its offset in the DOL time zone', () => {
		const at = (loggedAt: number, timeZone: string) =>
			parseCsv(toCsv([row({ loggedAt })], timeZone))[1]?.[CSV_HEADER.indexOf('logged_at')];
		expect(at(Date.parse('2027-07-01T03:04:05Z'), TZ)).toBe('2027-06-30T23:04:05-04:00');
		expect(at(Date.parse('2027-07-01T03:04:05Z'), 'UTC')).toBe('2027-07-01T03:04:05+00:00');
		expect(at(Date.parse('2027-07-01T03:04:05Z'), 'Asia/Kolkata')).toBe(
			'2027-07-01T08:34:05+05:30',
		);
	});

	it('keeps the full text of a 300-char URL', () => {
		const url = `https://ats.example.com/apply?${'q'.repeat(270)}`;
		const [, first] = parseCsv(toCsv([row({ contactInfo: url })], TZ));
		expect(first?.[CSV_HEADER.indexOf('contact_information')]).toBe(url);
	});
});

/** Reads the packet stream to the end. */
async function collect(stream: ReadableStream<Uint8Array>) {
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe('auditPacket', () => {
	it('packet zip contains ws5 per week, log.csv, and sanitized proof names', async () => {
		const a = row({ id: 7, employer: 'Acme / Ünited "Co"' });
		const b = row({ id: 8, type: 'other', date: '2027-01-19', employer: '', activity: 'Job fair' });
		const week = (weekEnd: string) => ({
			weekEnd,
			firstName: 'Rae',
			lastName: 'Ellis',
			idKind: 'none' as const,
			rows: [],
		});
		const zip = await collect(
			auditPacket(
				[week('2027-01-17'), week('2027-01-24')],
				[a, b],
				[
					{ id: 3, row: a, fileName: '../../etc/pass wd.pdf', read: () => new Uint8Array([1, 2]) },
					{ id: 4, row: b, fileName: 'flyer.png', read: () => new Uint8Array([3]) },
					{ id: 5, row: b, fileName: 'gone.txt', read: () => null },
				],
				TZ,
			),
		);
		const files = unzipSync(zip);
		expect(Object.keys(files).sort()).toEqual([
			'MISSING.txt',
			'log.csv',
			'proof/2027-01-12-Acme____nited__Co_-3-.._.._etc_pass_wd.pdf',
			'proof/2027-01-19-Job_fair-4-flyer.png',
			'ws5-2027-01-17.pdf',
			'ws5-2027-01-24.pdf',
		]);
		// Bytes, not strFromU8: its TextDecoder would quietly drop the BOM.
		expect(files['log.csv']?.subarray(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
		expect(files['log.csv']).toEqual(strToU8(toCsv([a, b], TZ)));
		expect(strFromU8(files['MISSING.txt'] as Uint8Array)).toContain('gone.txt');
		expect(files['proof/2027-01-19-Job_fair-4-flyer.png']).toEqual(new Uint8Array([3]));
		const pdf = await PDFDocument.load(files['ws5-2027-01-17.pdf'] as Uint8Array);
		expect(pdf.getPageCount()).toBe(2);
	});

	it('leaves MISSING.txt out when every proof is present', async () => {
		const files = unzipSync(await collect(auditPacket([], [], [], TZ)));
		expect(Object.keys(files)).toEqual(['log.csv']);
	});

	it('reads proofs one at a time as the download is consumed, stored uncompressed', async () => {
		const a = row({ id: 7 });
		let reads = 0;
		const proof = (id: number, fill: number) => ({
			id,
			row: a,
			fileName: `p${id}.jpg`,
			read: () => {
				reads++;
				return new Uint8Array(4096).fill(fill);
			},
		});
		const stream = auditPacket([], [a], [proof(1, 0x41), proof(2, 0x42), proof(3, 0x43)], TZ);
		const reader = stream.getReader();
		const chunks: Uint8Array[] = [];
		const first = await reader.read();
		if (first.value) chunks.push(first.value);
		expect(reads).toBeLessThan(3);
		for (let r = await reader.read(); !r.done; r = await reader.read()) chunks.push(r.value);
		expect(reads).toBe(3);

		const zip = await collect(new Blob(chunks as BlobPart[]).stream());
		expect(Object.keys(unzipSync(zip)).filter((f) => f.startsWith('proof/'))).toHaveLength(3);
		// Stored, not deflated: the proof bytes appear verbatim in the archive.
		expect(Buffer.from(zip).includes(Buffer.alloc(4096, 0x42))).toBe(true);
	});
});

// Friday 2027-01-15, 12:00 in New York. Week (Mon start) is 2027-01-11 .. 2027-01-17.
const NOW = Date.parse('2027-01-15T17:00:00Z');
const ORIGIN = 'http://localhost:8090';
const dirs: string[] = [];
afterEach(() => {
	for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), 'lfq-export-'));
	dirs.push(dir);
	const databasePath = join(dir, 'test.db');
	const db = openDb(databasePath);
	enableDol(db);
	const config = loadConfig({
		LANDFALL_SECRET_KEY: keyA.toString('base64'),
		PUBLIC_ORIGIN: ORIGIN,
		DATABASE_PATH: databasePath,
	});
	await createUser(db, 'casey', 'correct-horse-battery');
	const secrets = createSecretStore(db, keyA);
	const app = createApp({ db, config, secrets, limiter: createLoginLimiter(), now: () => NOW });
	const login = await app.request('/api/auth/login', {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: ORIGIN },
		body: JSON.stringify({ username: 'casey', password: 'correct-horse-battery' }),
	});
	const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
	const send = (method: string, path: string, body?: unknown) =>
		app.request(path, {
			method,
			headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const manual = async (body: Record<string, unknown>) =>
		(await (
			await send('POST', '/api/dol', {
				type: 'employer_contact',
				date: '2027-01-12',
				employer: 'Acme',
				method: 'Email',
				...body,
			})
		).json()) as DolRow;
	const upload = (id: number, name: string, type: string, bytes: Uint8Array) => {
		const form = new FormData();
		form.append('file', new File([bytes], name, { type }));
		return app.request(`/api/dol/${id}/attachments`, {
			method: 'POST',
			headers: { origin: ORIGIN, cookie },
			body: form,
		});
	};
	return { db, dir, secrets, send, manual, upload };
}

const fieldsOf = async (res: Response) => PDFDocument.load(new Uint8Array(await res.arrayBuffer()));

describe('export routes', () => {
	// Builds a real PDF; slow under a loaded full-suite run.
	it('ws5.pdf downloads the week as a flattened PDF and follows the collapse setting', {
		timeout: 15_000,
	}, async () => {
		const { send, manual, secrets } = await setup();
		await send('PUT', '/api/settings', {
			dol: { enabled: true, idKind: 'nys_id' },
			contact: { firstName: 'Rae', lastName: 'Ellis' },
		});
		secrets.set('dol_nys_id', '123456789');
		for (const d of ['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15'])
			await manual({ date: d });
		await manual({ date: '2027-01-15', employer: 'Globex' });
		const res = await send('GET', '/api/dol/weeks/2027-01-13/ws5.pdf');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('application/pdf');
		expect(res.headers.get('content-disposition')).toContain(
			'attachment; filename="ws5-2027-01-17.pdf"',
		);
		// 6 applications: the form's 3 rows, then a second copy of its page 2 for the other 3.
		expect((await fieldsOf(res)).getPageCount()).toBe(3);

		await send('PUT', '/api/dol/weeks/2027-01-11/collapse', { collapse: true });
		const collapsed = await send('GET', '/api/dol/weeks/2027-01-13/ws5.pdf');
		// Collapsed to 2 rows: one copy of the form, both pages.
		expect((await fieldsOf(collapsed)).getPageCount()).toBe(2);

		expect((await send('GET', '/api/dol/weeks/2027-02-30/ws5.pdf')).status).toBe(400);
	});

	it('the WS5 takes the name from contact details', async () => {
		const { send, secrets, db } = await setup();
		await send('PUT', '/api/settings', { contact: { firstName: 'Rae', lastName: 'Ellis' } });
		const input = ws5Input(db, secrets, { start: '2027-01-11', end: '2027-01-17' });
		expect(input).toMatchObject({ firstName: 'Rae', lastName: 'Ellis' });
	});

	it('export.csv has logged rows in range only, ordered by date then id, and no identity digits', async () => {
		const { send, manual, secrets, db } = await setup();
		secrets.set('dol_nys_id', '123456789');
		secrets.set('dol_ssn_last4', '4321');
		await manual({ date: '2027-01-14', employer: 'Late' });
		await manual({ date: '2027-01-11', employer: 'Early' });
		await manual({ date: '2027-01-14', employer: 'Late2' });
		await manual({ date: '2027-01-05', employer: 'OutOfRange' });
		recordDol(
			db,
			{
				type: 'employer_contact',
				state: 'suggested',
				date: '2027-01-12',
				employer: 'Suggested',
				method: 'Other',
				origin: 'interview',
				originId: 1,
			},
			NOW,
		);
		const res = await send('GET', '/api/dol/export.csv?from=2027-01-10&to=2027-01-15');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('text/csv; charset=utf-8');
		expect(res.headers.get('content-disposition')).toContain(
			'attachment; filename="dol-2027-01-10-to-2027-01-15.csv"',
		);
		const text = await res.text();
		const employers = parseCsv(text)
			.slice(1)
			.map((r) => r[CSV_HEADER.indexOf('employer')]);
		expect(employers).toEqual(['Early', 'Late', 'Late2']);
		expect(text).not.toMatch(/123456789|4321/);
	});

	it('rejects bad ranges with 400', async () => {
		const { send } = await setup();
		for (const path of ['export.csv', 'packet.zip']) {
			for (const q of [
				'',
				'?from=2027-01-10',
				'?from=2027-01-10&to=2027-02-30',
				'?from=2027-01-15&to=2027-01-10',
				'?from=2026-01-01&to=2027-02-05',
			])
				expect((await send('GET', `/api/dol/${path}${q}`)).status, `${path}${q}`).toBe(400);
			expect((await send('GET', `/api/dol/${path}?from=2026-01-01&to=2027-02-04`)).status).toBe(
				200,
			);
		}
	});

	it('packet.zip has a ws5 per week with logged rows, the log, proofs, and MISSING.txt', async () => {
		const { send, manual, upload, dir, db } = await setup();
		const a = await manual({ date: '2027-01-04', employer: 'Acme' });
		const b = await manual({ date: '2027-01-12', employer: 'Globex' });
		await manual({ date: '2026-12-01', employer: 'Outside' });
		const pdf = new TextEncoder().encode('%PDF-1.7\n%proof\n');
		const kept = (await (
			await upload(a.id, 'confirmation.pdf', 'application/pdf', pdf)
		).json()) as { id: number };
		const lost = (await (
			await upload(b.id, 'lost.txt', 'text/plain', new TextEncoder().encode('hi'))
		).json()) as { id: number };
		// The second proof's file is gone from disk: the export must still succeed.
		const gone = db.select().from(attachment).where(eq(attachment.id, lost.id)).get();
		rmSync(join(dir, 'uploads', gone?.storedName ?? 'x'));

		const res = await send('GET', '/api/dol/packet.zip?from=2027-01-01&to=2027-01-15');
		expect(res.status).toBe(200);
		expect(res.headers.get('content-type')).toBe('application/zip');
		expect(res.headers.get('content-disposition')).toContain(
			'attachment; filename="dol-packet-2027-01-01-to-2027-01-15.zip"',
		);
		const zip = unzipSync(new Uint8Array(await res.arrayBuffer()));
		expect(Object.keys(zip).sort()).toEqual([
			'MISSING.txt',
			'log.csv',
			`proof/2027-01-04-Acme-${kept.id}-confirmation.pdf`,
			'ws5-2027-01-10.pdf',
			'ws5-2027-01-17.pdf',
		]);
		expect(zip[`proof/2027-01-04-Acme-${kept.id}-confirmation.pdf`]).toEqual(pdf);
		expect(strFromU8(zip['MISSING.txt'] as Uint8Array)).toContain('lost.txt');
		const log = strFromU8(zip['log.csv'] as Uint8Array);
		expect(log).toContain('Acme');
		expect(log).toContain('Globex');
		expect(log).not.toContain('Outside');
	});
});
