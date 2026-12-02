import type { AiUsage as Usage } from '../../../../shared/ai';
import { PROVIDER_NAMES } from '../../../../shared/ai-values';
import { SectionCard } from '../../../components/section-card';
import { Tip } from '../../../components/tip';
import { compact, monthName } from './format';
import { ProviderMark } from './ProviderMark';

const exact = (n: number) => n.toLocaleString('en-US');

function Figure({ label, n }: { label: string; n: number }) {
	return (
		<div className="grid gap-g3">
			<span className="text-muted-foreground text-small">{label}</span>
			<Tip content={exact(n)}>
				<button type="button" className="w-fit font-semibold text-sub tabular-nums">
					{compact(n)}
				</button>
			</Tip>
		</div>
	);
}

export function AiUsage({ usage }: { usage: Usage }) {
	return (
		<SectionCard title="Usage" headingLevel={3} meta={monthName(usage.month)}>
			<div className="flex gap-g34 px-g21 py-g13">
				<Figure label="Runs" n={usage.runs} />
				<Figure label="Input tokens" n={usage.inputTokens} />
				<Figure label="Output tokens" n={usage.outputTokens} />
			</div>
			{usage.byModel.length > 0 && (
				<div className="overflow-x-auto px-g21 py-g13">
					<table className="w-full text-body">
						<caption className="sr-only">Usage by model</caption>
						<thead>
							<tr className="text-left text-muted-foreground text-small">
								<th className="pr-g13 font-normal">Model</th>
								<th className="pr-g13 text-right font-normal">Runs</th>
								<th className="pr-g13 text-right font-normal">Input</th>
								<th className="text-right font-normal">Output</th>
							</tr>
						</thead>
						<tbody>
							{usage.byModel.map((r) => (
								<tr key={`${r.provider}/${r.model}`}>
									<td className="py-g5 pr-g13">
										<span className="inline-flex items-center gap-g8">
											<ProviderMark provider={r.provider} />
											<span className="text-muted-foreground">{PROVIDER_NAMES[r.provider]}</span>
											{r.model}
										</span>
									</td>
									<td className="pr-g13 text-right tabular-nums">{exact(r.runs)}</td>
									<td className="pr-g13 text-right tabular-nums">{exact(r.inputTokens)}</td>
									<td className="text-right tabular-nums">{exact(r.outputTokens)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</SectionCard>
	);
}
