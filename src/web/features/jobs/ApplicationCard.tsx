import { shortDate } from '@/components/form';
import { NewTabNote } from '@/components/new-tab';
import { SectionCard } from '@/components/section-card';
import type { AppliedInfo } from '../../../shared/apply';

const link = 'inline-flex min-h-11 items-center underline md:min-h-9';

/** The standard answers Apply showed, kept as they were when they submitted. */
function StandardAnswersShown({ answers }: { answers: AppliedInfo['standardAnswers'] }) {
	if (!answers?.length) return null;
	return (
		<div className="grid gap-g5 px-g21 pt-g8 pb-g13 text-body">
			<p className="font-medium">Standard answers shown</p>
			<dl className="grid gap-g5">
				{answers.map((a) => (
					<div key={a.label}>
						<dt className="text-muted-foreground text-small">{a.label}</dt>
						<dd>{a.text}</dd>
					</div>
				))}
			</dl>
		</div>
	);
}

/**
 * What was sent: the date and method, and the exact versions pinned at that moment. The job's
 * page shows it as "Application", just the state; the Apply tab, once submitted, as "Submitted",
 * with the standard answers Apply showed.
 */
export function ApplicationCard({
	application,
	title = 'Application',
	verb = 'Applied',
	answers = true,
}: {
	application: AppliedInfo;
	title?: string;
	verb?: string;
	/** False to leave out the standard answers Apply showed. */
	answers?: boolean;
}) {
	const docs = [
		['Resume', application.resume],
		['Cover letter', application.cover],
		['Answers', application.answers],
	] as const;
	return (
		<SectionCard title={title}>
			<p className="px-g21 py-g13 text-body">
				{`${verb} ${shortDate(application.date)}${application.method ? ` · ${application.method}` : ''}`}
			</p>
			{docs.map(([label, doc]) =>
				doc ? (
					<div key={label} className="flex flex-wrap items-center gap-x-g21 px-g21 text-body">
						<a
							href={`/api/versions/${doc.versionId}/print`}
							target="_blank"
							rel="noopener noreferrer"
							className={link}
						>
							{`${label} v${doc.n}`}
							<NewTabNote />
						</a>
						{doc.hasPdf && (
							<a
								href={`/api/versions/${doc.versionId}/pdf`}
								aria-label={`${label} v${doc.n} PDF`}
								className={link}
							>
								PDF
							</a>
						)}
					</div>
				) : null,
			)}
			{answers && <StandardAnswersShown answers={application.standardAnswers} />}
		</SectionCard>
	);
}
