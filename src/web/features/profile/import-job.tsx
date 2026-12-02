import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError } from '@/lib/api';
import type { ImportReview } from '../../../shared/api';
import { MAX_UPLOAD } from '../../../shared/api-values';

type ImportEndpoint = 'resume' | 'linkedin';
export type ImportError = { text: string; settingsLink?: boolean };

/**
 * One profile import at a time. It lives in the app shell, not the Profile page, so leaving
 * Profile while the AI reads a resume (15–30 s) doesn't throw the result away.
 */
export type ImportJob = { endpoint: ImportEndpoint; fileName: string } & (
	| { phase: 'reading'; startedAt: number }
	| { phase: 'ready'; review: ImportReview }
	| { phase: 'failed'; error: ImportError }
);

type ImportJobApi = {
	job: ImportJob | null;
	/** Ignored while another file is being read. */
	start: (endpoint: ImportEndpoint, file: File) => void;
	/** Forget the job: the review was applied or closed, or the error was shown. */
	dismiss: () => void;
};

const FILE_COPY: Record<number, string> = {
	400: "That file couldn't be read. Check it's a PDF resume or the LinkedIn export ZIP.",
	413: 'That file is over 10 MB.',
};
const AI_COPY = "The AI couldn't read that file. Try again.";

/** Multipart upload; the JSON `api` client can't send files. */
async function uploadImport(
	endpoint: ImportEndpoint,
	file: File,
): Promise<{ review: ImportReview } | { error: ImportError }> {
	if (file.size > MAX_UPLOAD) return { error: { text: FILE_COPY[413] as string } };
	const body = new FormData();
	body.append('file', file);
	const res = await fetch(`/api/profile/import/${endpoint}`, {
		method: 'POST',
		credentials: 'same-origin',
		body,
	}).catch(() => null);
	if (res?.ok) {
		const review = (await res.json().catch(() => null)) as ImportReview | null;
		return review ? { review } : { error: { text: AI_COPY } };
	}
	if (res?.status === 409) {
		const data = await res.json().catch(() => undefined);
		const msg = aiErrorMessage(new ApiError(409, data?.error ?? 'unknown', undefined, data));
		if (msg) return { error: msg };
	}
	return { error: { text: (res && FILE_COPY[res.status]) || AI_COPY } };
}

/** "Resume" or "LinkedIn export", for the pill and the banner. */
export const importLabel = (endpoint: ImportEndpoint) =>
	endpoint === 'resume' ? 'Resume' : 'LinkedIn export';

const Ctx = createContext<ImportJobApi | null>(null);

export function ImportJobProvider({ children }: { children: ReactNode }) {
	const [job, setJob] = useState<ImportJob | null>(null);
	const reading = job?.phase === 'reading';

	const start = useCallback(
		(endpoint: ImportEndpoint, file: File) => {
			if (reading) return;
			const fileName = file.name;
			setJob({ endpoint, fileName, phase: 'reading', startedAt: Date.now() });
			void uploadImport(endpoint, file).then((out) =>
				setJob(
					'error' in out
						? { endpoint, fileName, phase: 'failed', error: out.error }
						: { endpoint, fileName, phase: 'ready', review: out.review },
				),
			);
		},
		[reading],
	);
	const dismiss = useCallback(() => setJob(null), []);

	// A refresh or closed tab loses a read in progress and an unreviewed result alike.
	const unsaved = job !== null && job.phase !== 'failed';
	useEffect(() => {
		if (!unsaved) return;
		const warn = (e: BeforeUnloadEvent) => {
			e.preventDefault();
			// Older browsers only prompt when returnValue is set.
			e.returnValue = '';
		};
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	}, [unsaved]);

	return <Ctx.Provider value={{ job, start, dismiss }}>{children}</Ctx.Provider>;
}

export function useImportJob(): ImportJobApi {
	const api = useContext(Ctx);
	if (!api) throw new Error('useImportJob needs an ImportJobProvider (the app shell has one)');
	return api;
}
