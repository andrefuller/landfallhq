import { useCallback, useEffect, useState } from 'react';
import { LoadError, Loading } from '@/components/load-error';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import { getSettings } from '@/lib/settings';
import type { StandardAnswers as Answers } from '../../../shared/api';
import { STANDARD_ANSWER_LABELS } from '../../../shared/api-values';

const KEYS = Object.keys(STANDARD_ANSWER_LABELS) as (keyof Answers)[];

/** The factual answers copied into every job's Answers tab. Only they write them; the AI never does. */
export function StandardAnswers({
	onDirtyChange,
}: {
	/** Told whether there are edits not yet saved, so Settings can ask before leaving. */
	onDirtyChange?: (dirty: boolean) => void;
}) {
	const [answers, setAnswers] = useState<Answers | null>(null);
	const [saved, setSaved] = useState<Answers | null>(null);
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [error, setError] = useState('');
	const [loadFailed, setLoadFailed] = useState(false);

	const load = useCallback(() => {
		setLoadFailed(false);
		getSettings().then(
			(s) => {
				setAnswers(s.answers);
				setSaved(s.answers);
			},
			() => setLoadFailed(true),
		);
	}, []);
	useEffect(load, [load]);

	const dirty = !!answers && !!saved && KEYS.some((k) => answers[k] !== saved[k]);
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);

	if (!answers)
		return loadFailed ? <LoadError what="your standard answers" onRetry={load} /> : <Loading />;

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setError('');
		setState('saving');
		try {
			await api.send('PUT', '/api/settings', { answers });
			setSaved(answers);
			setState('saved');
		} catch {
			setError("Couldn't save your standard answers.");
			setState('idle');
		}
	}

	return (
		<SectionCard title="Standard answers">
			<form onSubmit={save} className="grid gap-g13 p-g21">
				<p className="text-small text-muted-foreground">
					Copied as written into the Answers tab of each job. You can change them there for one job
					without changing these.
				</p>
				{KEYS.map((k) => (
					<div key={k} className="grid gap-g8">
						<Label htmlFor={`answer-${k}`}>{STANDARD_ANSWER_LABELS[k]}</Label>
						<Textarea
							id={`answer-${k}`}
							rows={2}
							maxLength={1000}
							value={answers[k]}
							onChange={(e) => {
								setAnswers({ ...answers, [k]: e.target.value });
								setState('idle');
							}}
						/>
					</div>
				))}
				{error && (
					<p role="alert" className="text-body text-destructive">
						{error}
					</p>
				)}
				<div className="flex items-center gap-g13">
					<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
						Save standard answers
					</Button>
					{state === 'saved' && (
						<span role="status" className="text-body text-muted-foreground">
							Standard answers saved.
						</span>
					)}
				</div>
			</form>
		</SectionCard>
	);
}
