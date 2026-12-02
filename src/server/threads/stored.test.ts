import { describe, expect, it } from 'vitest';
import type { Db } from '../db/client.js';
import { mailMessage } from '../db/schema.js';
import { createJob } from '../jobs/repo.js';
import { tempDb } from '../test/helpers.js';
import { findStoredReply } from './stored.js';

const NOW = Date.parse('2026-11-06T15:00:00Z');

function addReply(db: Db, over: Partial<typeof mailMessage.$inferInsert> = {}) {
	return db
		.insert(mailMessage)
		.values({
			gmailId: `g${Math.random()}`,
			threadId: 't',
			kind: 'reply',
			fromEmail: 'jordan@northwind.example',
			fromName: 'Jordan Lee',
			subject: 'Re: Staff Engineer at Northwind Ads',
			date: NOW,
			text: 'Hi',
			state: 'done',
			createdAt: NOW,
			...over,
		})
		.returning()
		.get();
}

const paste = (from = 'Jordan Lee <jordan@northwind.example>') =>
	`From: ${from}\nSubject: Fwd:   staff ENGINEER at Northwind  Ads\n\nHello Renée`;

describe('findStoredReply', () => {
	it('finds the stored reply by subject and sender', () => {
		const db = tempDb();
		const j = createJob(db, { company: 'Northwind Ads', title: 'Staff Engineer' }, NOW);
		const m = addReply(db, { jobId: j.id });
		expect(findStoredReply(db, paste())).toEqual({
			mailId: m.id,
			jobId: j.id,
			subject: 'Re: Staff Engineer at Northwind Ads',
			date: NOW,
		});
		// a two-word display name is enough without the address
		expect(findStoredReply(db, paste('Jordan Lee'))?.mailId).toBe(m.id);
	});

	it('takes the newest of several candidates', () => {
		const db = tempDb();
		const j = createJob(db, { company: 'Northwind Ads', title: 'Staff Engineer' }, NOW);
		addReply(db, { jobId: j.id, date: NOW - 1000 });
		const newer = addReply(db, { jobId: j.id, date: NOW });
		expect(findStoredReply(db, paste())?.mailId).toBe(newer.id);
	});

	it('ignores short subjects and other senders', () => {
		const db = tempDb();
		const j = createJob(db, { company: 'Northwind Ads', title: 'Staff Engineer' }, NOW);
		addReply(db, { jobId: j.id, subject: 'Re: Hello', fromEmail: 'a@b.example' });
		expect(findStoredReply(db, 'Hello there\na@b.example')).toBeNull();
		addReply(db, { jobId: j.id });
		expect(findStoredReply(db, paste('Someone Else <else@x.example>'))).toBeNull();
		// a one-word name does not count as the sender
		addReply(db, {
			jobId: j.id,
			fromEmail: 'z@z.example',
			fromName: 'Jordan',
			subject: 'Unique subject line here',
		});
		expect(findStoredReply(db, 'Unique subject line here from Jordan')).toBeNull();
	});

	it('ignores replies with no job and other kinds', () => {
		const db = tempDb();
		const j = createJob(db, { company: 'Northwind Ads', title: 'Staff Engineer' }, NOW);
		addReply(db, { jobId: null });
		addReply(db, { jobId: j.id, kind: 'alert' });
		expect(findStoredReply(db, paste())).toBeNull();
	});
});
