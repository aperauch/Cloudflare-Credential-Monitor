// Channel secrets (webhook URL, auth header value, signing secret) and dashboard user tokens (decision 56) are stored
// encrypted with AES-GCM using the CHANNEL_SECRET_KEY Worker secret: 32 random bytes, base64-encoded (spec 12).
// "v1" has no additional data (channel secrets). "v2" binds the ciphertext to a context such as the table, column, and
// row, so a value copied into another column (for example a user token into a webhook header) can't be decrypted there.
import { HttpError, secretValue } from "./lib.ts";

let cachedKey: { raw: string; key: CryptoKey } | null = null;

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

async function channelKey(env: Env): Promise<CryptoKey> {
  const raw = secretValue(env, "CHANNEL_SECRET_KEY");
  if (!raw) throw new HttpError(500, "missing_key", "The CHANNEL_SECRET_KEY Worker secret isn't set, so secrets can't be stored.");
  if (cachedKey?.raw === raw) return cachedKey.key;
  const bytes = fromBase64(raw);
  if (bytes.length !== 32) throw new HttpError(500, "invalid_key", "CHANNEL_SECRET_KEY must be 32 bytes, base64-encoded.");
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  cachedKey = { raw, key };
  return key;
}

/** Throws the same 500 as encryptSecret when the key is missing or invalid, before any other work is done. */
export async function assertSecretKey(env: Env): Promise<void> {
  await channelKey(env);
}

const params = (iv: Uint8Array, context: string | undefined) =>
  context === undefined ? { name: "AES-GCM", iv } : { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(context) };

export async function encryptSecret(env: Env, plaintext: string, context?: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(params(iv, context), await channelKey(env), new TextEncoder().encode(plaintext)));
  const out = new Uint8Array(iv.length + cipher.length);
  out.set(iv);
  out.set(cipher, iv.length);
  return `${context === undefined ? "v1" : "v2"}:${toBase64(out)}`;
}

/** `context` must match the one used to encrypt; a v2 value never decrypts without it. */
export async function decryptSecret(env: Env, stored: string | null, context?: string): Promise<string | null> {
  if (!stored) return null;
  const [version, payload] = stored.split(":");
  if (!payload || (version !== "v1" && version !== "v2")) throw new Error("Unknown secret format");
  if ((version === "v2") !== (context !== undefined)) throw new Error("Secret used in the wrong place");
  const bytes = fromBase64(payload);
  const plain = await crypto.subtle.decrypt(params(bytes.slice(0, 12), version === "v2" ? context : undefined), await channelKey(env), bytes.slice(12));
  return new TextDecoder().decode(plain);
}

/** `sha256=<hex HMAC-SHA256 of the raw body>` for the X-Signature-256 header (spec 5.10). */
export async function signBody(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return `sha256=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}
