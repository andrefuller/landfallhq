import { cn } from 'cn';
import { useId, useState } from 'react';
import { selectCls } from '@/components/form';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import type { FactRow } from '../../../shared/api';
import { unkept } from '../../../shared/not-claims-values';
import type {
	ResumeReview,
	ReviewBullet,
	ReviewProject,
	TailoredBullet,
	TailoredProject,
	TailoredResume,
	VersionView,
} from '../../../shared/resume';
import { IssueFix, issueTerms, Marked, StaleIssues, splitKept, toggleKept } from './shared';

/**
 * Their unsaved changes to one version. `content` keeps the version's bullet indexes, so the
 * review's paths (`roles.{i}.bullets.{j}`) still point at the right bullet; a bullet they drop is
 * listed in `removed`, and a dropped one they keep after all in `kept`, until `buildContent`.
 */
export type Draft = {
	content: TailoredResume;
	removed: string[];
	kept: string[];
	/** Path → the manual fact "It's true, add to profile" made for it. */
	confirmed: Record<string, number>;
	summaryConfirmed: number | null;
};

export const startDraft = (v: VersionView): Draft => ({
	content: structuredClone(v.content),
	removed: [],
	kept: [],
	confirmed: {},
	summaryConfirmed: null,
});

const BULLET = /^roles\.(\d+)\.bullets\.(\d+)$/;

function contentBullet(
	content: TailoredResume,
	review: ResumeReview,
	path: string,
): TailoredBullet | undefined {
	const m = BULLET.exec(path);
	if (!m) return undefined;
	const roleFactId = review.roles[Number(m[1])]?.roleFactId;
	return content.roles.find((r) => r.roleFactId === roleFactId)?.bullets[Number(m[2])];
}

/**
 * The content to post: dropped bullets left out, and kept ones added back in their base wording
 * at their base place: before the first bullet that comes after them in the base (a swap counts
 * at the place of the bullet it replaces), or last. Removing earlier bullets doesn't shift it.
 */
export function buildContent(d: Draft, review: ResumeReview): TailoredResume {
	return {
		...d.content,
		roles: d.content.roles.map((role) => {
			const ri = review.roles.findIndex((r) => r.roleFactId === role.roleFactId);
			const reviewed = review.roles[ri]?.bullets ?? [];
			const basePos = new Map(
				reviewed.flatMap((b) => (b.basePos === null ? [] : [[b.factId, b.basePos] as const])),
			);
			const placeOf = (b: TailoredBullet) =>
				basePos.get(b.factId) ?? (b.replaces === null ? undefined : basePos.get(b.replaces));
			const bullets = role.bullets.filter(
				(_, bi) => !d.removed.includes(`roles.${ri}.bullets.${bi}`),
			);
			const kept = reviewed
				.filter((b) => d.kept.includes(b.path))
				.sort((a, b) => (a.basePos ?? 0) - (b.basePos ?? 0));
			for (const b of kept) {
				const at = bullets.findIndex((x) => (placeOf(x) ?? 0) > (b.basePos ?? Infinity));
				bullets.splice(at === -1 ? bullets.length : at, 0, {
					factId: b.factId,
					text: b.baseText ?? b.text,
					replaces: null,
					swap: null,
				});
			}
			return { ...role, bullets };
		}),
	};
}

/** Text and cited fact as the server checked them: its issues still apply. */
const unchanged = (c: TailoredBullet, o: TailoredBullet) =>
	c.text === o.text && c.factId === o.factId && (c.swap === 'rejected') === (o.swap === 'rejected');

function summaryUnchanged(d: Draft, v: VersionView) {
	const a = d.content.summary;
	const b = v.content.summary;
	return !!a && !!b && a.text === b.text && a.factIds.join() === b.factIds.join();
}

/**
 * The server's blocking count, less what they have resolved here. Changed text counts as clear
 * until it is saved or approved; the server checks it again then (and refuses approval if not).
 */
export function blockingOf(d: Draft, v: VersionView): number {
	const { review } = v;
	let n = review.blocking;
	const off = omittedOf(d.content, review);
	for (const role of review.roles)
		for (const b of role.bullets) {
			if (!BULLET.test(b.path)) continue;
			// The server counted a role only while it was on the resume; a role left off counts nothing.
			if (role.shown)
				n -= unkept(b.issues, b.text, v.content.notClaims).length + (b.swap === 'pending' ? 1 : 0);
			if (off.includes(role.roleFactId) || d.removed.includes(b.path)) continue;
			const c = contentBullet(d.content, review, b.path);
			const o = contentBullet(v.content, review, b.path);
			if (!c || !o) continue;
			if (c.swap === 'pending') n++;
			if (unchanged(c, o)) n += unkept(b.issues, b.text, d.content.notClaims).length;
		}
	if (review.summary) {
		const { issues, text } = review.summary;
		n -= unkept(issues, text, v.content.notClaims).length;
		if (summaryUnchanged(d, v)) n += unkept(issues, text, d.content.notClaims).length;
	}
	// A project counts while it shows with the text the server checked.
	const now = projectsOf(d.content, review);
	for (const p of review.projects) {
		if (!p.included) continue;
		n -= unkept(p.issues, p.text, v.content.notClaims).length;
		if (now.some((x) => x.factId === p.factId && x.text === p.text))
			n += unkept(p.issues, p.text, d.content.notClaims).length;
	}
	// The headline renders verbatim: it must be one of the options exactly.
	if (!review.headline.allowed) n--;
	if (!v.headlineOptions.includes(d.content.headline)) n++;
	return n;
}

const SOURCE: Record<ReviewBullet['source'], string> = {
	linkedin_export: 'LinkedIn',
	manual: 'manual',
	resume_pdf: 'resume',
};

const tag = 'rounded-full px-g8 py-g3 text-small font-medium whitespace-nowrap';
const TAG = {
	moved: 'bg-primary/15 text-primary',
	plain: 'border border-border text-muted-foreground',
	swap: 'border border-primary/40 text-primary',
	blocked: 'bg-warn/15 text-warn',
	ok: 'bg-ok/15 text-ok',
};
const mini = 'h-11 px-g13 md:h-8';

function Tag({ tone, children }: { tone: keyof typeof TAG; children: React.ReactNode }) {
	return <span className={cn(tag, TAG[tone])}>{children}</span>;
}

/** The old wording struck through and the new one highlighted, sharing the words around them. */
export function Diff({ from, to, terms = [] }: { from: string; to: string; terms?: string[] }) {
	const a = from.split(' ');
	const b = to.split(' ');
	let p = 0;
	while (p < a.length && p < b.length && a[p] === b[p]) p++;
	let s = 0;
	while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
	const head = a.slice(0, p).join(' ');
	const old = a.slice(p, a.length - s).join(' ');
	const now = b.slice(p, b.length - s).join(' ');
	const tail = a.slice(a.length - s).join(' ');
	const mark = (t: string) => <Marked text={t} terms={terms} tone="issue" />;
	return (
		<>
			{head && mark(`${head} `)}
			{old && <del className="text-muted-foreground">{old}</del>}
			{old && now && ' '}
			{now && <ins className="rounded-sm bg-primary/15 px-g3 no-underline">{mark(now)}</ins>}
			{tail && mark(` ${tail}`)}
		</>
	);
}

type Edit = (fn: (d: Draft) => void) => void;

/** Layout B: one column per role, every change marked in place. Read-only for an old version. */
/** The roles the draft leaves off: its own list, or (a version from before this) the review's. */
export const omittedOf = (c: TailoredResume, review: ResumeReview): number[] =>
	c.omittedRoles ?? review.roles.filter((r) => !r.shown).map((r) => r.roleFactId);

/** The projects the draft shows: its own list, or (a version from before projects) the review's. */
export const projectsOf = (c: TailoredResume, review: ResumeReview): TailoredProject[] =>
	c.projects ??
	review.projects.filter((p) => p.included).map((p) => ({ factId: p.factId, text: p.text }));

export function ChangesTab({
	view,
	draft,
	onChange,
	readOnly,
}: {
	view: VersionView;
	draft: Draft;
	onChange?: (fn: (d: Draft) => Draft) => void;
	readOnly?: boolean;
}) {
	const { review } = view;
	const [error, setError] = useState('');
	const edit: Edit = (fn) =>
		onChange?.((d) => {
			const next = structuredClone(d);
			fn(next);
			return next;
		});

	return (
		<>
			{error && (
				<p role="alert" className="text-destructive text-body">
					{error}
				</p>
			)}
			<Headline view={view} draft={draft} edit={edit} readOnly={readOnly} />
			{review.summary && draft.content.summary && (
				<Summary view={view} draft={draft} edit={edit} readOnly={readOnly} onError={setError} />
			)}
			{review.roles.map((role) => {
				const on = !omittedOf(draft.content, review).includes(role.roleFactId);
				const toggle = (show: boolean) =>
					edit((d) => {
						const off = omittedOf(d.content, review).filter((id) => id !== role.roleFactId);
						d.content.omittedRoles = show ? off : [...off, role.roleFactId];
					});
				return (
					<SectionCard
						key={role.roleFactId}
						title={role.company}
						meta={`${role.title} · ${role.period}${role.optional ? ' · when relevant' : ''}`}
						actions={
							<label className="flex h-11 items-center gap-g8 text-body md:h-auto">
								<input
									type="checkbox"
									className="size-4 accent-primary"
									checked={on}
									disabled={readOnly}
									onChange={(e) => toggle(e.target.checked)}
									aria-label={`${role.company}, ${role.title} on this resume`}
								/>
								<span className="hidden md:inline">On this resume</span>
							</label>
						}
					>
						{on ? (
							<ul aria-label={`${role.company} bullets`} className="divide-y divide-border">
								{role.bullets.map((b) => (
									<Bullet
										key={b.path}
										b={b}
										role={role}
										view={view}
										draft={draft}
										edit={edit}
										readOnly={readOnly}
										onError={setError}
									/>
								))}
							</ul>
						) : (
							<p className="px-g21 py-g13 text-muted-foreground text-body">Left off this resume.</p>
						)}
					</SectionCard>
				);
			})}
			{review.projects.length > 0 && (
				<SectionCard title="Projects" meta="Optional">
					<ul aria-label="Projects" className="divide-y divide-border">
						{review.projects.map((p) => (
							<Project
								key={p.factId}
								p={p}
								view={view}
								draft={draft}
								edit={edit}
								readOnly={readOnly}
							/>
						))}
					</ul>
				</SectionCard>
			)}
			{review.skillGroups.length > 0 && (
				<SectionCard title="Skills">
					{review.skillGroups.map((g) => (
						<p key={g.label} className="px-g21 py-g13 text-body">
							{g.label && <span className="font-medium">{g.label}: </span>}
							{g.skills.map((s, i) => (
								<span key={s.factId}>
									{i > 0 && ', '}
									{s.dropped ? <del className="text-muted-foreground">{s.text}</del> : s.text}
								</span>
							))}
						</p>
					))}
				</SectionCard>
			)}
		</>
	);
}

type Role = ResumeReview['roles'][number];

function Bullet({
	b,
	role,
	view,
	draft,
	edit,
	readOnly,
	onError,
}: {
	b: ReviewBullet;
	role: Role;
	view: VersionView;
	draft: Draft;
	edit: Edit;
	readOnly?: boolean;
	onError: (e: string) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [busy, setBusy] = useState(false);
	const li = 'grid gap-g5 px-g21 py-g13 text-body';
	const acts = !readOnly;

	// A bullet the AI dropped.
	if (!BULLET.test(b.path)) {
		const kept = draft.kept.includes(b.path);
		const toggle = () =>
			edit((d) => {
				d.kept = kept ? d.kept.filter((p) => p !== b.path) : [...d.kept, b.path];
			});
		return (
			<li data-bullet className={li}>
				<p className={cn(!kept && 'text-muted-foreground line-through')}>
					{b.text} <Tag tone="plain">{kept ? 'kept' : 'dropped'}</Tag>
				</p>
				{acts && (
					<Row>
						<Button type="button" variant="outline" className={mini} onClick={toggle}>
							{kept ? 'Remove' : 'Keep'}
						</Button>
					</Row>
				)}
			</li>
		);
	}

	const c = contentBullet(draft.content, view.review, b.path);
	const o = contentBullet(view.content, view.review, b.path);
	if (!c || !o) return null;
	const removed = draft.removed.includes(b.path);
	const confirmed = draft.confirmed[b.path];
	const set = (fn: (c: TailoredBullet, d: Draft) => void) =>
		edit((d) => {
			const x = contentBullet(d.content, view.review, b.path);
			if (x) fn(x, d);
		});

	// Base wording per fact of this role, as the review knows it.
	const baseOf = new Map(
		role.bullets
			.filter((x) => x.baseText !== null && x.basePos !== null)
			.map((x) => [x.factId, x.baseText as string]),
	);
	const fid = confirmed !== undefined ? o.factId : c.factId;
	const baseText = baseOf.get(fid);
	const kind =
		c.swap === 'rejected'
			? 'rejected'
			: baseText !== undefined && (c.swap === null || confirmed !== undefined)
				? 'base'
				: 'swap';
	const { active: issues, kept } = splitKept(
		!removed && unchanged(c, o) ? b.issues : [],
		b.text,
		draft.content.notClaims,
	);
	const blocked = issues.length > 0;
	const keep = (keep: boolean) => (term: string) =>
		edit((d) => {
			d.content.notClaims = toggleKept(d.content.notClaims, b.text, term, keep);
		});
	const pendingSwap = !removed && c.swap === 'pending';
	const rechecked = !removed && b.issues.length > 0 && !unchanged(c, o) && confirmed === undefined;

	if (removed)
		return (
			<li data-bullet className={li}>
				<p className="text-muted-foreground line-through">
					{c.text} <Tag tone="plain">dropped</Tag>
				</p>
				{acts && (
					<Row>
						<Button
							type="button"
							variant="outline"
							className={mini}
							onClick={() =>
								edit((d) => {
									d.removed = d.removed.filter((p) => p !== b.path);
								})
							}
						>
							Keep
						</Button>
					</Row>
				)}
			</li>
		);

	if (kind === 'rejected') {
		// The server shows a rejected swap as the base bullet it would have replaced.
		const keptText = b.swap === 'rejected' && b.factId !== c.factId ? b.text : b.replacesText;
		return (
			<li data-bullet className={li}>
				<p>
					{keptText ?? <span className="text-muted-foreground line-through">{c.text}</span>}{' '}
					<Tag tone="plain">swap rejected</Tag>
				</p>
				{acts && (
					<Row>
						<Button
							type="button"
							variant="outline"
							className={mini}
							onClick={() =>
								set((x) => {
									x.swap = 'accepted';
								})
							}
						>
							Accept swap
						</Button>
					</Row>
				)}
			</li>
		);
	}

	const reworded = kind === 'base' && baseText !== undefined && c.text !== baseText;
	const replacesText = kind === 'swap' ? b.replacesText : null;

	function remove() {
		if (kind === 'swap')
			return set((x) => {
				x.swap = 'rejected';
			});
		if (reworded && baseText !== undefined)
			return edit((d) => {
				const x = contentBullet(d.content, view.review, b.path);
				if (!x) return;
				Object.assign(x, { factId: fid, text: baseText, replaces: null, swap: null });
				delete d.confirmed[b.path];
			});
		edit((d) => {
			d.removed.push(b.path);
		});
	}

	async function itsTrue() {
		if (!c) return;
		setBusy(true);
		onError('');
		try {
			const fact = await api.send<FactRow>('POST', '/api/profile/facts', {
				draft: { kind: 'bullet', text: c.text },
				parentId: role.roleFactId,
			});
			edit((d) => {
				const x = contentBullet(d.content, view.review, b.path);
				if (!x) return;
				// On a base bullet the new fact takes its place: an accepted swap-in of the same role.
				if (kind === 'base') Object.assign(x, { replaces: x.factId, swap: 'accepted' });
				x.factId = fact.id;
				d.confirmed[b.path] = fact.id;
			});
		} catch {
			onError("Couldn't add that to your profile. Try again.");
		}
		setBusy(false);
	}

	const part = blocked || pendingSwap;
	const terms = issueTerms(issues);
	const actions = acts && (
		<Row>
			{kind === 'swap' && c.swap === 'pending' && (
				<Button
					type="button"
					variant="outline"
					className={mini}
					onClick={() =>
						set((x) => {
							x.swap = 'accepted';
						})
					}
				>
					Accept swap
				</Button>
			)}
			<Button type="button" variant="outline" className={mini} onClick={remove}>
				{kind === 'swap' && !blocked ? 'Reject' : 'Remove'}
			</Button>
			<Button
				type="button"
				variant={blocked ? 'outline' : 'ghost'}
				className={mini}
				aria-expanded={editing}
				onClick={() => setEditing((e) => !e)}
			>
				{editing ? 'Done' : 'Edit'}
			</Button>
			{blocked && (
				<Button
					type="button"
					variant="outline"
					className={mini}
					disabled={busy}
					onClick={() => void itsTrue()}
				>
					It's true, add to profile
				</Button>
			)}
		</Row>
	);

	return (
		<li
			data-bullet
			{...(part && { 'data-blocked': 'bullet', tabIndex: -1 })}
			className={cn(
				li,
				part && 'scroll-mt-4 outline-none',
				blocked && 'border-l-2 border-l-warn bg-warn/5',
				kind === 'swap' && 'pl-g13',
			)}
		>
			{editing ? (
				<Textarea
					aria-label="Bullet text"
					rows={3}
					maxLength={2000}
					value={c.text}
					onChange={(e) =>
						set((x) => {
							x.text = e.target.value;
						})
					}
				/>
			) : (
				<p className="leading-relaxed">
					{reworded && baseText !== undefined ? (
						<Diff from={baseText} to={c.text} terms={terms} />
					) : (
						<Marked text={c.text} terms={terms} tone="issue" />
					)}{' '}
					{kind === 'base' && b.states.includes('moved') && b.basePos !== null && (
						<Tag tone="moved">{`moved up from #${b.basePos}`}</Tag>
					)}{' '}
					{reworded && <Tag tone="plain">reworded</Tag>}{' '}
					{kind === 'swap' && confirmed === undefined && (
						<Tag tone="swap">{`swap-in · ${SOURCE[b.source]}`}</Tag>
					)}{' '}
					{blocked && <Tag tone="blocked">blocked</Tag>}
					{confirmed !== undefined && <Tag tone="ok">added to profile</Tag>}
				</p>
			)}
			{replacesText && (
				<p className="text-muted-foreground text-small">{`replaces "${replacesText}"`}</p>
			)}
			{(reworded || confirmed !== undefined) && (
				<p className="text-muted-foreground text-small">{`cites fact #${c.factId}`}</p>
			)}
			{pendingSwap && !blocked && (
				<p className="text-warn text-small">Accept or reject this swap to approve.</p>
			)}
			{rechecked && <StaleIssues issues={b.issues} />}
			<IssueFix
				issues={issues}
				kept={kept}
				ways={{ edit: !acts ? 'none' : editing ? 'box' : 'button', remove: acts, add: acts }}
				onKeep={acts ? keep(true) : undefined}
				onUndo={acts ? keep(false) : undefined}
			>
				{blocked && actions}
			</IssueFix>
			{!blocked && actions}
		</li>
	);
}

function Headline({
	view,
	draft,
	edit,
	readOnly,
}: {
	view: VersionView;
	draft: Draft;
	edit: Edit;
	readOnly?: boolean;
}) {
	const id = useId();
	const value = draft.content.headline;
	const allowed = view.headlineOptions.includes(value);
	return (
		<SectionCard title="Headline">
			<div
				{...(!allowed && { 'data-blocked': 'headline', tabIndex: -1 })}
				className={cn(
					'grid gap-g5 px-g21 py-g13 text-body',
					!allowed && 'scroll-mt-4 border-l-2 border-l-warn bg-warn/5 outline-none',
				)}
			>
				{readOnly ? (
					<p>{value}</p>
				) : (
					<>
						<label htmlFor={id} className="sr-only">
							Headline
						</label>
						<select
							id={id}
							className={selectCls}
							value={value}
							onChange={(e) =>
								edit((d) => {
									d.content.headline = e.target.value;
								})
							}
						>
							{/* A headline that isn't an option stays visible until they pick one. */}
							{!allowed && (
								<option value={value} disabled>
									{value}
								</option>
							)}
							{view.headlineOptions.map((h) => (
								<option key={h} value={h}>
									{h}
								</option>
							))}
						</select>
					</>
				)}
				{!allowed && (
					<p className="text-warn text-small">
						<Tag tone="blocked">blocked</Tag> Not one of your titles or headline facts{' '}
						{!readOnly && <span className="text-foreground/80">— pick one from the list.</span>}
					</p>
				)}
			</div>
		</SectionCard>
	);
}

function Summary({
	view,
	draft,
	edit,
	readOnly,
	onError,
}: {
	view: VersionView;
	draft: Draft;
	edit: Edit;
	readOnly?: boolean;
	onError: (e: string) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [busy, setBusy] = useState(false);
	const s = draft.content.summary;
	const r = view.review.summary;
	if (!s || !r) return null;
	const { active: issues, kept } = splitKept(
		summaryUnchanged(draft, view) ? r.issues : [],
		r.text,
		draft.content.notClaims,
	);
	const keep = (keep: boolean) => (term: string) =>
		edit((d) => {
			d.content.notClaims = toggleKept(d.content.notClaims, r.text, term, keep);
		});
	const stale = summaryUnchanged(draft, view) ? [] : r.issues;
	const base = view.baseSummary;
	const isBase = !!base && s.text === base.text && s.factIds.join() === String(base.factId);
	/** Remove: put back the base summary, citing its own fact. */
	const restore = () =>
		base &&
		edit((d) => {
			d.content.summary = { text: base.text, factIds: [base.factId] };
			d.summaryConfirmed = null;
		});

	async function itsTrue() {
		if (!s) return;
		setBusy(true);
		onError('');
		try {
			const fact = await api.send<FactRow>('POST', '/api/profile/facts', {
				draft: { kind: 'summary', text: s.text },
			});
			edit((d) => {
				if (!d.content.summary) return;
				d.content.summary.factIds = [fact.id];
				d.summaryConfirmed = fact.id;
			});
		} catch {
			onError("Couldn't add that to your profile. Try again.");
		}
		setBusy(false);
	}

	const actions = !readOnly && (
		<Row>
			{base && !isBase && (
				<Button type="button" variant="outline" className={mini} onClick={restore}>
					Remove
				</Button>
			)}
			<Button
				type="button"
				variant={issues.length > 0 ? 'outline' : 'ghost'}
				className={mini}
				aria-expanded={editing}
				onClick={() => setEditing((e) => !e)}
			>
				{editing ? 'Done' : 'Edit'}
			</Button>
			{issues.length > 0 && (
				<Button
					type="button"
					variant="outline"
					className={mini}
					disabled={busy}
					onClick={() => void itsTrue()}
				>
					It's true, add to profile
				</Button>
			)}
		</Row>
	);

	return (
		<SectionCard title="Summary">
			<div
				{...(issues.length > 0 && { 'data-blocked': 'summary', tabIndex: -1 })}
				className={cn(
					'grid gap-g5 px-g21 py-g13 text-body',
					issues.length > 0 && 'scroll-mt-4 border-l-2 border-l-warn bg-warn/5 outline-none',
				)}
			>
				{editing ? (
					<Textarea
						aria-label="Summary text"
						rows={4}
						maxLength={2000}
						value={s.text}
						onChange={(e) =>
							edit((d) => {
								if (d.content.summary) d.content.summary.text = e.target.value;
							})
						}
					/>
				) : (
					<p className="leading-relaxed">
						{r.baseText && r.baseText !== s.text ? (
							<Diff from={r.baseText} to={s.text} terms={issueTerms(issues)} />
						) : (
							<Marked text={s.text} terms={issueTerms(issues)} tone="issue" />
						)}{' '}
						{issues.length > 0 && <Tag tone="blocked">blocked</Tag>}
						{draft.summaryConfirmed !== null && <Tag tone="ok">added to profile</Tag>}
					</p>
				)}
				{/* Its spans are measured against all their roles (R22), as in free text. */}
				{stale.length > 0 && draft.summaryConfirmed === null && <StaleIssues issues={stale} free />}
				<IssueFix
					issues={issues}
					kept={kept}
					free
					ways={{
						edit: readOnly ? 'none' : editing ? 'box' : 'button',
						remove: !!base && !isBase && !readOnly,
						add: !readOnly,
					}}
					onKeep={readOnly ? undefined : keep(true)}
					onUndo={readOnly ? undefined : keep(false)}
				>
					{issues.length > 0 && actions}
				</IssueFix>
				{issues.length === 0 && actions}
			</div>
		</SectionCard>
	);
}

function Project({
	p,
	view,
	draft,
	edit,
	readOnly,
}: {
	p: ReviewProject;
	view: VersionView;
	draft: Draft;
	edit: Edit;
	readOnly?: boolean;
}) {
	const [editing, setEditing] = useState(false);
	const id = useId();
	const shown = projectsOf(draft.content, view.review);
	const mine = shown.find((x) => x.factId === p.factId);
	const text = mine?.text ?? p.baseText;
	// The server's issues hold while it shows the text it checked.
	const checked = p.included && mine?.text === p.text;
	const { active: issues, kept } = splitKept(
		checked ? p.issues : [],
		p.text,
		draft.content.notClaims,
	);
	const stale = p.included && mine && !checked ? p.issues : [];
	const set = (fn: (list: TailoredProject[]) => TailoredProject[]) =>
		edit((d) => {
			d.content.projects = fn(projectsOf(d.content, view.review));
		});
	const toggle = (on: boolean) =>
		set((list) =>
			on
				? [...list.filter((x) => x.factId !== p.factId), { factId: p.factId, text: p.text }]
				: list.filter((x) => x.factId !== p.factId),
		);
	const keep = (k: boolean) => (term: string) =>
		edit((d) => {
			d.content.notClaims = toggleKept(d.content.notClaims, p.text, term, k);
		});

	return (
		<li
			{...(issues.length > 0 && { 'data-blocked': `project-${p.factId}`, tabIndex: -1 })}
			className={cn(
				'grid gap-g5 px-g21 py-g13 text-body',
				issues.length > 0 && 'scroll-mt-4 border-l-2 border-l-warn bg-warn/5 outline-none',
			)}
		>
			<div className="flex items-baseline gap-g8">
				<input
					id={id}
					type="checkbox"
					className="size-4 accent-primary"
					checked={!!mine}
					disabled={readOnly}
					onChange={(e) => toggle(e.target.checked)}
				/>
				<label htmlFor={id} className="font-medium">
					{p.name}
				</label>
				{!mine && <Tag tone="plain">not shown</Tag>}
				{issues.length > 0 && <Tag tone="blocked">blocked</Tag>}
			</div>
			{mine && editing ? (
				<Textarea
					aria-label={`${p.name} description`}
					rows={3}
					maxLength={2000}
					value={text}
					onChange={(e) =>
						set((list) =>
							list.map((x) => (x.factId === p.factId ? { ...x, text: e.target.value } : x)),
						)
					}
				/>
			) : (
				<p className={cn('leading-relaxed', !mine && 'text-muted-foreground')}>
					{text !== p.baseText ? (
						<Diff from={p.baseText} to={text} terms={issueTerms(issues)} />
					) : (
						<Marked text={text} terms={issueTerms(issues)} tone="issue" />
					)}
				</p>
			)}
			{stale.length > 0 && <StaleIssues issues={stale} />}
			<IssueFix
				issues={issues}
				kept={kept}
				ways={{
					edit: readOnly ? 'none' : editing ? 'box' : 'button',
					remove: !readOnly,
					add: false,
				}}
				onKeep={readOnly ? undefined : keep(true)}
				onUndo={readOnly ? undefined : keep(false)}
			/>
			{mine && !readOnly && (
				<Row>
					<Button
						type="button"
						variant={issues.length > 0 ? 'outline' : 'ghost'}
						className={mini}
						aria-expanded={editing}
						onClick={() => setEditing((e) => !e)}
					>
						{editing ? 'Done' : 'Edit'}
					</Button>
				</Row>
			)}
		</li>
	);
}

const Row = ({ children }: { children: React.ReactNode }) => (
	<div className="flex flex-wrap gap-g8">{children}</div>
);
