import { Tip } from './tip';

export const FACT_EDIT = "Your edit. Imports won't change it.";
export const COMPANY_EDIT = "Your edit. Refresh won't change it.";

export function EditDot({ text }: { text: string }) {
	return (
		<Tip content={text}>
			<button
				type="button"
				aria-label={text}
				className="inline-flex size-11 shrink-0 items-center justify-center md:size-4"
			>
				<span className="size-1.5 rounded-full bg-primary" />
			</button>
		</Tip>
	);
}
