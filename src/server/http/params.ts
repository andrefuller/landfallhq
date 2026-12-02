/** Path id: digits only, else null (callers answer 404). */
export const idOf = (raw: string | undefined) =>
	raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : null;
export const notFound = { error: 'not_found' } as const;
export const badRequest = { error: 'bad_request' } as const;
