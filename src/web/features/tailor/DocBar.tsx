import { ActionMenu } from '@/components/action-menu';
import { Button } from '@/components/ui/button';
import { WorkingNote } from '@/components/working-label';
import type { VersionSummary } from '../../../shared/resume';
import { btn, fixToApprove, IssueCount, viewingNote } from './shared';
import { versionLabel } from './VersionsList';

type Shown = VersionSummary & { profileChanged?: boolean };

/**
 * The top of the resume's and the cover letter's tab: which version, its state, the ⋯ menu's
 * "Draft again…", Versions and Approve. One component so the two read and work the same.
 */
export function DocBar({
	view,
	opened,
	what,
	blocking,
	dirty,
	busy,
	working,
	versions,
	versionsOpen,
	onNext,
	onRedraft,
	onVersions,
	onApprove,
}: {
	view: Shown;
	/** An older version open read-only: Approve waits until they go back. */
	opened: { n: number } | null;
	/** "resume" or "cover letter": "Approve resume", "More resume actions". */
	what: string;
	blocking: number;
	dirty: boolean;
	busy: boolean;
	working: boolean;
	versions: number;
	versionsOpen: boolean;
	onNext: () => void;
	onRedraft: () => void;
	onVersions: () => void;
	onApprove: () => void;
}) {
	const approved = view.approvedAt !== null && !dirty;
	const again = approved && !!view.profileChanged;
	return (
		<>
			<div className="flex flex-wrap items-center gap-g8">
				<p className="min-w-0 flex-1 text-body">
					{versionLabel(view)} ·{' '}
					{blocking > 0 ? (
						<IssueCount n={blocking} onNext={onNext} />
					) : again ? (
						<span className="text-warn">Your profile changed since you approved this</span>
					) : approved ? (
						<span className="text-ok">Approved</span>
					) : (
						'Ready to approve'
					)}
				</p>
				{working ? (
					<WorkingNote>Drafting…</WorkingNote>
				) : (
					<ActionMenu
						label={`More ${what} actions`}
						groups={[{ items: [{ label: 'Draft again…', onSelect: onRedraft }] }]}
					/>
				)}
			</div>
			<div className="flex flex-wrap gap-g8">
				<Button
					type="button"
					variant="outline"
					className={btn}
					aria-pressed={versionsOpen}
					onClick={onVersions}
				>
					{`Versions (${versions})`}
				</Button>
				<Button
					type="button"
					className={btn}
					disabled={blocking > 0 || busy || working || !!opened || (approved && !again)}
					onClick={onApprove}
				>
					{again ? 'Approve again' : `Approve ${what}`}
				</Button>
				{opened ? (
					<p className="basis-full text-muted-foreground text-small">{viewingNote(opened, view)}</p>
				) : (
					blocking > 0 && (
						<p className="basis-full text-muted-foreground text-small">{fixToApprove(blocking)}</p>
					)
				)}
			</div>
		</>
	);
}

/** Discard and Save changes, along the bottom of a tab while it holds unsaved edits. */
export function SaveBar({
	busy,
	onDiscard,
	onSave,
}: {
	busy: boolean;
	onDiscard: () => void;
	onSave: () => void;
}) {
	return (
		<div className="flex shrink-0 justify-end gap-g8 border-border border-t bg-background p-g21 pb-[max(1rem,env(safe-area-inset-bottom))]">
			<Button type="button" variant="outline" className={btn} disabled={busy} onClick={onDiscard}>
				Discard
			</Button>
			<Button type="button" className={btn} disabled={busy} onClick={onSave}>
				Save changes
			</Button>
		</div>
	);
}
