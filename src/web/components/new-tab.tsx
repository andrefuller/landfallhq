/** Read after a link that opens in a new tab (`target="_blank"`), so screen readers say so. */
export function NewTabNote() {
	return (
		<>
			{' '}
			<span className="sr-only">(opens in a new tab)</span>
		</>
	);
}
