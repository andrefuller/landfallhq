import { cn } from 'cn';
import { ArrowRightLeftIcon, CheckIcon, PencilIcon, PlusIcon } from 'lucide-react';
import { useState } from 'react';
import { RowActions } from '@/components/row-actions';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { FactRow, ResumeCompanyRow } from '../../../shared/api';
import {
	dot,
	editDelete,
	Fact,
	type Handlers,
	OnResume,
	Swap,
	WhenRelevant,
} from './fact-card-parts';
import { factLabel, years } from './fact-label';

/** A role's bold line: its title, else whatever names it. */
const factLabelBold = (f: FactRow) => f.title || f.company || f.text || f.kind;

/** Company location and positioning under a role header, editable inline. */
function RoleDetails({
	company,
	saved,
	onSave,
}: {
	company: string;
	saved: ResumeCompanyRow | undefined;
	onSave: (name: string, location: string, positioning: string) => Promise<void>;
}) {
	const [editing, setEditing] = useState(false);
	const [location, setLocation] = useState('');
	const [positioning, setPositioning] = useState('');
	const [error, setError] = useState('');
	const line = [saved?.location, saved?.positioning].filter(Boolean).join(' · ');

	if (!editing)
		return (
			<div className="flex items-center gap-g5 text-muted-foreground text-small">
				<span>{line || 'No location or positioning'}</span>
				<Button
					variant="ghost"
					size="icon"
					className="size-11 md:size-7"
					aria-label={`Edit details for ${company}`}
					onClick={() => {
						setLocation(saved?.location ?? '');
						setPositioning(saved?.positioning ?? '');
						setError('');
						setEditing(true);
					}}
				>
					<PencilIcon aria-hidden />
				</Button>
			</div>
		);

	return (
		<div className="grid gap-g8 py-g8 sm:grid-cols-2">
			<Input
				aria-label={`Location for ${company}`}
				className="h-11 md:h-9"
				placeholder="Location"
				value={location}
				onChange={(e) => setLocation(e.target.value)}
			/>
			<Input
				aria-label={`Positioning for ${company}`}
				className="h-11 md:h-9"
				placeholder="Positioning, e.g. Series B adtech"
				value={positioning}
				onChange={(e) => setPositioning(e.target.value)}
			/>
			<div className="flex items-center gap-g8 sm:col-span-2">
				<Button
					size="sm"
					className="h-11 md:h-8"
					aria-label={`Save details for ${company}`}
					onClick={() =>
						onSave(company, location.trim(), positioning.trim()).then(
							() => setEditing(false),
							() => setError("Couldn't save that."),
						)
					}
				>
					<CheckIcon aria-hidden /> Save
				</Button>
				<Button variant="ghost" size="sm" className="h-11 md:h-8" onClick={() => setEditing(false)}>
					Cancel
				</Button>
				{error && (
					<p role="alert" className="text-destructive text-small">
						{error}
					</p>
				)}
			</div>
		</div>
	);
}

/** Roles with their bullets. `empty` swaps the list for the import prompt. */
export function ExperienceCard({
	facts,
	empty,
	companies,
	onSaveCompany,
	importMenu,
	onAddRole,
	onMove,
	onAddBullet,
	...handlers
}: {
	/** Roles and bullets. */
	facts: FactRow[];
	empty: boolean;
	companies: ResumeCompanyRow[];
	onSaveCompany: (name: string, location: string, positioning: string) => Promise<void>;
	importMenu: React.ReactNode;
	onAddRole: () => void;
	onMove: (bullet: FactRow, roleId: number) => void;
	onAddBullet: (role: FactRow) => void;
} & Handlers) {
	const roles = facts.filter((f) => f.kind === 'role');
	return (
		<SectionCard
			title="Experience"
			info="Roles and the bullets under them. Fit scores and prep briefs draw on these."
			meta={
				roles.length > 0 ? `${roles.length} ${roles.length === 1 ? 'role' : 'roles'}` : undefined
			}
			actions={
				<Button
					variant="outline"
					size="sm"
					className="h-11 max-md:w-11 max-md:px-0 md:h-8"
					aria-label="Add role"
					onClick={onAddRole}
				>
					<PlusIcon aria-hidden />
					<span className="hidden md:inline">Add role</span>
				</Button>
			}
		>
			{empty && (
				<div className="flex flex-wrap items-center gap-g13 px-g21 py-g21">
					<p className="flex-1 text-muted-foreground text-body">
						Import your resume PDF, your LinkedIn export, or both. You can do them in either order.
					</p>
					{importMenu}
				</div>
			)}
			{roles.map((role) => {
				const dates = years(role);
				const company = role.title ? role.company : null;
				return (
					// The role and its bullets fold away together when the role is deleted.
					<Fact key={role.id} id={role.id}>
						<div className="group flex items-start gap-g8 px-g21 py-g13">
							{/* One render for both widths. Desktop: title, company, badges, dates on one line, details
							    under it. Phones: title and badges, then details, then "company · dates". */}
							<div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-g8">
								<span className="font-semibold text-body">{factLabelBold(role)}</span>
								{company && (
									<span className="order-2 text-muted-foreground text-small md:order-none md:text-body">
										{company}
									</span>
								)}
								{company && dates && (
									<span aria-hidden className="order-2 text-muted-foreground text-small md:hidden">
										·
									</span>
								)}
								{dot(role)}
								{role.base && (role.onlyWhenRelevant ? <WhenRelevant /> : <OnResume />)}
								{dates && (
									<span className="order-2 text-muted-foreground text-small md:order-none md:ml-auto">
										{dates}
									</span>
								)}
								{role.company && (
									<div className="order-1 basis-full md:order-none">
										<RoleDetails
											company={role.company}
											saved={companies.find(
												(c) => c.name.toLowerCase() === role.company?.toLowerCase(),
											)}
											onSave={onSaveCompany}
										/>
									</div>
								)}
								<span aria-hidden className="order-1 basis-full md:hidden" />
							</div>
							<RowActions name={factLabel(role)} compact actions={editDelete(role, handlers)} />
						</div>
						<ul aria-label={`Bullets under ${factLabel(role)}`} className="pb-g8 pl-g34">
							{facts
								.filter((b) => b.kind === 'bullet' && b.parentId === role.id)
								.map((b, i) => (
									<Fact
										key={b.id}
										id={b.id}
										as="li"
										className="group mr-g21 flex items-center gap-g8"
									>
										{/* The divider sits on the text and its pills, so it stops at the On resume pill
										    and never runs under the row's actions. */}
										<div
											data-bullet-text
											className={cn(
												'flex min-w-0 flex-1 items-center gap-g8 py-g5',
												i > 0 && 'border-muted-foreground/40 border-t border-dotted',
											)}
										>
											<span className="min-w-0 flex-1 text-body">{b.text}</span>
											{dot(b)}
											{b.base ? <OnResume /> : role.base && <Swap />}
										</div>
										<RowActions
											name={factLabel(b)}
											actions={[
												{
													label: 'Move',
													icon: ArrowRightLeftIcon,
													menu: {
														heading: 'Move to',
														items: roles.map((r) => ({
															label: factLabel(r),
															checked: r.id === role.id,
															onSelect: () => r.id !== role.id && onMove(b, r.id),
														})),
													},
												},
												...editDelete(b, handlers),
											]}
										/>
									</Fact>
								))}
						</ul>
						<div className="px-g21 pb-g13 pl-g34">
							<Button
								variant="ghost"
								size="sm"
								className="h-11 text-muted-foreground md:h-8"
								aria-label={`Add bullet to ${factLabel(role)}`}
								onClick={() => onAddBullet(role)}
							>
								Add bullet
							</Button>
						</div>
					</Fact>
				);
			})}
		</SectionCard>
	);
}
