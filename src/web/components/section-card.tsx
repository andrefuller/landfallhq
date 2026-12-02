import { cn } from 'cn';
import { useId } from 'react';
import { InfoTip } from './tip';

export function SectionCard({
	id,
	title,
	info,
	infoLabel,
	meta,
	actions,
	footer,
	footerClassName,
	headingLevel = 2,
	children,
}: {
	id?: string;
	title: string;
	info?: string;
	/** The ⓘ button's name; defaults to "About <title>". */
	infoLabel?: string;
	meta?: React.ReactNode;
	actions?: React.ReactNode;
	footer?: React.ReactNode;
	footerClassName?: string;
	/** 3 when the cards sit under a section heading of their own (Settings → AI). */
	headingLevel?: 2 | 3;
	children: React.ReactNode;
}) {
	const headingId = useId();
	const Heading = headingLevel === 3 ? 'h3' : 'h2';
	return (
		<section
			id={id}
			aria-labelledby={headingId}
			className="overflow-hidden rounded-xl border border-border bg-card"
		>
			<header className="flex min-h-g55 items-center gap-g8 border-border border-b px-g21">
				<Heading id={headingId} className="font-heading font-semibold text-body">
					{title}
				</Heading>
				{info && <InfoTip label={infoLabel ?? `About ${title.toLowerCase()}`}>{info}</InfoTip>}
				{meta && <span className="text-muted-foreground text-small">{meta}</span>}
				{actions && <div className="ml-auto flex items-center gap-g8">{actions}</div>}
			</header>
			<div className="divide-y divide-border">{children}</div>
			{footer && (
				<div className={cn('border-border border-t bg-background px-g21 py-g13', footerClassName)}>
					{footer}
				</div>
			)}
		</section>
	);
}

type SettingRowProps = { children?: React.ReactNode; actions?: React.ReactNode } & (
	| { label: string; info?: string; infoLabel?: string }
	// A label that isn't plain text can't name the ⓘ, so an info needs its own name.
	| { label: React.ReactElement; info: string; infoLabel: string }
	| { label: React.ReactElement; info?: undefined; infoLabel?: undefined }
);

export function SettingRow({ label, info, infoLabel, children, actions }: SettingRowProps) {
	return (
		<div className="flex min-h-13 items-center gap-g13 px-g21">
			<div className="flex shrink-0 items-center gap-g5 text-body">
				{label}
				{info && (
					<InfoTip
						label={
							infoLabel ??
							`About ${typeof label === 'string' ? label.toLowerCase() : 'this setting'}`
						}
					>
						{info}
					</InfoTip>
				)}
			</div>
			<div className="min-w-0 flex-1">{children}</div>
			{actions && <div className="flex shrink-0 items-center gap-g5">{actions}</div>}
		</div>
	);
}
