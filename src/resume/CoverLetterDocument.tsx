import type { ContactDetails } from '../shared/api.js';
import { ResumeContact } from './ResumeContact.js';
import { accentStyle } from './ResumeDocument.js';

interface CoverLetterDocumentProps {
	contact: ContactDetails;
	/** The date line, already formatted. */
	date: string;
	company: string;
	paragraphs: string[];
	/** The company's document color, already readable; accents the icons and the hiring line. */
	accent?: string;
	draft: boolean;
	/** Where fonts.css, resume.css and cover.css are served, with a trailing slash. */
	assetBase: string;
}

/** A complete HTML page of the cover letter, under the same letterhead as the resume. */
export function CoverLetterDocument({
	contact,
	date,
	company,
	paragraphs,
	accent,
	draft,
	assetBase,
}: CoverLetterDocumentProps) {
	const to = company.trim();
	const what = to ? `Cover letter, ${to}` : 'Cover letter';
	const title = contact.name.trim() ? `${contact.name} — ${what}` : what;
	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="robots" content="noindex" />
				<title>{title}</title>
				<link rel="stylesheet" href={`${assetBase}fonts.css`} />
				<link rel="stylesheet" href={`${assetBase}resume.css`} />
				<link rel="stylesheet" href={`${assetBase}cover.css`} />
			</head>
			<body>
				<div className="resume-shell">
					{draft && (
						<div className="resume-draft-mark" aria-hidden="true">
							Draft
						</div>
					)}
					<article className="resume-document cover-letter" lang="en" style={accentStyle(accent)}>
						<header className="resume-header">
							{contact.name.trim() && <h1 className="resume-name">{contact.name}</h1>}
							<ResumeContact contact={contact} />
						</header>
						<p className="cover-date">{date}</p>
						<p className="cover-to">{to ? `Hiring team, ${to}` : 'Hiring team'}</p>
						<p className="cover-greeting">Dear hiring team,</p>
						{paragraphs.map((text, i) => (
							// Two paragraphs may read the same; the list is never reordered.
							// biome-ignore lint/suspicious/noArrayIndexKey: static, never reordered
							<p key={i} className="cover-paragraph">
								{text}
							</p>
						))}
						<p className="cover-closing">Sincerely,</p>
						{contact.name && <p className="cover-signoff">{contact.name}</p>}
					</article>
				</div>
			</body>
		</html>
	);
}
