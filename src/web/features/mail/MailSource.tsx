import { MailIcon } from 'lucide-react';
import { CompanyLogo } from '@/components/CompanyLogo';
import { monthDay } from '@/components/form';
import { dateIn } from '../../../shared/dates';
import type { MailRef } from '../../../shared/mail';

/** A mail date as "Nov 8", in their time zone. */
export const mailDay = (ms: number, timeZone: string) =>
	monthDay(dateIn(new Date(ms).toISOString(), timeZone));

/** The source email line: icon, subject, date. Mail text is only ever rendered as text. */
export function MailSource({ mail, timeZone }: { mail: MailRef; timeZone: string }) {
	return (
		<div className="flex min-w-0 items-center gap-g5 text-body">
			<MailIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
			<span className="min-w-0 truncate font-medium">{mail.subject || '(no subject)'}</span>
			<span className="shrink-0 text-muted-foreground">· {mailDay(mail.date, timeZone)}</span>
		</div>
	);
}

/** The job a reply belongs to: logo, company, title. */
export function JobLine({ job }: { job: { title: string; company: string } }) {
	return (
		<div className="flex min-w-0 items-center gap-g8 text-body">
			<CompanyLogo name={job.company} logoUrl={null} />
			<span className="min-w-0 truncate">
				<b className="font-semibold">{job.company}</b>{' '}
				<span className="text-muted-foreground">· {job.title}</span>
			</span>
		</div>
	);
}
