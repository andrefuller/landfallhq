import type { AiError } from './ai.js';

export type ChatSourceKind = 'job' | 'round' | 'offer' | 'task' | 'dol_week';
export type ChatSource = {
	kind: ChatSourceKind;
	id: number;
	label: string;
	jobId?: number;
	week?: string;
};
/** Why an answer failed: an AI error, a model without tool support, or a failed check. */
export type ChatError = AiError | 'ai_no_tools' | 'unchecked';
export type ChatMessage = {
	id: number;
	role: 'user' | 'assistant';
	text: string;
	sources: (ChatSource & { href: string | null })[];
	error: ChatError | null;
	createdAt: number;
};
export type ChatSummary = { id: number; title: string; firstQuestion: string; updatedAt: number };
export type ChatDetail = {
	id: number;
	title: string;
	messages: ChatMessage[];
	/** On a load: true while the server is still answering this chat (from another tab, or a request whose reply was lost). */
	answering?: boolean;
};

export const MAX_QUESTION = 2000;
const MAX_TITLE = 60;

/** The first question, cut to 60 characters at a word boundary, with no trailing punctuation. */
export const chatTitle = (question: string): string => {
	const q = question.trim().replace(/\s+/g, ' ');
	if (q.length <= MAX_TITLE) return q;
	const head = q.slice(0, MAX_TITLE + 1);
	const cut = q[MAX_TITLE] === ' ' ? MAX_TITLE : head.lastIndexOf(' ');
	return q.slice(0, cut > 0 ? cut : MAX_TITLE).replace(/[\s,.;:!?-]+$/, '');
};
