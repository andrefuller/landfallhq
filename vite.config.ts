import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [react(), tailwindcss()],
	resolve: { alias: { '@': fileURLToPath(new URL('./src/web', import.meta.url)) } },
	server: { port: 5173, proxy: { '/api': 'http://localhost:8090' } },
	// No inlined data: assets — the CSP only allows fonts/images from 'self'.
	build: { outDir: 'dist/web', emptyOutDir: true, assetsInlineLimit: 0 },
});
