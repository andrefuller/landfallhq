import { DEFAULT_SETTINGS } from '../../../shared/api';
import type { ChatDetail, ChatMessage } from '../../../shared/ask';

/** Shared fixtures for the Ask tests. */
export const settings = {
	...DEFAULT_SETTINGS,
	dol: { ...DEFAULT_SETTINGS.dol, timeZone: 'America/New_York' },
};

export const q = (id: number, text: string): ChatMessage => ({
	id,
	role: 'user',
	text,
	sources: [],
	error: null,
	createdAt: 1,
});

export const a = (id: number, text: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
	id,
	role: 'assistant',
	text,
	sources: [],
	error: null,
	createdAt: 2,
	...over,
});

export const chat = (id: number, messages: ChatMessage[], title = 'Quiet jobs'): ChatDetail => ({
	id,
	title,
	messages,
});
