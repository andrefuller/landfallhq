import type { CSSProperties } from 'react';
import type { Resume } from '../shared/resume.js';
import { ResumeEducation } from './ResumeEducation.js';
import { ResumeExperience } from './ResumeExperience.js';
import { ResumeHeader } from './ResumeHeader.js';
import { ResumeProjects } from './ResumeProjects.js';
import { ResumeSkills } from './ResumeSkills.js';
import { ResumeSummary } from './ResumeSummary.js';

/** The company's document color, for the stylesheets' `--resume-doc-accent`; nothing when unset. */
export const accentStyle = (accent?: string): CSSProperties | undefined =>
	accent ? ({ '--resume-doc-accent': accent } as CSSProperties) : undefined;

interface ResumeDocumentProps {
	resume: Resume;
	draft: boolean;
	/** Where resume.css, fonts.css and fonts/ are served, with a trailing slash. */
	assetBase: string;
}

/** A complete HTML page in the resume layout (no toolbar or download button). */
export function ResumeDocument({ resume, draft, assetBase }: ResumeDocumentProps) {
	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="robots" content="noindex" />
				<title>{`${resume.identity.name} — ${resume.identity.title}`}</title>
				<link rel="stylesheet" href={`${assetBase}fonts.css`} />
				<link rel="stylesheet" href={`${assetBase}resume.css`} />
			</head>
			<body>
				<div className="resume-shell">
					{draft && (
						<div className="resume-draft-mark" aria-hidden="true">
							Draft
						</div>
					)}
					<article className="resume-document" lang="en" style={accentStyle(resume.accent)}>
						<ResumeHeader identity={resume.identity} />
						<ResumeSummary text={resume.summary} />
						<ResumeExperience companies={resume.experience} />
						<ResumeProjects projects={resume.projects ?? []} />
						<ResumeSkills groups={resume.skills} />
						<ResumeEducation entries={resume.education} />
					</article>
				</div>
			</body>
		</html>
	);
}
