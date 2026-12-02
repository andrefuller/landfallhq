import { cn } from 'cn';
import { useState } from 'react';
import { SectionCard } from '@/components/section-card';

/**
 * The Look at later section. On desktop it's a full section; on the phone it's a
 * one-line link with the count until it's opened.
 */
export function LookAtLater({
	count,
	defaultOpen = false,
	footer,
	children,
}: {
	count: number;
	defaultOpen?: boolean;
	footer?: React.ReactNode;
	children: React.ReactNode;
}) {
	const [open, setOpen] = useState(defaultOpen);
	return (
		<>
			{!open && (
				<div className="md:hidden">
					<button
						type="button"
						aria-label={`Look at later, ${count}`}
						className="min-h-11 text-body underline"
						onClick={() => setOpen(true)}
					>
						Look at later · {count}
					</button>
				</div>
			)}
			<div className={cn(!open && 'hidden md:block')}>
				<SectionCard
					title="Look at later"
					meta={`${count} saved for later`}
					footer={footer}
					footerClassName="text-muted-foreground text-body"
				>
					{children}
				</SectionCard>
			</div>
		</>
	);
}
