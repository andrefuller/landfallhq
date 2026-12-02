// The user guides (docs/guide), for Ask's "how do I…" questions: split into sections by heading
// and by collapsed <details> block, searched by the words of the question.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export type GuideSection = { guide: string; heading: string; text: string };

/** Built, the guides sit in dist/server/guide; from source, in docs/guide at the repo root. */
const PLACES = ['../guide/', '../../../docs/guide/'].map((p) =>
	fileURLToPath(new URL(p, import.meta.url)),
);

const SECTION_MAX = 3_000;

/** Markdown links become their text: the paths mean nothing in a chat. */
const plain = (md: string) =>
	md
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/<\/?(?:details|b)>/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();

export function splitGuide(guide: string, md: string): GuideSection[] {
	const title = /^#\s+(.+)$/m.exec(md)?.[1]?.trim() ?? guide;
	const out: GuideSection[] = [];
	let heading = title;
	let lines: string[] = [];
	const flush = () => {
		const text = plain(lines.join('\n'));
		if (text) out.push({ guide: title, heading, text: text.slice(0, SECTION_MAX) });
		lines = [];
	};
	for (const line of md.split('\n')) {
		const h = /^#{1,4}\s+(.+)$/.exec(line);
		const summary = /^<summary><b>(.+)<\/b><\/summary>$/.exec(line.trim());
		if (h || summary) {
			flush();
			const name = (h?.[1] ?? summary?.[1] ?? '').trim();
			heading = h && line.startsWith('# ') ? name : `${title} · ${name}`;
			continue;
		}
		if (/^\[← Docs\]/.test(line)) continue;
		lines.push(line);
	}
	flush();
	return out;
}

let cached: GuideSection[] | null = null;

/** Every section of every guide, read once. Empty when the guides aren't shipped. */
export function guideSections(): GuideSection[] {
	if (cached) return cached;
	const dir = PLACES.find((p) => existsSync(p));
	cached = dir
		? readdirSync(dir)
				.filter((f) => f.endsWith('.md'))
				.sort()
				.flatMap((f) => splitGuide(f.replace(/\.md$/, ''), readFileSync(`${dir}${f}`, 'utf8')))
		: [];
	return cached;
}

const STOP = new Set(
	'a an and are can do does for from how i in is it me my of on or the this to what when where which who why will with you your'.split(
		' ',
	),
);
const words = (s: string) =>
	(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !STOP.has(w));

/** The sections that best match `query`: a word in the heading counts three times. */
export function searchGuides(query: string, sections = guideSections(), max = 3): GuideSection[] {
	const want = [...new Set(words(query))];
	if (want.length === 0) return [];
	const scored = sections.map((s) => {
		const head = new Set(words(s.heading));
		const body = words(s.text);
		const score = want.reduce(
			(n, w) => n + (head.has(w) ? 3 : 0) + body.filter((b) => b === w || b.startsWith(w)).length,
			0,
		);
		return { s, score };
	});
	return scored
		.filter((x) => x.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, max)
		.map((x) => x.s);
}
