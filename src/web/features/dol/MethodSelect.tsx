import { selectCls } from '@/components/form';
import { WS5_METHODS } from '../../../shared/api-values';
import { methodsFor, type Ws5Section } from '../../../shared/ws5';

/**
 * The method of contact, from the methods `section` allows (an interview only its real ones).
 * A blank or unlisted value shows "Choose…" and, when `required`, stops the form until one is picked:
 * the certification won't take it blank.
 */
export function MethodSelect({
	id,
	name,
	section,
	value,
	defaultValue,
	onChange,
	required = true,
	disabled,
}: {
	id: string;
	name?: string;
	section?: Ws5Section;
	value?: string;
	defaultValue?: string;
	onChange?: (method: string) => void;
	required?: boolean;
	disabled?: boolean;
}) {
	const methods = section ? methodsFor(section) : WS5_METHODS;
	const allowed = (m: string | undefined) => (m && methods.includes(m) ? m : '');
	return (
		<select
			id={id}
			name={name}
			className={selectCls}
			required={required}
			disabled={disabled}
			{...(onChange
				? { value: allowed(value), onChange: (e) => onChange(e.target.value) }
				: { defaultValue: allowed(defaultValue) })}
		>
			<option value="" disabled>
				Choose…
			</option>
			{methods.map((m) => (
				<option key={m} value={m}>
					{m}
				</option>
			))}
		</select>
	);
}
