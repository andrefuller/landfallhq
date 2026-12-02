import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';

const SHOW_MS = 2000;

/** Copies `text` to the clipboard; says Copied (or Copy failed) for 2 seconds. */
export function CopyButton({ text, label }: { text: string; label?: string }) {
	const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);

	async function copy() {
		let next: 'copied' | 'failed' = 'copied';
		try {
			if (!navigator.clipboard) throw new Error('no clipboard');
			await navigator.clipboard.writeText(text);
		} catch {
			next = 'failed';
		}
		setState(next);
		clearTimeout(timer.current);
		timer.current = setTimeout(() => setState('idle'), SHOW_MS);
	}

	const shown = state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy';
	// The button's aria-label hides its text from screen readers, so the result is announced by a
	// status beside it, emptied again with the text.
	const said =
		state === 'idle' ? '' : state === 'copied' ? `Copied${label ? ` ${label}` : ''}` : shown;
	return (
		<>
			<Button
				type="button"
				variant="outline"
				className="h-11 md:h-8"
				aria-label={label ? `Copy ${label}` : 'Copy'}
				onClick={() => void copy()}
			>
				{shown}
			</Button>
			<span role="status" className="sr-only">
				{said}
			</span>
		</>
	);
}
