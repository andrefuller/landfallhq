const MAX_TEXT = 60_000;

const NAMED: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	ndash: '–',
	mdash: '—',
	hellip: '…',
	rsquo: '’',
	lsquo: '‘',
	rdquo: '”',
	ldquo: '“',
};

function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
		if (e[0] === '#') {
			const code =
				e[1]?.toLowerCase() === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
			try {
				return String.fromCodePoint(code);
			} catch {
				return m;
			}
		}
		return NAMED[e.toLowerCase()] ?? m;
	});
}

/** Removes `open…close` spans with indexOf; no closer drops the rest of the page. */
function stripSpans(html: string, open: RegExp, closeFor: (m: RegExpExecArray) => string): string {
	const lower = html.toLowerCase();
	let out = '';
	let at = 0;
	const re = new RegExp(open.source, 'g');
	for (;;) {
		re.lastIndex = at;
		const m = re.exec(lower);
		if (!m) return out + html.slice(at);
		out += html.slice(at, m.index);
		const end = lower.indexOf(closeFor(m), m.index + m[0].length);
		if (end === -1) return out;
		const gt = lower.indexOf('>', end);
		if (gt === -1) return out;
		at = gt + 1;
	}
}

export function pageText(html: string): string {
	const stripped = stripSpans(
		stripSpans(html, /<!--/, () => '-->'),
		/<(script|style|noscript|template)\b/,
		(m) => `</${m[1]}`,
	);
	// [^<>]* stops each scan at the next bracket, so a hostile page can't make it quadratic.
	const text = stripped
		.replace(
			/<\/?(p|div|br|li|ul|ol|h[1-6]|section|article|header|footer|main|nav|aside|tr|table|blockquote|pre|hr|form)\b[^<>]*>/gi,
			'\n',
		)
		.replace(/<[^<>]*>/g, '');
	return decodeEntities(text)
		.replace(/[ \t\f\v\r]+/g, ' ')
		.replace(/ ?\n ?/g, '\n')
		.replace(/\n{2,}/g, '\n')
		.trim()
		.slice(0, MAX_TEXT);
}

function attr(tag: string, name: string): string | undefined {
	const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
	const v = m && (m[1] ?? m[2] ?? m[3]);
	return v == null ? undefined : decodeEntities(v).trim();
}

export function findIconLinks(html: string, baseUrl: string): string[] {
	const apple: string[] = [];
	const icon: string[] = [];
	const og: string[] = [];
	const headEnd = html.search(/<\/head/i);
	html = html.slice(0, headEnd === -1 ? 256 * 1024 : headEnd);
	for (const [tag] of html.matchAll(/<link\b[^<>]*>/gi)) {
		const rels = (attr(tag, 'rel') ?? '').toLowerCase().split(/\s+/);
		const href = attr(tag, 'href');
		if (!href) continue;
		if (rels.includes('apple-touch-icon') || rels.includes('apple-touch-icon-precomposed')) {
			apple.push(href);
		} else if (rels.includes('icon')) icon.push(href);
	}
	for (const [tag] of html.matchAll(/<meta\b[^<>]*>/gi)) {
		const key = (attr(tag, 'property') ?? attr(tag, 'name') ?? '').toLowerCase();
		const content = attr(tag, 'content');
		if (key === 'og:image' && content) og.push(content);
	}
	const out = new Set<string>();
	for (const ref of [...apple, ...icon, ...og, '/favicon.ico']) {
		try {
			const u = new URL(ref, baseUrl);
			if (u.protocol === 'http:' || u.protocol === 'https:') out.add(u.href);
		} catch {}
	}
	return [...out];
}
