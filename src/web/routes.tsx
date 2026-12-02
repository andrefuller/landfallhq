import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import type { AuthStatus } from '../shared/api';
import { LoadError, Loading } from './components/load-error';
import { PageError } from './components/page-error';
import { AppShell } from './components/shell/AppShell';
import { ApiError, api, SESSION_EXPIRED } from './lib/api';
import { DolGate } from './lib/dol';
import { Login } from './pages/Login';
import { Today } from './pages/Today';

// Today (the landing page) and Login load with the app; every other page loads its own code the
// first time it opens, so a visit doesn't download and parse the whole app first.
const Analytics = lazy(() => import('./pages/Analytics').then((m) => ({ default: m.Analytics })));
const Ask = lazy(() => import('./pages/Ask').then((m) => ({ default: m.Ask })));
const Contacts = lazy(() => import('./pages/Contacts').then((m) => ({ default: m.Contacts })));
const Dol = lazy(() => import('./pages/Dol').then((m) => ({ default: m.Dol })));
const Offers = lazy(() => import('./pages/Offers').then((m) => ({ default: m.Offers })));
const Pipeline = lazy(() => import('./pages/Pipeline').then((m) => ({ default: m.Pipeline })));
const Profile = lazy(() => import('./pages/Profile').then((m) => ({ default: m.Profile })));
const Review = lazy(() => import('./pages/Review').then((m) => ({ default: m.Review })));
const Settings = lazy(() => import('./pages/Settings').then((m) => ({ default: m.Settings })));
const Share = lazy(() => import('./pages/Share').then((m) => ({ default: m.Share })));

function RequireAuth() {
	const location = useLocation();
	// 'login' for a refused session; 'unreachable' when the check itself failed (offline, slow).
	const [status, setStatus] = useState<AuthStatus | 'login' | 'unreachable' | null>(null);
	const check = useCallback(() => {
		setStatus(null);
		api
			.get<AuthStatus>('/api/auth/status')
			.then(setStatus, (e) =>
				setStatus(e instanceof ApiError && e.status === 401 ? 'login' : 'unreachable'),
			);
	}, []);
	useEffect(() => {
		check();
		// Any call refused for an expired session: off to login, which comes back here.
		const expired = () => setStatus('login');
		window.addEventListener(SESSION_EXPIRED, expired);
		return () => window.removeEventListener(SESSION_EXPIRED, expired);
	}, [check]);
	if (status === null)
		return (
			<main className="p-g21">
				<Loading />
			</main>
		);
	if (status === 'unreachable')
		return (
			<main className="p-g21">
				<LoadError what="landfallhq" onRetry={check} />
			</main>
		);
	if (status === 'login' || !status.authenticated) {
		// Remember where you were going, so login can return there (Google's logged-out return).
		const from = location.pathname + location.search + location.hash;
		return <Navigate to="/login" replace state={{ from }} />;
	}
	return (
		<AppShell>
			{/* Inside the shell: its header and tabs stay put while a page's code loads. Keyed by
			    path, so a page that failed doesn't keep the next one from showing. */}
			<PageError key={location.pathname}>
				<Suspense fallback={<Loading />}>
					<Outlet />
				</Suspense>
			</PageError>
		</AppShell>
	);
}

export function AppRoutes() {
	return (
		<Routes>
			<Route path="/login" element={<Login />} />
			<Route element={<RequireAuth />}>
				<Route index element={<Today />} />
				<Route path="review" element={<Review />} />
				<Route path="pipeline" element={<Pipeline />} />
				<Route
					path="dol"
					element={
						<DolGate>
							<Dol />
						</DolGate>
					}
				/>
				<Route path="contacts" element={<Contacts />} />
				<Route path="offers" element={<Offers />} />
				<Route path="analytics" element={<Analytics />} />
				<Route path="share" element={<Share />} />
				<Route path="ask" element={<Ask />} />
				<Route path="ask/:id" element={<Ask />} />
				<Route path="profile" element={<Profile />} />
				<Route path="settings/:section?" element={<Settings />} />
				<Route path="*" element={<Navigate to="/" replace />} />
			</Route>
		</Routes>
	);
}
