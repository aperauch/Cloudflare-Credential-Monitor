// Classifies where an API request came from (decision 37). Shared by the Worker and the dashboard fixtures.

export type Network = "worker" | "cloudflare" | "external";

/** Address that Cloudflare Workers subrequests use when they call the Cloudflare API (seen in audit logs). */
const WORKERS_EGRESS = "2a06:98c0:3600::103";

// Cloudflare's published ranges (https://www.cloudflare.com/ips/). Requests from these come from a Worker,
// WARP or Gateway egress, or another Cloudflare service.
const CLOUDFLARE_V4 = [
  "173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
  "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
  "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
];
const CLOUDFLARE_V6 = ["2400:cb00::/32", "2606:4700::/32", "2803:f800::/32", "2405:b500::/32", "2405:8100::/32", "2a06:98c0::/29", "2c0f:f248::/32"];

function v4ToBigInt(ip: string): bigint | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = (value << 8n) | BigInt(n);
  }
  return value;
}

function v6ToBigInt(ip: string): bigint | null {
  if (!ip.includes(":")) return null;
  const [head, tail] = ip.split("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail !== undefined && tail !== "" ? tail.split(":") : [];
  if (ip.includes("::") ? headParts.length + tailParts.length > 7 : headParts.length !== 8) return null;
  const parts = [...headParts, ...Array(8 - headParts.length - tailParts.length).fill("0"), ...tailParts];
  let value = 0n;
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    value = (value << 16n) | BigInt(parseInt(part, 16));
  }
  return value;
}

function inRanges(ip: string, ranges: string[], parse: (ip: string) => bigint | null, bits: number): boolean {
  const value = parse(ip);
  if (value === null) return false;
  return ranges.some((range) => {
    const [base = "", prefix] = range.split("/");
    const baseValue = parse(base);
    if (baseValue === null) return false;
    const shift = BigInt(bits - Number(prefix));
    return value >> shift === baseValue >> shift;
  });
}

export function classifyIp(ip: string | null | undefined): Network | null {
  if (!ip) return null;
  const normalized = ip.trim().toLowerCase();
  if (normalized === WORKERS_EGRESS) return "worker";
  if (v4ToBigInt(normalized) === null && v6ToBigInt(normalized) === null) return null;
  if (inRanges(normalized, CLOUDFLARE_V4, v4ToBigInt, 32) || inRanges(normalized, CLOUDFLARE_V6, v6ToBigInt, 128)) return "cloudflare";
  return "external";
}

export const NETWORK_LABEL: Record<Network, string> = {
  worker: "Cloudflare Worker",
  cloudflare: "Cloudflare network",
  external: "External",
};

const CLIENTS: [RegExp, string][] = [
  [/^wrangler\/([\d.]+)/i, "Wrangler"],
  [/^cf-cli\/([\d.]+)/i, "cf CLI"],
  [/^cloudflare-mcp\b/i, "Cloudflare MCP server"],
  [/terraform-provider-cloudflare\/([\d.]+)/i, "Terraform provider"],
  [/terraform\/([\d.]+)/i, "Terraform"],
  [/pulumi/i, "Pulumi"],
  [/cloudflare-go\/v?([\d.]+)/i, "cloudflare-go"],
  [/cloudflare\/python\/([\d.]+)|cloudflare-python/i, "Cloudflare Python SDK"],
  [/cloudflare\/(?:js|node)\/([\d.]+)|cloudflare-typescript/i, "Cloudflare TypeScript SDK"],
  [/^curl\/([\d.]+)/i, "curl"],
  [/python-requests\/([\d.]+)/i, "Python requests"],
  [/python-urllib\/([\d.]+)/i, "Python urllib"],
  [/aiohttp\/([\d.]+)/i, "Python aiohttp"],
  [/httpx\/([\d.]+)/i, "Python httpx"],
  [/go-http-client\/([\d.]+)/i, "Go HTTP client"],
  [/^node-fetch|undici|^node\b/i, "Node.js"],
  [/postmanruntime\/([\d.]+)/i, "Postman"],
  [/insomnia\/([\d.]+)/i, "Insomnia"],
  [/okhttp\/([\d.]+)/i, "OkHttp"],
  [/^ansible|ansible-httpget/i, "Ansible"],
  [/mozilla\/5\.0/i, "Browser"],
];

/** "Wrangler 4.130.0", "curl 8.7.1", or the raw user agent cut to 60 characters. Null when there's no user agent. */
export function clientFromUserAgent(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  for (const [pattern, name] of CLIENTS) {
    const match = pattern.exec(userAgent);
    if (match) return match[1] ? `${name} ${match[1]}` : name;
  }
  return userAgent.length > 60 ? `${userAgent.slice(0, 59)}…` : userAgent;
}
