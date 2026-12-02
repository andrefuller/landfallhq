import { LoaderCircleIcon } from 'lucide-react';

/**
 * A spinner and a label for an action that is running, inside its button or in place of the
 * control that started it. The spinner holds still when the system asks for reduced motion.
 */
export function WorkingLabel({ children }: { children: string }) {
	return (
		<>
			<LoaderCircleIcon aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
			{children}
		</>
	);
}

/** The same, standing alone where a menu or button was (not inside a button). */
export function WorkingNote({ children }: { children: string }) {
	return (
		<span className="inline-flex min-h-11 items-center gap-g5 text-muted-foreground text-body md:min-h-8">
			<WorkingLabel>{children}</WorkingLabel>
		</span>
	);
}
