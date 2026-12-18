// Read-only Cloudflare API client used by the scanner (spec 14 phase 4: fetchWithRetry, 429/5xx, Retry-After).
import type { SourceConfig } from "../lib.ts";

const API = "https://api.cloudflare.com/client/v4";
const MAX_ATTEMPTS = 4;
const TIMEOUT_MS = 20_000;

export class CloudflareApiError extends Error {
  readonly status: number | null;
  readonly codes: number[];

  constructor(message: string, status: number | null, codes: number[] = []) {
    super(message);
    this.name = "CloudflareApiError";
    this.status = status;
    this.codes = codes;
  }
}

interface Envelope<T> {
  success: boolean;
  errors?: { code: number; message: string }[];
  result: T;
  result_info?: { page?: number; total_pages?: number; count?: number; total_count?: number; cursor?: string };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelay(response: Response | null, attempt: number): number {
  const header = response?.headers.get("Retry-After");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.min(seconds * 1000, 20_000);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.min(Math.max(date - Date.now(), 0), 20_000);
  }
  return Math.min(500 * 2 ** attempt, 8_000) + Math.random() * 250;
}

export class CloudflareClient {
  private readonly token: string;
  private readonly onRequest: () => Promise<void>;
  private readonly attempts: number;
  private readonly timeoutMs: number;

  /** `options` lets interactive requests (checking a pasted token) fail faster than the scan. */
  constructor(token: string, onRequest: () => Promise<void> = async () => {}, options: { attempts?: number; timeoutMs?: number } = {}) {
    this.token = token;
    this.onRequest = onRequest;
    this.attempts = options.attempts ?? MAX_ATTEMPTS;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  }

  /** Waits in short steps so the run's heartbeat keeps going during long Retry-After waits (spec 4.3). */
  private async wait(ms: number): Promise<void> {
    for (let left = ms; left > 0; left -= 4_000) {
      await sleep(Math.min(left, 4_000));
      await this.onRequest();
    }
  }

  /** GET one resource. Retries 429 and 5xx; other errors throw CloudflareApiError. */
  async get<T>(path: string): Promise<Envelope<T>> {
    let lastError: CloudflareApiError | null = null;
    for (let attempt = 0; attempt < this.attempts; attempt++) {
      const last = attempt === this.attempts - 1;
      await this.onRequest();
      let response: Response | null = null;
      try {
        response = await fetch(`${API}${path}`, {
          headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json" },
          signal: AbortSignal.timeout(this.timeoutMs),
          // The request carries a token: never resend it to wherever a redirect points.
          redirect: "manual",
        });
      } catch (error) {
        lastError = new CloudflareApiError(
          error instanceof Error && error.name === "TimeoutError" ? `Timed out after ${Math.round(this.timeoutMs / 1000)} s` : "Network error",
          null,
        );
        if (!last) await this.wait(retryDelay(null, attempt));
        continue;
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        throw new CloudflareApiError(`HTTP ${response.status}: unexpected redirect`, response.status);
      }
      if (response.status === 429 || response.status >= 500) {
        lastError = new CloudflareApiError(`HTTP ${response.status} ${response.statusText}`.trim(), response.status);
        if (!last) await this.wait(retryDelay(response, attempt));
        continue;
      }
      let body: Envelope<T>;
      try {
        body = (await response.json()) as Envelope<T>;
      } catch {
        throw new CloudflareApiError(`HTTP ${response.status}: not JSON`, response.status);
      }
      if (!response.ok || !body.success) {
        const first = body.errors?.[0];
        const codes = (body.errors ?? []).map((e) => e.code);
        const detail = first ? ` (code ${first.code}: ${first.message})` : "";
        throw new CloudflareApiError(`HTTP ${response.status} ${response.statusText}${detail}`.trim(), response.status, codes);
      }
      return body;
    }
    throw lastError ?? new CloudflareApiError("Request failed", null);
  }

  /** GET every page of a list endpoint (page/per_page pagination). */
  async list<T>(path: string, perPage = 50, maxPages = 100): Promise<T[]> {
    const items: T[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= maxPages; page++) {
      const body = await this.get<T[]>(`${path}${sep}page=${page}&per_page=${perPage}`);
      items.push(...(body.result ?? []));
      const info = body.result_info;
      const totalPages = info?.total_pages ?? (info?.total_count !== undefined ? Math.ceil(info.total_count / perPage) : undefined);
      if (totalPages !== undefined ? page >= totalPages : (body.result?.length ?? 0) < perPage) break;
    }
    return items;
  }
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  // One iterator shared by every worker: each takes the next item when it's free.
  const queue = items.entries();
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (const [index, item] of queue) results[index] = await fn(item);
  });
  await Promise.all(workers);
  return results;
}

const WORKER_NAME = "cf-token-expiration-notifier";

/** The User policy row to set to Read in the Cloudflare dashboard, per user permission (decision 56). */
const USER_POLICY_ROW: Record<string, string> = {
  "API Tokens Read": "API Tokens",
  "User Details Read": "User Details",
};

/** Fix hint for a failed call, word for word from spec 5.4. Dashboard sources never mention Wrangler. */
export function errorHint(error: CloudflareApiError | null, permission: string, source: Pick<SourceConfig, "secret" | "origin" | "kind">): string {
  const putSecret = `npx wrangler secret put ${source.secret} --name ${WORKER_NAME}`;
  if (error?.status === 403) {
    const row = USER_POLICY_ROW[permission];
    if (source.kind === "user" && row) {
      const which = source.origin === "config" ? `${source.secret}'s token` : "the token";
      return `Edit ${which} in My Profile > API Tokens and set ${row} to Read in its User policy, then select Continue to summary and Update token. The token value doesn't change. Then select Scan now.`;
    }
    return source.origin === "config" ? `Add ${permission} to ${source.secret}.` : `Add ${permission} to the token in My Profile > API Tokens.`;
  }
  if (error && (error.status === 401 || error.codes.some((c) => c === 1000 || c === 6003 || c === 6111))) {
    return source.origin === "config"
      ? `The token is invalid or expired. Create a new token, then run ${putSecret}.`
      : "The token is invalid or expired. Create a new user API token, then select Replace token here.";
  }
  if (error?.status === 429) return "Cloudflare rate-limited this scan. The next scan retries automatically.";
  return "The Cloudflare API returned an error. The next scan retries automatically.";
}

export const missingSecretHint = (secret: string) => `Run npx wrangler secret put ${secret} --name ${WORKER_NAME}.`;
