import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { MAX_INSTRUCTIONS } from '../../../shared/redraft';
import { btn } from './shared';

/**
 * "Draft again" with what they want changed. With instructions the AI revises the current draft;
 * left empty, it starts fresh as before. Either way it still writes only from their profile.
 */
export function RedraftDialog({
	title,
	action,
	placeholder,
	onClose,
	onStart,
}: {
	/** "Draft the cover letter again". */
	title: string;
	/** The submit button: "Draft again". */
	action: string;
	/** An example instruction. */
	placeholder: string;
	onClose: () => void;
	/** Called with the trimmed instructions, empty for none. */
	onStart: (instructions: string) => void;
}) {
	const [text, setText] = useState('');
	const id = useId();
	return (
		<Dialog open onOpenChange={(o) => !o && onClose()}>
			<DialogContent>
				<form
					className="grid gap-g21"
					onSubmit={(e) => {
						e.preventDefault();
						onClose();
						onStart(text.trim());
					}}
				>
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
						<DialogDescription>
							Say what to change and the AI revises the current draft. Leave it empty for a fresh
							draft. It still uses only what's in your profile.
						</DialogDescription>
					</DialogHeader>
					<div className="grid gap-g5">
						<Label htmlFor={id}>What should change? (optional)</Label>
						<Textarea
							id={id}
							autoFocus
							rows={4}
							maxLength={MAX_INSTRUCTIONS}
							placeholder={placeholder}
							value={text}
							onChange={(e) => setText(e.target.value)}
						/>
					</div>
					<DialogFooter>
						<Button type="button" variant="outline" className={btn} onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" className={btn}>
							{action}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
