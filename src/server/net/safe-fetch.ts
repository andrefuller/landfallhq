import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import ipaddr from 'ipaddr.js';

export type SafeFetchResult =
	| { ok: true; url: string; status: number; contentType: string; bytes: Uint8Array }
	| {
			ok: false;
			reason:
				| 'bad_url'
				| 'blocked_address'
				| 'too_large'
				| 'timeout'
				| 'too_many_redirects'
				| 'http_error'
				| 'network';
	  };

type Reason = Extract<SafeFetchResult, { ok: false }>['reason'];

export type SafeFetchOptions = {
	maxBytes?: number;
	timeoutMs?: number;
	accept?: string;
	allowAddress?: (ip: string) => boolean;
};

const USER_AGENT = 'landfallhq/0.3 (+self-hosted job tracker)';
const MAX_REDIRECTS = 3;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

class FetchError extends Error {
	constructor(readonly reason: Reason) {
		super(reason);
	}
}

export function isPublicAddress(ip: string): boolean {
	try {
		let addr = ipaddr.parse(ip);
		if (addr.kind() === 'ipv6' && (addr as ipaddr.IPv6).isIPv4MappedAddress()) {
			addr = (addr as ipaddr.IPv6).toIPv4Address();
		}
		return addr.range() === 'unicast';
	} catch {
		return false;
	}
}

function hop(
	url: URL,
	opts: Required<Pick<SafeFetchOptions, 'maxBytes' | 'allowAddress'>> & {
		accept: string;
		signal: AbortSignal;
	},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; bytes: Uint8Array }> {
	const host = url.hostname.replace(/^\[|\]$/g, '');
	if (net.isIP(host) && !opts.allowAddress(host)) {
		return Promise.reject(new FetchError('blocked_address'));
	}
	const lookup = ((
		hostname: string,
		options: dns.LookupOptions,
		cb: (err: Error | null, address?: string | dns.LookupAddress[], family?: number) => void,
	) => {
		dns.lookup(hostname, { all: true }, (err, addrs) => {
			if (err) return cb(err);
			if (addrs.some((a) => !opts.allowAddress(a.address))) {
				return cb(new FetchError('blocked_address'));
			}
			if (options.all) return cb(null, addrs);
			const first = addrs[0];
			if (!first) return cb(new FetchError('network'));
			cb(null, first.address, first.family);
		});
	}) as net.LookupFunction;

	return new Promise((resolve, reject) => {
		const mod = url.protocol === 'https:' ? https : http;
		const req = mod.request(
			url,
			{
				method: 'GET',
				lookup,
				signal: opts.signal,
				headers: { 'user-agent': USER_AGENT, accept: opts.accept },
			},
			(res) => {
				const status = res.statusCode ?? 0;
				if (REDIRECT_CODES.has(status)) {
					res.resume();
					return resolve({ status, headers: res.headers, bytes: new Uint8Array() });
				}
				if (status < 200 || status > 299) {
					res.resume();
					return reject(new FetchError('http_error'));
				}
				const declared = Number(res.headers['content-length']);
				if (declared > opts.maxBytes) {
					req.destroy();
					return reject(new FetchError('too_large'));
				}
				const chunks: Buffer[] = [];
				let total = 0;
				res.on('data', (c: Buffer) => {
					total += c.length;
					if (total > opts.maxBytes) {
						req.destroy();
						reject(new FetchError('too_large'));
						return;
					}
					chunks.push(c);
				});
				res.on('end', () =>
					resolve({ status, headers: res.headers, bytes: new Uint8Array(Buffer.concat(chunks)) }),
				);
				res.on('error', reject);
				res.on('aborted', () => reject(new FetchError('network')));
			},
		);
		req.on('error', reject);
		req.end();
	});
}

export async function safeFetch(
	url: string,
	opts: SafeFetchOptions = {},
): Promise<SafeFetchResult> {
	const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
	const allowAddress = opts.allowAddress ?? isPublicAddress;
	const signal = AbortSignal.timeout(opts.timeoutMs ?? 10_000);
	const accept = opts.accept ?? '*/*';

	let current: URL;
	try {
		current = new URL(url);
	} catch {
		return { ok: false, reason: 'bad_url' };
	}

	try {
		for (let redirects = 0; ; redirects++) {
			if (current.protocol !== 'http:' && current.protocol !== 'https:') {
				return { ok: false, reason: 'bad_url' };
			}
			const res = await hop(current, { maxBytes, allowAddress, accept, signal });
			if (!REDIRECT_CODES.has(res.status)) {
				return {
					ok: true,
					url: current.href,
					status: res.status,
					contentType: res.headers['content-type'] ?? '',
					bytes: res.bytes,
				};
			}
			const location = res.headers.location;
			if (!location) return { ok: false, reason: 'http_error' };
			if (redirects >= MAX_REDIRECTS) return { ok: false, reason: 'too_many_redirects' };
			try {
				current = new URL(location, current);
			} catch {
				return { ok: false, reason: 'bad_url' };
			}
		}
	} catch (err) {
		if (signal.aborted) return { ok: false, reason: 'timeout' };
		if (err instanceof FetchError) return { ok: false, reason: err.reason };
		// The lookup hook's error surfaces from http.request as the original error.
		if ((err as { cause?: unknown })?.cause instanceof FetchError) {
			return { ok: false, reason: (err as { cause: FetchError }).cause.reason };
		}
		return { ok: false, reason: 'network' };
	}
}
