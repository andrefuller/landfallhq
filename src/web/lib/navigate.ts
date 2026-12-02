/** A plain navigation, so a download streams to a file. Its own module so tests can stub it. */
export const navigate = (url: string) => window.location.assign(url);
