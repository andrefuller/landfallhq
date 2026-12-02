import { useMediaQuery } from './media-query';

/** Tailwind's `xl`: where pages split 61.8 / 38.2 into content and an Actions column. */
export const useSplit = (): boolean => useMediaQuery('(min-width: 80rem)');
