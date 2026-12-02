const webLink = (s: string) => {
	try {
		return /^https?:$/.test(new URL(s).protocol);
	} catch {
		return false;
	}
};

/**
 * What a share sent us, for the paste flow: the shared link, else the first link in the shared
 * text (Android often sends it there), else the text itself.
 */
export function sharedInput(params: URLSearchParams): string {
	const url = params.get('url')?.trim() ?? '';
	if (webLink(url)) return url;
	const text = params.get('text')?.trim() ?? '';
	const found = text.match(/https?:\/\/\S+/)?.[0];
	if (found && webLink(found)) return found;
	return text;
}
