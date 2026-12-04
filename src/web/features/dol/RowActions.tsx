import { PaperclipIcon, PencilIcon, Trash2Icon, XIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { ws5Date } from '@/components/form';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { DolLoggedRow } from '../../../shared/api';
import { MAX_UPLOAD } from '../../../shared/api-values';

/** A short name for the row in button labels: the employer, or the activity text. */
/** How a row is named in button labels and dialogs; never empty, even with no employer. */
export const rowName = (row: DolLoggedRow) =>
	row.employer || row.activity || `the ${ws5Date(row.date)} contact with no employer`;

/** The proof types the server accepts (checked again there, by extension and bytes). */
const ACCEPT = '.pdf,.eml,.png,.jpg,.jpeg,.txt';

/** Multipart upload; the JSON `api` client can't send files. Returns an error message or null. */
async function uploadProof(rowId: number, file: File): Promise<string | null> {
	// Checked here too: the server's 413 often arrives as a dropped connection instead.
	if (file.size > MAX_UPLOAD)
		return `${file.name} is over 10 MB. Proof files can be up to 10 MB each.`;
	const body = new FormData();
	body.append('file', file);
	const res = await fetch(`/api/dol/${rowId}/attachments`, {
		method: 'POST',
		credentials: 'same-origin',
		body,
	}).catch(() => null);
	if (res?.ok) return null;
	if (res?.status === 413) return 'That file is over 10 MB.';
	if (res?.status === 400) return 'Proof must be a PDF, an .eml email, PNG, JPEG or .txt file.';
	return "Couldn't attach that file.";
}

/** Each action is an outlined button, 44px tall on a phone. */
const btn = 'h-11 md:h-9';

/** Attach proof, Edit and Delete for one logged row, in that order. */
export function RowActions({
	row,
	onEdit,
	onDelete,
	onChanged,
	onError,
	disabled = false,
}: {
	row: DolLoggedRow;
	/** Folding away: out of reach. */
	disabled?: boolean;
	onEdit: (row: DolLoggedRow) => void;
	onDelete: (row: DolLoggedRow) => void;
	onChanged: () => void;
	onError: (message: string) => void;
}) {
	const file = useRef<HTMLInputElement>(null);
	const name = rowName(row);
	const [uploading, setUploading] = useState(false);
	// A ref too: a second pick can arrive before the disabled state renders.
	const busy = useRef(false);

	async function attach(e: React.ChangeEvent<HTMLInputElement>) {
		const chosen = e.target.files?.[0];
		e.target.value = '';
		if (!chosen || busy.current) return;
		busy.current = true;
		setUploading(true);
		const problem = await uploadProof(row.id, chosen);
		busy.current = false;
		setUploading(false);
		if (problem) onError(problem);
		onChanged();
	}

	return (
		<div className="flex items-start gap-g8">
			<Button
				variant="outline"
				size="sm"
				className={uploading ? btn : `${btn} w-11 px-0 md:w-9`}
				aria-label={`Attach proof to ${name}`}
				title="Attach proof"
				disabled={uploading || disabled}
				onClick={() => file.current?.click()}
			>
				<PaperclipIcon aria-hidden />
				{uploading && 'Uploading…'}
			</Button>
			<input ref={file} type="file" accept={ACCEPT} hidden onChange={attach} />
			<Button
				variant="outline"
				size="sm"
				className={btn}
				aria-label={`Edit entry for ${name}`}
				disabled={disabled}
				onClick={() => onEdit(row)}
			>
				<PencilIcon aria-hidden />
				Edit
			</Button>
			<Button
				variant="outline"
				size="sm"
				className={`${btn} border-destructive/40 text-destructive hover:text-destructive`}
				aria-label={`Delete entry for ${name}`}
				disabled={disabled}
				onClick={() => onDelete(row)}
			>
				<Trash2Icon aria-hidden />
				Delete
			</Button>
		</div>
	);
}

/** The row's proof files as download links, each removable. */
export function ProofList({
	row,
	onChanged,
	onError,
}: {
	row: DolLoggedRow;
	onChanged: () => void;
	onError: (message: string) => void;
}) {
	if (row.attachments.length === 0) return null;
	async function remove(id: number) {
		try {
			await api.send('DELETE', `/api/attachments/${id}`);
		} catch {
			onError("Couldn't remove that file.");
		}
		onChanged();
	}
	return (
		<ul className="mt-g5 flex flex-wrap gap-x-g13 gap-y-g5 text-small">
			{row.attachments.map((a) => (
				<li key={a.id} className="flex items-center gap-g5">
					<PaperclipIcon className="size-3" aria-hidden />
					<a href={`/api/attachments/${a.id}`} className="underline" download>
						{a.fileName}
					</a>
					<button
						type="button"
						className="grid size-6 place-items-center rounded text-muted-foreground hover:text-foreground"
						aria-label={`Remove ${a.fileName}`}
						onClick={() => void remove(a.id)}
					>
						<XIcon className="size-3" aria-hidden />
					</button>
				</li>
			))}
		</ul>
	);
}
