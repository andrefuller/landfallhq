import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AskProvider, useAsk } from '../../features/ask/AskProvider';
import { mockRoutes } from '../../test-api';
import { PasteBox } from './PasteBox';

/** Reports each question the box hands to the chat. */
function AskSpy({ onAsk }: { onAsk: (q: string) => void }) {
	const { question } = useAsk();
	useEffect(() => {
		if (question) onAsk(question.text);
	}, [question, onAsk]);
	return null;
}

const mount = (onAsk: (q: string) => void = () => {}) => {
	mockRoutes({});
	render(
		<MemoryRouter>
			<AskProvider>
				<PasteBox />
				<AskSpy onAsk={onAsk} />
			</AskProvider>
		</MemoryRouter>,
	);
	return screen.getByRole('combobox');
};
const options = () => screen.getAllByRole('option');

describe('PasteBox routing', () => {
	it('selects Ask first for a question, and Enter asks and clears the box', async () => {
		const onAsk = vi.fn();
		const box = mount(onAsk);
		await userEvent.type(box, 'compare my two offers');
		expect(options()[0]).toHaveTextContent('Ask "compare my two offers"');
		expect(options()[0]).toHaveAttribute('aria-selected', 'true');
		expect(options()[1]).toHaveTextContent('Read it as a job or thread instead');
		await userEvent.keyboard('{Enter}');
		expect(onAsk).toHaveBeenCalledWith('compare my two offers');
		expect(box).toHaveValue('');
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});

	it('ignores Enter while an IME word is being composed', async () => {
		const onAsk = vi.fn();
		const box = mount(onAsk);
		await userEvent.type(box, 'compare my two offers');
		fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
		// Safari can clear isComposing before that keydown, but still sends keyCode 229.
		fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
		expect(onAsk).not.toHaveBeenCalled();
		expect(box).toHaveValue('compare my two offers');
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
	});

	it('opens the paste dialog on Alt+Enter', async () => {
		const onAsk = vi.fn();
		const box = mount(onAsk);
		await userEvent.type(box, 'compare my two offers');
		await userEvent.keyboard('{Alt>}{Enter}{/Alt}');
		expect(onAsk).not.toHaveBeenCalled();
		expect(await screen.findByRole('dialog')).toBeInTheDocument();
	});

	it('selects the paste choice first for a URL, and arrows reach Ask', async () => {
		const onAsk = vi.fn();
		const box = mount(onAsk);
		await userEvent.type(box, 'is https://acme.com/jobs/1 a fit?');
		expect(options()[0]).toHaveTextContent('Read it as a job or thread instead');
		expect(options()[0]).toHaveAttribute('aria-selected', 'true');
		await userEvent.keyboard('{ArrowDown}');
		expect(options()[1]).toHaveAttribute('aria-selected', 'true');
		expect(box).toHaveAttribute('aria-activedescendant', options()[1]?.id);
		await userEvent.keyboard('{Enter}');
		expect(onAsk).toHaveBeenCalledWith('is https://acme.com/jobs/1 a fit?');
	});

	it('Enter on a URL opens the paste dialog', async () => {
		const box = mount(vi.fn());
		await userEvent.type(box, 'https://acme.com/jobs/1{Enter}');
		expect(await screen.findByRole('dialog')).toBeInTheDocument();
	});

	it('a click on Ask asks', async () => {
		const onAsk = vi.fn();
		const box = mount(onAsk);
		await userEvent.type(box, 'any news');
		await userEvent.click(options()[0] as HTMLElement);
		expect(onAsk).toHaveBeenCalledWith('any news');
		expect(box).toHaveValue('');
	});

	it('opens the paste dialog at once on a multi-line paste', () => {
		const box = mount(vi.fn());
		fireEvent.paste(box, { clipboardData: { getData: () => 'one\ntwo' } });
		expect(screen.getByRole('dialog')).toBeInTheDocument();
	});

	it('shows no menu for an empty box', () => {
		mount(vi.fn());
		expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
	});
});
