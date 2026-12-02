import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { getGoogleStatus } from '@/lib/shared-read';

/**
 * `Reconnect Google` at the top of every page (approved mockup): shown only when Google stopped
 * accepting the connection. The status is read once per page load; the server answers it without
 * waiting on Ollama.
 */
export function ReconnectBanner() {
	const [needed, setNeeded] = useState(false);
	useEffect(() => {
		getGoogleStatus().then(
			(s) => setNeeded(s.needsReconnect === true),
			() => {},
		);
	}, []);
	if (!needed) return null;
	return (
		<div className="px-g21 pt-g21 md:px-g21">
			<div
				role="alert"
				className="flex flex-wrap items-center gap-x-g21 gap-y-g8 rounded-xl border border-destructive/35 bg-destructive/10 px-g21 py-g13"
			>
				<p className="min-w-0 flex-[1_1_220px] text-body">
					<b className="text-destructive">Google stopped accepting this connection.</b> Gmail and
					Calendar features are paused until you reconnect.
				</p>
				<Button asChild className="h-11 md:h-9">
					<Link to="/settings/google">Reconnect Google</Link>
				</Button>
			</div>
		</div>
	);
}
