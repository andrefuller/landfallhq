import type { GoogleReq } from '../google/request.js';

/** A stand-in for googleRequest(): records each request and answers from `reply`. */
export function fakeHttp(reply: (r: GoogleReq) => unknown = () => ({})) {
	const reqs: GoogleReq[] = [];
	const http = async (r: GoogleReq) => {
		reqs.push(r);
		const out = reply(r);
		if (out instanceof Error) throw out;
		return out;
	};
	return { http, reqs };
}
