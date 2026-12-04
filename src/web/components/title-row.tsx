import { cn } from 'cn';
import type { ReactNode } from 'react';

/**
 * A page's title row, the same on every page: the title on the left and, on the right, its
 * controls. Keep them to three at most, with at most one filled primary button (a switch counts
 * as one), each 44px tall on a phone.
 */
export function TitleRow({
	title,
	children,
	className,
}: {
	title: ReactNode;
	children?: ReactNode;
	className?: string;
}) {
	return (
		<div className={cn('flex flex-wrap items-center justify-between gap-g13', className)}>
			<h1 className="text-heading font-semibold">{title}</h1>
			{children}
		</div>
	);
}
