import { TitleRow } from '@/components/title-row';
import { OutreachList } from '../features/mail/OutreachList';
import { UnmatchedList } from '../features/mail/UnmatchedList';
import { MatchList } from '../features/matches/MatchList';

/** The Review tab: recruiters who wrote first, and matches from their job alert emails (spec §6). */
export function Review() {
	return (
		<section className="mx-auto grid max-w-6xl grid-cols-[minmax(0,1fr)] gap-g21">
			<div>
				<TitleRow title="Matches" />
				<p className="text-body text-muted-foreground">From recruiters and your LinkedIn alerts</p>
			</div>
			<OutreachList />
			<MatchList />
			<UnmatchedList />
		</section>
	);
}
