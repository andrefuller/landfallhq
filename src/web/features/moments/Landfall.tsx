import { m } from 'motion/react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/lib/api';
import type { WrapUp, WrapUpResponse } from '../../../shared/api';
import { WrapUpList } from '../wrapup/WrapUpList';
import { useBeats } from './useBeats';
import { markOnce, seenOnce } from './useOnce';

/**
 * The timing: the words and the list fade in at 2.05 s, as
 * the flag unfurls; the flag settles at about 2.55 s.
 */
export const LANDFALL_MS = { words: 2050, end: 2600 } as const;

const ease = 'easeOut' as const;
type Curve = [number, number, number, number];
const settle: Curve = [0.16, 1, 0.3, 1];
const soft: Curve = [0.33, 0, 0.2, 1];

/** A fixed pseudo-random sequence, so the sea is drawn the same every time. */
function seeded(seed: number) {
	let s = seed;
	return () => {
		s = (s * 16807) % 2147483647;
		return s / 2147483647;
	};
}

/** Wave lines that thin and tighten toward the horizon, and the sun's glitter path under it. */
const { WAVES, GLINT } = (() => {
	const r = seeded(7);
	const waves: { d: string; w: number; o: number }[] = [];
	for (let i = 0; i < 11; i++) {
		const y = 134.5 + 2.4 * i + 0.42 * i * i;
		const n = 3 + Math.floor(r() * 3);
		for (let j = 0; j < n; j++) {
			const len = 8 + i * 2.6 + r() * 14;
			const x = r() * 360;
			// The shore covers these.
			if (x > 196 && x < 300 && y > 150) continue;
			waves.push({
				d: `M${x.toFixed(1)} ${y.toFixed(1)}h${len.toFixed(1)}`,
				w: 0.5 + i * 0.09,
				o: 0.32 - i * 0.018,
			});
		}
	}
	const glint: { x: number; y: number; w: number; h: number; o: number }[] = [];
	for (let i = 0; i < 9; i++) {
		const y = 134.5 + 2.2 * i + 0.3 * i * i;
		const w = 26 - i * 1.4 + r() * 6;
		glint.push({ x: 246 - w / 2 + (r() - 0.5) * 5, y, w, h: 1.1 + i * 0.08, o: 0.62 - i * 0.055 });
	}
	return { WAVES: waves, GLINT: glint };
})();

/** Lit cloud streaks, brighter near the sun. */
const CLOUDS = [
	['M24 64Q60 60.2 112 63Q70 65.6 24 64Z', 0.34],
	['M58 69.5Q78 67.6 98 69.2Q80 70.8 58 69.5Z', 0.22],
	['M146 51Q176 48.4 206 50.6Q178 52.6 146 51Z', 0.24],
	['M258 84Q300 79.6 338 83Q298 87 258 84Z', 0.5],
	['M282 90Q304 88 326 89.6Q306 91.6 282 90Z', 0.34],
	['M210 99.5Q228 97.6 246 99Q230 100.8 210 99.5Z', 0.42],
] as const;

const PAPER = '#F1F5F9';
const PAPER_SHADE = '#C9D6E2';

/**
 * The scene: the dusk sea; the sky brightens, the sun comes up behind a far headland, the shore
 * rises from the water, and the planted l is built on it: the pole grows, the foot runs along
 * the ground, the flag unfurls. Decorative; the words carry the meaning.
 */
function Scene({ playing, skipped }: { playing: boolean; skipped: boolean }) {
	const id = useId();
	const ref = (name: string) => `${id}-${name}`;
	const t = (delay: number, duration: number, curve: Curve = settle) =>
		playing ? { delay, duration, ease: curve } : { duration: 0 };
	const from = <T,>(start: T) => (playing ? start : false);
	const dawn = {
		initial: from({ opacity: 0 }),
		animate: { opacity: 1 },
		transition: t(0.3, 2.2, soft),
	};
	const box = (originX: number, originY: number) =>
		({ transformBox: 'fill-box', originX, originY }) as const;
	return (
		<svg
			// A skip remounts it at the end state: it snaps there rather than finishing the moves.
			key={String(skipped)}
			viewBox="0 0 360 200"
			preserveAspectRatio="xMidYMax slice"
			aria-hidden="true"
			className="block h-44 w-full sm:h-52"
		>
			<defs>
				{/* Tailwind sees these classes as written here, so the colors stay literal. */}
				<linearGradient id={ref('sky')} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" className="[stop-color:#1D4A73] dark:[stop-color:#091221]" />
					<stop offset=".55" className="[stop-color:#3A6E99] dark:[stop-color:#16314D]" />
					<stop offset=".88" className="[stop-color:#6A9CC2] dark:[stop-color:#2C5A80]" />
					<stop offset="1" className="[stop-color:#82B1D2] dark:[stop-color:#3B7099]" />
				</linearGradient>
				<linearGradient id={ref('dawn')} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" className="[stop-color:#4F8FC4] dark:[stop-color:#173A63]" />
					<stop offset=".45" className="[stop-color:#8CC0E3] dark:[stop-color:#3F78A8]" />
					<stop offset=".75" className="[stop-color:#CFE6F2] dark:[stop-color:#9CC3DD]" />
					<stop offset="1" className="[stop-color:#FFE1B3] dark:[stop-color:#F6D2A2]" />
				</linearGradient>
				<linearGradient id={ref('sea')} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" className="[stop-color:#1D3A52] dark:[stop-color:#0E1822]" />
					<stop offset=".35" className="[stop-color:#16303F] dark:[stop-color:#0A1018]" />
					<stop offset="1" className="[stop-color:#0E1C28] dark:[stop-color:#05080C]" />
				</linearGradient>
				<linearGradient id={ref('seaDawn')} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" className="[stop-color:#4D7F9F] dark:[stop-color:#36607F]" />
					<stop offset=".4" className="[stop-color:#2D5876] dark:[stop-color:#1D3A52]" />
					<stop offset="1" className="[stop-color:#1A3448] dark:[stop-color:#0E1C28]" />
				</linearGradient>
				<radialGradient id={ref('halo')}>
					<stop offset="0" stopColor="#FFE1B3" stopOpacity=".7" />
					<stop offset=".35" stopColor="#FFD39A" stopOpacity=".28" />
					<stop offset="1" stopColor="#FFE1B3" stopOpacity="0" />
				</radialGradient>
				<linearGradient id={ref('land')} x1="0" y1="0" x2="0" y2="1">
					<stop offset="0" className="[stop-color:#23493B] dark:[stop-color:#15322A]" />
					<stop offset="1" className="[stop-color:#173328] dark:[stop-color:#0C1F18]" />
				</linearGradient>
				<clipPath id={ref('above')}>
					<rect width="360" height="132.4" />
				</clipPath>
			</defs>
			<rect width="360" height="132" fill={`url(#${ref('sky')})`} />
			<m.rect width="360" height="132" fill={`url(#${ref('dawn')})`} {...dawn} />
			<m.g className="fill-[#FFE9C9] dark:fill-[#F6D2A2]" {...dawn}>
				{CLOUDS.map(([d, o]) => (
					<path key={d} d={d} opacity={o} />
				))}
			</m.g>
			<m.ellipse
				cx="246"
				cy="130"
				rx="120"
				ry="52"
				fill={`url(#${ref('halo')})`}
				initial={from({ opacity: 0 })}
				animate={{ opacity: 1 }}
				transition={t(1.1, 1.5, soft)}
			/>
			{/* The sun rises behind the horizon: a crisp disc in a warm ring. */}
			<g clipPath={`url(#${ref('above')})`}>
				<m.g
					initial={from({ opacity: 0, y: 34 })}
					animate={{ opacity: 1, y: -4 }}
					transition={t(0.5, 2.1)}
				>
					<circle cx="246" cy="132" r="19" fill="#FFD9A0" opacity=".45" />
					<circle cx="246" cy="132" r="13" fill="#FFF1D6" />
				</m.g>
			</g>
			<m.g
				initial={from({ opacity: 0, y: 10 })}
				animate={{ opacity: 1, y: 0 }}
				transition={t(0.6, 1.2)}
			>
				<path
					d="M226 132Q244 124 262 123Q276 117 292 119Q306 121 318 116Q334 113 348 118L360 116V132Z"
					className="fill-[#7E9FB3] dark:fill-[#4D7088]"
				/>
				<path
					d="M276 132Q294 126 312 127Q328 124 344 126L360 124V132Z"
					className="fill-[#55788A] dark:fill-[#30505F]"
				/>
				<path
					d="M150 132Q160 128.6 172 129Q182 129.4 190 132Z"
					opacity=".85"
					className="fill-[#7E9FB3] dark:fill-[#4D7088]"
				/>
			</m.g>
			<rect y="132" width="360" height="68" fill={`url(#${ref('sea')})`} />
			<m.rect y="132" width="360" height="68" fill={`url(#${ref('seaDawn')})`} {...dawn} />
			<rect y="131.6" width="360" height="1.2" fill="#FFE9C9" opacity=".45" />
			<m.g
				fill="none"
				strokeLinecap="round"
				className="stroke-[#D6ECF7] dark:stroke-[#9CC3DD]"
				{...dawn}
			>
				{WAVES.map((w) => (
					<path key={w.d} d={w.d} strokeWidth={w.w} strokeOpacity={w.o} />
				))}
			</m.g>
			<m.g
				fill="#FFE6BD"
				style={box(0.5, 0.5)}
				initial={from({ opacity: 0, scaleX: 0.4 })}
				animate={{ opacity: 1, scaleX: 1 }}
				transition={t(1.3, 1.2, soft)}
			>
				{GLINT.map((g) => (
					<rect key={g.y} x={g.x} y={g.y} width={g.w} height={g.h} rx=".6" opacity={g.o} />
				))}
			</m.g>
			{/* The shore, with the planted l on it, rises from the water. */}
			<m.g initial={from({ y: 64 })} animate={{ y: 0 }} transition={t(0.7, 1.1)}>
				<path
					d="M-20 200V141Q24 134 80 136Q130 137 168 142Q190 146 206 200Z"
					className="fill-[#33604F] dark:fill-[#1F4235]"
				/>
				<path
					d="M-20 200V151Q20 145.5 66 145H150Q200 145 238 164Q262 176 276 200Z"
					fill={`url(#${ref('land')})`}
				/>
				{/* The cliff face toward the sea, in shade, and the lit top edge. */}
				<path
					d="M196 150Q222 157 238 164Q262 176 276 200H244Q236 178 214 160Q206 154 196 150Z"
					className="fill-[#173328] dark:fill-[#0C1F18]"
				/>
				<path
					d="M-20 151Q20 145.5 66 145H150Q200 145 238 164"
					fill="none"
					strokeWidth="1.4"
					className="stroke-[#4E8A6C] dark:stroke-[#2F6149]"
				/>
				{/* Foam where the shore meets the water, and rocks off the point. */}
				<path
					d="M244 166Q266 177 280 194"
					fill="none"
					stroke="#E6F4FB"
					strokeOpacity=".5"
					strokeWidth="1.2"
					strokeDasharray="6 3 2 3"
				/>
				<path
					d="M286 197l4-5h5l3 5zM302 194l2.4-3h3l2 3z"
					className="fill-[#132A36] dark:fill-[#081620]"
				/>
				<path d="M283 197.5h17M300 194.5h12" stroke="#E6F4FB" strokeOpacity=".4" strokeWidth=".8" />
				{/* The planted l, on the word's grid (docs/brand/lockup-horizontal.svg). */}
				<g transform="translate(78 145) scale(.74)">
					{/* Its shadow, cast away from the sun along the ground. */}
					<m.path
						d="M7.92 .6H21.42L-52 5.4Q-64 6.2-66 5Z"
						fill="#06140F"
						opacity=".28"
						style={box(1, 0.5)}
						initial={from({ scaleX: 0, opacity: 0 })}
						animate={{ scaleX: 1, opacity: 0.28 }}
						transition={t(1.55, 0.7)}
					/>
					<m.g
						style={box(0.5, 1)}
						initial={from({ scaleY: 0 })}
						animate={{ scaleY: 1 }}
						transition={t(1.45, 0.5)}
					>
						<rect x="7.92" y="-104" width="13.5" height="104" fill={PAPER} />
						<rect x="7.92" y="-104" width="3.4" height="104" fill={PAPER_SHADE} />
					</m.g>
					<m.g
						style={box(0, 0.5)}
						initial={from({ scaleX: 0 })}
						animate={{ scaleX: 1 }}
						transition={t(1.7, 0.4)}
					>
						<rect x="7.92" y="-13.5" width="66.15" height="13.5" fill={PAPER} />
						<rect x="7.92" y="-3.4" width="66.15" height="3.4" fill={PAPER_SHADE} />
					</m.g>
					{/* The flag unfurls from the pole once, with a fold in its lower tail. */}
					<m.g
						data-part="flag"
						style={box(0, 0.5)}
						initial={from({ scaleX: 0, skewY: 14, opacity: 0 })}
						animate={{ scaleX: 1, skewY: 0, opacity: 1 }}
						transition={{ ...t(1.95, 0.6), opacity: t(1.95, 0.15) }}
					>
						<path fill="#7DD3FC" d="M21.42-97.25h35.44l-11.81 11.81 11.81 11.81H21.42z" />
						<path fill="#38BDF8" d="M21.42-85.44H45.05L56.86-73.63H21.42z" />
					</m.g>
				</g>
			</m.g>
		</svg>
	);
}

/**
 * Landfall (spec §4.4, option A): a sheet rises with the scene, then "Landfall", "You accepted
 * {title} at {company}", the wrap-up list, **Wrap up** and **Not now**. It plays once per accepted
 * job on this device (`accept:{jobId}`); opened again, it rests on the end state. A tap on the
 * scene or the first Escape skips to the end; the next Escape closes it.
 */
export function Landfall({
	job,
	onClose,
}: {
	job: { id: number; title: string; company: string };
	onClose: () => void;
}) {
	const key = `accept:${job.id}`;
	// Read once: marking it below must not stop this showing from playing.
	const [play] = useState(() => !seenOnce(key));
	useEffect(() => {
		markOnce(key);
	}, [key]);

	// Not sent to the app's Announcer: this modal hides it. The focused title and the description
	// carry the result, read once (spec §5).
	const line = `You accepted ${job.title} at ${job.company}`;

	const [item, setItem] = useState<WrapUp | null | 'error' | 'loading'>('loading');
	useEffect(() => {
		api.get<WrapUpResponse>('/api/wrapup').then(
			(r) => setItem(r.items?.find((i) => i.job.id === job.id) ?? null),
			() => setItem('error'),
		);
	}, [job.id]);

	const { playing, skipped, at, skip } = useBeats(
		play,
		{ words: LANDFALL_MS.words },
		LANDFALL_MS.end,
	);
	const words = at('words');
	const fade = {
		initial: playing ? { opacity: 0, y: 6 } : false,
		animate: { opacity: words ? 1 : 0, y: words ? 0 : 6 },
		transition: skipped ? { duration: 0 } : { duration: 0.25, ease },
	} as const;

	const heading = useRef<HTMLHeadingElement>(null);
	const listId = useId();
	const notNow = (
		<Button type="button" variant="outline" className="h-11 md:h-9" onClick={onClose}>
			Not now
		</Button>
	);

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent
				showCloseButton={false}
				data-moment={playing ? 'playing' : 'done'}
				onOpenAutoFocus={(e) => {
					e.preventDefault();
					heading.current?.focus();
				}}
				className="max-h-[calc(100dvh-1rem)] gap-0 overflow-y-auto p-0 max-sm:top-auto max-sm:bottom-2 max-sm:translate-y-0 sm:max-w-md"
			>
				{/* biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: a tap skips the scene; Escape does the same from the keyboard */}
				<div data-testid="landfall-scene" onClick={() => playing && skip()}>
					<Scene playing={playing} skipped={skipped} />
				</div>
				<div className="grid gap-g13 px-g21 pt-g13 pb-g21">
					<m.div {...fade}>
						<DialogTitle
							ref={heading}
							tabIndex={-1}
							className="font-normal text-muted-foreground text-small outline-none"
						>
							Landfall
						</DialogTitle>
						<DialogDescription className="mt-g3 font-bold text-foreground text-body leading-snug">
							{line}
						</DialogDescription>
					</m.div>
					<m.div {...fade} inert={!words} className="grid gap-g5">
						{item !== 'loading' && item !== 'error' && item !== null ? (
							<>
								<p id={listId} className="text-muted-foreground text-small">
									To wrap up your search
								</p>
								<WrapUpList item={item} labelledBy={listId} aside={notNow} />
							</>
						) : (
							<>
								{item === 'error' && (
									<p role="alert" className="text-body text-destructive">
										Couldn't load the wrap-up list. It waits on Today.
									</p>
								)}
								<div className="mt-g8">{notNow}</div>
							</>
						)}
					</m.div>
				</div>
			</DialogContent>
		</Dialog>
	);
}
