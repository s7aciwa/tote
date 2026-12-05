import { lookup } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import type { LookupFunction } from "node:net";
import { UcpError } from "./errors.js";
import { isPublicIpAddress } from "./ip.js";

/** One DNS answer. */
export interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

/** Resolves a hostname to all its addresses. Injectable for tests. */
export type Resolver = (hostname: string) => Promise<readonly ResolvedAddress[]>;

/** The system resolver (getaddrinfo), all answers in resolver order. */
export const systemResolver: Resolver = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

/**
 * Resolves the host once and returns the address to pin the connection to. Refuses the host
 * when any answer is loopback, private, link-local, unspecified or otherwise not public
 * (IPv4-mapped IPv6 forms included), so a merchant-controlled DNS name cannot reach an
 * internal address (ADR-001 decision 8, point 4).
 */
export async function resolvePinnedAddress(
  hostname: string,
  resolver: Resolver,
): Promise<ResolvedAddress> {
  let answers: readonly ResolvedAddress[];
  try {
    answers = await resolver(hostname);
  } catch {
    throw new UcpError("network", {
      message: "The host name could not be resolved.",
      retryable: true,
      requestSent: false,
    });
  }
  const first = answers[0];
  if (first === undefined) {
    throw new UcpError("network", {
      message: "The host name has no DNS answer.",
      retryable: true,
      requestSent: false,
    });
  }
  if (!answers.every((answer) => isPublicIpAddress(answer.address))) {
    throw new UcpError("endpoint_not_allowed", {
      message: "The host resolved to a loopback, private, link-local or unspecified address.",
      hint: "Tote only connects to public addresses. The shop's DNS may be misconfigured or hostile.",
      requestSent: false,
    });
  }
  return first;
}

/** A POST to one host over TLS, connected to a pinned address. */
export interface PinnedPost {
  readonly hostname: string;
  readonly address: ResolvedAddress;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
  readonly maxResponseBytes: number;
}

/** Raw HTTP response with lowercase header names. */
export interface RawResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
}

/** Performs one pinned POST. Injectable for tests. */
export type PinnedPoster = (post: PinnedPost) => Promise<RawResponse>;

/** The lookup passed to node:https: answers with the pinned address, never resolving again. */
export function pinnedLookup(address: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, [{ address: address.address, family: address.family }]);
    } else {
      callback(null, address.address, address.family);
    }
  };
}

/** The part of node:https ClientRequest the poster uses. */
export interface PinnedClientRequest {
  on(
    event: "socket",
    listener: (socket: { once(event: "secureConnect", listener: () => void): unknown }) => void,
  ): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  end(body: string): unknown;
}

/** The part of node:http IncomingMessage the poster uses. */
export interface PinnedIncomingMessage {
  readonly statusCode?: number | undefined;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  on(event: "error" | "end", listener: () => void): unknown;
  destroy(): unknown;
}

/** node:https request, narrowed to what the poster uses. Injectable for tests. */
export type HttpsRequest = (
  options: RequestOptions,
  onResponse: (response: PinnedIncomingMessage) => void,
) => PinnedClientRequest;

/**
 * User-Agent sent on every request. api.shopify.com sits behind Cloudflare, which answers
 * 403 with an HTML page when a request has no User-Agent (seen live on the token endpoint,
 * 2026-11-20). No version or host details, so it does not fingerprint the install.
 */
export const USER_AGENT = "tote";

/**
 * Builds a poster over an https request function: POST to the pinned address with the
 * original hostname as Host and TLS server name. Redirects are never followed; callers
 * refuse a 3xx. The body is capped at maxResponseBytes. requestSent on a failure is true
 * once the TLS handshake finished, since the server may then have the request.
 */
export function createPinnedPoster(httpsRequest: HttpsRequest): PinnedPoster {
  return (post) =>
    new Promise<RawResponse>((resolve, reject) => {
      let handshakeDone = false;
      const fail = (code: "network" | "timeout"): void => {
        reject(new UcpError(code, { retryable: true, requestSent: handshakeDone }));
      };
      const req = httpsRequest(
        {
          host: post.hostname,
          servername: post.hostname,
          port: 443,
          method: "POST",
          path: post.path,
          headers: {
            ...post.headers,
            "user-agent": USER_AGENT,
            host: post.hostname,
            "content-length": String(Buffer.byteLength(post.body)),
          },
          agent: false,
          lookup: pinnedLookup(post.address),
          signal: post.signal,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > post.maxResponseBytes) {
              res.destroy();
              reject(new UcpError("invalid_response", { message: "The response is too large." }));
              return;
            }
            chunks.push(chunk);
          });
          res.on("error", () => fail(post.signal.aborted ? "timeout" : "network"));
          res.on("end", () => {
            const headers: Record<string, string> = {};
            for (const [name, value] of Object.entries(res.headers)) {
              if (value !== undefined) {
                headers[name.toLowerCase()] = Array.isArray(value) ? value.join(", ") : value;
              }
            }
            resolve({ status, headers, text: Buffer.concat(chunks).toString("utf8") });
          });
        },
      );
      req.on("socket", (socket) => {
        socket.once("secureConnect", () => {
          handshakeDone = true;
        });
      });
      req.on("error", () => fail(post.signal.aborted ? "timeout" : "network"));
      req.end(post.body);
    });
}

/** The production poster over node:https. */
export const nodePinnedPoster: PinnedPoster = createPinnedPoster(request);

/** Resolves once, checks the answers, then POSTs to the accepted address. */
export async function postPinned(
  request: Omit<PinnedPost, "address">,
  resolver: Resolver,
  poster: PinnedPoster,
): Promise<RawResponse> {
  const address = await resolvePinnedAddress(request.hostname, resolver);
  return poster({ ...request, address });
}
