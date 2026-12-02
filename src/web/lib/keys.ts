import type { KeyboardEvent } from 'react';

/**
 * True for an Enter that confirms a word in an input method (Japanese, Chinese, Korean…), not
 * one that submits. `isComposing` covers most browsers; Safari can clear it before that Enter's
 * keydown arrives, but still reports keyCode 229 for it.
 */
export const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;
