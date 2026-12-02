import { useCallback, useEffect, useRef, useState } from 'react';
import { CopyButton } from '@/components/copy-button';
import { NewTabNote } from '@/components/new-tab';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { JobListItem } from '../../../shared/api';
import type { ApplyDoc, ApplyPackage } from '../../../shared/apply';
import { ApplicationCard } from '../jobs/ApplicationCard';
import { AppliedDialog } from '../jobs/AppliedDialog';
import { btn } from './shared';

const TO_APPROVE = {
	resume: ['resume'],
	cover: ['cover_letter'],
	resume_and_cover: ['resume', 'cover_letter'],
	blocked: [],
} as const;
const DOC_NAME = { resume: 'resume', cover_letter: 'cover letter' } as const;

/**
 * Why it isn't ready: which approved documents the current facts now block, and which still need
 * approving. A blocked document is named as blocked, never as one to approve.
 */
function notReadyText(pkg: ApplyPackage): string {
	const names = (ks: readonly ('resume' | 'cover_letter')[]) =>
		ks.map((k) => DOC_NAME[k]).join(' and ');
	const review = pkg.blocked;
	const approve = pkg.notReady ? TO_APPROVE[pkg.notReady].filter((k) => !review.includes(k)) : [];
	if (review.length === 0) return `Approve your ${names(approve)} first`;
	const it = review.length > 1 ? 'them' : 'it';
	const changed = `Facts changed since you approved your ${names(review)}.`;
	return approve.length === 0
		? `${changed} Review ${it} again before applying.`
		: `${changed} Review ${it} again and approve your ${names(approve)} before applying.`;
}
const link = 'inline-flex min-h-11 items-center underline md:min-h-9';

/** The target as a link only when it is a web URL; anything else is shown as text. */
function webUrl(target: string): string | null {
	try {
		const u = new URL(target);
		return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
	} catch {
		return null;
	}
}

function Row({ label, text, pre }: { label: string; text: string; pre?: boolean }) {
	return (
		<div className="grid gap-g5 px-g21 py-g13">
			<div className="flex items-center gap-g8">
				<span className="min-w-0 flex-1 font-medium text-body">{label}</span>
				<CopyButton text={text} label={label} />
			</div>
			{pre ? (
				<pre className="whitespace-pre-wrap font-sans [overflow-wrap:anywhere] text-body">
					{text}
				</pre>
			) : (
				<p className="text-muted-foreground text-body [overflow-wrap:anywhere]">{text}</p>
			)}
		</div>
	);
}

function Download({
	label,
	name,
	doc,
	where,
}: {
	label: string;
	/** What the document is called in copy: "resume" or "cover letter". */
	name: string;
	doc: ApplyDoc | null;
	where: string;
}) {
	if (!doc) return null;
	return (
		<div className="flex min-h-11 items-center px-g21 text-body md:min-h-9">
			{doc.hasPdf ? (
				<a href={`/api/versions/${doc.versionId}/pdf`} className={link}>
					{label}
				</a>
			) : (
				<span className="text-muted-foreground">{`No ${name} PDF yet. Make it in ${where}.`}</span>
			)}
		</div>
	);
}

/**
 * Everything to send, read-only (nothing is sent from here), and "I submitted it", which pins
 * the sent versions and logs the application.
 */
export function ApplyTab({
	job,
	timeZone,
	onApplied,
}: {
	job: JobListItem;
	timeZone: string;
	onApplied?: () => void;
}) {
	const [pkg, setPkg] = useState<ApplyPackage | null>(null);
	const [failed, setFailed] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	// "I submitted it" was refused (bad_pin): kept so a not-ready reload still says why.
	const [stale, setStale] = useState(false);
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);

	const load = useCallback(async () => {
		try {
			const p = await api.get<ApplyPackage>(`/api/jobs/${job.id}/apply`);
			if (!alive.current) return;
			setPkg(p);
			setFailed(false);
		} catch {
			if (alive.current) setFailed(true);
		}
	}, [job.id]);
	useEffect(() => {
		void load();
	}, [load]);

	const retry = (
		<Button type="button" variant="outline" className={btn} onClick={() => void load()}>
			Retry
		</Button>
	);
	if (failed && !pkg)
		return (
			<div className="grid justify-items-start gap-g8">
				<p role="alert" className="text-destructive text-body">
					Couldn't load the application.
				</p>
				{retry}
			</div>
		);
	if (!pkg) return <p className="text-muted-foreground text-body">Loading…</p>;
	if (!pkg.ready && !pkg.application)
		return (
			<div className="grid gap-g8">
				{stale && (
					<p role="alert" className="text-destructive text-body">
						Something changed since you opened this, so nothing was logged.
					</p>
				)}
				<p className="text-body">{notReadyText(pkg)}</p>
			</div>
		);

	const { email, application } = pkg;
	const url = pkg.applyTarget ? webUrl(pkg.applyTarget) : null;
	const pins = pkg.resume
		? {
				resume: pkg.resume.versionId,
				...(pkg.cover ? { cover: pkg.cover.versionId } : {}),
				...(pkg.answers ? { answers: pkg.answers.versionId } : {}),
			}
		: null;
	const answers = pkg.answers ? pkg.answers.items : pkg.standard;

	return (
		<div className="grid gap-g21">
			{failed && (
				<div className="grid justify-items-start gap-g8">
					<p role="alert" className="text-destructive text-body">
						Couldn't reload the application.
					</p>
					{retry}
				</div>
			)}
			{application ? (
				<ApplicationCard application={application} title="Submitted" verb="Submitted" />
			) : (
				pins && (
					<div>
						<Button type="button" className={btn} onClick={() => setSubmitting(true)}>
							I submitted it
						</Button>
					</div>
				)
			)}

			{email ? (
				<SectionCard title="Email">
					{email.to ? (
						<Row label="To" text={email.to} />
					) : (
						<p className="px-g21 py-g13 text-muted-foreground text-body">
							No email address on this job
						</p>
					)}
					<Row label="Subject" text={email.subject} />
					<Row label="Body" text={email.body} pre />
				</SectionCard>
			) : (
				pkg.applyTarget && (
					<SectionCard title="Apply">
						{url ? (
							<div className="px-g21">
								<a href={url} target="_blank" rel="noopener noreferrer" className={link}>
									Open application
									<NewTabNote />
								</a>
							</div>
						) : (
							<Row label="Application link" text={pkg.applyTarget} />
						)}
					</SectionCard>
				)
			)}

			<SectionCard title="Downloads">
				<Download label="Resume PDF" name="resume" doc={pkg.resume} where="the Resume tab" />
				<Download
					label="Cover letter PDF"
					name="cover letter"
					doc={pkg.cover}
					where="the Cover letter tab"
				/>
			</SectionCard>

			{(answers.length > 0 || pkg.answersWaiting) && (
				<SectionCard title="Answers">
					{pkg.answersWaiting && (
						<p className="px-g21 py-g13 text-muted-foreground text-body">
							Approve your answers to include them
						</p>
					)}
					{answers.map((a, i) => (
						// Two questions may share a label.
						// biome-ignore lint/suspicious/noArrayIndexKey: read-only list, never reordered
						<Row key={i} label={a.label} text={a.text} />
					))}
				</SectionCard>
			)}

			{submitting && pins && (
				<AppliedDialog
					job={job}
					timeZone={timeZone}
					title="I submitted it"
					pins={pins}
					standardShown={pkg.answers ? undefined : pkg.standard}
					onStale={() => {
						setStale(true);
						void load();
					}}
					onClose={() => setSubmitting(false)}
					onDone={() => {
						void load();
						onApplied?.();
					}}
				/>
			)}
		</div>
	);
}
