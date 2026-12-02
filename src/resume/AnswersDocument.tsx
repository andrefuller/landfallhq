interface AnswersDocumentProps {
	title: string;
	company: string;
	/** Each question (or factual answer's label) with its answer, in order. */
	items: { label: string; text: string }[];
	draft: boolean;
	/** Where fonts.css and resume.css are served, with a trailing slash. */
	assetBase: string;
}

/** A plain printable page of an answer set, in the resume fonts. Text renders through React only. */
export function AnswersDocument({ title, company, items, draft, assetBase }: AnswersDocumentProps) {
	return (
		<html lang="en">
			<head>
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="robots" content="noindex" />
				<title>{`Answers — ${title}, ${company}`}</title>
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
					<article className="resume-document" lang="en">
						<h1>{title}</h1>
						<p>{company}</p>
						{items.map((item, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a static page, and questions may repeat.
							<section key={i}>
								<p>
									<strong>{item.label}</strong>
								</p>
								<p>{item.text}</p>
							</section>
						))}
					</article>
				</div>
			</body>
		</html>
	);
}
