import type { ContactDraft, JobChoice, ThreadApply, ThreadReview } from '../../../shared/thread';

/**
 * Their choices on the review sheet. `ticks` is keyed by item: `contact`, `employer`, `agency`,
 * `job`, `jobRole`, `task`, `interview`, `rejection`, `employerWebsite`, `agencyWebsite`,
 * `ix:<key>` and `dol:<key>`. `values` is the review with their edits. `useIncoming` holds the
 * conflicts where they picked the message's value, as `contact.<field>` or `job.<field>`.
 */
export type ThreadEdits = {
	ticks: Record<string, boolean>;
	values: ThreadReview;
	useIncoming: Record<string, boolean>;
};

/**
 * A new job with no employer in the message (a recruiter often doesn't name the client) gets an
 * empty, new employer for them to type, so the job can still be saved.
 */
export function withEmployerSlot(review: ThreadReview): ThreadReview {
	if (review.employer || review.job?.existingId !== null) return review;
	return { ...review, employer: { existingId: null, name: '', website: null } };
}

/** One of the employer's jobs, picked on the sheet, as the review's job. */
export const jobFromChoice = (c: JobChoice): NonNullable<ThreadReview['job']> => ({
	existingId: c.id,
	title: c.title,
	location: null,
	workMode: null,
	notes: null,
	fill: [],
	conflicts: [],
});

/** Ticked: contact, employer, job, its link, interactions, task, interview. Unticked: the rest. */
export function defaultEdits(review: ThreadReview): ThreadEdits {
	const ticks: Record<string, boolean> = {
		contact: true,
		employer: true,
		agency: false,
		employerWebsite: false,
		agencyWebsite: false,
		job: true,
		jobRole: true,
		task: true,
		interview: true,
		rejection: false,
	};
	for (const i of review.interactions) ticks[`ix:${i.key}`] = !i.alreadyLogged;
	for (const d of review.dol) ticks[`dol:${d.interactionKey}`] = false;
	return { ticks, values: structuredClone(review), useIncoming: {} };
}

/**
 * Whether an item will be saved: its own tick, and what it depends on. A new job needs its
 * employer; the link needs the contact and the job; an interview or rejection needs the job;
 * a DOL row needs its interaction.
 */
export function isOn(review: ThreadReview, edits: ThreadEdits, key: string): boolean {
	const t = (k: string) => edits.ticks[k] === true;
	switch (key) {
		case 'contact':
			return !!review.contact && t(key);
		case 'employer':
			return !!review.employer && t(key) && !!edits.values.employer?.name.trim();
		case 'agency':
			return !!review.agency && t(key);
		case 'job':
			return (
				!!review.job &&
				t(key) &&
				(review.job.existingId !== null || isOn(review, edits, 'employer'))
			);
		case 'jobRole':
			return t(key) && isOn(review, edits, 'contact') && isOn(review, edits, 'job');
		case 'task':
			return !!review.task && t(key);
		case 'interview':
			return !!review.interview && t(key) && isOn(review, edits, 'job');
		case 'rejection':
			return review.rejection && t(key) && isOn(review, edits, 'job');
	}
	if (key.startsWith('dol:')) {
		const k = key.slice(4);
		return t(key) && t(`ix:${k}`) && !isInboundMessage(edits, k);
	}
	return t(key);
}

/** A message they have edited to inbound is not something they did, so it can't be a DOL row. */
export function isInboundMessage(edits: ThreadEdits, interactionKey: string): boolean {
	const i = edits.values.interactions.find((x) => x.key === interactionKey);
	return i?.kind === 'message' && i.direction === 'inbound';
}

/** The number of things Confirm will save. */
export function countOn(review: ThreadReview, edits: ThreadEdits): number {
	const keys = [
		'contact',
		'employer',
		'agency',
		'job',
		'jobRole',
		'task',
		'interview',
		'rejection',
		...review.interactions.map((i) => `ix:${i.key}`),
		...review.dol.map((d) => `dol:${d.interactionKey}`),
	];
	return keys.filter((k) => isOn(review, edits, k)).length;
}

const trimmed = <T extends Record<string, unknown>>(o: T): Partial<T> => {
	const out: Partial<T> = {};
	for (const [k, v] of Object.entries(o)) {
		const s = typeof v === 'string' ? v.trim() : v;
		if (s !== '' && s !== null && s !== undefined) out[k as keyof T] = s as T[keyof T];
	}
	return out;
};

/** Fields to write on a matched record: the empty ones it fills, and conflicts they settled for the message. */
function picked<T extends Record<string, unknown>>(
	prefix: string,
	values: T,
	fill: readonly string[],
	conflicts: { field: string }[],
	useIncoming: Record<string, boolean>,
): Partial<T> {
	const fields = [
		...fill,
		...conflicts.map((c) => c.field).filter((f) => useIncoming[`${prefix}.${f}`]),
	];
	const all = trimmed(values);
	const out: Partial<T> = {};
	for (const f of fields) if (f in all) out[f as keyof T] = all[f as keyof T];
	return out;
}

/** The review and their edits → the `threadApply` body: only what's on, no review-only fields. */
export function toApply(review: ThreadReview, edits: ThreadEdits): ThreadApply {
	const v = edits.values;
	const on = (k: string) => isOn(review, edits, k);
	const body: ThreadApply = { interactions: [], dol: [] };

	if (on('contact') && review.contact && v.contact) {
		const draft = trimmed(v.contact.draft) as ContactDraft;
		body.contact =
			review.contact.existingId === null
				? { id: null, create: draft }
				: {
						id: review.contact.existingId,
						set: picked(
							'contact',
							v.contact.draft,
							review.contact.fill,
							review.contact.conflicts,
							edits.useIncoming,
						),
					};
	}

	for (const side of ['employer', 'agency'] as const) {
		const p = review[side];
		const val = v[side];
		if (!on(side) || !p || !val) continue;
		const website = val.website?.trim();
		body[side] = {
			id: p.existingId,
			name: val.name.trim(),
			...(edits.ticks[`${side}Website`] && website ? { website } : {}),
		};
	}

	if (on('job') && review.job && v.job) {
		const fields = trimmed({
			title: v.job.title,
			location: v.job.location ?? undefined,
			workMode: v.job.workMode ?? undefined,
		});
		const notes = v.job.notes?.trim();
		body.job =
			review.job.existingId === null
				? {
						id: null,
						create: {
							title: v.job.title.trim(),
							...fields,
							...(notes ? { notes } : {}),
						},
					}
				: {
						id: review.job.existingId,
						set: picked('job', fields, review.job.fill, review.job.conflicts, edits.useIncoming),
						...(notes ? { appendNotes: notes } : {}),
					};
	}
	if (on('jobRole')) body.jobRole = v.jobRole;
	// The email waiting in Unmatched goes on the job this is saved on.
	if (review.unmatched && body.job) body.unmatchedMailId = review.unmatched.mailId;

	for (const i of v.interactions) {
		if (!on(`ix:${i.key}`)) continue;
		const { dateFlagged: _, kind: _k, ...rest } = i;
		body.interactions.push({ ...rest, summary: rest.summary.trim() });
	}

	if (on('task') && v.task)
		body.task = { title: v.task.title.trim(), dueDate: v.task.dueDate || null };

	const iv = v.interview;
	if (on('interview') && iv?.date && iv.time)
		body.interview = {
			kind: iv.kind,
			date: iv.date,
			time: iv.time,
			...trimmed({ people: iv.people, location: iv.location }),
		};

	if (on('rejection')) body.rejection = true;

	for (const d of v.dol) {
		if (!on(`dol:${d.interactionKey}`)) continue;
		const { dateFlagged: _, method, ...rest } = d;
		// The form requires a method before it submits; a blank one never gets this far.
		if (!method) continue;
		// Dated by its interaction, as the server records it.
		const date = v.interactions.find((i) => i.key === d.interactionKey)?.date ?? rest.date;
		body.dol.push({ ...rest, method, date });
	}
	return body;
}
