import { createPrivateKey } from "node:crypto";
import type { Clock } from "./clock.js";
import { UcpError } from "./errors.js";
import {
  nodePinnedPoster,
  postPinned,
  systemResolver,
  type PinnedPoster,
  type Resolver,
} from "./https.js";
import type { AuthConfig, Secret, SignedAuth, TokenAuth } from "./index.js";
import { getString, isRecord } from "./json.js";
import { isRedacted, registerSecretValue } from "./redacted.js";
import { TOKEN_ENDPOINT_TIMEOUT_MS } from "./retry.js";

/** Token endpoint of the client credentials grant (the auth-tiers note, evidence 6). */
export const TOKEN_ENDPOINT_HOST = "api.shopify.com";
export const TOKEN_ENDPOINT_PATH = "/auth/access_token";

/** Refresh when less than this remains before exp. */
export const TOKEN_REFRESH_MARGIN_MS = 10 * 60 * 1000;
/**
 * A minted token is reused for at least this long, even when exp is closer than the
 * margin or already past (a short-lived token, or local clock skew). Without the floor
 * every call would mint again. A token the server rejects in that time gets one refresh
 * through the 401 path.
 */
export const TOKEN_MIN_REUSE_MS = 60 * 1000;
/** Refresh this long after minting when exp is unreadable. */
export const TOKEN_FALLBACK_LIFETIME_MS = 50 * 60 * 1000;

/** Raw token endpoint answer. */
export interface TokenEndpointResponse {
  readonly status: number;
  readonly body: unknown;
}

/** Posts the client credentials grant. Injectable for tests. */
export type TokenFetcher = (
  credentials: { readonly clientId: string; readonly clientSecret: string },
  signal: AbortSignal,
) => Promise<TokenEndpointResponse>;

/** Builds the real token fetcher over the pinned HTTPS poster. */
export function createTokenFetcher(
  resolver: Resolver = systemResolver,
  poster: PinnedPoster = nodePinnedPoster,
): TokenFetcher {
  return async (credentials, signal) => {
    const raw = await postPinned(
      {
        hostname: TOKEN_ENDPOINT_HOST,
        path: TOKEN_ENDPOINT_PATH,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
          grant_type: "client_credentials",
        }),
        signal,
        maxResponseBytes: 64 * 1024,
      },
      resolver,
      poster,
    );
    let body: unknown;
    try {
      body = JSON.parse(raw.text);
    } catch {
      body = undefined;
    }
    return { status: raw.status, body };
  };
}

/** Reads exp (seconds) from a JWT payload without verifying it. Undefined when unreadable. */
export function readJwtExpSeconds(token: string): number | undefined {
  const payload = token.split(".")[1];
  if (payload === undefined) return undefined;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!isRecord(decoded)) return undefined;
    const exp = decoded["exp"];
    return typeof exp === "number" && Number.isFinite(exp) ? exp : undefined;
  } catch {
    return undefined;
  }
}

/** Adds auth headers to a request. One provider per client. */
export interface AuthProvider {
  /** True only for Token tier: a 401 triggers one refresh and one retry. */
  readonly canRefresh: boolean;
  headers(signal: AbortSignal): Promise<Readonly<Record<string, string>>>;
  /** Drops the cached credential so the next headers() call mints a new one. */
  invalidate(): void;
}

const anonymousProvider: AuthProvider = {
  canRefresh: false,
  headers: () => Promise.resolve({}),
  invalidate: () => undefined,
};

/**
 * Token tier: client-credentials JWT, cached in memory only, refreshed when less than 10
 * minutes remain before exp (but never sooner than 1 minute after minting) or 50 minutes
 * after minting if exp is unreadable. One refresh in flight at a time (ADR-001 decision 3).
 * The shared mint runs on its own timeout, not on the first caller's signal, so one caller
 * aborting does not fail the others; each caller stops waiting when its own signal aborts.
 */
class TokenProvider implements AuthProvider {
  readonly canRefresh = true;
  readonly #auth: TokenAuth;
  readonly #clock: Clock;
  readonly #fetcher: TokenFetcher;
  #token: string | undefined;
  #refreshAt = 0;
  #inFlight: Promise<string> | undefined;

  constructor(auth: TokenAuth, clock: Clock, fetcher: TokenFetcher) {
    this.#auth = auth;
    this.#clock = clock;
    this.#fetcher = fetcher;
  }

  async headers(signal: AbortSignal): Promise<Readonly<Record<string, string>>> {
    const token = await this.#currentToken(signal);
    return { authorization: `Bearer ${token}` };
  }

  invalidate(): void {
    this.#token = undefined;
  }

  #currentToken(signal: AbortSignal): Promise<string> {
    if (this.#token !== undefined && this.#clock.now() < this.#refreshAt) {
      return Promise.resolve(this.#token);
    }
    if (this.#inFlight === undefined) {
      this.#inFlight = this.#mint().finally(() => {
        this.#inFlight = undefined;
      });
    }
    return untilAborted(this.#inFlight, signal);
  }

  async #mint(): Promise<string> {
    const mintedAt = this.#clock.now();
    const timeout = AbortSignal.timeout(TOKEN_ENDPOINT_TIMEOUT_MS);
    let response: TokenEndpointResponse;
    try {
      response = await this.#fetcher(
        { clientId: this.#auth.clientId, clientSecret: this.#auth.clientSecret.reveal() },
        timeout,
      );
    } catch (error) {
      if (error instanceof UcpError) throw error;
      throw new UcpError("network", {
        message: "The token endpoint could not be reached.",
        retryable: true,
      });
    }
    if (response.status !== 200) {
      const transient = response.status === 429 || response.status >= 500;
      throw new UcpError(transient ? "http" : "auth_failed", {
        message: "The token endpoint refused the client credentials request.",
        httpStatus: response.status,
        retryable: transient,
      });
    }
    const token = isRecord(response.body) ? getString(response.body, "access_token") : undefined;
    if (token === undefined || token.length === 0) {
      throw new UcpError("auth_failed", {
        message: "The token endpoint returned no access_token.",
      });
    }
    registerSecretValue(token);
    const exp = readJwtExpSeconds(token);
    this.#token = token;
    this.#refreshAt =
      exp !== undefined
        ? Math.max(mintedAt + TOKEN_MIN_REUSE_MS, exp * 1000 - TOKEN_REFRESH_MARGIN_MS)
        : mintedAt + TOKEN_FALLBACK_LIFETIME_MS;
    return token;
  }
}

/**
 * Waits for a shared promise until the caller's signal aborts. On abort only this caller
 * stops waiting, with a "timeout" error; the shared work goes on for the others.
 */
function untilAborted<T>(shared: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = (): UcpError =>
    new UcpError("timeout", {
      message: "The call was aborted while waiting for an access token.",
      retryable: true,
      requestSent: false,
    });
  if (signal.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(aborted());
    signal.addEventListener("abort", onAbort, { once: true });
    shared.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("token mint failed"));
      },
    );
  });
}

/** Signed tier: config is validated, signing is not implemented yet. */
const signedProvider: AuthProvider = {
  canRefresh: false,
  headers: () =>
    Promise.reject(
      new UcpError("not_implemented", {
        message: "Signed (RFC 9421) requests are not implemented yet.",
        hint: "Use the offline fixtures mode until Signed signing lands in a later task.",
      }),
    ),
  invalidate: () => undefined,
};

function configError(message: string, hint: string): UcpError {
  return new UcpError("config", { message, hint });
}

function checkSecret(value: unknown, name: string): asserts value is Secret {
  if (!isRedacted(value)) {
    throw configError(
      `${name} is not a Secret.`,
      "Wrap the value read from .env with parseSecret() from @tote/core.",
    );
  }
}

/** Validates Signed auth: key id, and an ECDSA P-256 private key in PKCS#8 PEM. */
function checkSignedAuth(auth: SignedAuth): void {
  if (typeof auth.keyId !== "string" || auth.keyId.length === 0) {
    throw configError("Signed auth has no key id.", "Set TOTE_SIGNING_KEY_ID.");
  }
  checkSecret(auth.privateKeyPem, "The signing key");
  const hint = "TOTE_SIGNING_KEY_PATH must point to an ECDSA P-256 private key in PKCS#8 PEM.";
  const pem = auth.privateKeyPem.reveal();
  if (!pem.includes("-----BEGIN PRIVATE KEY-----")) {
    throw configError("The signing key is not a PKCS#8 PEM private key.", hint);
  }
  let curve: string | undefined;
  try {
    const key = createPrivateKey({ key: pem, format: "pem" });
    curve = key.asymmetricKeyType === "ec" ? key.asymmetricKeyDetails?.namedCurve : undefined;
  } catch {
    curve = undefined;
  }
  if (curve !== "prime256v1") {
    throw configError("The signing key is not an ECDSA P-256 key.", hint);
  }
}

/** Validates auth config from possibly untyped input and builds its provider. */
export function createAuthProvider(
  auth: AuthConfig,
  clock: Clock,
  fetcher: TokenFetcher,
): AuthProvider {
  if (!isRecord(auth)) throw configError("auth is missing.", "Pass an auth config.");
  switch (auth.tier) {
    case "anonymous":
      return anonymousProvider;
    case "token":
      if (typeof auth.clientId !== "string" || auth.clientId.length === 0) {
        throw configError("Token auth has no client id.", "Set SHOPIFY_CLIENT_ID in .env.");
      }
      checkSecret(auth.clientSecret, "The client secret");
      return new TokenProvider(auth, clock, fetcher);
    case "signed":
      checkSignedAuth(auth);
      return signedProvider;
    default:
      throw configError("auth.tier is not anonymous, token or signed.", "Fix auth.tier.");
  }
}
