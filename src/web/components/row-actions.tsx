import { cn } from 'cn';
import type { LucideIcon } from 'lucide-react';
import { useCanHover } from '../lib/use-can-hover';
import { ActionMenu, type MenuGroup } from './action-menu';
import { Button } from './ui/button';

type RowAction = {
	label: string;
	icon: LucideIcon;
	onSelect?: () => void;
	destructive?: boolean;
	menu?: MenuGroup;
};

// Spreads rest props so Radix triggers (asChild) can attach their handlers and ref.
function IconTrigger({
	action,
	name,
	touch,
	...rest
}: { action: RowAction; name: string; touch?: boolean } & React.ComponentProps<typeof Button>) {
	return (
		<Button
			variant="ghost"
			size="icon"
			aria-label={`${action.label} ${name}`}
			className={cn(
				touch ? 'size-11' : 'size-11 md:size-8',
				action.destructive && 'text-destructive',
			)}
			onClick={action.menu ? undefined : action.onSelect}
			{...rest}
		>
			<action.icon aria-hidden />
		</Button>
	);
}

export function RowActions({
	name,
	actions,
	compact,
}: {
	name: string;
	actions: RowAction[];
	compact?: boolean;
}) {
	const canHover = useCanHover();
	const label = `Actions for ${name}`;
	const plain = actions.filter((a) => !a.menu);
	const groups: MenuGroup[] = [
		...actions.flatMap((a) => (a.menu ? [a.menu] : [])),
		...(plain.length
			? [
					{
						items: plain.map((a) => ({
							label: a.label,
							icon: a.icon,
							destructive: a.destructive,
							onSelect: () => a.onSelect?.(),
						})),
					},
				]
			: []),
	];

	const icon = (action: RowAction) =>
		action.menu ? (
			<ActionMenu
				key={action.label}
				label={`${action.label} ${name}`}
				groups={[action.menu]}
				trigger={<IconTrigger action={action} name={name} touch={!canHover} />}
			/>
		) : (
			<IconTrigger key={action.label} action={action} name={name} touch={!canHover} />
		);

	if (!canHover) {
		const only = actions.length === 1 ? actions[0] : undefined;
		if (only) return icon(only);
		return <ActionMenu label={label} title={name} groups={groups} />;
	}
	return (
		<div className="inline-flex items-center can-hover:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-[[data-state=open]]:opacity-100">
			{compact ? <ActionMenu label={label} groups={groups} /> : actions.map(icon)}
		</div>
	);
}
