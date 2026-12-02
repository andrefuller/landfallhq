import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import type { DolRow } from '../../shared/api.js';
import { toCsv } from './csv.js';
import { fillWs5, type Ws5Input } from './ws5.js';

export type PacketProof = {
	/** Attachment id. */
	id: number;
	row: DolRow;
	fileName: string;
	/** Reads the stored file when its turn comes; null when it is missing on disk. */
	read: () => Uint8Array | null;
};

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

const proofPath = ({ id, row, fileName }: PacketProof) => {
	const label = (row.type === 'employer_contact' ? row.employer : row.activity).trim().slice(0, 60);
	return `proof/${safe(row.date)}-${safe(label)}-${id}-${safe(fileName)}`;
};

/**
 * Audit ZIP: `ws5-<weekEnd>.pdf` per week, `log.csv` of `rows`, and each proof under `proof/`.
 * Proofs missing on disk are listed in MISSING.txt instead of failing the export.
 *
 * Streamed one entry per pull, so a year of proofs never sits in memory at once (the container
 * has 256 MB). Proofs are PDFs and images that don't compress, so they are stored as-is.
 */
export function auditPacket(
	weeks: Ws5Input[],
	rows: DolRow[],
	proofs: PacketProof[],
	/** The DOL time zone, for `logged_at` in log.csv. */
	timeZone: string,
): ReadableStream<Uint8Array> {
	const missing: string[] = [];
	const add = (zip: Zip, name: string, data: Uint8Array, store = false) => {
		const entry = store ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
		zip.add(entry);
		entry.push(data, true);
	};
	const steps: ((zip: Zip) => Promise<void> | void)[] = [
		...weeks.map((week) => async (zip: Zip) => {
			add(zip, `ws5-${safe(week.weekEnd)}.pdf`, await fillWs5(week));
		}),
		(zip) => add(zip, 'log.csv', strToU8(toCsv(rows, timeZone))),
		...proofs.map((proof) => (zip: Zip) => {
			const path = proofPath(proof);
			const bytes = proof.read();
			if (bytes) add(zip, path, bytes, true);
			else missing.push(`${path} (attachment ${proof.id}, "${proof.fileName}"): file not found`);
		}),
		(zip) => {
			if (missing.length > 0) add(zip, 'MISSING.txt', strToU8(`${missing.join('\n')}\n`));
			zip.end();
		},
	];

	let zip: Zip;
	let next = 0;
	return new ReadableStream<Uint8Array>({
		start(controller) {
			zip = new Zip((err, chunk, final) => {
				if (err) return controller.error(err);
				if (chunk.length > 0) controller.enqueue(chunk);
				if (final) controller.close();
			});
		},
		async pull() {
			await steps[next++]?.(zip);
		},
	});
}
