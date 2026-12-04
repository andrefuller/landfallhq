import { useEffect, useState } from 'react';
import { Field } from '@/components/form';
import { SectionCard } from '@/components/section-card';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { emailTypo } from '@/lib/email-typo';
import { pulseClass } from '@/lib/fold';
import { getSettings } from '@/lib/settings';
import type { ContactDetails } from '../../../shared/api';

const FIELDS: { key: keyof ContactDetails; label: string; type?: string }[] = [
	{ key: 'firstName', label: 'First name' },
	{ key: 'lastName', label: 'Last name' },
	{ key: 'name', label: 'Name' },
	{ key: 'location', label: 'Location' },
	{ key: 'email', label: 'Email', type: 'email' },
	{ key: 'phone', label: 'Phone', type: 'tel' },
	{ key: 'website', label: 'Website text' },
	{ key: 'websiteUrl', label: 'Website URL', type: 'url' },
	{ key: 'linkedin', label: 'LinkedIn text' },
	{ key: 'linkedinUrl', label: 'LinkedIn URL', type: 'url' },
	{ key: 'github', label: 'GitHub text' },
	{ key: 'githubUrl', label: 'GitHub URL', type: 'url' },
];

/** The contact line printed at the top of the resume PDF. Saved in settings. */
export function ContactCard() {
	const [contact, setContact] = useState<ContactDetails | null>(null);
	const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
	const [error, setError] = useState('');
	const [loads, setLoads] = useState(0);

	useEffect(() => {
		// `loads` changes on Retry, which loads them again.
		void loads;
		let alive = true;
		setError('');
		getSettings().then(
			(s) => alive && setContact(s.contact),
			() => alive && setError("Couldn't load contact details."),
		);
		return () => {
			alive = false;
		};
	}, [loads]);

	if (!contact)
		return error ? (
			<div className="flex flex-wrap items-center gap-g13">
				<p role="alert" className="text-body text-destructive">
					{error}
				</p>
				<Button
					type="button"
					variant="outline"
					className="h-11 md:h-9"
					aria-label="Retry contact details"
					onClick={() => setLoads((n) => n + 1)}
				>
					Retry
				</Button>
			</div>
		) : null;

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setError('');
		setState('saving');
		try {
			// The whole object: a partial `contact` would reset the other fields to their defaults.
			await api.send('PUT', '/api/settings', { contact });
			setState('saved');
		} catch {
			setError("Couldn't save contact details.");
			setState('idle');
		}
	}

	return (
		<SectionCard
			title="Contact details"
			info="Printed at the top of your tailored resume PDF. Your first and last name also greet you on Today, go on the WS 5, and let mail reading tell your messages from other people's."
			infoLabel="What Contact details are used for"
		>
			<form onSubmit={save} className="grid gap-g13 p-g21 sm:grid-cols-2">
				{FIELDS.map(({ key, label, type }) => {
					const typo = key === 'email' ? emailTypo(contact.email ?? '') : null;
					return (
						<div key={key} className="grid gap-g5">
							<Field
								label={label}
								id={`contact-${key}`}
								type={type}
								value={contact[key] ?? ''}
								onChange={(e) => {
									setContact({ ...contact, [key]: e.target.value });
									setState('idle');
								}}
							/>
							{/* Printed on every tailored PDF, so a typo here costs replies. */}
							{typo && (
								<button
									type="button"
									className="min-h-11 text-left text-body text-muted-foreground underline md:min-h-0"
									onClick={() => {
										setContact({ ...contact, email: typo });
										setState('idle');
									}}
								>
									Did you mean {typo}?
								</button>
							)}
						</div>
					);
				})}
				<div className="flex items-center gap-g13 sm:col-span-2">
					<Button type="submit" className="h-11 md:h-9" disabled={state === 'saving'}>
						{state === 'saving' ? 'Saving…' : 'Save'}
					</Button>
					{/* Always there, so screen readers hear it; it flashes as Saved appears. */}
					<span
						role="status"
						data-pulse={state === 'saved' ? 'ok' : undefined}
						className={`rounded-md text-muted-foreground text-body ${state === 'saved' ? `px-g5 ${pulseClass}` : ''}`}
					>
						{state === 'saved' ? 'Saved' : ''}
					</span>
					{error && (
						<p role="alert" className="text-body text-destructive">
							{error}
						</p>
					)}
				</div>
			</form>
		</SectionCard>
	);
}
