import { useState } from 'react';
import { CopyButton } from '@/components/copy-button';
import { monthDay, weekday } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import type { RefusedOffer, WeekSummary } from '../../../shared/api';
import { addDays } from '../../../shared/dates';
import {
	ACTIVITY_DESCRIPTION,
	ACTIVITY_TYPE,
	certifyFields,
	SECTION_LABEL,
} from '../../../shared/ws5';

/** "Monday, November 23, 2026", as the certification names its week. */
const longDate = (date: string) =>
	new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
		weekday: 'long',
		month: 'long',
		day: 'numeric',
		year: 'numeric',
		timeZone: 'UTC',
	});

/**
 * What to enter when certifying in Unemployment Services: the number of activities, then each one,
 * field by field in the site's order. Typed fields are plain text it accepts (letters, numbers and
 * spaces), each with Copy; dropdowns show the choice to pick. Unemployment Services certifies the
 * Monday–Sunday week up to and including the Sunday you file: from its Sunday on, a week can be
 * certified; before then, it points to the week before.
 */
export function CertifyView({
	summary,
	required,
	week,
	today,
	refusedOffers,
	openOnLoad = false,
	onCertifyWeek,
	onClosed,
}: {
	summary: WeekSummary;
	required: number;
	week: { start: string; end: string };
	today: string;
	refusedOffers: RefusedOffer[];
	/** Opened from "Certify last week" on the week after. */
	openOnLoad?: boolean;
	/** Goes to the week starting `start` and opens its Certify. */
	onCertifyWeek: (start: string) => void;
	onClosed?: () => void;
}) {
	const [open, setOpenState] = useState(openOnLoad);
	const setOpen = (next: boolean) => {
		setOpenState(next);
		if (!next) onClosed?.();
	};
	const short = Math.max(required - summary.count, 0);
	// Filing on the Sunday itself certifies the week ending that day.
	const running = today < week.end;
	const lastWeek = { start: addDays(week.start, -7), end: addDays(week.start, -1) };
	return (
		<section
			aria-labelledby="dol-certify"
			className="grid gap-g8 rounded-xl border border-border bg-card p-g13"
		>
			<h2 id="dol-certify" className="text-body font-semibold">
				{running ? 'Certify' : 'Certify this week'}
			</h2>
			<p className="text-body text-muted-foreground">
				{running
					? `You certify a week from its Sunday on. This one ends ${longDate(week.end)}.`
					: 'Unemployment Services asks for each activity when you certify. Copy them from here, in the plain letters and numbers it accepts.'}
			</p>
			<div className="flex flex-wrap gap-g8">
				{running && (
					<Button className="h-11 md:h-9" onClick={() => onCertifyWeek(lastWeek.start)}>
						Certify last week (ended {weekday(lastWeek.end)} {monthDay(lastWeek.end)})
					</Button>
				)}
				<Button
					variant="outline"
					className="h-11 md:h-9"
					disabled={summary.count === 0}
					onClick={() => setOpen(true)}
				>
					{running ? `What to enter so far (${summary.count})` : `What to enter (${summary.count})`}
				</Button>
			</div>
			{open && (
				<Dialog open onOpenChange={setOpen}>
					<DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
						<DialogHeader>
							<DialogTitle>Certify the week of {longDate(week.start)}</DialogTitle>
							<DialogDescription>
								{longDate(week.start)} - {longDate(week.end)}. Enter the number of activities, then
								each one: pick its Type of Activity and Activity Description, then the rest.
								Punctuation is left out, as Unemployment Services asks ("M and T", not "M&amp;T").
							</DialogDescription>
						</DialogHeader>
						{!summary.met && (
							<p
								role="status"
								aria-label="Not met yet"
								className="rounded-md border border-warn/50 bg-warn/5 p-g8 text-body"
							>
								{summary.sameDay
									? 'All of these are on one day. The DOL needs them on at least two different days.'
									: `${short} more needed this week.`}
							</p>
						)}
						<div className="flex items-center gap-g8 rounded-lg border border-border p-g13">
							<div className="min-w-0 flex-1">
								<p className="text-small text-muted-foreground">
									Number of work search activities made during the week
								</p>
								<p className="text-body font-semibold">{summary.count}</p>
								{summary.reportedWork && (
									<p className="text-small text-muted-foreground">
										Includes the work you reported, which counts as one. It isn't entered as an
										activity below.
									</p>
								)}
							</div>
							<CopyButton text={String(summary.count)} label="number of work search activities" />
						</div>
						{refusedOffers.length > 0 && (
							<div
								role="note"
								aria-label="Refused job offer"
								className="grid gap-g5 rounded-lg border border-warn/50 bg-warn/5 p-g13 text-body"
							>
								<p className="font-medium">
									You withdrew after an offer this week: answer "I refused a job offer" on the
									weekly questions.
								</p>
								<ul className="text-small">
									{refusedOffers.map((o) => (
										<li key={`${o.jobId}-${o.date}`}>
											{o.title} at {o.company}, {weekday(o.date)} {monthDay(o.date)}
										</li>
									))}
								</ul>
							</div>
						)}
						<ol className="grid gap-g13">
							{summary.ws5Rows.map((row, i) => (
								<li
									// Rows have no id once repeats are merged; their place in the week is stable.
									// biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt whole on change
									key={i}
									className="grid gap-g8 rounded-lg border border-border p-g13"
								>
									<div>
										<b className="block text-body font-semibold">
											{i + 1}. {SECTION_LABEL[row.section]} · {weekday(row.date)}{' '}
											{monthDay(row.date)}
										</b>
									</div>
									<dl className="grid gap-g5">
										<div>
											<dt className="text-small text-muted-foreground">Type of Activity</dt>
											<dd className="text-body">{ACTIVITY_TYPE[row.section]}</dd>
										</div>
										<div>
											<dt className="text-small text-muted-foreground">Activity Description</dt>
											<dd className="text-body">{ACTIVITY_DESCRIPTION[row.section]}</dd>
										</div>
										{certifyFields(row).map((f) => (
											<div key={f.label} className="flex items-center gap-g8">
												<div className="min-w-0 flex-1">
													<dt className="text-small text-muted-foreground">
														{f.label}
														{f.pick && ' (choose)'}
													</dt>
													<dd
														className={`break-words text-body ${f.missing ? 'font-medium text-warn' : ''}`}
													>
														{f.value}
													</dd>
													{f.note && <dd className="text-small text-muted-foreground">{f.note}</dd>}
												</div>
												{!f.pick && (
													<CopyButton
														text={f.value}
														label={`${f.label.toLowerCase()} of activity ${i + 1}`}
													/>
												)}
											</div>
										))}
									</dl>
								</li>
							))}
						</ol>
					</DialogContent>
				</Dialog>
			)}
		</section>
	);
}
