import type { ResumeIdentity } from '../shared/resume.js';
import { ResumeContact } from './ResumeContact.js';

interface ResumeHeaderProps {
	identity: ResumeIdentity;
}

/** Name, title, then the contact lines, one under the other. */
export function ResumeHeader({ identity }: ResumeHeaderProps) {
	return (
		<header className="resume-header">
			<h1 className="resume-name">{identity.name}</h1>
			{identity.title.trim() && <p className="resume-title">{identity.title}</p>}
			<ResumeContact contact={identity} />
		</header>
	);
}
