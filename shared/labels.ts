import type { CredentialType } from "./credentials.ts";

export const TYPE_LABEL: Record<CredentialType, string> = {
  account_token: "Account API token",
  user_token: "User API token",
  service_token: "Access service token",
  certificate: "Edge certificate",
  custom_hostname_certificate: "Custom hostname certificate",
  custom_certificate: "Custom certificate",
  origin_certificate: "Origin CA certificate",
  aop_certificate: "Authenticated Origin Pulls certificate",
  client_certificate: "Client certificate",
  mtls_certificate: "mTLS certificate",
  access_certificate: "Access mTLS certificate",
  gateway_certificate: "Gateway certificate",
};

export const CA_LABEL: Record<string, string> = {
  lets_encrypt: "Let's Encrypt",
  google: "Google Trust Services",
  ssl_com: "SSL.com",
  digicert: "DigiCert",
  sectigo: "Sectigo",
};

export const VALIDITY_LABEL: Record<number, string> = {
  14: "2 weeks",
  30: "1 month",
  90: "3 months",
  365: "1 year",
};

/** Credential pages (decision 41): each groups related types and has its own route. */
export interface TypePage {
  slug: string;
  label: string;
  /** The label inside a sentence: "No user API tokens found". */
  noun: string;
  types: CredentialType[];
}

export const TYPE_PAGES: TypePage[] = [
  { slug: "account-tokens", label: "Account API tokens", noun: "account API tokens", types: ["account_token"] },
  { slug: "user-tokens", label: "User API tokens", noun: "user API tokens", types: ["user_token"] },
  { slug: "service-tokens", label: "Access service tokens", noun: "Access service tokens", types: ["service_token"] },
  { slug: "edge-certificates", label: "Edge certificates", noun: "edge certificates", types: ["certificate", "custom_certificate", "custom_hostname_certificate"] },
  { slug: "origin-certificates", label: "Origin certificates", noun: "origin certificates", types: ["origin_certificate", "aop_certificate"] },
  { slug: "mtls-certificates", label: "mTLS certificates", noun: "mTLS certificates", types: ["client_certificate", "mtls_certificate", "access_certificate"] },
  { slug: "gateway-certificates", label: "Gateway certificates", noun: "Gateway certificates", types: ["gateway_certificate"] },
];

/** Every credential type is on exactly one page. */
export function pageForType(type: CredentialType): TypePage {
  const page = TYPE_PAGES.find((p) => p.types.includes(type));
  if (!page) throw new Error(`No credential page lists ${type}`);
  return page;
}

/**
 * One Access application's settings page, where managed OAuth is set (decision 61). The route comes from the current
 * dashboard's own route table (`/:accountId/one/access-controls/apps/edit/:id`); verify.
 */
export const accessAppUrl = (accountId: string, appId: string) =>
  `https://dash.cloudflare.com/${accountId}/one/access-controls/apps/edit/${encodeURIComponent(appId)}`;

/** Builds the Cloudflare dashboard link for a credential (spec 4.2; links marked "verify" there are checked by hand). */
export function cloudflareUrl(type: CredentialType, accountId: string, zoneName?: string | null): string {
  const zone = zoneName ?? "";
  switch (type) {
    case "account_token":
      return `https://dash.cloudflare.com/${accountId}/api-tokens`;
    case "user_token":
      return "https://dash.cloudflare.com/profile/api-tokens";
    case "service_token":
      return `https://one.dash.cloudflare.com/?to=/${accountId}/access/service-auth/service-tokens`;
    case "certificate":
    case "custom_certificate":
      return `https://dash.cloudflare.com/${accountId}/${zone}/ssl-tls/edge-certificates`;
    case "custom_hostname_certificate":
      return `https://dash.cloudflare.com/${accountId}/${zone}/ssl-tls/custom-hostnames`;
    case "origin_certificate":
    case "aop_certificate":
      return `https://dash.cloudflare.com/${accountId}/${zone}/ssl-tls/origin`;
    case "client_certificate":
      return `https://dash.cloudflare.com/${accountId}/${zone}/ssl-tls/client-certificates`;
    case "mtls_certificate":
      return `https://dash.cloudflare.com/${accountId}/ssl-tls/mtls-certificates`;
    case "access_certificate":
      return `https://one.dash.cloudflare.com/?to=/${accountId}/access/service-auth/mtls`;
    case "gateway_certificate":
      return `https://one.dash.cloudflare.com/?to=/${accountId}/traffic-policies/traffic-settings`;
  }
}
