import {
	AlertTriangleIcon,
	ExternalLinkIcon,
	GlobeIcon,
	LinkIcon,
	PencilIcon,
	PlusIcon,
	RefreshCwIcon,
	SearchIcon,
	Trash2Icon,
	UploadIcon,
	XIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActionMenu, type MenuGroup } from '@/components/action-menu';
import { CompanyLogo, initials } from '@/components/CompanyLogo';
import { COMPANY_EDIT, EditDot } from '@/components/edit-dot';
import { RowActions } from '@/components/row-actions';
import { InfoTip } from '@/components/tip';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { aiErrorMessage } from '@/lib/ai-errors';
import { ApiError, api } from '@/lib/api';
import { readLogoColor } from '@/lib/logo-color';
import { getSettings } from '@/lib/settings';
import type { AiProvider } from '../../../shared/ai';
import type { CompanyDetail } from '../../../shared/api';
import { HEX } from '../../../shared/color';

type Suggestion = { website: string; evidence: string };
type Editable = 'website' | 'size' | 'industry' | 'description';

const SOURCE_NOTE = {
	manual: 'You set this',
	job: 'From a job link',
	evidence: 'From your email or contacts',
} as const;
const FETCH_FAILED = "Couldn't fetch details from their site.";
const btn = 'h-11 md:h-9';
const MAX_LOGO = 512 * 1024;
const LOGO_TYPES = 'image/png,image/jpeg,image/gif,image/webp,image/x-icon';
const LOGO_ERRORS: Record<number, string> = {
	413: 'That image is over 512 KB.',
	422: "Couldn't fetch that image either. Download it and upload it instead.",
	400: "That isn't a PNG, JPEG, GIF, WebP or ICO image.",
};

/** Only http(s) sites become links; anything else (javascript:, data:) stays plain text. */
const isWebUrl = (u: string) => /^https?:\/\//i.test(u);

/**
 * The company behind a job: logo, website, size, industry, description. Each field is editable
 * inline; fetched details never overwrite edited ones. `onChanged` lets the list behind refresh.
 */
export function CompanyCard({
	companyId,
	onChanged,
	initial,
	bare = false,
}: {
	companyId: number;
	onChanged: () => void;
	/** Inside a card of its own (the stacked job page): no border or outer margin. */
	bare?: boolean;
	/** The company, already read (with its job): drawn at once, without reading it again. */
	initial?: CompanyDetail;
}) {
	const [co, setCo] = useState<CompanyDetail | null>(initial ?? null);
	const [editing, setEditing] = useState<Editable | null>(null);
	const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [logoError, setLogoError] = useState('');
	// Ref, not state: two handlers in one tick must not both see busy as false.
	const inflight = useRef(false);
	const [refreshFailed, setRefreshFailed] = useState(false);
	const [pasting, setPasting] = useState(false);
	const [aiProvider, setAiProvider] = useState<AiProvider | undefined>();
	const fileInput = useRef<HTMLInputElement>(null);
	const reread = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(reread.current), []);

	const [loadFailed, setLoadFailed] = useState(false);
	// Bumped by Try again after a failed load.
	const [loadTry, setLoadTry] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: loadTry reads again after a failure
	useEffect(() => {
		// Handed over already read: nothing to read, unless Try again asks.
		if (initial && loadTry === 0) return;
		let live = true;
		setLoadFailed(false);
		api.get<CompanyDetail>(`/api/companies/${companyId}`).then(
			(d) => live && setCo(d),
			() => live && setLoadFailed(true),
		);
		return () => {
			live = false;
		};
	}, [companyId, loadTry]);

	// A stored AI error comes without a provider: name the one set for company details.
	const aiFetchError = co?.fetchError === 'ai_no_key' || co?.fetchError === 'ai_bad_key';
	useEffect(() => {
		if (!aiFetchError) return;
		getSettings().then(
			(s) => setAiProvider(s.ai.tasks.company_details?.provider),
			() => {},
		);
	}, [aiFetchError]);

	const run = useCallback(
		async (call: () => Promise<CompanyDetail>, quiet = false) => {
			if (inflight.current) return false;
			inflight.current = true;
			setBusy(true);
			setError('');
			setLogoError('');
			setRefreshFailed(false);
			try {
				setCo(await call());
				setEditing(null);
				setSuggestions(null);
				onChanged();
				return true;
			} catch {
				if (quiet) setRefreshFailed(true);
				else setError("Couldn't save that.");
				return false;
			} finally {
				inflight.current = false;
				setBusy(false);
			}
		},
		[onChanged],
	);
	// A color not read from the logo yet (null): read it once per logo, in the browser.
	const readFor = useRef<string | null>(null);
	// The logo URL whose read failed (it didn't load): show Set instead of "Reading…".
	const [readFailed, setReadFailed] = useState<string | null>(null);
	const unread = co?.docColor === null ? co.logoUrl : null;
	useEffect(() => {
		if (!unread || readFor.current === unread) return;
		readFor.current = unread;
		readLogoColor(unread).then(
			(color) =>
				api
					.send<CompanyDetail>('POST', `/api/companies/${companyId}/doc-color-from-logo`, {
						color,
					})
					.then(setCo, () => setReadFailed(unread)),
			() => setReadFailed(unread),
		);
	}, [unread, companyId]);

	const patch = async (body: Partial<Record<Editable | 'docColor', string | null>>) => {
		const ok = await run(() =>
			api.send<CompanyDetail>('PATCH', `/api/companies/${companyId}`, body),
		);
		// A new website queues enrichment on the server; look once for the logo and details.
		if (ok && body.website) {
			clearTimeout(reread.current);
			reread.current = setTimeout(() => {
				api.get<CompanyDetail>(`/api/companies/${companyId}`).then(
					(d) => {
						setCo(d);
						onChanged();
					},
					() => {},
				);
			}, 3000);
		}
	};
	// The document color saves from the picker's input events, not `change`: on macOS the picker is
	// a floating panel that fires `change` only when it closes, so a pick made while it stayed open
	// was never saved. The last pick saves once picking pauses; one made during a save waits for it.
	const [colorDraft, setColorDraft] = useState<string | null>(null);
	const pendingColor = useRef<string | null>(null);
	const colorTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const saveColor = useRef(() => {});
	saveColor.current = () => {
		clearTimeout(colorTimer.current);
		const v = pendingColor.current;
		if (v === null) return;
		if (inflight.current) {
			colorTimer.current = setTimeout(() => saveColor.current(), 300);
			return;
		}
		pendingColor.current = null;
		void patch({ docColor: v }).finally(() => setColorDraft((d) => (d === v ? null : d)));
	};
	// Closing the card mid-pause still saves the pick.
	useEffect(() => () => saveColor.current(), []);
	const pickColor = (value: string) => {
		const v = value.toLowerCase();
		if (!HEX.test(v)) return;
		setColorDraft(v);
		pendingColor.current = v;
		clearTimeout(colorTimer.current);
		colorTimer.current = setTimeout(() => saveColor.current(), 400);
	};

	/** Logo calls report their own copy by status; the JSON client can't send a file. */
	async function logoCall(call: () => Promise<Response>) {
		if (inflight.current) return;
		inflight.current = true;
		setBusy(true);
		setError('');
		setLogoError('');
		setRefreshFailed(false);
		try {
			const res = await call();
			if (!res.ok) {
				setLogoError(LOGO_ERRORS[res.status] ?? "Couldn't save that logo.");
				return;
			}
			setCo((await res.json()) as CompanyDetail);
			setPasting(false);
			onChanged();
		} catch {
			setLogoError("Couldn't save that logo.");
		} finally {
			inflight.current = false;
			setBusy(false);
		}
	}
	const logoPath = `/api/companies/${companyId}/logo`;
	const upload = (file: File) => {
		if (inflight.current) return;
		if (file.size > MAX_LOGO) return setLogoError(LOGO_ERRORS[413] as string);
		const body = new FormData();
		body.append('file', file);
		void logoCall(() => fetch(logoPath, { method: 'POST', credentials: 'same-origin', body }));
	};
	const pasteUrl = (url: string) =>
		void logoCall(() =>
			fetch(`${logoPath}-url`, {
				method: 'POST',
				credentials: 'same-origin',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ url }),
			}),
		);
	const removeLogo = () =>
		void logoCall(() => fetch(logoPath, { method: 'DELETE', credentials: 'same-origin' }));
	const refresh = () =>
		run(() => api.send<CompanyDetail>('POST', `/api/companies/${companyId}/refresh`), true);

	async function find() {
		if (inflight.current) return;
		inflight.current = true;
		setBusy(true);
		setError('');
		try {
			const r = await api.send<{ suggestions: Suggestion[] }>(
				'POST',
				`/api/companies/${companyId}/suggest-website`,
			);
			setSuggestions(r.suggestions);
			if (r.suggestions.length === 0) setEditing('website');
		} catch {
			setError("Couldn't look for a website.");
		} finally {
			inflight.current = false;
			setBusy(false);
		}
	}

	if (!co)
		return loadFailed ? (
			<p className="flex flex-wrap items-center gap-x-g8 text-muted-foreground text-body">
				Couldn't load the company.
				<Button
					type="button"
					variant="link"
					className="h-auto min-h-11 px-g8 py-0 md:min-h-0 md:px-0"
					onClick={() => setLoadTry((n) => n + 1)}
				>
					Try again
				</Button>
			</p>
		) : null;
	const edited = new Set(co.editedFields);
	// A supplied logo hides logo-fetch trouble, never a missing or bad AI key.
	const fetchProblem = aiFetchError || (!co.logoSupplied && (co.fetchError || refreshFailed));
	const aiMsg = aiFetchError
		? aiErrorMessage(
				new ApiError(409, co.fetchError as 'ai_no_key', undefined, { provider: aiProvider }),
			)
		: null;
	const host = (() => {
		try {
			return co.website ? new URL(co.website).hostname : null;
		} catch {
			return null;
		}
	})();
	const uploadLogo = () => fileInput.current?.click();
	const hasSite = !!co.website;

	const editForm = (field: Editable, label: string, value: string | null) => (
		<form
			key={field}
			className="flex flex-wrap items-center gap-g8"
			onSubmit={(e) => {
				e.preventDefault();
				const v = String(new FormData(e.currentTarget).get(field) ?? '').trim();
				if (field === 'website') void patch({ website: v === '' ? null : v });
				else void patch({ [field]: v });
			}}
		>
			<Label
				htmlFor={`cc-${field}`}
				className={
					field === 'website' ? 'w-full' : 'w-20 shrink-0 font-normal text-muted-foreground'
				}
			>
				{field === 'website' && !co.website ? "What's their website?" : label}
			</Label>
			<Input
				id={`cc-${field}`}
				name={field}
				defaultValue={value ?? ''}
				type={field === 'website' ? 'url' : 'text'}
				maxLength={field === 'description' ? 2000 : 200}
				className="h-11 min-w-0 flex-1 md:h-9"
				autoFocus
			/>
			<Button type="submit" className={btn} disabled={busy}>
				Save
			</Button>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				aria-label="Cancel"
				className="size-11 md:size-8"
				onClick={() => setEditing(null)}
			>
				<XIcon aria-hidden />
			</Button>
		</form>
	);

	const row = (field: Exclude<Editable, 'website'>, label: string, value: string | null) =>
		editing === field ? (
			editForm(field, label, value)
		) : (
			<div key={field} className="group flex items-start gap-g8 text-body">
				<span className="w-20 shrink-0 pt-g5 text-muted-foreground">{label}</span>
				<span className="flex min-w-0 flex-1 items-center break-words pt-g5">
					{value || <span className="text-muted-foreground">Not set</span>}
					{edited.has(field) && <EditDot text={COMPANY_EDIT} />}
				</span>
				<RowActions
					name={label}
					actions={[{ label: 'Edit', icon: PencilIcon, onSelect: () => setEditing(field) }]}
				/>
			</div>
		);

	function docColorRow() {
		if (!co) return null;
		// The pick shows at once; the saved color comes back from the server.
		const color = colorDraft ?? co.docColor;
		const hex = !!color;
		const reading = color === null && !!co.logoUrl && readFailed !== co.logoUrl;
		const note = !hex
			? 'The documents stay black unless you set one.'
			: `${edited.has('docColor') ? 'Set by you.' : 'From the logo.'} Used only when you turn it on in Tailor.`;
		return (
			<div className="flex items-start gap-g8 text-body">
				<span className="w-20 shrink-0 pt-g5 text-muted-foreground">Document color</span>
				<div className="min-w-0 flex-1 pt-g5">
					<span className="flex items-center gap-g8">
						{hex ? (
							<>
								<span
									data-testid="doc-color-swatch"
									aria-hidden
									className="size-4 shrink-0 rounded-sm border"
									style={{ backgroundColor: color }}
								/>
								<span className="font-mono">{color.toUpperCase()}</span>
							</>
						) : (
							<span className="text-muted-foreground">
								{color === '' ? 'None in the logo' : reading ? 'Reading the logo…' : 'Not set'}
							</span>
						)}
					</span>
					<span className="block text-muted-foreground text-small">{note}</span>
				</div>
				{!reading && (
					// The label is the 44px tap target; the native picker opens from it on any device.
					<label className="inline-flex h-11 shrink-0 cursor-pointer items-center px-g8 text-body underline md:h-8">
						{hex ? 'Change' : 'Set'}
						<input
							type="color"
							aria-label={`${hex ? 'Change' : 'Set'} document color`}
							className="sr-only"
							// Never disabled or remounted: an open picker would lose its input.
							value={color || '#000000'}
							onChange={(e) => pickColor(e.target.value)}
						/>
					</label>
				)}
			</div>
		);
	}

	const groups: MenuGroup[] = [
		{
			items: [
				...(hasSite
					? [
							{
								label: co.fetchError && !co.logoSupplied ? 'Retry' : 'Refresh details',
								icon: RefreshCwIcon,
								onSelect: () => void refresh(),
							},
						]
					: !suggestions && editing !== 'website'
						? [
								{
									label: 'Find logo and details',
									icon: SearchIcon,
									onSelect: () => void find(),
								},
							]
						: []),
				...(editing === 'website'
					? []
					: [
							{
								label: hasSite ? 'Change website' : 'Add website',
								icon: GlobeIcon,
								onSelect: () => setEditing('website'),
							},
						]),
			],
		},
		{
			heading: co.logoSupplied ? 'Logo · yours' : 'Logo',
			info: co.logoSupplied ? 'You supplied this logo. Refresh never replaces it.' : undefined,
			items: [
				{
					label: co.logoUrl ? 'Upload a different logo' : 'Upload logo',
					icon: UploadIcon,
					// Synchronous on purpose: browsers only allow the picker inside the user gesture.
					gesture: true,
					onSelect: uploadLogo,
				},
				{ label: 'Paste image URL', icon: LinkIcon, onSelect: () => setPasting(true) },
				...(co.logoSupplied
					? [
							{
								label: 'Remove logo',
								icon: Trash2Icon,
								destructive: true,
								onSelect: removeLogo,
							},
						]
					: []),
			],
		},
	]
		// While a change is in flight every item shows as unavailable, not as a silent no-op.
		.map((g) => ({ ...g, items: g.items.map((item) => ({ ...item, disabled: busy })) }))
		.filter((g) => g.items.length > 0);

	return (
		<section
			aria-label="Company"
			className={
				bare
					? 'grid grid-cols-[minmax(0,1fr)] gap-g13'
					: 'mb-g21 grid grid-cols-[minmax(0,1fr)] gap-g13 rounded-md border p-g13'
			}
		>
			<input
				ref={fileInput}
				type="file"
				hidden
				accept={LOGO_TYPES}
				onChange={(e) => {
					const f = e.target.files?.[0];
					e.target.value = '';
					if (f) upload(f);
				}}
			/>
			<div className="flex items-center gap-g13">
				{co.logoUrl ? (
					<CompanyLogo name={co.name} logoUrl={co.logoUrl} size="lg" />
				) : (
					<button
						type="button"
						aria-label="Upload logo"
						disabled={busy}
						onClick={uploadLogo}
						className="relative grid size-11 shrink-0 place-items-center rounded-md border border-muted-foreground border-dashed text-muted-foreground"
					>
						<span aria-hidden className="text-small font-bold">
							{initials(co.name)}
						</span>
						<span
							aria-hidden
							className="absolute -right-1 -bottom-1 grid size-4 place-items-center rounded-full bg-primary text-primary-foreground"
						>
							<PlusIcon className="size-3" />
						</span>
					</button>
				)}
				<div className="min-w-0 flex-1">
					<b className="block truncate font-semibold">{co.name}</b>
					{co.website && (
						<div className="flex items-center text-muted-foreground text-small">
							{isWebUrl(co.website) ? (
								<a
									href={co.website}
									target="_blank"
									rel="noopener noreferrer"
									className="inline-flex min-w-0 items-center gap-g5 underline"
								>
									<span className="truncate">{co.website}</span>
									<ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
								</a>
							) : (
								<span className="truncate">{co.website}</span>
							)}
							{co.websiteSource && (
								<InfoTip label="About this website">{SOURCE_NOTE[co.websiteSource]}</InfoTip>
							)}
							{edited.has('website') && <EditDot text={COMPANY_EDIT} />}
						</div>
					)}
				</div>
				<ActionMenu label={`Actions for ${co.name}`} title={co.name} groups={groups} />
			</div>
			{fetchProblem && (
				<p className="flex flex-wrap items-center gap-x-g8 text-warn text-small">
					<AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
					{aiMsg ? (
						<a href="/settings/ai" className="underline">
							{aiMsg.text}
						</a>
					) : (
						<>
							<span>
								{/* The server stores one error for a block, a timeout or a bad answer. */}
								{co.fetchError ? `Couldn't fetch from ${host ?? 'their site'}` : FETCH_FAILED}
							</span>
							<span className="flex basis-full items-center gap-g8 sm:basis-auto">
								<button
									type="button"
									className="inline-flex h-11 items-center underline md:h-9"
									disabled={busy}
									onClick={uploadLogo}
								>
									Upload
								</button>
								<span aria-hidden>·</span>
								<button
									type="button"
									className="inline-flex h-11 items-center underline md:h-9"
									disabled={busy}
									onClick={() => setPasting(true)}
								>
									Paste URL
								</button>
								<InfoTip label="About fetch problems">
									The site refused the app's request or didn't answer in time. Some sites refuse
									automated requests, and the app won't pretend to be a browser, so add the logo
									yourself.
								</InfoTip>
							</span>
						</>
					)}
				</p>
			)}
			{pasting && (
				<form
					className="grid gap-g8"
					onSubmit={(e) => {
						e.preventDefault();
						const v = String(new FormData(e.currentTarget).get('logoUrl') ?? '').trim();
						if (v) pasteUrl(v);
					}}
				>
					<Label htmlFor="cc-logo-url">Image URL</Label>
					<Input
						id="cc-logo-url"
						name="logoUrl"
						type="url"
						maxLength={2000}
						className="h-11 md:h-9"
						autoFocus
					/>
					<div className="flex gap-g8">
						<Button type="submit" className={btn} disabled={busy}>
							Use this image
						</Button>
						<Button
							type="button"
							variant="ghost"
							className={btn}
							onClick={() => {
								setPasting(false);
								setLogoError('');
							}}
						>
							Cancel
						</Button>
					</div>
					{logoError && (
						<p role="alert" className="text-body text-destructive">
							{logoError}
						</p>
					)}
				</form>
			)}
			{suggestions && suggestions.length > 0 && (
				<ul className="grid gap-g8">
					{suggestions.map((s) => (
						<li key={s.website}>
							<Button
								variant="outline"
								className="h-auto min-h-11 w-full justify-start whitespace-normal text-left"
								disabled={busy}
								onClick={() => void patch({ website: s.website })}
							>
								Use {s.website}: {s.evidence}
							</Button>
						</li>
					))}
					<li>
						<Button variant="ghost" className={btn} onClick={() => setEditing('website')}>
							Enter a different website
						</Button>
					</li>
				</ul>
			)}
			{editing === 'website' && editForm('website', 'Website', co.website)}
			{row('size', 'Size', co.size)}
			{row('industry', 'Industry', co.industry)}
			{row('description', 'About', co.description)}
			{docColorRow()}
			{(error || (!pasting && logoError)) && (
				<p role="alert" className="text-body text-destructive">
					{error || logoError}
				</p>
			)}
		</section>
	);
}
