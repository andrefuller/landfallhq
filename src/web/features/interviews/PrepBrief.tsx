import { cn } from 'cn';
import { ChevronDownIcon } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CompanyLogo } from '@/components/CompanyLogo';
import { InfoTip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { WorkingBanner } from '@/components/working-banner';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import type { BriefMatch, BriefPerson, BriefResponse } from '../../../shared/brief';
import { isHttpUrl } from '../../../shared/paste';
import { kindLabel } from './InterviewForm';

const POLL_MS = 5000;
const NO_PROFILE = 'Import your profile to see matches';
const btn = 'h-11 md:h-9';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const TAG: Record<BriefMatch['result'], { text: string; cls: string }> = {
	met: { text: 'met', cls: 'bg-ok/15 text-ok' },
	partial: { text: 'partly', cls: 'bg-warn/15 text-warn' },
	gap: { text: 'gap', cls: 'bg-destructive/15 text-destructive' },
};

/** "3 met · 1 partly · 1 gap", leaving out zeros. */
function matchCount(matches: BriefMatch[]) {
	const n = (r: BriefMatch['result']) => matches.filter((m) => m.result === r).length;
	const parts = [
		n('met') && `${n('met')} met`,
		n('partial') && `${n('partial')} partly`,
		n('gap') && plural(n('gap'), 'gap'),
	].filter(Boolean);
	return parts.length ? parts.join(' · ') : 'None';
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
/** "2 hours ago", "yesterday", "just now". */
function ago(at: number) {
	const sec = Math.round((at - Date.now()) / 1000);
	if (sec > -60) return 'just now';
	const steps: [Intl.RelativeTimeFormatUnit, number][] = [
		['minute', 60],
		['hour', 3600],
		['day', 86_400],
		['week', 604_800],
		['month', 2_592_000],
		['year', 31_536_000],
	];
	let unit = steps[0] as [Intl.RelativeTimeFormatUnit, number];
	for (const s of steps) if (-sec >= s[1]) unit = s;
	return rtf.format(Math.round(sec / unit[1]), unit[0]);
}

type Problem = { text: string; settingsLink?: boolean };

/**
 * The interview prep brief, layout B: a one-line summary, then collapsible sections. Opening it
 * is the request: with no saved brief it is written now [M2 §9]. Full width on phones, a side
 * sheet otherwise.
 */
export function PrepBriefSheet({
	interviewId,
	onClose,
	onBioSaved,
}: {
	interviewId: number;
	onClose: () => void;
	/** A bio was saved, which can add a contact to the job: lets the opener refresh. */
	onBioSaved?: () => void;
}) {
	const url = `/api/interviews/${interviewId}/brief`;
	const [data, setData] = useState<BriefResponse | null>(null);
	const [posting, setPosting] = useState(false);
	const [startedAt, setStartedAt] = useState(() => Date.now());
	const [problem, setProblem] = useState<Problem | null>(null);
	const alive = useRef(true);
	useEffect(() => {
		alive.current = true;
		return () => {
			alive.current = false;
		};
	}, []);

	const fetchBrief = useCallback(async () => {
		try {
			const next = await api.get<BriefResponse>(url);
			if (alive.current) setData(next);
			return next;
		} catch {
			if (alive.current) setProblem({ text: "Couldn't load this brief." });
			return null;
		}
	}, [url]);

	const generate = useCallback(async () => {
		setPosting(true);
		setStartedAt(Date.now());
		setProblem(null);
		try {
			const next = await api.send<BriefResponse>('POST', url, {});
			if (alive.current) setData(next);
		} catch (err) {
			if (!alive.current) return;
			if (err instanceof ApiError && err.code === 'conflict') {
				// Already being written (a second tap, or another tab): wait for that one.
				setData((d) => (d ? { ...d, generating: true } : d));
			} else {
				setProblem(
					(err instanceof ApiError && aiErrorMessage(err)) || {
						text: "Couldn't write the brief.",
					},
				);
			}
		} finally {
			if (alive.current) setPosting(false);
		}
	}, [url]);

	// Open: read it; with nothing saved and nothing being written, write it now.
	const load = useCallback(
		async (live = () => alive.current) => {
			setProblem(null);
			try {
				const first = await api.get<BriefResponse>(url);
				if (!live()) return;
				setData(first);
				if (!first.brief && !first.generating) void generate();
			} catch {
				if (live()) setProblem({ text: "Couldn't load this brief." });
			}
		},
		[url, generate],
	);
	useEffect(() => {
		let cancelled = false;
		void load(() => !cancelled);
		return () => {
			cancelled = true;
		};
	}, [load]);

	// Written elsewhere: poll until it lands.
	const waiting = !posting && !!data?.generating;
	useEffect(() => {
		if (!waiting) return;
		const id = setInterval(() => void fetchBrief(), POLL_MS);
		return () => clearInterval(id);
	}, [waiting, fetchBrief]);

	const working = posting || waiting;
	const h = data?.header;
	const brief = data?.brief;
	const when = h
		? new Date(h.startsAt).toLocaleString('en-US', {
				weekday: 'short',
				month: 'short',
				day: 'numeric',
				hour: 'numeric',
				minute: '2-digit',
				timeZone: h.timeZone,
			})
		: '';

	return (
		<Sheet open onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
				<SheetHeader className="flex-row items-center gap-g13 pr-12">
					{h && <CompanyLogo name={h.company} logoUrl={h.logoUrl} size="md" />}
					<div className="grid min-w-0 gap-g3">
						<SheetTitle className="font-heading font-semibold leading-tight">
							{h ? `Round ${h.round} · ${kindLabel(h.kind)}` : 'Prep brief'}
						</SheetTitle>
						{/* overflow-wrap:anywhere: a long meeting link wraps instead of widening the sheet. */}
						<SheetDescription className="[overflow-wrap:anywhere]">
							{h ? (
								<>
									{[h.company, when].filter(Boolean).join(' · ')}
									{h.location && (
										<>
											{' · '}
											{isHttpUrl(h.location.trim()) ? (
												<a
													href={h.location.trim()}
													target="_blank"
													rel="noopener noreferrer"
													className="underline"
												>
													{h.location}
												</a>
											) : (
												h.location
											)}
										</>
									)}
								</>
							) : (
								'Loading…'
							)}
						</SheetDescription>
					</div>
				</SheetHeader>

				<div className="grid gap-g13 px-g21 pb-g21">
					{working && (
						<WorkingBanner
							title="Writing your prep brief…"
							label="Writing the prep brief"
							startedAt={!posting && data?.startedAt != null ? data.startedAt : startedAt}
							detail="The AI is reading the job, your notes and your profile, which usually takes 30 to 60 seconds. You can close this; the brief is saved when it's ready."
						/>
					)}
					{problem &&
						(problem.settingsLink ? (
							<Link to="/settings/ai" className="text-body underline">
								{problem.text}
							</Link>
						) : (
							<p role="alert" className="text-body text-destructive">
								{problem.text}
							</p>
						))}

					{/* Nothing to show and nothing being written: say so and offer the next step. */}
					{!working && !brief && (data || problem) && (
						<div className="grid justify-items-start gap-g8">
							{data && !problem && (
								<p role="alert" className="text-body text-destructive">
									The brief wasn't written. Try again.
								</p>
							)}
							<Button
								type="button"
								variant="outline"
								className={btn}
								onClick={() => void (data ? generate() : load())}
							>
								{data ? 'Write the brief' : 'Try again'}
							</Button>
						</div>
					)}

					{data && brief && (
						<>
							{brief.summary.trim() && (
								<div className="rounded-xl border border-primary/40 bg-card p-g13">
									<p className="text-small tracking-wider text-muted-foreground uppercase">
										In one line
									</p>
									<p className="mt-g5">{brief.summary}</p>
								</div>
							)}

							<Section
								title="Who you're meeting"
								count={plural(brief.people.length, 'person', 'people')}
							>
								{brief.people.length === 0 ? (
									<Muted>No one named for this round.</Muted>
								) : (
									<ul className="grid gap-g13">
										{brief.people.map((p, i) => (
											<Person
												// Not the contact id: saving a bio can give them one, and Person's `saved` must survive.
												// biome-ignore lint/suspicious/noArrayIndexKey: names can repeat; the order is the brief's
												key={`${i}-${p.name}`}
												interviewId={interviewId}
												person={p}
												onSaved={() => {
													void fetchBrief();
													onBioSaved?.();
												}}
											/>
										))}
									</ul>
								)}
							</Section>

							<Section title="What the role needs" count={plural(brief.roleNeeds.length, 'point')}>
								<ul className="grid list-disc gap-g5 pl-g21 text-body">
									{brief.roleNeeds.map((r, i) => (
										<li
											// biome-ignore lint/suspicious/noArrayIndexKey: the AI may repeat a line; the order is the brief's
											key={`${i}-${r}`}
										>
											{r}
										</li>
									))}
								</ul>
							</Section>

							<Section
								title="Your match"
								count={data.noProfile ? undefined : matchCount(brief.matches)}
								open
								tip="Each requirement is checked against your profile facts. A claim that cites no fact counts as a gap."
							>
								{data.noProfile ? (
									<NoProfile />
								) : (
									<ul className="divide-y">
										{brief.matches.map((m, i) => (
											<li
												// biome-ignore lint/suspicious/noArrayIndexKey: two requirements may share text
												key={`${i}-${m.requirement}`}
												className="grid gap-g5 py-g8 text-body first:pt-0 last:pb-0"
											>
												<span>
													{m.requirement}{' '}
													<span
														className={cn(
															'ml-g5 rounded-full px-g8 py-g3 text-small font-medium',
															TAG[m.result].cls,
														)}
													>
														{TAG[m.result].text}
													</span>
												</span>
												{m.result === 'gap' ? (
													<Muted>No fact in your profile. Prepare an honest answer.</Muted>
												) : (
													<>
														{m.note && <Muted>{m.note}</Muted>}
														<Chips ids={m.factIds} facts={data.facts} />
													</>
												)}
											</li>
										))}
									</ul>
								)}
							</Section>

							<Section
								title="Likely questions"
								count={
									brief.questions.some((q) => q.story)
										? `${brief.questions.length} · with stories`
										: `${brief.questions.length}`
								}
							>
								{data.noProfile && <NoProfile />}
								<ul className="divide-y">
									{brief.questions.map((q, i) => (
										<li
											// biome-ignore lint/suspicious/noArrayIndexKey: the AI may repeat a question; the order is the brief's
											key={`${i}-${q.question}`}
											className="grid gap-g5 py-g8 text-body first:pt-0 last:pb-0"
										>
											<b className="font-semibold">“{q.question}”</b>
											{q.story && (
												<>
													<Muted>Story: {q.story}</Muted>
													<Chips ids={q.factIds} facts={data.facts} />
												</>
											)}
										</li>
									))}
								</ul>
							</Section>

							<Section title="Questions to ask them" count={`${brief.askThem.length}`}>
								<ul className="divide-y text-body">
									{brief.askThem.map((q, i) => (
										<li
											// biome-ignore lint/suspicious/noArrayIndexKey: the AI may repeat a question; the order is the brief's
											key={`${i}-${q}`}
											className="py-g8 first:pt-0 last:pb-0"
										>
											{q}
										</li>
									))}
								</ul>
							</Section>

							<div className="grid gap-g8 pt-g5">
								{data.stale && (
									<p data-tone="warn" className="text-body text-warn">
										Made before your latest notes or changes
									</p>
								)}
								<div className="flex flex-wrap items-center gap-g13">
									<Button
										type="button"
										variant="outline"
										className={btn}
										disabled={working}
										onClick={() => void generate()}
									>
										Regenerate
									</Button>
									<span className="text-small text-muted-foreground">
										Made {ago(brief.createdAt)} with {brief.modelName || brief.model}
									</span>
								</div>
							</div>
						</>
					)}
				</div>
			</SheetContent>
		</Sheet>
	);
}

const Muted = ({ children }: { children: ReactNode }) => (
	<span className="text-body text-muted-foreground">{children}</span>
);

const NoProfile = () => (
	<Link to="/profile" className="text-body underline">
		{NO_PROFILE}
	</Link>
);

/** A collapsible section: a styled native `<details>`, with a count beside the title. */
function Section({
	title,
	count,
	open,
	tip,
	children,
}: {
	title: string;
	count?: string;
	open?: boolean;
	tip?: string;
	children: ReactNode;
}) {
	return (
		<details open={open} className="group rounded-xl border bg-card">
			<summary className="flex min-h-11 cursor-pointer list-none items-center gap-g8 px-g13 py-g8 [&::-webkit-details-marker]:hidden">
				<span className="flex-1 font-heading font-semibold">{title}</span>
				{count && <span className="text-small text-muted-foreground">{count}</span>}
				<ChevronDownIcon
					aria-hidden
					className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
				/>
			</summary>
			<div className="grid gap-g8 px-g13 pb-g13">
				{tip && (
					<div className="flex items-center gap-g5 text-small text-muted-foreground">
						How this is checked <InfoTip label="How matches are checked">{tip}</InfoTip>
					</div>
				)}
				{children}
			</div>
		</details>
	);
}

/** The profile facts a claim cites, as chips. */
function Chips({ ids, facts }: { ids: number[]; facts: Record<number, string> }) {
	const labels = ids.map((id) => facts[id]).filter((l): l is string => !!l);
	if (labels.length === 0) return null;
	return (
		<span className="flex flex-wrap gap-g5">
			{labels.map((l, i) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: a fact may be cited twice; the order is the brief's
					key={`${i}-${l}`}
					className="rounded-md border border-primary/40 px-g5 text-small text-primary"
				>
					{l}
				</span>
			))}
		</span>
	);
}

/**
 * One person. Someone with nothing known gets a box for their bio: saved to a contact's notes,
 * or (after a confirm) a new contact linked to the job as interviewer.
 */
function Person({
	interviewId,
	person,
	onSaved,
}: {
	interviewId: number;
	person: BriefPerson;
	onSaved: () => void;
}) {
	const [bio, setBio] = useState('');
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [saved, setSaved] = useState(false);
	const isContact = person.contactId !== null;
	// After a save, the reread brief knows them (a contact with notes) but has no summary until
	// it is regenerated. A known contact the AI left without one was not saved by us.
	const savedNow = !person.summary && saved;
	const unsummarised = !person.summary && person.known && !saved;

	async function save() {
		setBusy(true);
		setError('');
		try {
			await api.send(
				'POST',
				`/api/interviews/${interviewId}/bio`,
				isContact ? { contactId: person.contactId, bio } : { name: person.name, bio },
			);
			setBio('');
			setConfirming(false);
			setSaved(true);
			onSaved();
		} catch (err) {
			setError(
				err instanceof ApiError && err.code === 'notes_too_long'
					? 'Their notes are full. Shorten the bio or edit their notes first.'
					: "Couldn't save the bio. Try again.",
			);
		}
		setBusy(false);
	}

	return (
		<li className="grid gap-g5 text-body">
			<b className="font-semibold">{person.name}</b>
			{savedNow ? (
				<p role="status" className="text-ok">
					Saved to {person.name}'s notes. Regenerate to use it.
				</p>
			) : unsummarised ? (
				<Muted>Nothing summarised yet. Regenerate to include their notes.</Muted>
			) : person.known ? (
				<Muted>{person.summary}</Muted>
			) : (
				<div className="grid gap-g8 rounded-lg border border-warn/50 bg-warn/5 p-g13">
					<p className="text-warn">
						Nothing known yet. The app doesn't look people up online. Add notes or paste their bio.
					</p>
					<Textarea
						aria-label={`Bio for ${person.name}`}
						value={bio}
						maxLength={5000}
						onChange={(e) => {
							setBio(e.target.value);
							setConfirming(false);
						}}
						rows={3}
					/>
					{confirming ? (
						<div className="grid gap-g8">
							<p>Add {person.name} as a contact, linked to this job as interviewer?</p>
							<div className="flex gap-g8">
								<Button type="button" className={btn} disabled={busy} onClick={() => void save()}>
									Confirm
								</Button>
								<Button
									type="button"
									variant="outline"
									className={btn}
									onClick={() => setConfirming(false)}
								>
									Cancel
								</Button>
							</div>
						</div>
					) : (
						<Button
							type="button"
							variant="outline"
							className={cn(btn, 'w-fit')}
							disabled={busy || !bio.trim()}
							onClick={() => (isContact ? void save() : setConfirming(true))}
						>
							{isContact ? 'Save to their notes' : 'Add as a contact'}
						</Button>
					)}
					{error && (
						<p role="alert" className="text-destructive">
							{error}
						</p>
					)}
				</div>
			)}
		</li>
	);
}
