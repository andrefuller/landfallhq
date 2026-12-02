import { LazyMotion } from 'motion/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { applyCspNonce } from './lib/csp-nonce';
import { watchForNewVersion } from './lib/new-version';
import { ThemeProvider } from './lib/theme';
import { AppRoutes } from './routes';
import './styles.css';

const loadMotion = () => import('./lib/motion-features').then((m) => m.default);

applyCspNonce();
watchForNewVersion();

const root = document.getElementById('root');
if (!root) throw new Error('missing #root');

createRoot(root).render(
	<StrictMode>
		<LazyMotion features={loadMotion} strict>
			<ThemeProvider>
				<BrowserRouter>
					<AppRoutes />
				</BrowserRouter>
			</ThemeProvider>
		</LazyMotion>
	</StrictMode>,
);
