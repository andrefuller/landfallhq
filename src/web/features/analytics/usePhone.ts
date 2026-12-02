import { useMediaQuery } from '../../lib/media-query';

/** True below the `md` breakpoint, where labels shorten and charts thin out. */
export const usePhone = (): boolean => useMediaQuery('(max-width: 767px)');
