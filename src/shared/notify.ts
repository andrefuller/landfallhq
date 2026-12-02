import { z } from 'zod';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** Phone reminders over ntfy (M4b). The access token is the `ntfy_token` secret. */
export const notifySettings = z.object({
	topic: z
		.string()
		.regex(/^[A-Za-z0-9_-]{0,64}$/)
		.default(''),
	interviews: z.boolean().default(true),
	dolShortfall: z.boolean().default(true),
	eveningTime: clock.default('19:00'),
	/** Minutes before an interview; 0 means off. */
	leadMinutes: z.number().int().min(0).max(1440).default(60),
	/** 0 = Sunday, like Date.getDay. */
	dolDay: z.number().int().min(0).max(6).default(4),
	dolTime: clock.default('18:00'),
});
export type NotifySettings = z.infer<typeof notifySettings>;

/** Nightly backup and export (M4b). */
export const dataSettings = z.object({
	backupTime: clock.default('03:00'),
	keepDays: z.number().int().min(1).max(365).default(14),
});
export type DataSettings = z.infer<typeof dataSettings>;
