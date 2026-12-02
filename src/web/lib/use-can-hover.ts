import { useMediaQuery } from './media-query';

/** False on touch-first devices, where hover-revealed actions must be replaced. */
export const useCanHover = (): boolean => !useMediaQuery('(hover: none)');
