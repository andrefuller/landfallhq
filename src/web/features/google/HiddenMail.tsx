import { useCallback, useEffect, useState } from 'react';
import { SectionCard } from '@/components/section-card';
import { api } from '@/lib/api';
import type { HiddenMailResponse } from '../../../shared/mail';
import { RejectedRow } from '../mail/OutreachList';

/**
 * Hidden mail: what the AI read as possible outreach and found isn't about jobs at all (an account
 * statement, spam). It's shown nowhere else; here it stays findable behind a count, with Move to
 * outreach for a wrong call. Nothing shows while none is hidden, or if the list can't be loaded.
 */
export function HiddenMail({ timeZone }: { timeZone: string }) {
	const [data, setData] = useState<HiddenMailResponse | null>(null);
	const load = useCallback(() => {
		api.get<HiddenMailResponse>('/api/mail/hidden').then(setData, () => setData(null));
	}, []);
	useEffect(load, [load]);
	if (!data || data.total === 0) return null;
	return (
		<SectionCard
			title="Hidden mail"
			info="Messages that looked like a recruiter's first email but that the AI found aren't about jobs at all, such as account statements or spam. They aren't shown anywhere else. Move to outreach puts one on the New outreach list."
		>
			<details>
				<summary className="cursor-pointer px-g21 py-g13 text-muted-foreground text-body">
					{`Hidden mail (${data.total}): not about jobs`}
				</summary>
				{data.total > data.items.length && (
					<p className="px-g21 pb-g8 text-muted-foreground text-small">
						{`Showing the latest ${data.items.length}.`}
					</p>
				)}
				<ul className="divide-y divide-border border-border border-t">
					{data.items.map((m) => (
						<RejectedRow key={m.id} m={m} timeZone={timeZone} onMoved={load} />
					))}
				</ul>
			</details>
		</SectionCard>
	);
}
