// Access applications with managed OAuth (decision 61): each app's grant settings against Cloudflare's
// recommendations. Cloudflare doesn't list the grants themselves, so the settings are what can be checked.
import { useEffect, useRef, type ReactNode } from "react";
import { Banner, Empty, LayerCard, Link, Table, Text } from "@cloudflare/kumo";
import { ShieldCheckIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { formatOAuthDuration } from "../../../shared/oauth.ts";
import type { ManagedOAuthApp, ManagedOAuthSummary, OAuthFinding } from "../../api/types";
import { Breakable } from "../../components/Breakable";
import { OAuthSettingsBadge } from "../../components/status";

const APP_TYPE_LABEL: Record<string, string> = {
  self_hosted: "Self-hosted application",
  mcp: "MCP server",
  mcp_portal: "MCP server portal",
  end_user: "End user application",
};

/** Cloudflare documents the access token default; the grant session's default isn't documented. */
const GRANT_DEFAULT = "Cloudflare default";
const ACCESS_TOKEN_DEFAULT = "Default (15 minutes)";

const FINDING_ACTION: Record<OAuthFinding, string> = {
  long_grant: "Shorten the grant session duration to 2 weeks or less.",
  long_access_token: "Shorten the access token lifetime to 15 minutes or less.",
};

/** Accounts without either permission; the narrower one first (least privilege). */
const PERMISSIONS = "Access: Apps and Policies Read or Zero Trust Read";

function AppName({ app }: { app: ManagedOAuthApp }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="font-medium break-words">
        <Breakable text={app.name} />
      </span>
      {app.domain && (
        <span className="text-kumo-subtle break-words">
          <Breakable text={app.domain} />
        </span>
      )}
      <span className="text-kumo-subtle">{APP_TYPE_LABEL[app.type] ?? app.type}</span>
      {/* Its own line, so names like "Acme - Production" don't split at the hyphen. */}
      <span className="text-kumo-subtle">{app.account.name}</span>
    </div>
  );
}

/** A duration, with a warning icon (matching the badge's) when it's longer than recommended. */
function Duration({ value, longer, fallback }: { value: string | null; longer: boolean; fallback: string }) {
  return (
    <span className="flex items-start gap-1.5">
      {longer && (
        <span className="flex h-lh shrink-0 items-center">
          <WarningCircleIcon weight="fill" size={16} className="text-kumo-warning" aria-hidden />
        </span>
      )}
      <span className="wrap-anywhere">
        <DurationText text={formatOAuthDuration(value, fallback)} />
        {longer && <span className="sr-only"> (longer than recommended)</span>}
      </span>
    </span>
  );
}

/** "about 30 days (730h)" wraps before the hours, never between the number and its unit. */
function DurationText({ text }: { text: string }) {
  const at = text.indexOf(" (");
  if (at < 0) return <>{text}</>;
  return (
    <>
      <span className="whitespace-nowrap">{text.slice(0, at)}</span> {text.slice(at + 1)}
    </>
  );
}

function AllowedClients({ app }: { app: ManagedOAuthApp }) {
  const r = app.clientRegistration;
  const allowed = [...(r?.anyLocalhost ? ["Any localhost client"] : []), ...(r?.anyLoopback ? ["Any loopback (127.0.0.1) client"] : []), ...(r?.allowedUris ?? [])];
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {!r ? (
        <li className="text-kumo-subtle">Dynamic registration off</li>
      ) : allowed.length === 0 ? (
        <li className="text-kumo-subtle">Dynamic registration on, no redirect URIs allowed</li>
      ) : (
        allowed.map((line) => (
          <li key={line} className="break-words">
            <Breakable text={line} />
          </li>
        ))
      )}
      {app.deviceAuthorization && <li>Device sign-in (device authorization grant) on</li>}
    </ul>
  );
}

/** The fix for a row with a finding, and a link to the app's own settings page. */
function Fix({ app }: { app: ManagedOAuthApp }) {
  if (app.findings.length === 0) return null;
  return (
    <span>
      {app.findings.map((f) => FINDING_ACTION[f]).join(" ")} Change it under Advanced settings &gt; Managed OAuth.{" "}
      <Link href={app.cloudflareUrl} target="_blank" rel="noopener noreferrer">
        Edit in Cloudflare <Link.ExternalIcon />
        <span className="sr-only">
          {" "}
          {app.name} in {app.account.name} (opens in a new tab)
        </span>
      </Link>
    </span>
  );
}

const longer = (app: ManagedOAuthApp, finding: OAuthFinding) => app.findings.includes(finding);

/** One setting on a card: label and value side by side. */
function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-kumo-subtle">{label}</dt>
      <dd className="m-0 min-w-0">{children}</dd>
    </>
  );
}

export function ManagedOAuth({ data }: { data: ManagedOAuthSummary }) {
  const ref = useRef<HTMLElement>(null);
  // The Access service tokens page links here (/oauth#managed-oauth); the section only exists once data loads.
  useEffect(() => {
    if (window.location.hash === "#managed-oauth") ref.current?.scrollIntoView({ block: "start" });
  }, []);

  return (
    // The mobile header is sticky, so the jump leaves room for it.
    <section id="managed-oauth" ref={ref} aria-labelledby="managed-oauth-heading" className="flex scroll-mt-16 flex-col gap-3 text-base md:scroll-mt-4">
      <div className="flex flex-col gap-1.5">
        <Text as="h2" variant="heading" id="managed-oauth-heading">Access applications with managed OAuth</Text>
        <p className="m-0 text-base text-kumo-subtle">
          Managed OAuth lets CLIs and AI agents sign in to an Access application as a person. Each sign-in gets a short-lived access token
          and a refresh token that keeps it signed in until the grant session ends, and anyone who copies that refresh token can use the app
          until then. Cloudflare doesn't list these sign-ins, so this checks each application's settings against Cloudflare's
          recommendation: access tokens of 5 to 15 minutes, grant sessions of 1 to 2 weeks.
        </p>
      </div>
      {!data.checked ? (
        <p className="m-0 text-base text-kumo-subtle">
          Managed OAuth settings appear after the next scan of all credentials. Select Scan now to check them now.
        </p>
      ) : !data.available ? (
        <Banner
          variant="secondary"
          title="Can't check managed OAuth"
          description={`Add ${PERMISSIONS} to an account source to check the managed OAuth settings of its Access applications.`}
        />
      ) : data.apps.length === 0 ? (
        <Empty size="sm" icon={<ShieldCheckIcon size={32} className="text-kumo-inactive" />} title="No Access application uses managed OAuth" />
      ) : (
        <>
          {/* A table only from 1280px, where its columns fit. Below its minimum width it scrolls instead of hiding What to do. */}
          {/* text-pretty, so a wrapped value doesn't leave a short last word alone (decision 68). */}
          <LayerCard className="hidden p-0 text-pretty xl:block">
            <div className="overflow-x-auto">
              <Table layout="fixed" className="min-w-[900px]">
                {/* Shares of the width, so long values get room as the page widens. The first column matches the sign-ins table (decision 68). */}
                <colgroup>
                  <col className="w-[24%]" />
                  <col className="w-[14%]" />
                  <col className="w-[13%]" />
                  <col className="w-[22%]" />
                  <col />
                </colgroup>
                <Table.Header variant="compact">
                  <Table.Row>
                    <Table.Head>Application</Table.Head>
                    {/* Short headers so each fits on one line; the list labels and fix text use Cloudflare's full names (decision 68). */}
                    <Table.Head>Grant session</Table.Head>
                    <Table.Head>Access token</Table.Head>
                    <Table.Head>Allowed clients</Table.Head>
                    <Table.Head>What to do</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {data.apps.map((app) => (
                    <Table.Row key={`${app.account.id}:${app.appId}`}>
                      <Table.Cell className="align-top"><AppName app={app} /></Table.Cell>
                      <Table.Cell className="align-top">
                        <Duration value={app.grantDuration} longer={longer(app, "long_grant")} fallback={GRANT_DEFAULT} />
                      </Table.Cell>
                      <Table.Cell className="align-top">
                        <Duration value={app.accessTokenLifetime} longer={longer(app, "long_access_token")} fallback={ACCESS_TOKEN_DEFAULT} />
                      </Table.Cell>
                      <Table.Cell className="align-top"><AllowedClients app={app} /></Table.Cell>
                      <Table.Cell className="align-top">
                        <div className="flex flex-col items-start gap-1.5">
                          <OAuthSettingsBadge longer={app.findings.length > 0} />
                          <Fix app={app} />
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          </LayerCard>
          <LayerCard className="p-0 text-pretty xl:hidden">
            <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
              {data.apps.map((app) => (
                <li key={`${app.account.id}:${app.appId}`} className="flex flex-col gap-2.5 px-4 py-3">
                  {/* The status first, so nobody has to read the whole card to know whether the app is fine. */}
                  <div className="flex flex-col items-start gap-1.5">
                    <AppName app={app} />
                    <OAuthSettingsBadge longer={app.findings.length > 0} />
                  </div>
                  <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                    <Setting label="Grant session duration">
                      <Duration value={app.grantDuration} longer={longer(app, "long_grant")} fallback={GRANT_DEFAULT} />
                    </Setting>
                    <Setting label="Access token lifetime">
                      <Duration value={app.accessTokenLifetime} longer={longer(app, "long_access_token")} fallback={ACCESS_TOKEN_DEFAULT} />
                    </Setting>
                    <Setting label="Allowed clients">
                      <AllowedClients app={app} />
                    </Setting>
                  </dl>
                  <Fix app={app} />
                </li>
              ))}
            </ul>
          </LayerCard>
        </>
      )}
      {data.available && data.unreadableAccounts.length > 0 && (
        <p className="m-0 text-base text-kumo-subtle">
          Access applications in {data.unreadableAccounts.join(", ")} aren't checked because{" "}
          {data.unreadableAccounts.length === 1 ? "its source doesn't" : "their sources don't"} have {PERMISSIONS}.
        </p>
      )}
    </section>
  );
}
