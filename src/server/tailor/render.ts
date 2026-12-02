import { readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { AnswersDocument } from '../../resume/AnswersDocument.js';
import { CoverLetterDocument } from '../../resume/CoverLetterDocument.js';
import { ResumeDocument } from '../../resume/ResumeDocument.js';
import type { ContactDetails } from '../../shared/api.js';
import type { Resume } from '../../shared/resume.js';

/** src/resume/assets in dev and tests, dist/resume/assets when built (same relative path). */
const assetsDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'resume', 'assets');

const TYPES: Record<string, string> = {
	'.css': 'text/css; charset=utf-8',
	'.woff2': 'font/woff2',
};

/**
 * One asset's bytes and type, or null for a missing file or anything outside the assets
 * directory, symlinks included: the real path must stay inside too.
 */
export async function readResumeAsset(rel: string, dir = assetsDir) {
	const file = resolve(dir, rel);
	const type = TYPES[file.slice(file.lastIndexOf('.'))];
	if (!type || !file.startsWith(dir + sep)) return null;
	const [real, realDir] = await Promise.all([
		realpath(file).catch(() => null),
		realpath(dir).catch(() => null),
	]);
	if (!real || !realDir || !real.startsWith(realDir + sep)) return null;
	const bytes = await readFile(real).catch(() => null);
	return bytes && { bytes, type };
}

export type AssetFile = { name: string; bytes: Uint8Array };

/**
 * The fonts and the given stylesheets as flat files for the PDF service, to go with HTML rendered
 * with `assetBase: ''`. fonts.css points at `fonts/…`; it is rewritten to the bare names the
 * fonts are sent under.
 */
export async function assetFiles(sheets: string[]): Promise<AssetFile[]> {
	const fonts = (await readdir(join(assetsDir, 'fonts')))
		.filter((f) => f.endsWith('.woff2'))
		.sort();
	const css = await readFile(join(assetsDir, 'fonts.css'), 'utf8');
	return [
		...(await Promise.all(
			sheets.map(async (name) => ({ name, bytes: await readFile(join(assetsDir, name)) })),
		)),
		{ name: 'fonts.css', bytes: Buffer.from(css.replaceAll('url("fonts/', 'url("')) },
		...(await Promise.all(
			fonts.map(async (name) => ({ name, bytes: await readFile(join(assetsDir, 'fonts', name)) })),
		)),
	];
}

/** `{Name} - {Company} {label}.pdf`, without characters a file system or header would choke on. */
export function pdfFileName(name: string, companyName: string, label: string): string {
	// Capped by code points, and lone surrogates dropped: either would make encodeURIComponent
	// (in contentDisposition) throw.
	const clean = (s: string) =>
		[
			...s
				// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
				.replace(/[\u0000-\u001f\u007f"*/:<>?\\|\u202a-\u202e\u2066-\u2069]|\p{Cs}/gu, '')
				.replace(/\s+/g, ' ')
				.trim(),
		]
			.slice(0, 100)
			.join('')
			.trim();
	const parts = [clean(name), clean(companyName)].filter(Boolean);
	return `${[...parts.slice(0, -1), `${parts.at(-1) ?? ''} ${label}`.trim()].join(' - ')}.pdf`;
}

/** A complete HTML document of `resume`. react-dom/server loads on first use, not at startup. */
export async function renderResumeHtml(
	resume: Resume,
	opts: { draft: boolean; assetBase: string },
): Promise<string> {
	const { renderToStaticMarkup } = await import('react-dom/server');
	return `<!DOCTYPE html>${renderToStaticMarkup(createElement(ResumeDocument, { resume, ...opts }))}`;
}

/** A complete HTML document of a cover letter in the plain-letter layout. */
export async function renderCoverHtml(input: {
	contact: ContactDetails;
	date: string;
	company: string;
	paragraphs: string[];
	accent?: string;
	draft: boolean;
	assetBase: string;
}): Promise<string> {
	const { renderToStaticMarkup } = await import('react-dom/server');
	return `<!DOCTYPE html>${renderToStaticMarkup(createElement(CoverLetterDocument, input))}`;
}

/** A complete HTML document of an answer set: a print page only, never a PDF. */
export async function renderAnswersHtml(input: {
	title: string;
	company: string;
	items: { label: string; text: string }[];
	draft: boolean;
	assetBase: string;
}): Promise<string> {
	const { renderToStaticMarkup } = await import('react-dom/server');
	return `<!DOCTYPE html>${renderToStaticMarkup(createElement(AnswersDocument, input))}`;
}
