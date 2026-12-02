import { useEffect, useRef, useState } from 'react';
import { NewTabNote } from '@/components/new-tab';
import { Button } from '@/components/ui/button';
import { WorkingLabel as Working } from '@/components/working-label';
import { ApiError, api } from '@/lib/api';
import { MAX_UPLOAD } from '../../../shared/api-values';

const btn = 'h-11 md:h-9';
const UNAVAILABLE = "PDF service isn't running. Use Print → Save as PDF, then upload it.";
const SOURCE = { gotenberg: 'Made by the PDF service', upload: 'Uploaded' } as const;

/**
 * The PDF section (spec M3 §8): Make PDF through the PDF service when it answers; otherwise the print
 * page in a new tab (the CSP forbids framing it) and an upload of what Print → Save as PDF made.
 */
type PdfVersion = {
	id: number;
	approvedAt: number | null;
	pdfSource: 'gotenberg' | 'upload' | null;
	hasPdf: boolean;
};

export function PreviewTab<V extends PdfVersion>({
	view,
	onChange,
	saveFirst,
	docLabel = 'resume',
	where = 'the Resume tab',
}: {
	view: V;
	/** What the document is called in copy: "resume" or "cover letter". */
	docLabel?: string;
	/** Where its blocked issues are resolved: "the Resume tab" or "the Cover letter tab". */
	where?: string;
	/** The version after a PDF was made or uploaded. */
	onChange: (v: V) => void;
	/**
	 * Set while they have unsaved edits: the print page shows the saved version, so it offers to
	 * save first. Resolves to the saved version, or null when saving failed.
	 */
	saveFirst?: () => Promise<{ id: number } | null>;
}) {
	const base = `/api/versions/${view.id}`;
	const [available, setAvailable] = useState<boolean | null>(null);
	const [busy, setBusy] = useState<'make' | 'upload' | 'save' | null>(null);
	const [problem, setProblem] = useState('');
	const fileInput = useRef<HTMLInputElement>(null);
	const approved = view.approvedAt !== null;

	useEffect(() => {
		let alive = true;
		api
			.get<{ available: boolean }>('/api/pdf/status')
			.then((r) => alive && setAvailable(r.available))
			.catch(() => alive && setAvailable(false));
		return () => {
			alive = false;
		};
	}, []);

	const failed = (err: unknown, fallback: string) => {
		if (err instanceof ApiError && err.code === 'blocked')
			return `Your profile changed since this was approved. Resolve the issues marked blocked in ${where}.`;
		if (err instanceof ApiError && err.code === 'not_approved')
			return `Approve the ${docLabel} to make a PDF.`;
		if (err instanceof ApiError && err.code === 'profile_changed')
			return `Your profile changed since this was approved. Approve it again in ${where} to make a new PDF.`;
		if (err instanceof ApiError && err.code === 'pdf_sent')
			return 'This version was sent with your application, so its PDF stays as it was sent.';
		return fallback;
	};

	async function make() {
		setBusy('make');
		setProblem('');
		try {
			onChange(await api.send<V>('POST', `${base}/pdf`, {}));
		} catch (err) {
			if (err instanceof ApiError && err.code === 'pdf_unavailable') setAvailable(false);
			else setProblem(failed(err, "Couldn't make the PDF. Try again."));
		}
		setBusy(null);
	}

	async function upload(file: File) {
		setProblem('');
		// Checked here too: the server's 413 often arrives as a dropped connection instead.
		if (file.size > MAX_UPLOAD) return setProblem('That file is over 10 MB.');
		setBusy('upload');
		const body = new FormData();
		body.append('file', file);
		const res = await fetch(`${base}/pdf/upload`, {
			method: 'POST',
			credentials: 'same-origin',
			body,
		}).catch(() => null);
		if (res?.ok) onChange((await res.json()) as V);
		else {
			const code = res ? ((await res.json().catch(() => null))?.error ?? 'unknown') : 'unknown';
			setProblem(
				res?.status === 400
					? 'That file isn’t a PDF.'
					: res?.status === 413
						? 'That file is over 10 MB.'
						: failed(new ApiError(res?.status ?? 0, code), "Couldn't upload that file."),
			);
		}
		setBusy(null);
	}

	/**
	 * Saves, then opens the new version's print page. The tab is opened before saving, while the
	 * click still counts as theirs (a popup blocker refuses a later one), and closed if saving fails.
	 */
	async function saveAndOpen() {
		if (!saveFirst) return;
		setBusy('save');
		const tab = window.open('about:blank', '_blank');
		const saved = await saveFirst();
		if (!saved) {
			tab?.close();
			setBusy(null);
			return;
		}
		const url = `/api/versions/${saved.id}/print`;
		if (tab) {
			tab.opener = null;
			tab.location.href = url;
		} else window.open(url, '_blank', 'noopener,noreferrer');
		// The saved version replaces this one (keyed by id), so nothing more to reset.
	}

	const printLink = saveFirst ? (
		<Button
			type="button"
			variant="outline"
			className={btn}
			disabled={busy !== null}
			onClick={() => void saveAndOpen()}
		>
			{busy === 'save' ? <Working>Saving…</Working> : 'Save and open print page'}
			<NewTabNote />
		</Button>
	) : (
		<Button asChild variant="outline" className={btn}>
			<a href={`${base}/print`} target="_blank" rel="noopener noreferrer">
				Open print page
				<NewTabNote />
			</a>
		</Button>
	);

	return (
		<div className="grid justify-items-start gap-g13">
			{saveFirst && (
				<p className="text-muted-foreground text-body">
					The print page shows your last saved version. Save your changes to see them.
				</p>
			)}
			{!approved ? (
				<>
					<p className="text-muted-foreground text-body">{`Approve the ${docLabel} to make a PDF.`}</p>
					{printLink}
				</>
			) : available === null ? (
				<p className="text-muted-foreground text-body">Checking the PDF service…</p>
			) : (
				<>
					{!available && <p className="text-body">{UNAVAILABLE}</p>}
					<div className="flex flex-wrap gap-g8">
						{available ? (
							<>
								<Button
									type="button"
									className={btn}
									disabled={busy !== null}
									onClick={() => void make()}
								>
									{busy === 'make' ? (
										<Working>Making PDF…</Working>
									) : view.hasPdf ? (
										'Make PDF again'
									) : (
										'Make PDF'
									)}
								</Button>
								{printLink}
							</>
						) : (
							<>
								{printLink}
								<Button
									type="button"
									variant={view.hasPdf ? 'outline' : 'default'}
									className={btn}
									disabled={busy !== null}
									onClick={() => fileInput.current?.click()}
								>
									{busy === 'upload' ? <Working>Uploading…</Working> : 'Upload PDF'}
								</Button>
								<input
									ref={fileInput}
									type="file"
									accept="application/pdf,.pdf"
									aria-label="Upload PDF"
									hidden
									onChange={(e) => {
										const f = e.target.files?.[0];
										e.target.value = '';
										if (f) void upload(f);
									}}
								/>
							</>
						)}
						{view.hasPdf && (
							<Button asChild variant={available ? 'outline' : 'default'} className={btn}>
								<a href={`${base}/pdf`} download>
									Download PDF
								</a>
							</Button>
						)}
					</div>
					{view.hasPdf && view.pdfSource && (
						<p className="text-muted-foreground text-body">{SOURCE[view.pdfSource]}</p>
					)}
				</>
			)}
			{busy !== null && (
				<p role="status" className="text-muted-foreground text-body">
					{busy === 'make' ? 'Making the PDF. This takes a few seconds.' : 'Uploading the PDF…'}
				</p>
			)}
			{problem && (
				<p role="alert" className="text-destructive text-body">
					{problem}
				</p>
			)}
		</div>
	);
}
