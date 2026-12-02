import { Hono } from 'hono';
import { automaticBody, proposalConfirm, proposalsQuery } from '../../shared/mail.js';
import type { AppEnv, Deps } from '../http/context.js';
import { badRequest, idOf, notFound } from '../http/params.js';
import { listCards } from '../mail/cards.js';
import {
	confirmProposal,
	dismissProposal,
	listProposals,
	makeAutomatic,
	undoProposal,
} from '../mail/proposals.js';

/** /api/proposals: what company replies imply, for them to confirm or dismiss (spec §7). */
export function proposalsRoutes(deps: Deps) {
	const { db } = deps;
	const app = new Hono<AppEnv>();

	app.get('/', (c) => {
		const q = proposalsQuery.safeParse(c.req.query());
		if (!q.success) return c.json(badRequest, 400);
		return c.json({ proposals: listProposals(db, q.data) });
	});

	app.post('/:id/confirm', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null) return c.json(notFound, 404);
		const body = proposalConfirm.safeParse(await c.req.json().catch(() => ({})));
		if (!body.success) return c.json(badRequest, 400);
		const r = confirmProposal(deps, id, body.data);
		if (r.ok) return c.json(r.proposal);
		if (r.error === 'not_found') return c.json(notFound, 404);
		if (r.error === 'bad_payload') return c.json(badRequest, 400);
		return c.json({ error: r.error }, 409);
	});

	// Reverses only what the app did; anything they changed since is left as they left it.
	app.post('/:id/undo', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null) return c.json(notFound, 404);
		const r = undoProposal(deps, id);
		if (r === 'not_found') return c.json(notFound, 404);
		if (r === 'conflict' || r === 'no_undo') return c.json({ error: r }, 409);
		return c.json(r);
	});

	// Make this automatic: the preference flips and the item is done now; the card comes back.
	app.post('/:id/automatic', async (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null) return c.json(notFound, 404);
		const body = automaticBody.safeParse(await c.req.json().catch(() => ({})));
		if (!body.success) return c.json(badRequest, 400);
		const r = makeAutomatic(deps, id, body.data.payload);
		if (!r.ok) {
			if (r.error === 'not_found') return c.json(notFound, 404);
			if (r.error === 'not_auto' || r.error === 'bad_payload') return c.json(badRequest, 400);
			return c.json({ error: r.error }, 409);
		}
		const [card] = listCards(db, r.mailId);
		return card ? c.json(card) : c.json(notFound, 404);
	});

	app.post('/:id/dismiss', (c) => {
		const id = idOf(c.req.param('id'));
		if (id === null) return c.json(notFound, 404);
		const r = dismissProposal(db, id, (deps.now ?? Date.now)());
		if (r === 'not_found') return c.json(notFound, 404);
		if (r === 'conflict') return c.json({ error: 'conflict' }, 409);
		return c.json(r);
	});

	return app;
}
