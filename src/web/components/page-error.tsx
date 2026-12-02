import { Component, type ReactNode } from 'react';
import { reloadPending } from '@/lib/new-version';
import { LoadError, Loading } from './load-error';

/**
 * Around the pages: one that fails to load (its code gone after a rebuild, say) shows Loading…
 * while the reload for the new build runs, else "Couldn't load this page" with Try again, in
 * place of a blank app.
 */
export class PageError extends Component<{ children: ReactNode }, { failed: boolean }> {
	state = { failed: false };

	static getDerivedStateFromError() {
		return { failed: true };
	}

	render() {
		if (!this.state.failed) return this.props.children;
		if (reloadPending()) return <Loading />;
		return <LoadError what="this page" onRetry={() => window.location.reload()} />;
	}
}
