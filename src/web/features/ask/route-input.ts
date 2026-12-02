/** Where the header box sends what you typed: the paste dialog, or the chat. */
export function routeInput(text: string): 'paste' | 'ask' {
	const t = text.trim();
	if (/https?:\/\/\S/i.test(t) || /[\r\n]/.test(t) || t.length > 300) return 'paste';
	return 'ask';
}
