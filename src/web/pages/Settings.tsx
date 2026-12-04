import { cn } from 'cn';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Navigate, NavLink, useNavigate, useParams } from 'react-router';
import { SectionCard, SettingRow } from '@/components/section-card';
import { Segmented } from '@/components/segmented';
import { TitleRow } from '@/components/title-row';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useTheme } from '@/lib/theme';
import type { AppVersion, Theme } from '../../shared/api';
import { DataSettings } from '../features/data/DataSettings';
import { GoogleSettings } from '../features/google/GoogleSettings';
import { MatchSettings } from '../features/matches/MatchSettings';
import { NotifySettings } from '../features/notify/NotifySettings';
import { AiSettings } from '../features/settings/ai/AiSettings';
import { DolSettings } from '../features/settings/DolSettings';
import { StandardAnswers } from '../features/settings/StandardAnswers';
import { StatusEditor } from '../features/settings/StatusEditor';

const SETTINGS_SECTIONS = [
	{ id: 'general', label: 'General' },
	{ id: 'ai', label: 'AI' },
	{ id: 'statuses', label: 'Pipeline statuses' },
	{ id: 'dol', label: 'DOL' },
	{ id: 'answers', label: 'Standard answers' },
	{ id: 'google', label: 'Google' },
	{ id: 'matches', label: 'Matches' },
	{ id: 'notifications', label: 'Notifications' },
	{ id: 'data', label: 'Data' },
] as const;

type SectionId = (typeof SETTINGS_SECTIONS)[number]['id'];

const THEME_OPTIONS: { value: Theme; label: string }[] = [
	{ value: 'dark', label: 'Dark' },
	{ value: 'light', label: 'Light' },
	{ value: 'system', label: 'System' },
];

function VersionText() {
	const [v, setV] = useState<AppVersion | 'failed' | null>(null);
	useEffect(() => {
		api.get<AppVersion>('/api/version').then(setV, () => setV('failed'));
	}, []);
	if (v === null) return null;
	if (v === 'failed') return <span className="text-muted-foreground">Couldn't load</span>;
	return (
		<span className="text-body">
			{v.version}
			{v.commit ? (
				<>
					{' · '}
					<span className="font-mono text-muted-foreground" title="Commit this build came from">
						{v.commit}
					</span>
				</>
			) : (
				<span className="text-muted-foreground"> · not a Docker build</span>
			)}
		</span>
	);
}

function General() {
	const { theme, setTheme } = useTheme();
	const navigate = useNavigate();
	return (
		<SectionCard title="General">
			{/* The radio group carries the name; the visible label is hidden so it isn't read twice. */}
			<SettingRow label={<span aria-hidden>Theme</span>}>
				<Segmented label="Theme" value={theme} options={THEME_OPTIONS} onChange={setTheme} />
			</SettingRow>
			<SettingRow label="Version">
				<VersionText />
			</SettingRow>
			<SettingRow label="Log out">
				<Button
					variant="outline"
					className="h-11 md:h-9"
					onClick={async () => {
						await api.send('POST', '/api/auth/logout').catch(() => {});
						navigate('/login', { replace: true });
					}}
				>
					Log out
				</Button>
			</SettingRow>
		</SectionCard>
	);
}

export function Settings() {
	const { section } = useParams();
	const active = SETTINGS_SECTIONS.find((s) => s.id === (section ?? 'general'))?.id;
	if (!active) return <Navigate to="/settings" replace />;
	return <Frame active={active} index={section === undefined} />;
}

/** Phone width: /settings lists the sections, each on its own page with a way back. */
function SectionList() {
	return (
		<nav aria-label="Settings sections" className="mt-g21 md:hidden">
			<ul className="divide-y overflow-hidden rounded-xl border bg-card">
				{SETTINGS_SECTIONS.map((s) => (
					<li key={s.id}>
						<NavLink
							to={`/settings/${s.id}`}
							className="flex min-h-12 items-center justify-between px-g21 text-body hover:bg-accent"
						>
							{s.label}
							<ChevronRight className="size-4 text-muted-foreground" aria-hidden />
						</NavLink>
					</li>
				))}
			</ul>
		</nav>
	);
}

/** The sections that report unsaved edits, and what leaving them asks. */
const LEAVE_QUESTION: Partial<Record<SectionId, string>> = {
	ai: 'Discard unsaved AI changes?',
	answers: 'Discard unsaved standard answers?',
};

function Frame({ active, index }: { active: SectionId; index: boolean }) {
	const [dirty, setDirty] = useState(false);
	/** Leaving a guarded section with unsaved changes asks first; `false` means stay. */
	const mayLeave = (to: SectionId | null) => {
		const ask = LEAVE_QUESTION[active];
		if (!ask || to === active) return true;
		if (dirty && !window.confirm(ask)) return false;
		setDirty(false);
		return true;
	};
	return (
		<div className="mx-auto max-w-6xl">
			{index ? (
				<TitleRow title="Settings" />
			) : (
				// On a phone, the way back sits above the title, as a header with it.
				<div>
					<NavLink
						to="/settings"
						onClick={(e) => !mayLeave(null) && e.preventDefault()}
						className="-ml-2 inline-flex min-h-11 items-center gap-g5 rounded-md px-g8 text-body text-muted-foreground hover:text-foreground md:hidden"
					>
						<ChevronLeft className="size-4" aria-hidden />
						Settings
					</NavLink>
					<TitleRow
						title={
							<>
								<span className="md:hidden">
									{SETTINGS_SECTIONS.find((s) => s.id === active)?.label}
								</span>
								<span className="hidden md:inline">Settings</span>
							</>
						}
					/>
				</div>
			)}
			{index && <SectionList />}
			<div
				className={cn(
					'mt-g21 gap-g21 md:grid md:grid-cols-[12rem_1fr] md:gap-g34',
					index ? 'hidden' : 'grid',
				)}
			>
				<nav aria-label="Settings" className="hidden flex-col gap-g5 md:flex">
					{SETTINGS_SECTIONS.map((s) => (
						<NavLink
							key={s.id}
							to={s.id === 'general' ? '/settings' : `/settings/${s.id}`}
							end
							onClick={(e) => !mayLeave(s.id) && e.preventDefault()}
							className={cn(
								'flex h-9 shrink-0 items-center whitespace-nowrap rounded-md px-g13 text-body',
								s.id === active
									? 'bg-accent font-medium text-foreground'
									: 'text-muted-foreground hover:text-foreground',
							)}
						>
							{s.label}
						</NavLink>
					))}
				</nav>
				<div className="min-w-0">
					{active === 'general' && <General />}
					{active === 'ai' && <AiSettings onDirtyChange={setDirty} />}
					{active === 'statuses' && <StatusEditor />}
					{active === 'dol' && <DolSettings />}
					{active === 'answers' && <StandardAnswers onDirtyChange={setDirty} />}
					{active === 'google' && <GoogleSettings />}
					{active === 'matches' && <MatchSettings />}
					{active === 'notifications' && <NotifySettings />}
					{active === 'data' && <DataSettings />}
				</div>
			</div>
		</div>
	);
}
