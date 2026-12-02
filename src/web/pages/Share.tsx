import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { PasteDialog } from '../features/paste/PasteDialog';
import { sharedInput } from '../features/share/shared-input';

/** The share target (the iPhone Shortcut, or Android's share menu): open the paste flow with what was shared. */
export function Share() {
	const [params] = useSearchParams();
	const navigate = useNavigate();
	const input = sharedInput(params);
	if (!input) return <Navigate to="/" replace />;
	return (
		<PasteDialog
			open
			initial={input}
			onOpenChange={(open) => {
				if (!open) navigate('/', { replace: true });
			}}
		/>
	);
}
