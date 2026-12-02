import { Button } from '@/components/ui/button';
import type { VersionSummary } from '../../../shared/resume';

const CAUSE = { ai: 'AI tailor', edit: 'Your edit' } as const;

/** "v3 · AI tailor", "v4 · Restored v2". */
export const versionLabel = (v: VersionSummary) =>
	`v${v.n} · ${v.cause === 'restore' ? `Restored v${v.restoredFrom ?? '?'}` : CAUSE[v.cause]}`;

const when = (at: number, timeZone: string) =>
	new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone });

/**
 * Every saved version, newest first. Open shows an older one read-only, with Restore; the one
 * being edited (`currentId`) says Edit and goes back to it.
 */
export function VersionsList({
	versions,
	currentId,
	timeZone,
	onOpen,
}: {
	versions: VersionSummary[];
	currentId: number | null;
	/** The DOL time zone, which the app's times are shown in. */
	timeZone: string;
	onOpen: (id: number) => void;
}) {
	return (
		<ul
			aria-label="Versions"
			className="divide-y divide-border rounded-xl border border-border bg-card"
		>
			{versions.map((v) => (
				<li key={v.id} className="flex min-h-13 items-center gap-g13 px-g21 py-g8 text-body">
					<span className="min-w-0 flex-1">
						<b className="font-medium">{versionLabel(v)}</b>
						<span className="text-muted-foreground">
							{` · ${when(v.createdAt, timeZone)}`}
							{v.approvedAt !== null && ' · '}
						</span>
						{v.approvedAt !== null && <span className="text-ok">Approved</span>}
						{v.id === currentId && <span className="text-muted-foreground"> · Latest</span>}
					</span>
					<Button
						type="button"
						variant="outline"
						className="h-11 md:h-8"
						onClick={() => onOpen(v.id)}
					>
						{v.id === currentId ? 'Edit' : 'Open'}
					</Button>
				</li>
			))}
		</ul>
	);
}
