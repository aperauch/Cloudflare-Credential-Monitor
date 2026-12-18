import type { ApiErrorBody } from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string> | undefined;

  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/** Access sends expired sessions to its login page, so API calls see a redirect or non-JSON. */
export class SessionExpiredError extends Error {
  constructor() {
    super("Your session expired.");
    this.name = "SessionExpiredError";
  }
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  /** TanStack Query's signal, so leaving a screen cancels its in-flight requests. */
  signal?: AbortSignal;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  if (__FIXTURES__) {
    const fixtures = await import("./fixtures");
    const name = fixtures.activeFixture();
    if (name) return fixtures.handleFixtureRequest<T>(name, path, options);
  }

  const method = options.method ?? "GET";
  const response = await fetch(path, {
    method,
    redirect: "manual",
    credentials: "same-origin",
    // Mutations always declare JSON: the API requires it as CSRF protection (spec 12).
    headers: method === "GET" ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  if (response.type === "opaqueredirect" || response.status === 401) {
    throw new SessionExpiredError();
  }
  if (response.status === 204) return undefined as T;

  const isJson = (response.headers.get("content-type") ?? "").includes("application/json");
  if (!isJson) {
    if (response.ok) throw new SessionExpiredError();
    throw new ApiError(response.status, "http_error", `The dashboard API returned an error (${response.status}).`);
  }

  const data: unknown = await response.json();
  if (!response.ok) {
    const error = (data as Partial<ApiErrorBody>).error;
    throw new ApiError(
      response.status,
      error?.code ?? "http_error",
      error?.message ?? `The dashboard API returned an error (${response.status}).`,
      error?.fields,
    );
  }
  return data as T;
}
