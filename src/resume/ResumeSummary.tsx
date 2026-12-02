import { ResumeSection } from './ResumeSection.js';

interface ResumeSummaryProps {
	text: string;
}

export function ResumeSummary({ text }: ResumeSummaryProps) {
	return (
		<ResumeSection title="Summary">
			<p className="resume-summary-text">{text}</p>
		</ResumeSection>
	);
}
