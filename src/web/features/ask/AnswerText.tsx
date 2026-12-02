import type { ReactNode } from 'react';

/** `**bold**` spans as <b>; everything else stays text, so markup and links never render. */
function inline(line: string): ReactNode[] {
	return line.split(/\*\*(.+?)\*\*/g).map((part, i) =>
		// Odd parts are the bold ones. Index keys are fine: the text never reorders.
		// biome-ignore lint/suspicious/noArrayIndexKey: a fixed split of one line
		i % 2 ? <b key={i}>{part}</b> : part,
	);
}

type Block = { list: false; line: string } | { list: true; items: string[] };

/** An answer in plain text: paragraphs, `- ` lists and bold names (spec §5). */
export function AnswerText({ text }: { text: string }) {
	const blocks: Block[] = [];
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		const item = /^[-*] (.*)$/.exec(line)?.[1];
		const last = blocks.at(-1);
		if (item === undefined) blocks.push({ list: false, line });
		else if (last?.list) last.items.push(item);
		else blocks.push({ list: true, items: [item] });
	}
	return (
		<div className="grid gap-g8 [overflow-wrap:anywhere]">
			{blocks.map((b, i) =>
				b.list ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: blocks come from fixed text
					<ul key={i} className="grid list-disc gap-g5 pl-g21">
						{b.items.map((t, j) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: items come from fixed text
							<li key={j}>{inline(t)}</li>
						))}
					</ul>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: blocks come from fixed text
					<p key={i}>{inline(b.line)}</p>
				),
			)}
		</div>
	);
}
