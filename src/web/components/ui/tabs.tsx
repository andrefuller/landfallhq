import { cn } from 'cn';
import { Tabs as TabsPrimitive } from 'radix-ui';
import type * as React from 'react';

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
	return (
		<TabsPrimitive.Root
			data-slot="tabs"
			className={cn('flex flex-col gap-g8', className)}
			{...props}
		/>
	);
}

function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
	return (
		<TabsPrimitive.List
			data-slot="tabs-list"
			className={cn(
				'inline-flex w-full items-center overflow-x-auto overflow-y-hidden border-b border-border [scrollbar-width:none] md:gap-g5',
				className,
			)}
			{...props}
		/>
	);
}

function TabsTrigger({
	className,
	onMouseDown,
	...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
	return (
		<TabsPrimitive.Trigger
			data-slot="tabs-trigger"
			// Radix focuses the tab from script on mousedown, which Chrome shows as keyboard focus: the
			// ring would appear on every click. Focusing it first without the ring makes Radix's call a
			// no-op. Keyboard focus never comes through here, so it keeps its ring.
			onMouseDown={(e) => {
				onMouseDown?.(e);
				if (e.button === 0 && !e.ctrlKey && !props.disabled)
					e.currentTarget.focus({ focusVisible: false });
			}}
			className={cn(
				'min-h-11 border-b-2 border-transparent px-g8 text-body font-medium whitespace-nowrap text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 data-[state=active]:border-primary data-[state=active]:text-foreground md:min-h-9 md:px-g13',
				className,
			)}
			{...props}
		/>
	);
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
	return (
		<TabsPrimitive.Content
			data-slot="tabs-content"
			className={cn('flex-1 outline-none', className)}
			{...props}
		/>
	);
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
