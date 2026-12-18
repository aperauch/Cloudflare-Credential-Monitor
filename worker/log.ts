// Structured logs for Workers Logs: one JSON object per event, a snake_case event name, and the
// request or scan run it belongs to. Fields must never hold secret values (tokens, webhook URLs, header values) or
// personal data such as email addresses: log the Access user ID, credential IDs, and source IDs instead.
export type LogFields = Record<string, unknown>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, error: unknown, fields?: LogFields): void;
  child(fields: LogFields): Logger;
}

/** A request path for logs: a segment holding an email address (`DELETE /api/admins/:email`) becomes ":email". */
export const logPath = (path: string) =>
  path
    .split("/")
    .map((segment) => (/@|%40/i.test(segment) ? ":email" : segment))
    .join("/");

/** An audit actor or target for logs: "system" or an ID as is, an email address as `email` (D1 `audit_log` keeps it). */
export const logIdentity = (value: string | null, email: string) => (value !== null && value.includes("@") ? email : value);

export function errorFields(error: unknown): LogFields {
  if (error instanceof Error) return { error_name: error.name, error_message: error.message, error_stack: error.stack ?? null };
  return { error_message: String(error) };
}

export function createLogger(context: LogFields = {}): Logger {
  return {
    info: (event, fields) => console.log({ level: "info", event, ...context, ...fields }),
    warn: (event, fields) => console.warn({ level: "warn", event, ...context, ...fields }),
    error: (event, error, fields) => console.error({ level: "error", event, ...context, ...fields, ...errorFields(error) }),
    child: (fields) => createLogger({ ...context, ...fields }),
  };
}
