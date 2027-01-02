// The browser's clock and network, read in ONE place: the design rules table names this module as the adapter for both.

export const browserFetch = (url: string, init?: RequestInit): Promise<Response> => fetch(url, init);

/** Epoch ms. */
export const browserNow = (): number => Date.now();
