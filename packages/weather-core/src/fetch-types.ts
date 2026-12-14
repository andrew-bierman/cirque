export type FetcherLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
