import { Banner } from "@cloudflare/kumo";
import { InfoIcon, UserIcon } from "@phosphor-icons/react";
import type { TypePage } from "../../../shared/labels.ts";
import { useMe, useOAuth, useSources } from "../../api/queries";
import type { CredentialType, Source } from "../../api/types";
import { ActionBanner } from "../../components/ActionBanner";
import type { OptionalColumn } from "./columns";

/** Page descriptions for the credential type pages (decision 42). */
export const PAGE_DESCRIPTION: Record<string, string> = {
  "account-tokens": "API tokens owned by each Cloudflare account. Account members with the right role can see and change them.",
  "user-tokens": "API tokens that belong to individual people. Only each token's owner can see or change them.",
  "service-tokens": "Access service tokens that let services and devices reach Access applications without a user login.",
  "edge-certificates":
    "Universal, advanced, custom, and custom hostname (SSL for SaaS) certificates that Cloudflare serves to visitors. Cloudflare renews all of them except custom certificates.",
  "origin-certificates":
    "Origin CA certificates installed on origin servers, and the Authenticated Origin Pulls certificates Cloudflare presents to them. Cloudflare doesn't renew these.",
  "mtls-certificates": "API Shield client certificates, account mTLS certificates for Worker bindings and origin pulls, and Access mTLS root CAs.",
  "gateway-certificates": "Root CAs that Gateway uses to inspect HTTPS traffic. Every device that's inspected has to trust the active certificate.",
};

/** What the page's empty "All" view says when a scan found nothing of these types. */
export const PAGE_EMPTY: Record<string, string> = {
  "account-tokens": "The last scan found no account API tokens. Check that the account sources have Account API Tokens Read.",
  "user-tokens": "Nobody has added their user API tokens yet. Each person pastes a read-only user token on the Sources page.",
  "service-tokens": "The last scan found no Access service tokens.",
  "edge-certificates": "The last scan found no edge certificates.",
  "origin-certificates": "The last scan found no Origin CA or Authenticated Origin Pulls certificates.",
  "mtls-certificates": "The last scan found no client, mTLS, or Access mTLS certificates.",
  "gateway-certificates": "The last scan found no Gateway certificates.",
};

const TOKEN_COLUMNS: OptionalColumn[] = ["scope", "lastUsed", "usage", "permissions", "created", "modified", "createdBy"];
const CERT_COLUMNS: OptionalColumn[] = ["scope", "created"];
const SERVICE_COLUMNS: OptionalColumn[] = ["scope", "lastUsed", "created"];

export function columnsFor(page: TypePage | undefined): OptionalColumn[] | undefined {
  if (!page) return undefined;
  if (page.slug === "account-tokens" || page.slug === "user-tokens") return TOKEN_COLUMNS;
  if (page.slug === "service-tokens") return SERVICE_COLUMNS;
  return CERT_COLUMNS;
}

const RESOURCE_TYPE: Record<Source["coverage"][number]["resources"][number]["type"], CredentialType> = {
  account_tokens: "account_token",
  service_tokens: "service_token",
  certificates: "certificate",
  user_tokens: "user_token",
  custom_certificates: "custom_certificate",
  custom_hostnames: "custom_hostname_certificate",
  origin_certificates: "origin_certificate",
  aop_certificates: "aop_certificate",
  client_certificates: "client_certificate",
  mtls_certificates: "mtls_certificate",
  access_certificates: "access_certificate",
  gateway_certificates: "gateway_certificate",
};

const PERMISSION: Partial<Record<CredentialType, string>> = {
  custom_certificate: "SSL and Certificates Read",
  custom_hostname_certificate: "SSL and Certificates Read",
  origin_certificate: "SSL and Certificates Read",
  aop_certificate: "SSL and Certificates Read",
  client_certificate: "SSL and Certificates Read",
  mtls_certificate: "Account: SSL and Certificates Read",
  access_certificate: "Access: Mutual TLS Certificates Read",
  gateway_certificate: "Zero Trust Read",
};

/**
 * Notices at the top of a type page: user token coverage, managed OAuth settings longer than recommended (Access
 * service tokens, decisions 61 and 63), and types a source's token can't read.
 */
export function TypePageNotice({ page }: { page: TypePage }) {
  const sources = useSources();
  const me = useMe();
  const oauth = useOAuth(page.slug === "service-tokens");
  const data = sources.data;
  if (!data) return null;
  const myEmail = me.data?.email.toLowerCase();
  const meCovered = !myEmail || data.sources.some((s) => s.kind === "user" && s.userEmail?.toLowerCase() === myEmail);

  if (page.slug === "user-tokens") {
    const c = data.userCoverage;
    const coverage = c.available ? ` ${c.covered.length} of ${c.totalMembers} account members are covered.` : "";
    // Decision 57: user tokens seen in the audit logs whose owners haven't added a token.
    const unknown = data.unknownTokens.items.filter((t) => t.kind === "user" && !t.ownerCovered).length;
    const unknownText = unknown ? ` ${unknown} ${unknown === 1 ? "user token was" : "user tokens were"} used in the last 7 days without being monitored.` : "";
    return (
      <ActionBanner
        variant="secondary"
        icon={<UserIcon weight="fill" />}
        title="Each person adds their own user API tokens"
        description={`Cloudflare only shows a user's API tokens to that user, so nobody else can list them: not account admins, and not this dashboard. To monitor yours, paste a read-only user API token (API Tokens Read and User Details Read) on the Sources page.${coverage}${unknownText}`}
        action={
          <>
            {!meCovered && (
              <Banner.Action variant="secondary" href="/sources?add=user">
                Add your user API token
              </Banner.Action>
            )}
            <Banner.Action variant="secondary" href="/sources">
              View coverage
            </Banner.Action>
          </>
        }
      />
    );
  }

  if (page.slug === "service-tokens") {
    // Decision 61: managed OAuth is the per-person alternative to service tokens. Its grants can't be listed, so the
    // OAuth page checks each app's settings (decision 63); this page only points there when one is longer than recommended.
    const flagged = oauth.data?.managedOAuth.apps.filter((a) => a.findings.length > 0) ?? [];
    const first = flagged[0];
    if (first) {
      return (
        <ActionBanner
          variant="secondary"
          icon={<InfoIcon weight="fill" />}
          title={
            flagged.length === 1
              ? `${first.name} has managed OAuth settings longer than recommended`
              : `${flagged.length} Access applications have managed OAuth settings longer than recommended`
          }
          description="Managed OAuth lets CLIs and AI agents sign in to Access applications for a person, instead of using a service token. Cloudflare doesn't list those sign-ins, so they aren't on this page. The OAuth page shows each application's settings and what to change."
          action={
            <Banner.Action variant="secondary" href="/oauth#managed-oauth">
              View OAuth settings
            </Banner.Action>
          }
        />
      );
    }
  }

  const missing = data.sources.flatMap((s) =>
    s.coverage.flatMap((cov) =>
      cov.resources
        .filter((r) => r.optional && !r.ok && r.httpStatus === 403 && page.types.includes(RESOURCE_TYPE[r.type]))
        .map((r) => ({ source: s, permission: PERMISSION[RESOURCE_TYPE[r.type]] ?? "the right permission" })),
    ),
  );
  if (missing.length === 0) return null;
  const permissions = [...new Set(missing.map((m) => m.permission))];
  const secrets = [...new Set(missing.map((m) => m.source.secretName ?? `${m.source.label}'s token`))];
  return (
    <Banner
      variant="secondary"
      icon={<InfoIcon weight="fill" />}
      title={`Some ${page.noun} can't be checked`}
      description={`Add ${permissions.join(" and ")} to ${secrets.join(", ")} to include them. Editing a token's permissions keeps its value, so nothing else changes. Then select Scan now.`}
    />
  );
}
