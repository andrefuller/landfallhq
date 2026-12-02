import { useEffect, useId, useRef, useState } from 'react';
import { composing } from '@/lib/keys';
import { useAsk } from '../../features/ask/AskProvider';
import { routeInput } from '../../features/ask/route-input';
import { PasteDialog } from '../../features/paste/PasteDialog';

type Choice = 'ask' | 'paste';

/**
 * Header input. A question goes to the chat; a link or pasted text goes to the paste dialog.
 * A small menu under the box shows the guess first, and arrows, Enter, ⌥Enter or a click override it.
 * ⌘K/Ctrl+K focuses the box. With the chat panel open, a question goes to its chat (spec §4).
 */
export function PasteBox() {
	const { openAsk } = useAsk();
	const input = useRef<HTMLInputElement>(null);
	const menuId = useId();
	const [value, setValue] = useState('');
	const [open, setOpen] = useState(false);
	const [focused, setFocused] = useState(false);
	const [active, setActive] = useState(0);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault();
				input.current?.focus();
			}
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, []);

	const text = value.trim();
	const guess = routeInput(text);
	const choices: Choice[] = guess === 'ask' ? ['ask', 'paste'] : ['paste', 'ask'];
	const showMenu = focused && !open && text !== '';

	const choose = (c: Choice) => {
		if (!text) return;
		if (c === 'ask') {
			openAsk({ question: text });
			setValue('');
		} else {
			setOpen(true);
		}
	};

	const update = (v: string) => {
		setValue(v);
		setActive(0);
	};

	return (
		<>
			<form
				className="relative block w-full"
				onSubmit={(e) => {
					e.preventDefault();
				}}
			>
				<input
					ref={input}
					role="combobox"
					aria-expanded={showMenu}
					aria-controls={menuId}
					aria-autocomplete="none"
					aria-activedescendant={showMenu ? `${menuId}-${active}` : undefined}
					aria-label="Paste a job link or text"
					value={value}
					onChange={(e) => update(e.target.value)}
					onFocus={() => setFocused(true)}
					onBlur={() => setFocused(false)}
					onKeyDown={(e) => {
						if (!text) return;
						if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
							e.preventDefault();
							setActive((a) => (a + 1) % choices.length);
						} else if (e.key === 'Enter') {
							// Enter while composing an IME word picks the word, not a choice.
							if (composing(e)) return;
							e.preventDefault();
							// ⌥Enter takes the choice the menu didn't pick.
							const pick = e.altKey ? 1 - active : active;
							choose(choices[pick] ?? 'paste');
						} else if (e.key === 'Escape' && showMenu) {
							// Only the menu closes: the chat panel leaves an Escape that was handled.
							e.preventDefault();
							input.current?.blur();
						}
					}}
					onPaste={(e) => {
						// An input drops line breaks, and a thread needs them: open with the full text.
						const pasted = e.clipboardData.getData('text');
						if (!pasted.includes('\n')) return;
						e.preventDefault();
						setValue(pasted);
						setOpen(true);
					}}
					placeholder="Paste a job link or text, or ask anything…"
					className="h-10 w-full rounded-lg border bg-card px-g13 pr-22 text-body placeholder:text-muted-foreground"
				/>
				<kbd className="pointer-events-none absolute top-1/2 right-11 -translate-y-1/2 rounded border px-g5 text-small text-muted-foreground">
					⌘K
				</kbd>
				{/* Opens the chat panel on the last chat, or a new one, without asking anything. */}
				<button
					type="button"
					aria-label="Open chat"
					title="Open chat"
					onClick={() => openAsk()}
					className="absolute top-0 right-0 grid size-10 place-items-center rounded-r-lg text-muted-foreground hover:text-foreground"
				>
					<span aria-hidden>✦</span>
				</button>
				{showMenu && (
					<div
						id={menuId}
						role="listbox"
						aria-label="What to do with this"
						className="absolute top-full right-0 left-0 z-20 mt-g5 overflow-hidden rounded-lg border bg-popover p-g5 text-body shadow-md"
					>
						{choices.map((c, i) => (
							// Keyboard use is on the input (combobox pattern); the options take pointer clicks.
							// biome-ignore lint/a11y/useKeyWithClickEvents: keys are handled by the input
							<div
								key={c}
								id={`${menuId}-${i}`}
								role="option"
								aria-selected={i === active}
								tabIndex={-1}
								onMouseDown={(e) => e.preventDefault()}
								onMouseEnter={() => setActive(i)}
								onClick={() => choose(c)}
								className={`flex cursor-pointer items-center gap-g8 rounded-md px-g8 py-g5 ${i === active ? 'bg-accent text-accent-foreground' : ''}`}
							>
								{c === 'ask' ? (
									<span className="min-w-0 flex-1 truncate">
										✦ <b>Ask</b> "{text}"
									</span>
								) : (
									<span className="min-w-0 flex-1 truncate">
										Read it as a job or thread instead
									</span>
								)}
								<small className="text-small text-muted-foreground">{i === 0 ? '↵' : '⌥↵'}</small>
							</div>
						))}
					</div>
				)}
			</form>
			<PasteDialog
				open={open}
				initial={value}
				onOpenChange={(o) => {
					setOpen(o);
					if (!o) setValue('');
				}}
			/>
		</>
	);
}
