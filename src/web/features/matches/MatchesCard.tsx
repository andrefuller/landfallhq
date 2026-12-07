import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { CompanyLogo } from '@/components/CompanyLogo';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { MatchesResponse } from '../../../shared/matches';
import { dailyList, MATCHES_URL, Score } from './MatchList';

/** Today's Matches card: the top 3, with a link to the Matches page. Hidden with none new. */
export function MatchesCard() {
	const [data, setData] = useState<MatchesResponse | null>(null);
	const [failed, setFailed] = useState(false);

	const load = useCallback(() => {
		setFailed(false);
		api.get<MatchesResponse>(MATCHES_URL).then(setData, () => setFailed(true));
	}, []);
	useEffect(load, [load]);

	// Quiet, like the wrap-up list: some days there are none, but a failed load isn't "none".
	if (failed && !data)
		return (
			<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-body">
				Couldn't load matches.
				<Button
					type="button"
					variant="link"
					className="h-auto min-h-11 px-g8 py-0 md:min-h-0 md:px-0"
					onClick={load}
				>
					Try again
				</Button>
			</p>
		);
	if (!data || data.matches.length === 0) return null;
	const { today } = dailyList(data);
	const pool = today.length ? today : data.matches;
	// Matches from watched boards come first, then the alerts, each in the API's order.
	const top = [...data.matches.filter((m) => m.watched), ...pool.filter((m) => !m.watched)].slice(
		0,
		3,
	);

	return (
		<SectionCard
			title="Matches"
			meta={today.length ? `${today.length} new today` : `${data.matches.length} not handled`}
			footer={
				<Link
					to="/review"
					className="inline-flex min-h-11 items-center text-body underline md:min-h-0"
				>
					See all {data.matches.length} {data.matches.length === 1 ? 'match' : 'matches'}
				</Link>
			}
		>
			<ul className="divide-y divide-border">
				{top.map((m) => (
					<li key={m.id}>
						<Link
							to={`/review#match-${m.id}`}
							className="group flex min-h-11 items-center gap-g13 px-g21 py-g8 hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
						>
							<CompanyLogo name={m.company} logoUrl={null} />
							<div className="min-w-0 flex-1">
								<div className="truncate font-semibold text-body group-hover:underline">
									{m.title}
								</div>
								<div className="truncate text-muted-foreground text-small">
									{[m.company, m.location].filter(Boolean).join(' · ')}
									{m.duplicate && (
										<>
											{' · '}
											<span className="text-warn">Already in your pipeline</span>
										</>
									)}
								</div>
							</div>
							<Score value={m.quickFit} />
						</Link>
					</li>
				))}
			</ul>
		</SectionCard>
	);
}
