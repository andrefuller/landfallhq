// The registry of tailored document kinds (spec M3 §7): what /api/versions needs to view, check,
// print and make a PDF of a version. Each kind registers itself in its own module; all-kinds.ts
// imports every one of them.

import type { z } from 'zod';
import type { FactRow } from '../../shared/api.js';
import type { DocKind, VersionSummary } from '../../shared/resume.js';
import type { Db } from '../db/client.js';
import type { AssetFile } from '../tailor/render.js';
import type { VersionRow } from '../tailor/versions.js';

export interface DocKindSpec {
	/** The content of save and approve bodies. */
	content: z.ZodType<unknown>;
	/** A version, rechecked against the current profile facts. */
	view(
		db: Db,
		row: VersionRow,
		jobId: number,
		now: number,
	): VersionSummary & { content: unknown; review: { blocking: number } };
	/**
	 * The H1 check of `content` on current facts: approval and PDFs are refused while it blocks.
	 * `facts`: the profile, when the caller has already read it (Apply checks three kinds at once).
	 */
	blocking(
		db: Db,
		jobId: number,
		content: unknown,
		now: number,
		facts?: FactRow[],
	): { blocking: number; review: unknown };
	/**
	 * What the print page renders from, read from the live profile, settings and job. Stored
	 * on the version when it is approved, so its print page and PDF keep showing what was
	 * approved; null when nothing can be rendered.
	 */
	snapshot(db: Db, jobId: number, row: VersionRow, now: number): unknown;
	/**
	 * True when an approved version's snapshot no longer matches the live data it claims from, so
	 * it is treated as blocked (no new PDF, not ready to apply) until approved again. Optional:
	 * kinds whose snapshot claims nothing beyond their checked content omit it.
	 */
	stale?(db: Db, jobId: number, row: VersionRow): boolean;
	/**
	 * The print page, or null when it can't be made (404). An approved version renders from
	 * its stored snapshot (see `snapshot`); others from the live data.
	 */
	html(
		db: Db,
		jobId: number,
		row: VersionRow,
		opts: { draft: boolean; assetBase: string; now: number },
	): Promise<string | null>;
	/**
	 * Null for a kind with no PDF. Else the PDF file name's label ('resume', 'cover letter') and
	 * the files its print page loads, sent to the PDF service with it.
	 */
	pdf: { label: string; assets(): Promise<AssetFile[]> } | null;
}

/** Filled per kind; a version of an unregistered kind is not found. */
export const DOC_KINDS: Partial<Record<DocKind, DocKindSpec>> = {};

/** Registers (or replaces) the spec of `kind`. */
export function registerKind(kind: DocKind, spec: DocKindSpec): void {
	DOC_KINDS[kind] = spec;
}
