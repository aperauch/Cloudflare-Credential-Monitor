// Helpers for npm run setup, deploy, and teardown (decision 62): running the cf CLI, asking questions, and reading and
// writing deployment.json. Node runs these .ts files directly (type stripping, Node 22.18 or later).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

export const ROOT = resolve(import.meta.dirname, "..");
export const DEPLOYMENT_FILE = join(ROOT, "deployment.json");
const CF = join(ROOT, "node_modules", "cf", "bin", "cf");

export type Region = "public" | "fedramp-high";

export interface CfOptions {
  /** The account every request goes to (CLOUDFLARE_ACCOUNT_ID). */
  accountId?: string;
  region?: Region;
  /**
   * Run inside the project, where cf loads cloudflare.config.ts. Only once deployment.json is complete; everything
   * before that runs in a scratch directory so a half-written deployment.json can't break it.
   */
  inProject?: boolean;
}

export class CfError extends Error {
  readonly command: string;

  constructor(command: string, message: string) {
    super(message);
    this.name = "CfError";
    this.command = command;
  }
}

let scratch: string | null = null;
const scratchDir = () => (scratch ??= mkdtempSync(join(tmpdir(), "credential-monitor-")));

/** A private temporary directory (mode 700) for the secrets file. Removed by `cleanup()`. */
export const privateDir = () => scratchDir();

export function cleanup(): void {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = null;
}

// Ctrl-C or a closed terminal ends the script without running `finally`, which would leave the secrets file behind.
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]] as const) {
  process.once(signal, () => {
    cleanup();
    process.exit(code);
  });
}

/** These variables take precedence over cloudflare.config.ts, so they're set from the deployment, never inherited. */
function cfEnv(o: CfOptions): NodeJS.ProcessEnv {
  const { CLOUDFLARE_COMPLIANCE_REGION: _region, ...env } = process.env;
  return {
    ...env,
    ...(o.accountId ? { CLOUDFLARE_ACCOUNT_ID: o.accountId } : {}),
    ...(o.region === "fedramp-high" ? { CLOUDFLARE_COMPLIANCE_REGION: "fedramp-high" } : {}),
  };
}

/** cf's error box ("┌ APIError │ … └") as one plain line. */
const plain = (text: string) =>
  text
    .split("\n")
    .map((l) => l.replace(/^[│┌└◆\s]+/, "").trim())
    .filter((l) => l && !/^APIError$|^Error$/.test(l))
    .join(" ")
    .slice(0, 600);

const TRANSIENT = /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|Envelope Error|timed out|\b50[234]\b/i;
/** Time limits for every cf call: a JSON call, and a deploy or migration (which can ask questions). */
const JSON_TIMEOUT_MS = 2 * 60_000;
const RUN_TIMEOUT_MS = 15 * 60_000;

/** Blocks for `ms` without a busy loop; the scripts call cf synchronously, so retries wait the same way. */
const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Exponential backoff with jitter: about 1 s, then 2 s. */
const backoffMs = (attempt: number) => Math.round(1000 * 2 ** (attempt - 1) * (0.5 + Math.random()));

/**
 * Runs a cf command that prints JSON and returns it parsed, as `unknown`: callers check its shape with `cfList()` or
 * `cfObject()`, so external data is parsed at the boundary. Retries network hiccups and timeouts twice.
 */
export function cfJson(args: string[], o: CfOptions = {}): unknown {
  const command = `cf ${args.filter((a) => !a.startsWith("{")).join(" ")}`;
  for (let attempt = 1; ; attempt++) {
    const r = spawnSync(process.execPath, [CF, ...args, "-q"], {
      cwd: o.inProject ? ROOT : scratchDir(),
      env: cfEnv(o),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: JSON_TIMEOUT_MS,
    });
    const out = r.stdout ?? "";
    if (r.status === 0) {
      const start = out.search(/[[{]/);
      try {
        const parsed: unknown = JSON.parse(start < 0 ? "null" : out.slice(start));
        return parsed;
      } catch {
        throw new CfError(command, `${command} didn't print JSON: ${plain(out)}`);
      }
    }
    const timedOut = r.error !== undefined && "code" in r.error && r.error.code === "ETIMEDOUT";
    const message = timedOut ? `${command} timed out after ${JSON_TIMEOUT_MS / 60_000} minutes` : plain(`${r.stderr ?? ""}\n${out}`) || `exit code ${r.status}`;
    if (attempt < 3 && TRANSIENT.test(message)) {
      sleepSync(backoffMs(attempt));
      continue;
    }
    throw new CfError(command, message);
  }
}

const describe = (args: string[]) => `cf ${args.filter((a) => !a.startsWith("{")).join(" ")}`;

/** A cf result that must be a list of objects, such as `accounts list`. */
export function cfList(args: string[], o: CfOptions = {}): Record<string, unknown>[] {
  const value = cfJson(args, o);
  if (!Array.isArray(value)) throw new CfError(describe(args), `${describe(args)} didn't return a list`);
  return value.filter(isRecord);
}

/** A cf result that must be one object, such as a created resource. */
export function cfObject(args: string[], o: CfOptions = {}): Record<string, unknown> {
  const value = cfJson(args, o);
  if (!isRecord(value)) throw new CfError(describe(args), `${describe(args)} didn't return an object`);
  return value;
}

/** Runs a cf command with its output shown (deploys, migrations). Returns whether it succeeded. */
export function cfRun(args: string[], o: CfOptions = {}, input: "inherit" | "ignore" = "inherit"): boolean {
  const r = spawnSync(process.execPath, [CF, ...args], {
    cwd: o.inProject ? ROOT : scratchDir(),
    env: cfEnv(o),
    stdio: [input, "inherit", "inherit"],
    timeout: RUN_TIMEOUT_MS,
  });
  if (r.error !== undefined && "code" in r.error && r.error.code === "ETIMEDOUT") {
    console.error(`${describe(args)} didn't finish in ${RUN_TIMEOUT_MS / 60_000} minutes, so it was stopped.`);
  }
  return r.status === 0;
}

// ---------------------------------------------------------------- output

const color = process.stdout.isTTY && !process.env["NO_COLOR"];
const paint = (code: string, text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
export const bold = (text: string) => paint("1", text);
export const dim = (text: string) => paint("2", text);
export const step = (text: string) => console.log(`\n${bold(text)}`);
export const ok = (text: string) => console.log(`  ${paint("32", "✓")} ${text}`);
export const info = (text: string) => console.log(`  ${text}`);
export const warn = (text: string) => console.log(`  ${paint("33", "!")} ${text}`);
export const fail = (text: string) => console.error(`\n${paint("31", "✗")} ${text}`);

// ---------------------------------------------------------------- questions

/**
 * Asks questions on a terminal, or reads answers line by line from piped input. With `yes`, every question takes its
 * default, and a question without one stops the script.
 */
export class Prompter {
  private piped: string[] | null = null;
  private readonly yes: boolean;

  private constructor(yes: boolean) {
    this.yes = yes;
  }

  static async create(yes: boolean): Promise<Prompter> {
    const p = new Prompter(yes);
    if (!yes && !process.stdin.isTTY) {
      let input = "";
      for await (const chunk of process.stdin) input += String(chunk);
      p.piped = input.split(/\r?\n/);
    }
    return p;
  }

  private async line(question: string): Promise<string> {
    if (this.piped) {
      const answer = this.piped.shift();
      if (answer === undefined) throw new Error(`No answer for "${question.trim()}" in the piped input.`);
      console.log(`${question}${answer}`);
      return answer.trim();
    }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return (await rl.question(question)).trim();
    } finally {
      rl.close();
    }
  }

  /** A free-text answer. `check` returns a problem to show, or null. */
  async ask(question: string, fallback: string | undefined, check: (value: string) => string | null = () => null): Promise<string> {
    if (this.yes) {
      if (fallback === undefined || check(fallback) !== null) throw new Error(`--yes needs a value for "${question}" (${fallback === undefined ? "none in deployment.json" : check(fallback)}).`);
      info(`${question}: ${fallback}`);
      return fallback;
    }
    for (;;) {
      const answer = (await this.line(`  ${question}${fallback ? dim(` [${fallback}]`) : ""}: `)) || fallback || "";
      const problem = answer ? check(answer) : "This is required.";
      if (!problem) return answer;
      warn(problem);
      if (this.piped) throw new Error(problem);
    }
  }

  async confirm(question: string, fallback: boolean): Promise<boolean> {
    if (this.yes) return fallback;
    for (;;) {
      const answer = (await this.line(`  ${question} ${dim(fallback ? "[Y/n]" : "[y/N]")} `)).toLowerCase();
      if (!answer) return fallback;
      if (answer === "y" || answer === "yes") return true;
      if (answer === "n" || answer === "no") return false;
      warn("Answer y or n.");
      if (this.piped) throw new Error(`Expected y or n for "${question}".`);
    }
  }

  async choose<T extends string>(question: string, options: { value: T; label: string }[], fallback: T): Promise<T> {
    if (this.yes) {
      info(`${question}: ${options.find((o) => o.value === fallback)?.label ?? fallback}`);
      return fallback;
    }
    console.log(`  ${question}`);
    options.forEach((o, i) => console.log(`    ${i + 1}. ${o.label}${o.value === fallback ? dim(" (default)") : ""}`));
    for (;;) {
      const answer = await this.line(`  Choose 1–${options.length}: `);
      if (!answer) return fallback;
      const picked = options[Number(answer) - 1];
      if (picked) return picked.value;
      warn(`Enter a number from 1 to ${options.length}.`);
      if (this.piped) throw new Error(`Expected a number for "${question}".`);
    }
  }

  /** A secret, not echoed on a terminal. Never logged. */
  async secret(question: string): Promise<string> {
    if (this.yes) throw new Error(`--yes can't answer "${question}". Run npm run setup without --yes.`);
    if (this.piped) {
      const answer = this.piped.shift();
      if (answer === undefined) throw new Error(`No answer for "${question}" in the piped input.`);
      console.log(`  ${question}: ${answer.trim() ? "********" : ""}`);
      return answer.trim();
    }
    process.stdout.write(`  ${question}: `);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    return new Promise((done, reject) => {
      let value = "";
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === "\r" || ch === "\n") {
            stdin.off("data", onData);
            stdin.setRawMode(false);
            stdin.pause();
            process.stdout.write("\n");
            done(value.trim());
            return;
          }
          if (ch === "\u0003") {
            stdin.setRawMode(false);
            reject(new Error("Cancelled."));
            return;
          }
          if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
          else value += ch;
        }
      };
      stdin.on("data", onData);
    });
  }
}

/** deployment.json as stored, or null when there isn't one (or it isn't JSON). */
export function readDeploymentFile(): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8"));
    return isRecord(raw) ? raw : null;
  } catch {
    return null;
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Splits "a@x.gov, b@x.gov" into trimmed, lower-case, unique values. */
export const list = (value: string) => [...new Set(value.split(/[\s,]+/).map((v) => v.trim().toLowerCase()).filter(Boolean))];
