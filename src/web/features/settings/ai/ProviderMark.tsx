import { cn } from 'cn';
import type { AiProvider } from '../../../../shared/ai';

const MARK: Record<AiProvider, { letter: string; tint: string }> = {
	anthropic: { letter: 'C', tint: 'bg-orange-500/15 text-orange-700 dark:text-orange-300' },
	openai: { letter: 'O', tint: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' },
	openrouter: { letter: 'R', tint: 'bg-violet-500/15 text-violet-700 dark:text-violet-300' },
	ollama: { letter: 'L', tint: 'bg-sky-500/15 text-sky-700 dark:text-sky-300' },
};

/** A small lettered square, one tint per provider. The provider's name sits next to it. */
export function ProviderMark({ provider }: { provider: AiProvider }) {
	const { letter, tint } = MARK[provider];
	return (
		<span
			aria-hidden
			className={cn(
				'inline-flex size-5 shrink-0 items-center justify-center rounded font-semibold text-[11px]',
				tint,
			)}
		>
			{letter}
		</span>
	);
}
