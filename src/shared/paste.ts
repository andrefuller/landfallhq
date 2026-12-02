const THREAD_SIGNALS = [
	/^(hi|hey|hello|dear)\b/im,
	/^(best|thanks|cheers|regards|thank you)[,!.]?$/im,
	/wrote:$/im,
	/^(from|sent|to|subject):/im,
	/view message/i,
	/would you be open to/i,
];
const JOB_SIGNALS = [
	/^(responsibilities|requirements|qualifications|what you'll do|about the role|benefits|nice to have)\b/im,
	/apply now/i,
];

/** A single http(s) link: no spaces, and a URL with an http or https scheme. */
export const isHttpUrl = (s: string) => {
	if (/\s/.test(s)) return false;
	try {
		return /^https?:$/.test(new URL(s).protocol);
	} catch {
		return false;
	}
};

/** What a paste most likely is, by counting signals (code, not an AI call). Ties go to job. */
export function classifyPaste(text: string): 'job' | 'thread' {
	const t = text.trim();
	if (isHttpUrl(t)) return 'job';
	const count = (signals: RegExp[]) => signals.filter((re) => re.test(t)).length;
	return count(THREAD_SIGNALS) > count(JOB_SIGNALS) ? 'thread' : 'job';
}
