import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompanyDetail } from '../../../shared/api';
import { readLogoColor } from '../../lib/logo-color';
import { json, mockHoverNone, mockRoutes } from '../../test-api';
import { CompanyCard } from './CompanyCard';

// jsdom has no canvas: the logo read is mocked.
vi.mock('../../lib/logo-color', () => ({ readLogoColor: vi.fn() }));

const co = (extra: Partial<CompanyDetail> = {}): CompanyDetail => ({
	id: 7,
	name: 'Northwind Ads',
	website: null,
	websiteSource: null,
	size: null,
	industry: null,
	description: null,
	editedFields: [],
	logoUrl: null,
	logoSupplied: false,
	docColor: '',
	fetchedAt: null,
	fetchError: null,
	...extra,
});

afterEach(() => {
	vi.useRealTimers();
	vi.mocked(readLogoColor).mockReset();
});

/** Opens the header ⋯ menu and picks an item (desktop dropdown). */
async function pick(name: string, item: string) {
	await userEvent.click(await screen.findByRole('button', { name: `Actions for ${name}` }));
	await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}

describe('CompanyCard', () => {
	it('a failed load says so quietly, and Try again loads the company', async () => {
		let fails = true;
		mockRoutes({
			'GET /api/companies/7': () => (fails ? json(500, { error: 'boom' }) : co()),
		});
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		expect(await screen.findByText("Couldn't load the company.")).toBeInTheDocument();
		fails = false;
		await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
		expect(
			await screen.findByRole('button', { name: 'Actions for Northwind Ads' }),
		).toBeInTheDocument();
	});

	it('handed the company already read, draws it at once without reading it again', () => {
		mockRoutes({});
		render(<CompanyCard companyId={7} onChanged={vi.fn()} initial={co()} />);
		// In the first render: nothing waits on a read.
		expect(screen.getByRole('region', { name: 'Company' })).toHaveTextContent('Northwind Ads');
		expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u) === '/api/companies/7')).toEqual(
			[],
		);
	});

	it('lets you enter your own website when no suggestion is right', async () => {
		mockRoutes({
			'GET /api/companies/7': () => co(),
			'POST /api/companies/7/suggest-website': () => ({
				suggestions: [{ website: 'https://wrong.example', evidence: 'A job link' }],
			}),
		});
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		await pick('Northwind Ads', 'Find logo and details');
		await userEvent.click(await screen.findByRole('button', { name: 'Enter a different website' }));
		expect(screen.getByLabelText("What's their website?")).toBeInTheDocument();
	});

	it('shows a website that is not http(s) as text, never as a link', async () => {
		mockRoutes({ 'GET /api/companies/7': () => co({ website: 'javascript:alert(1)' }) });
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		expect(await screen.findByText('javascript:alert(1)')).toBeInTheDocument();
		expect(document.querySelector('a[href^="javascript"]')).toBeNull();
	});

	it('quietly says it could not fetch when a refresh fails', async () => {
		mockRoutes({
			'GET /api/companies/7': () => co({ website: 'https://n.example' }),
			'POST /api/companies/7/refresh': () => json(500, { error: 'boom' }),
		});
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		await pick('Northwind Ads', 'Refresh details');
		expect(await screen.findByText(/Couldn't fetch/)).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('re-reads the company about 3 s after a website is confirmed', async () => {
		let gets = 0;
		mockRoutes({
			'GET /api/companies/7': () =>
				++gets === 1
					? co()
					: co({ website: 'https://n.example', logoUrl: '/api/companies/7/logo?v=1' }),
			'POST /api/companies/7/suggest-website': () => ({ suggestions: [] }),
			'PATCH /api/companies/7': () => co({ website: 'https://n.example' }),
		});
		const { container } = render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		await pick('Northwind Ads', 'Find logo and details');
		await userEvent.type(
			await screen.findByLabelText("What's their website?"),
			'https://n.example',
		);
		// Fake timers only now: testing-library's async helpers wait on real timers.
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		fireEvent.click(screen.getByRole('button', { name: 'Save' }));
		await act(() => vi.advanceTimersByTimeAsync(50));
		expect(gets).toBe(1);
		await act(() => vi.advanceTimersByTimeAsync(3100));
		expect(gets).toBe(2);
		expect(container.querySelector('img')).toHaveAttribute('src', '/api/companies/7/logo?v=1');
	});

	it('finds a website from evidence and sets it on confirm', async () => {
		const onChanged = vi.fn();
		const calls = mockRoutes({
			'GET /api/companies/7': () => co(),
			'POST /api/companies/7/suggest-website': () => ({
				suggestions: [
					{
						website: 'https://northwind-ads.example',
						evidence: 'Email from Jordan at northwind-ads.example',
					},
				],
			}),
			'PATCH /api/companies/7': () =>
				co({ website: 'https://northwind-ads.example', websiteSource: 'evidence' }),
		});
		render(<CompanyCard companyId={7} onChanged={onChanged} />);
		await pick('Northwind Ads', 'Find logo and details');
		await userEvent.click(
			await screen.findByRole('button', {
				name: /Use https:\/\/northwind-ads\.example: Email from Jordan/,
			}),
		);
		expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
			website: 'https://northwind-ads.example',
		});
		expect(onChanged).toHaveBeenCalled();
		expect(
			await screen.findByRole('link', { name: 'https://northwind-ads.example' }),
		).toHaveAttribute('rel', 'noopener noreferrer');
	});

	it('asks for a website when there are no suggestions', async () => {
		mockRoutes({
			'GET /api/companies/7': () => co(),
			'POST /api/companies/7/suggest-website': () => ({ suggestions: [] }),
		});
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		await pick('Northwind Ads', 'Find logo and details');
		expect(await screen.findByLabelText("What's their website?")).toBeInTheDocument();
	});

	it('edits industry inline and marks it Edited', async () => {
		const calls = mockRoutes({
			'GET /api/companies/7': () => co({ website: 'https://n.example' }),
			'PATCH /api/companies/7': () =>
				co({ website: 'https://n.example', industry: 'Adtech', editedFields: ['industry'] }),
		});
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		await userEvent.click(await screen.findByRole('button', { name: 'Edit Industry' }));
		await userEvent.type(screen.getByLabelText('Industry'), 'Adtech');
		await userEvent.click(screen.getByRole('button', { name: 'Save' }));
		expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ industry: 'Adtech' });
		expect(
			await screen.findByRole('button', { name: "Your edit. Refresh won't change it." }),
		).toBeInTheDocument();
		expect(screen.getByText('Adtech')).toBeInTheDocument();
	});

	it('shows a quiet fetch error with Retry that refreshes', async () => {
		const calls = mockRoutes({
			'GET /api/companies/7': () => co({ website: 'https://n.example', fetchError: 'timeout' }),
			'POST /api/companies/7/refresh': () => co({ website: 'https://n.example' }),
		});
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		expect(await screen.findByText("Couldn't fetch from n.example")).toBeInTheDocument();
		expect(screen.queryByRole('alert')).toBeNull();
		await pick('Northwind Ads', 'Retry');
		expect(calls).toEqual([{ method: 'POST', url: '/api/companies/7/refresh', body: undefined }]);
		await userEvent.click(await screen.findByRole('button', { name: 'Actions for Northwind Ads' }));
		expect(await screen.findByRole('menuitem', { name: 'Refresh details' })).toBeInTheDocument();
	});

	it('does not link a non-http website', async () => {
		mockRoutes({ 'GET /api/companies/7': () => co({ website: 'javascript:alert(1)' }) });
		render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
		expect(await screen.findByText('javascript:alert(1)')).toBeInTheDocument();
		expect(screen.queryByRole('link')).toBeNull();
	});

	describe('logo controls', () => {
		const withSite = (extra: Partial<CompanyDetail> = {}) =>
			co({ website: 'https://n.example', ...extra });

		it('offers upload and paste in the menu', async () => {
			mockRoutes({ 'GET /api/companies/7': () => withSite({ fetchError: 'fetch_failed' }) });
			const { container } = render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await userEvent.click(
				await screen.findByRole('button', { name: 'Actions for Northwind Ads' }),
			);
			expect(await screen.findByRole('menuitem', { name: 'Upload logo' })).toBeInTheDocument();
			expect(screen.getByRole('menuitem', { name: 'Paste image URL' })).toBeInTheDocument();
			const input = container.querySelector('input[type=file]');
			expect(input?.getAttribute('accept')).toBe(
				'image/png,image/jpeg,image/gif,image/webp,image/x-icon',
			);
		});

		it('posts the chosen file as FormData to the logo route', async () => {
			const calls = mockRoutes({
				'GET /api/companies/7': () => withSite(),
				'POST /api/companies/7/logo': () => withSite({ logoUrl: '/api/companies/7/logo?v=1' }),
			});
			const onChanged = vi.fn();
			const { container } = render(<CompanyCard companyId={7} onChanged={onChanged} />);
			await screen.findByRole('button', { name: 'Upload logo' });
			const file = new File(['x'], 'logo.png', { type: 'image/png' });
			await userEvent.upload(container.querySelector('input[type=file]') as HTMLInputElement, file);
			await vi.waitFor(() => expect(onChanged).toHaveBeenCalled());
			expect(calls[0]?.url).toBe('/api/companies/7/logo');
			expect(((calls[0]?.body ?? new FormData()) as FormData).get('file')).toBeInstanceOf(File);
		});

		it('refuses a file over 512 KB without sending it', async () => {
			const calls = mockRoutes({ 'GET /api/companies/7': () => withSite() });
			const { container } = render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await screen.findByRole('button', { name: 'Upload logo' });
			const big = new File([new Uint8Array(512 * 1024 + 1)], 'big.png', { type: 'image/png' });
			await userEvent.upload(container.querySelector('input[type=file]') as HTMLInputElement, big);
			expect(await screen.findByRole('alert')).toHaveTextContent('That image is over 512 KB.');
			expect(calls).toHaveLength(0);
		});

		it('posts a pasted URL', async () => {
			const calls = mockRoutes({
				'GET /api/companies/7': () => withSite(),
				'POST /api/companies/7/logo-url': () => withSite({ logoUrl: '/api/companies/7/logo?v=1' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Paste image URL');
			await userEvent.type(screen.getByLabelText('Image URL'), 'https://n.example/logo.png');
			await userEvent.click(screen.getByRole('button', { name: 'Use this image' }));
			await vi.waitFor(() => expect(calls).toHaveLength(1));
			expect(calls[0]).toMatchObject({
				url: '/api/companies/7/logo-url',
				body: { url: 'https://n.example/logo.png' },
			});
		});

		it('explains a pasted URL whose image is too big', async () => {
			mockRoutes({
				'GET /api/companies/7': () => withSite(),
				'POST /api/companies/7/logo-url': () => json(413, { error: 'too_large' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Paste image URL');
			await userEvent.type(screen.getByLabelText('Image URL'), 'https://n.example/huge.png');
			await userEvent.click(screen.getByRole('button', { name: 'Use this image' }));
			expect(await screen.findByRole('alert')).toHaveTextContent('That image is over 512 KB.');
		});

		it('explains a 422 and a 400', async () => {
			let status = 422;
			mockRoutes({
				'GET /api/companies/7': () => withSite(),
				'POST /api/companies/7/logo-url': () =>
					json(status, { error: status === 422 ? 'fetch_failed' : 'bad_file' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Paste image URL');
			await userEvent.type(screen.getByLabelText('Image URL'), 'https://n.example/logo.png');
			await userEvent.click(screen.getByRole('button', { name: 'Use this image' }));
			expect(await screen.findByRole('alert')).toHaveTextContent(
				"Couldn't fetch that image either. Download it and upload it instead.",
			);
			status = 400;
			await userEvent.click(screen.getByRole('button', { name: 'Use this image' }));
			await vi.waitFor(() =>
				expect(screen.getByRole('alert')).toHaveTextContent(
					"That isn't a PNG, JPEG, GIF, WebP or ICO image.",
				),
			);
		});

		it('with a supplied logo shows Remove logo, not the fetch error, and sends DELETE', async () => {
			const calls = mockRoutes({
				'GET /api/companies/7': () =>
					withSite({
						logoSupplied: true,
						logoUrl: '/api/companies/7/logo?v=1',
						fetchError: 'fetch_failed',
					}),
				'DELETE /api/companies/7/logo': () => withSite(),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Remove logo');
			expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/companies/7/logo' });
			expect(screen.queryByText(/blocked the app/)).toBeNull();
		});

		it('names the provider for a stored AI key error', async () => {
			mockRoutes({
				'GET /api/companies/7': () => withSite({ fetchError: 'ai_bad_key' }),
				'GET /api/settings': () => ({
					ai: { tasks: { company_details: { provider: 'openai', model: 'gpt-x' } } },
				}),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByText('Check your OpenAI key in Settings')).toBeInTheDocument();
		});

		it('with a supplied logo still shows a stored AI key error, but no Retry', async () => {
			mockRoutes({
				'GET /api/companies/7': () =>
					withSite({
						logoSupplied: true,
						logoUrl: '/api/companies/7/logo?v=1',
						fetchError: 'ai_no_key',
					}),
				'GET /api/settings': () => ({
					ai: { tasks: { company_details: { provider: 'openai', model: 'gpt-x' } } },
				}),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByRole('link', { name: /OpenAI key/ })).toHaveAttribute(
				'href',
				'/settings/ai',
			);
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Northwind Ads' }));
			expect(screen.queryByRole('menuitem', { name: 'Retry' })).toBeNull();
			expect(await screen.findByRole('menuitem', { name: 'Remove logo' })).toBeInTheDocument();
		});

		it('disables the menu items, and ignores Remove logo, while a Refresh is still in flight', async () => {
			let release: () => void = () => {};
			const held = new Promise<void>((r) => {
				release = r;
			});
			const calls = mockRoutes({
				'GET /api/companies/7': () =>
					withSite({ logoSupplied: true, logoUrl: '/api/companies/7/logo?v=1' }),
				'POST /api/companies/7/refresh': () =>
					withSite({ logoSupplied: true, logoUrl: '/api/companies/7/logo?v=1' }),
				'DELETE /api/companies/7/logo': () => withSite(),
			});
			// mockRoutes handlers can't be async: hold the refresh response at the fetch level.
			const impl = vi.mocked(fetch).getMockImplementation() as typeof fetch;
			vi.mocked(fetch).mockImplementation(async (input, init) => {
				if (String(input).endsWith('/refresh')) await held;
				return impl(input, init);
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Refresh details');
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Northwind Ads' }));
			for (const item of screen.getAllByRole('menuitem'))
				expect(item).toHaveAttribute('aria-disabled', 'true');
			await userEvent.click(screen.getByRole('menuitem', { name: 'Remove logo' }));
			expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0);
			await userEvent.keyboard('{Escape}');
			release();
			await vi.waitFor(() =>
				expect(screen.getByRole('button', { name: 'Actions for Northwind Ads' })).toBeEnabled(),
			);
		});

		it('shows a logo error under the paste form', async () => {
			mockRoutes({
				'GET /api/companies/7': () => withSite(),
				'POST /api/companies/7/logo-url': () => json(413, { error: 'too_large' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Paste image URL');
			await userEvent.type(screen.getByLabelText('Image URL'), 'https://n.example/huge.png');
			await userEvent.click(screen.getByRole('button', { name: 'Use this image' }));
			const alert = await screen.findByRole('alert');
			expect(alert.closest('form')).toBe(screen.getByLabelText('Image URL').closest('form'));
		});

		it('cancelling the paste form clears its error', async () => {
			mockRoutes({
				'GET /api/companies/7': () => withSite(),
				'POST /api/companies/7/logo-url': () => json(413, { error: 'too_large' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Paste image URL');
			await userEvent.type(screen.getByLabelText('Image URL'), 'https://n.example/huge.png');
			await userEvent.click(screen.getByRole('button', { name: 'Use this image' }));
			await screen.findByRole('alert');
			await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
			expect(screen.queryByLabelText('Image URL')).toBeNull();
			expect(screen.queryByRole('alert')).toBeNull();
		});

		it('a supplied logo: the menu heading reads "Logo · yours" and offers Remove logo', async () => {
			mockRoutes({
				'GET /api/companies/7': () =>
					withSite({ logoSupplied: true, logoUrl: '/api/companies/7/logo?v=1' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await userEvent.click(
				await screen.findByRole('button', { name: 'Actions for Northwind Ads' }),
			);
			expect(await screen.findByText('Logo · yours')).toBeInTheDocument();
			// The info is visible text on desktop (keyboard users can't reach an ⓘ inside a menu).
			const info = 'You supplied this logo. Refresh never replaces it.';
			expect(screen.getByText(info)).toBeVisible();
			expect(
				screen.getByRole('menuitem', { name: 'Upload a different logo' }),
			).toHaveAccessibleDescription(info);
			expect(screen.getByRole('menuitem', { name: 'Remove logo' })).toBeInTheDocument();
		});

		it('no logo: the dashed tile opens the file picker', async () => {
			mockRoutes({ 'GET /api/companies/7': () => withSite() });
			const { container } = render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			const tile = await screen.findByRole('button', { name: 'Upload logo' });
			const click = vi.spyOn(
				container.querySelector('input[type=file]') as HTMLInputElement,
				'click',
			);
			await userEvent.click(tile);
			expect(click).toHaveBeenCalled();
		});

		it('a site it could not fetch says so, with Upload, Paste URL and an ⓘ that is true for blocks and timeouts', async () => {
			mockRoutes({
				'GET /api/companies/7': () =>
					withSite({ website: 'https://gusto.com', fetchError: 'fetch_failed' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByText("Couldn't fetch from gusto.com")).toBeInTheDocument();
			expect(screen.queryByText(/blocked the app/)).toBeNull();
			await userEvent.hover(screen.getByRole('button', { name: 'About fetch problems' }));
			expect(await screen.findByRole('tooltip')).toHaveTextContent(
				"The site refused the app's request or didn't answer in time. Some sites refuse automated requests, and the app won't pretend to be a browser, so add the logo yourself.",
			);
			expect(screen.getByRole('button', { name: 'Upload' })).toBeInTheDocument();
			await userEvent.click(screen.getByRole('button', { name: 'Paste URL' }));
			expect(screen.getByLabelText('Image URL')).toBeInTheDocument();
		});

		it('the AI key message links to /settings/ai', async () => {
			mockRoutes({
				'GET /api/companies/7': () => withSite({ fetchError: 'ai_no_key' }),
				'GET /api/settings': () => ({
					ai: { tasks: { company_details: { provider: 'openai', model: 'gpt-x' } } },
				}),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByRole('link', { name: /OpenAI key/ })).toHaveAttribute(
				'href',
				'/settings/ai',
			);
		});

		it('touch: detail rows show the pencil without hover, and ⋯ opens a bottom sheet with the same items', async () => {
			mockHoverNone();
			mockRoutes({ 'GET /api/companies/7': () => withSite() });
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByRole('button', { name: 'Edit Size' })).toBeInTheDocument();
			await userEvent.click(screen.getByRole('button', { name: 'Actions for Northwind Ads' }));
			const sheet = await screen.findByRole('dialog');
			expect(within(sheet).getByRole('button', { name: 'Refresh details' })).toBeInTheDocument();
			expect(within(sheet).getByRole('button', { name: 'Upload logo' })).toBeInTheDocument();
			expect(within(sheet).getByRole('button', { name: 'Paste image URL' })).toBeInTheDocument();
		});

		it('touch: Upload logo in the sheet opens the file picker in the same tap', async () => {
			mockHoverNone();
			mockRoutes({ 'GET /api/companies/7': () => withSite() });
			const { container } = render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			const actions = await screen.findByRole('button', { name: 'Actions for Northwind Ads' });
			const input = container.querySelector('input[type=file]') as HTMLInputElement;
			const click = vi.spyOn(input, 'click');
			await userEvent.click(actions);
			const item = within(await screen.findByRole('dialog')).getByRole('button', {
				name: 'Upload logo',
			});
			// No waiting: a file picker only opens inside the user's gesture.
			fireEvent.click(item);
			expect(click).toHaveBeenCalledOnce();
		});

		it('touch: a supplied logo heads the sheet group "Logo · yours" with its ⓘ text', async () => {
			mockHoverNone();
			mockRoutes({
				'GET /api/companies/7': () =>
					withSite({ logoSupplied: true, logoUrl: '/api/companies/7/logo?v=1' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await userEvent.click(
				await screen.findByRole('button', { name: 'Actions for Northwind Ads' }),
			);
			const sheet = await screen.findByRole('dialog');
			expect(within(sheet).getByText('Logo · yours')).toBeInTheDocument();
			await userEvent.click(within(sheet).getByRole('button', { name: 'About Logo · yours' }));
			expect(await screen.findByRole('tooltip')).toHaveTextContent(
				'You supplied this logo. Refresh never replaces it.',
			);
		});

		it('a failed refresh offers Upload and Paste URL too', async () => {
			mockRoutes({
				'GET /api/companies/7': () => withSite(),
				'POST /api/companies/7/refresh': () => json(500, { error: 'boom' }),
			});
			const { container } = render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			await pick('Northwind Ads', 'Refresh details');
			expect(
				await screen.findByText("Couldn't fetch details from their site."),
			).toBeInTheDocument();
			const click = vi.spyOn(
				container.querySelector('input[type=file]') as HTMLInputElement,
				'click',
			);
			await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
			expect(click).toHaveBeenCalled();
			await userEvent.click(screen.getByRole('button', { name: 'Paste URL' }));
			expect(screen.getByLabelText('Image URL')).toBeInTheDocument();
		});
	});

	describe('document color', () => {
		const logo = '/api/companies/7/logo?v=1';

		it('a color shows its swatch, the hex in capitals and where it came from', async () => {
			mockRoutes({ 'GET /api/companies/7': () => co({ logoUrl: logo, docColor: '#7a005d' }) });
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByText('#7A005D')).toBeInTheDocument();
			expect(screen.getByTestId('doc-color-swatch')).toHaveStyle({ backgroundColor: '#7a005d' });
			expect(
				screen.getByText('From the logo. Used only when you turn it on in Tailor.'),
			).toBeInTheDocument();
			expect(screen.getByLabelText('Change document color')).toHaveValue('#7a005d');
			expect(readLogoColor).not.toHaveBeenCalled();
		});

		it("'' says there is none in the logo and offers Set", async () => {
			mockRoutes({ 'GET /api/companies/7': () => co({ logoUrl: logo, docColor: '' }) });
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByText('None in the logo')).toBeInTheDocument();
			expect(screen.getByText('The documents stay black unless you set one.')).toBeInTheDocument();
			expect(screen.getByLabelText('Set document color')).toBeInTheDocument();
			expect(readLogoColor).not.toHaveBeenCalled();
		});

		it('null with a logo reads the logo once and posts what it found', async () => {
			vi.mocked(readLogoColor).mockResolvedValue('#7a005d');
			const calls = mockRoutes({
				'GET /api/companies/7': () => co({ logoUrl: logo, docColor: null }),
				'POST /api/companies/7/doc-color-from-logo': () =>
					co({ logoUrl: logo, docColor: '#7a005d' }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByText('#7A005D')).toBeInTheDocument();
			expect(readLogoColor).toHaveBeenCalledExactlyOnceWith(logo);
			expect(calls).toEqual([
				{
					method: 'POST',
					url: '/api/companies/7/doc-color-from-logo',
					body: { color: '#7a005d' },
				},
			]);
		});

		it('a logo that will not load leaves it unset with Set, and posts nothing', async () => {
			vi.mocked(readLogoColor).mockRejectedValue(new Error('no'));
			const calls = mockRoutes({
				'GET /api/companies/7': () => co({ logoUrl: logo, docColor: null }),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByLabelText('Set document color')).toBeInTheDocument();
			expect(calls).toHaveLength(0);
		});

		it('null without a logo reads nothing and offers Set', async () => {
			const calls = mockRoutes({ 'GET /api/companies/7': () => co({ docColor: null }) });
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			expect(await screen.findByLabelText('Set document color')).toBeInTheDocument();
			expect(readLogoColor).not.toHaveBeenCalled();
			expect(calls).toHaveLength(0);
		});

		const saved = (docColor: string) => co({ logoUrl: logo, docColor, editedFields: ['docColor'] });
		const patchOf = (docColor: string) => ({
			method: 'PATCH',
			url: '/api/companies/7',
			body: { docColor },
		});

		// macOS's picker panel fires input events as you pick and `change` only when it closes.
		it('a pick saves once picking pauses, without waiting for the picker to close', async () => {
			const calls = mockRoutes({
				'GET /api/companies/7': () => co({ logoUrl: logo, docColor: '#7a005d' }),
				'PATCH /api/companies/7': (b) => saved((b as { docColor: string }).docColor),
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			const input = await screen.findByLabelText('Change document color');
			for (const value of ['#111111', '#222222', '#123456'])
				fireEvent.input(input, { target: { value } });
			// Shown at once, saved once, with the last pick only.
			expect(screen.getByText('#123456')).toBeInTheDocument();
			expect(calls).toEqual([]);
			await vi.waitFor(() => expect(calls).toEqual([patchOf('#123456')]));
			expect(
				await screen.findByText('Set by you. Used only when you turn it on in Tailor.'),
			).toBeInTheDocument();
			expect(input).not.toBeDisabled();
		});

		it('a pick made while another save runs is saved after it', async () => {
			let finish = () => {};
			const calls = mockRoutes({
				'GET /api/companies/7': () => co({ logoUrl: logo, docColor: '#7a005d' }),
				'PATCH /api/companies/7': (b) => {
					const done = saved((b as { docColor: string }).docColor);
					return calls.length === 1 ? new Promise((r) => (finish = () => r(done))) : done;
				},
			});
			render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			const input = await screen.findByLabelText('Change document color');
			fireEvent.input(input, { target: { value: '#111111' } });
			await vi.waitFor(() => expect(calls).toHaveLength(1));
			// The first save is still running: the input stays usable and the pick waits.
			fireEvent.input(input, { target: { value: '#222222' } });
			await new Promise((r) => setTimeout(r, 500));
			expect(calls).toHaveLength(1);
			act(() => finish());
			await vi.waitFor(() => expect(calls).toEqual([patchOf('#111111'), patchOf('#222222')]));
			expect(await screen.findByText('#222222')).toBeInTheDocument();
		});

		it('closing the card before the pause still saves the pick', async () => {
			const calls = mockRoutes({
				'GET /api/companies/7': () => co({ logoUrl: logo, docColor: '#7a005d' }),
				'PATCH /api/companies/7': () => saved('#123456'),
			});
			const { unmount } = render(<CompanyCard companyId={7} onChanged={vi.fn()} />);
			fireEvent.input(await screen.findByLabelText('Change document color'), {
				target: { value: '#123456' },
			});
			unmount();
			expect(calls).toEqual([patchOf('#123456')]);
		});
	});
});
