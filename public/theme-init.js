// Runs before paint (CSP forbids inline scripts) so the saved theme never flashes.
(() => {
	let t = 'dark';
	try {
		t = localStorage.getItem('lf_theme') || 'dark';
	} catch {
		// Storage blocked (Safari with all cookies blocked): keep the default.
	}
	const dark =
		t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
	document.documentElement.classList.toggle('dark', dark);
	// The phone's status bar and Safari's toolbar follow the page colour (theme.tsx keeps it in step).
	document
		.querySelector('meta[name="theme-color"]')
		?.setAttribute('content', dark ? '#0B0F14' : '#F7F8FA');
})();
