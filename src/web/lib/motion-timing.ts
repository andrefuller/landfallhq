// How long the app's small, frequent motions take (the rare moments keep their own timelines).
// Anything that must leave the page after one of these goes by a timeout of the same length,
// never by an animation callback, so it also leaves where nothing animates.

/** A group growing open or shrinking shut. */
export const GROW_MS = 200;
/** A label or icon crossfading, with a blur, into its next one. */
export const SWAP_MS = 150;
/** A success pulse: a colour fade, no movement. */
export const PULSE_MS = 600;
