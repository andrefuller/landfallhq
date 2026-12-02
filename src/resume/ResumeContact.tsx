import { ContactIcon, type IconName } from './icons.js';
import { linkLabel } from './link-label.js';

/** The contact fields both the resume and the cover letter print. */
export interface ContactFields {
	location: string;
	email: string;
	phone?: string;
	website: string;
	websiteUrl: string;
	linkedin: string;
	linkedinUrl: string;
	github?: string;
	githubUrl?: string;
}

type Item = { key: string; icon: IconName; text: string; href?: string };

/**
 * The letterhead's contact lines under the name: location and phone, then email and links, each
 * with its icon. A link saved with no display text shows its address; an empty item or an empty
 * line isn't rendered.
 */
export function ResumeContact({ contact }: { contact: ContactFields }) {
	const item = (key: string, icon: IconName, text = '', href?: string): Item[] =>
		text.trim() ? [{ key, icon, text, href }] : [];
	const lines = [
		[...item('location', 'pin', contact.location), ...item('phone', 'phone', contact.phone)],
		[
			...item('email', 'at', contact.email, `mailto:${contact.email}`),
			...[
				['website', contact.websiteUrl, linkLabel(contact.website, contact.websiteUrl)],
				['linkedin', contact.linkedinUrl, linkLabel(contact.linkedin, contact.linkedinUrl)],
				['github', contact.githubUrl, linkLabel(contact.github, contact.githubUrl)],
			].flatMap(([key, href, label]) => (href?.trim() ? item(key ?? '', 'link', label, href) : [])),
		],
	].filter((line) => line.length > 0);
	if (lines.length === 0) return null;
	return (
		<address className="resume-contact">
			{lines.map((line) => (
				<ul key={line[0]?.key} className="resume-contact-line">
					{line.map(({ key, icon, text, href }) => (
						<li key={key}>
							<ContactIcon name={icon} />
							{href ? <a href={href}>{text}</a> : text}
						</li>
					))}
				</ul>
			))}
		</address>
	);
}
