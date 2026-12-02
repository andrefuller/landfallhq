import { cn } from 'cn';
import {
	ArrowRightLeftIcon,
	CheckIcon,
	EllipsisIcon,
	FileTextIcon,
	MoveIcon,
	XIcon,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { ActionMenu } from '@/components/action-menu';
import { InfoTip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import {
	Sheet,
	SheetClose,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet';
import { useCanHover } from '@/lib/use-can-hover';
import type {
	ContactImport,
	FactRow,
	ImportItem,
	ImportReview as Review,
} from '../../../shared/api';
import { factLabel } from './fact-label';
import { Fold } from './ImportFold';
import { ImportCompanies, ImportConflicts, ImportContact } from './ImportSections';
import { defaultPlace, type Group, groupNew, newRoleAt, postedItems } from './import-groups';

type Choice = 'incoming' | 'existing' | 'skip';
/** What the sheet hands back: a bullet's picked role overrides the AI's placement. */
export type Picked = {
	item: ImportItem;
	choice: Choice;
	parentKey?: string | null;
	parentId?: number;
};

/** A company's layout details to save with the import. */
export type CompanyPick = { name: string; location?: string; positioning?: string };

const scrollTo = (id: string) => {
	const el = document.getElementById(id);
	if (el instanceof HTMLDetailsElement) el.open = true;
	el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
};

const tagCls =
	'shrink-0 rounded-full border border-border px-g8 py-g3 text-muted-foreground text-small';

/** Review sheet for an import: tick what to add, pick a side for changes, then apply. */
export function ImportReviewSheet({
	review,
	fileName,
	roles,
	busy,
	error,
	onApply,
	onClose,
}: {
	review: Review;
	/** Name of the uploaded file. */
	fileName: string;
	/** Roles already in the profile. */
	roles: FactRow[];
	busy: boolean;
	error: string;
	onApply: (items: Picked[], companies: CompanyPick[], contact?: ContactImport) => void;
	onClose: () => void;
}) {
	const { items, companies = [], contact = null } = review;
	const [fillContact, setFillContact] = useState(false);
	const canHover = useCanHover();
	const closeRef = useRef<HTMLButtonElement>(null);
	const [skippedCompanies, setSkippedCompanies] = useState<Set<string>>(new Set());
	const uid = useId();
	// A new item the server doesn't default to taking (a number or term not in the PDF) starts unticked.
	const [unticked, setUnticked] = useState<Set<string>>(
		() =>
			new Set(
				items.filter((i) => i.status === 'new' && i.defaultChoice !== 'incoming').map((i) => i.key),
			),
	);
	const [picks, setPicks] = useState<Record<string, 'incoming' | 'existing'>>({});
	const by = (status: ImportItem['status']) => items.filter((i) => i.status === status);
	const pick = (i: ImportItem) => picks[i.key] ?? i.defaultChoice;
	const [places, setPlaces] = useState<Record<string, string>>({});
	// Import roles that match a profile role are offered once, as that profile role.
	const importRoles = items.filter((i) => i.draft.kind === 'role' && !i.existing);
	/** Where a bullet will be saved: the pick, else where the AI placed it. */
	const placeOf = (i: ImportItem) => places[i.key] ?? defaultPlace(items, i);
	function parentOf(i: ImportItem): { parentKey: string | null; parentId?: number } {
		const v = places[i.key];
		if (!v) return { parentKey: i.parentKey };
		return v.startsWith('id:')
			? { parentKey: null, parentId: Number(v.slice(3)) }
			: { parentKey: v.slice(2) };
	}

	function choiceFor(i: ImportItem): Choice | null {
		if (i.status === 'new') return unticked.has(i.key) ? 'skip' : 'incoming';
		if (i.status === 'conflict') return pick(i);
		if (i.status === 'kept') return 'existing';
		return null;
	}

	function accept() {
		const resume = review.source === 'resume_pdf';
		onApply(
			postedItems(items, choiceFor, parentOf, resume),
			companies
				.filter((c) => !skippedCompanies.has(c.name))
				// The apply schema takes absent fields, not null; absent leaves a saved value alone.
				.map((c) => ({
					name: c.name,
					...(c.location !== null && { location: c.location }),
					...(c.positioning !== null && { positioning: c.positioning }),
				})),
			fillContact && contact ? contact : undefined,
		);
	}

	// Role groups once shown stay, in their first order, so moving bullets doesn't make the list jump.
	const [keep, setKeep] = useState(() =>
		groupNew(items, roles, (i) => defaultPlace(items, i)).flatMap((g) => (g.kind ? [] : [g.key])),
	);
	const groups = groupNew(items, roles, placeOf, keep);
	const newRole = (place: string) => newRoleAt(items, place);

	const ticked = (key: string) => !unticked.has(key);
	const setTicks = (keys: string[], on: boolean) =>
		setUnticked((s) => {
			const next = new Set(s);
			for (const k of keys) {
				if (on) next.delete(k);
				else next.add(k);
			}
			return next;
		});
	// Ticking a bullet re-ticks the new role it's saved under, so it never points at a skipped role.
	// Unticking a new role's last ticked bullet unticks the role, rather than leaving it mixed.
	const tickBullet = (i: ImportItem, on: boolean) => {
		const role = newRole(placeOf(i));
		const others = groups
			.find((g) => g.key === placeOf(i))
			?.members.filter((m) => m.key !== i.key && ticked(m.key));
		const withRole = role && (on || others?.length === 0);
		setTicks(withRole ? [i.key, role.key] : [i.key], on);
	};
	function move(i: ImportItem, place: string) {
		if (place === placeOf(i)) return;
		setKeep((k) => (k.includes(place) ? k : [...k, place]));
		setPlaces((p) => ({ ...p, [i.key]: place }));
		const role = newRole(place);
		if (role && ticked(i.key)) setTicks([role.key], true);
	}

	const fresh = by('new');
	const conflicts = by('conflict');
	const kept = by('kept');
	const same = by('same');
	const chips = [
		[fresh.length, 'new', 'review-new'],
		[conflicts.length, 'changed', 'review-changed'],
		[kept.length, 'kept', 'review-kept'],
		[same.length, 'unchanged', 'review-same'],
	] as const;
	const selected = fresh.filter((i) => ticked(i.key)).length;
	const count =
		`${selected} of ${fresh.length} new selected` +
		(conflicts.length
			? ` · ${conflicts.length} ${conflicts.length === 1 ? 'change' : 'changes'}`
			: '');

	function bulletRow(i: ImportItem) {
		const text = factLabel(i.draft);
		const place = placeOf(i);
		const moved = places[i.key] !== undefined && places[i.key] !== defaultPlace(items, i);
		const options = [
			...importRoles.map((r) => ({
				value: `k:${r.key}`,
				label: factLabel(r.draft) + (r.status === 'new' ? ' (new)' : ''),
			})),
			...roles.map((r) => ({ value: `id:${r.id}`, label: factLabel(r) })),
		];
		return (
			<li key={i.key} className="group flex items-center gap-g8 border-border border-t px-g13">
				<label className="flex min-h-11 min-w-0 flex-1 items-start gap-g8 py-g8 text-body md:min-h-9">
					<input
						type="checkbox"
						className="mt-g3 size-4 shrink-0"
						checked={ticked(i.key)}
						onChange={(e) => tickBullet(i, e.target.checked)}
					/>
					<span className={cn(!ticked(i.key) && 'text-muted-foreground')}>{text}</span>
				</label>
				{moved && (
					<span className="inline-flex shrink-0 items-center gap-g5 text-muted-foreground text-small">
						<MoveIcon className="size-3" aria-hidden />
						moved
					</span>
				)}
				<div className="can-hover:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">
					<ActionMenu
						label={`Move ${text}`}
						title={text}
						groups={[
							{
								heading: 'Save under',
								items: options.map((o) => ({
									label: o.label,
									checked: o.value === place,
									onSelect: () => move(i, o.value),
								})),
							},
						]}
						trigger={
							<Button
								variant="ghost"
								size="icon"
								aria-label={`Move ${text}`}
								className="size-11 md:size-8"
							>
								{/* Touch shows ⋯, as the other touch row menus do. */}
								{canHover ? <ArrowRightLeftIcon aria-hidden /> : <EllipsisIcon aria-hidden />}
							</Button>
						}
					/>
				</div>
			</li>
		);
	}

	function plainRow(i: ImportItem) {
		return (
			<li key={i.key} className="border-border border-t px-g13">
				<label className="flex min-h-11 items-start gap-g8 py-g8 text-body md:min-h-9">
					<input
						type="checkbox"
						className="mt-g3 size-4 shrink-0"
						checked={ticked(i.key)}
						onChange={(e) => setTicks([i.key], e.target.checked)}
					/>
					<span className={cn(!ticked(i.key) && 'text-muted-foreground')}>
						{factLabel(i.draft)}
					</span>
				</label>
			</li>
		);
	}

	function skillChips(g: Group) {
		return (
			<div className="flex flex-wrap gap-g8 px-g13 pb-g13">
				{g.members.map((i) => {
					const on = ticked(i.key);
					return (
						<label
							key={i.key}
							className={cn(
								'inline-flex h-11 cursor-pointer items-center gap-g5 rounded-full border px-g13 text-body has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring md:h-8',
								on ? 'border-primary bg-primary/10' : 'border-border text-muted-foreground',
							)}
						>
							<input
								type="checkbox"
								className="sr-only"
								checked={on}
								onChange={(e) => setTicks([i.key], e.target.checked)}
							/>
							{on && <CheckIcon className="size-3" aria-hidden />}
							{factLabel(i.draft)}
						</label>
					);
				})}
			</div>
		);
	}

	function group(g: Group) {
		const keys = [...(g.role ? [g.role.key] : []), ...g.members.map((m) => m.key)];
		const on = keys.filter(ticked).length;
		const id = `${uid}-group-${g.key}`;
		// The tag is part of the name: an import role and a profile role can share a label.
		const named = g.tag ? `${id}-label ${id}-tag` : `${id}-label`;
		return (
			<fieldset
				key={g.key}
				aria-labelledby={named}
				className="min-w-0 rounded-lg border border-border bg-card"
			>
				<div className="flex items-center gap-g8 px-g13">
					<input
						type="checkbox"
						id={id}
						aria-labelledby={named}
						className="size-4 shrink-0"
						// A profile role whose bullets all moved out has nothing to tick.
						disabled={keys.length === 0}
						checked={keys.length > 0 && on === keys.length}
						ref={(el) => {
							if (el) el.indeterminate = on > 0 && on < keys.length;
						}}
						onChange={(e) => setTicks(keys, e.target.checked)}
					/>
					<label
						id={`${id}-label`}
						htmlFor={id}
						className="flex min-h-11 min-w-0 flex-1 items-center font-semibold text-body md:min-h-10"
					>
						{g.label}
					</label>
					{g.tag ? (
						<span id={`${id}-tag`} className={tagCls}>
							{g.tag}
						</span>
					) : (
						<span className="text-muted-foreground text-small">{g.members.length}</span>
					)}
				</div>
				{g.kind === 'skill' ? (
					skillChips(g)
				) : g.members.length > 0 ? (
					<ul>{g.members.map((i) => (g.kind ? plainRow(i) : bulletRow(i)))}</ul>
				) : null}
			</fieldset>
		);
	}

	return (
		<Sheet open onOpenChange={(open) => !open && onClose()}>
			<SheetContent
				showCloseButton={false}
				className="inset-0 h-dvh w-full gap-0 sm:left-auto sm:max-w-[540px]"
				// Close, not the ⓘ before it, takes focus: a focused ⓘ would open its tip.
				onOpenAutoFocus={(e) => {
					e.preventDefault();
					closeRef.current?.focus();
				}}
			>
				<SheetHeader className="gap-g5 border-border border-b p-g21 pb-g13">
					{/* Close is last in the DOM, as on desktop; phones show it first, iOS-style. */}
					<div className="flex items-center gap-g5">
						<SheetTitle>Review import</SheetTitle>
						<InfoTip label="About review import">
							Nothing is saved until you accept. Facts you edited are never overwritten.
						</InfoTip>
						<SheetClose asChild>
							<Button
								ref={closeRef}
								variant="ghost"
								size="icon"
								aria-label="Close"
								className="max-sm:-ml-3 max-sm:order-first size-11 sm:-mr-2 sm:ml-auto md:size-8"
							>
								<XIcon aria-hidden />
							</Button>
						</SheetClose>
					</div>
					<SheetDescription className="flex items-center gap-g5">
						<FileTextIcon className="size-3.5 shrink-0" aria-hidden />
						<span className="truncate">{fileName}</span>
					</SheetDescription>
					<div className="-mx-4 mt-g8 flex gap-g8 overflow-x-auto px-g21 sm:flex-wrap">
						{chips.map(([n, word, target]) =>
							n > 0 ? (
								<button
									key={word}
									type="button"
									onClick={() => scrollTo(target)}
									className="h-11 shrink-0 rounded-full border border-border px-g13 text-body hover:bg-accent md:h-8"
								>
									{`${n} ${word}`}
								</button>
							) : null,
						)}
					</div>
				</SheetHeader>
				<div className="grid flex-1 content-start gap-g21 overflow-y-auto p-g21">
					{groups.length > 0 && (
						<section id="review-new" className="scroll-mt-4">
							<h3 className="mb-g8 font-medium text-body">New</h3>
							<div className="grid gap-g13">{groups.map(group)}</div>
						</section>
					)}
					{companies.length > 0 && (
						<ImportCompanies
							companies={companies}
							skipped={skippedCompanies}
							onSkippedChange={setSkippedCompanies}
						/>
					)}
					{contact && (
						<ImportContact contact={contact} on={fillContact} onChange={setFillContact} />
					)}
					{conflicts.length > 0 && (
						<ImportConflicts
							conflicts={conflicts}
							pick={pick}
							onPick={(i, v) => setPicks((p) => ({ ...p, [i.key]: v }))}
						/>
					)}
					{(kept.length > 0 || same.length > 0) && (
						<section>
							<h3 className="mb-g8 font-medium text-body">Not changing</h3>
							<div className="grid gap-g8">
								{kept.length > 0 && (
									<Fold
										id="review-kept"
										summary={`${kept.length} kept`}
										rows={kept.map((i) => ({
											key: i.key,
											label: factLabel(i.existing ?? i.draft),
										}))}
										tip={
											<InfoTip label="About kept facts">
												You edited these, so the import leaves them alone.
											</InfoTip>
										}
									/>
								)}
								{same.length > 0 && (
									<Fold
										id="review-same"
										summary={`${same.length} already in your profile`}
										rows={same.map((i) => ({ key: i.key, label: factLabel(i.draft) }))}
									/>
								)}
							</div>
						</section>
					)}
				</div>
				<SheetFooter className="mt-0 gap-g8 border-border border-t bg-background p-g21">
					{error && (
						<p role="alert" className="text-destructive text-body">
							{error}
						</p>
					)}
					<div className="flex flex-wrap items-center gap-g8">
						<span className="min-w-0 flex-1 text-muted-foreground text-body">{count}</span>
						<Button variant="outline" className="h-11 md:h-9" onClick={onClose}>
							Cancel
						</Button>
						<Button className="h-11 md:h-9" disabled={busy} onClick={accept}>
							Accept
						</Button>
					</div>
				</SheetFooter>
			</SheetContent>
		</Sheet>
	);
}
