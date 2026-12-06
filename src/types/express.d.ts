import type { AuthTokenPayload, RequestToken } from './index';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by the `authenticate` middleware. */
      user?: AuthTokenPayload;
      /** The bearer token's id and expiry. Set by the `authenticate` middleware. */
      token?: RequestToken;
      /** Set by the `requestId` middleware; also sent back as the `X-Request-Id` response header. */
      id?: string;
    }
  }
}

export {};
