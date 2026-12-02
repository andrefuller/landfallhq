/** Turns a self-contained HTML document into a PDF (spec M3 §8). Gotenberg in Compose; a fake in tests. */
export interface PdfRenderer {
	/** Whether the service answers now (short timeout). */
	available(): Promise<boolean>;
	/** `html` refers to each asset by its bare `name` (relative URLs). Throws when the service fails. */
	render(html: string, assets: { name: string; bytes: Uint8Array }[]): Promise<Uint8Array>;
}
