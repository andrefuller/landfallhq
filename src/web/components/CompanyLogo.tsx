import { useState } from 'react';

export const initials = (name: string) =>
	name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w.charAt(0).toUpperCase())
		.join('');

/** The company logo, or its initials in a tile. Decorative: the name is always shown beside it. */
export function CompanyLogo({
	name,
	logoUrl,
	size = 'sm',
}: {
	name: string;
	logoUrl: string | null;
	size?: 'sm' | 'md' | 'lg';
}) {
	const [failed, setFailed] = useState<string | null>(null);
	const box = size === 'lg' ? 'size-11' : size === 'md' ? 'size-10' : 'size-7';
	if (logoUrl && failed !== logoUrl)
		return (
			<img
				src={logoUrl}
				alt=""
				loading="lazy"
				onError={() => setFailed(logoUrl)}
				className={`${box} shrink-0 rounded-md bg-border object-contain`}
			/>
		);
	return (
		<span
			aria-hidden
			className={`grid ${box} shrink-0 place-items-center rounded-md bg-border text-small font-bold`}
		>
			{initials(name)}
		</span>
	);
}
