import { useEffect, useId, useState, type ReactNode } from "react";
import {
  Banner,
  ClipboardText,
  Code,
  Collapsible,
  Empty,
  InlineCopyText,
  LayerDialog,
  Link,
  Radio,
  SensitiveInput,
  SkeletonLine,
  Table,
  useKumoToastManager,
} from "@cloudflare/kumo";
import { TYPE_PAGES } from "../../../shared/labels.ts";
import { ApiError } from "../../api/client";
import { useAddUserToken, useIsAdmin, useMe, useRemoveSource, useScanRun } from "../../api/queries";
import type { Source } from "../../api/types";
import { useScanNow } from "../../components/ScanNow";
import { useMediaQuery } from "../../lib/use-media-query";
import { formatAbsolute, formatNumber } from "../../lib/format";

const WORKER = "cf-token-expiration-notifier";

/** Spec 5.7: what failed in one scan run and how to fix it. `open` follows `?run=`. */
export function ScanErrorsDialog({ runId, onOpenChange }: { runId: string | null; onOpenChange: (open: boolean) => void }) {
  const run = useScanRun(runId);
  const data = run.data;
  const errors = data?.errors ?? [];
  return (
    <LayerDialog.Root open={Boolean(runId)} onOpenChange={onOpenChange}>
      <LayerDialog.Content size="lg">
        <LayerDialog.Title>Scan errors{data ? ` · ${formatAbsolute(data.startedAt)}` : ""}</LayerDialog.Title>
        <LayerDialog.Description>
          {data
            ? errors.length === 0
              ? "This scan had no errors."
              : `${formatNumber(data.errorCount)} ${data.errorCount === 1 ? "error" : "errors"}. ${data.status === "failed" ? "Nothing could be scanned." : "Everything else in this scan succeeded."}`
            : "Loading this scan's errors."}
        </LayerDialog.Description>
        <LayerDialog.Body>
          {run.isError ? (
            <Banner
              variant="error"
              size="sm"
              description="Couldn't load this scan's errors. Try again."
              action={<Banner.Action variant="secondary" onClick={() => void run.refetch()}>Try again</Banner.Action>}
            />
          ) : run.isPending ? (
            <div className="flex flex-col gap-3">
              {Array.from({ length: 4 }, (_, i) => (
                <SkeletonLine key={i} minWidth={40} maxWidth={96} />
              ))}
            </div>
          ) : errors.length === 0 ? (
            <Empty size="sm" title="This scan had no errors" />
          ) : (
            <>
              <div className="hidden md:block">
                <Table layout="fixed">
                  <Table.Header variant="compact">
                    <Table.Row>
                      <Table.Head>Source</Table.Head>
                      <Table.Head>Scope</Table.Head>
                      <Table.Head>What failed</Table.Head>
                      <Table.Head className="w-[40%]">Error and fix</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {errors.map((e, i) => (
                      <Table.Row key={i}>
                        <Table.Cell className="break-words">{e.sourceLabel}</Table.Cell>
                        <Table.Cell className="break-words">{e.scope}</Table.Cell>
                        <Table.Cell>{e.resource}</Table.Cell>
                        <Table.Cell>
                          <div className="flex flex-col gap-1">
                            <span className="text-kumo-danger">{e.message}</span>
                            <span className="text-kumo-subtle">{e.hint}</span>
                            {e.secretName && <InlineCopyText value={e.secretName}>{e.secretName}</InlineCopyText>}
                          </div>
                        </Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </div>
              <ul className="m-0 flex list-none flex-col gap-3 p-0 md:hidden">
                {errors.map((e, i) => (
                  <li key={i} className="flex min-w-0 flex-col items-start gap-0.5">
                    <span className="font-medium">{e.sourceLabel}</span>
                    <span className="text-kumo-subtle">{e.scope} · {e.resource}</span>
                    <span className="text-kumo-danger">{e.message}</span>
                    <span className="text-kumo-subtle">{e.hint}</span>
                    {e.secretName && <InlineCopyText value={e.secretName}>{e.secretName}</InlineCopyText>}
                  </li>
                ))}
              </ul>
              {data?.errorsTruncated && (
                <p className="m-0 mt-3 text-base text-kumo-subtle">and {formatNumber(data.errorCount - errors.length)} more errors</p>
              )}
            </>
          )}
        </LayerDialog.Body>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

const ACCOUNT_PERMISSIONS = [
  "Account API Tokens Read",
  "Access: Service Tokens Read",
  "Zone Read (all zones in the account)",
  "SSL and Certificates Read (all zones in the account)",
  "Account Settings Read (optional: user token coverage, who uses each API token, and tokens nobody monitors, from the audit logs)",
];

/** Optional (decision 41): without these, those certificate types are left out and the source still works. */
const OPTIONAL_PERMISSIONS = [
  "Account: SSL and Certificates Read (mTLS certificates for Worker bindings and origin pulls)",
  "Access: Mutual TLS Certificates Read (Access mTLS root CAs)",
  "Zero Trust Read (Gateway certificates, and managed OAuth settings of Access applications)",
];

const USER_TOKENS_PAGE = TYPE_PAGES.find((p) => p.slug === "user-tokens");

function InlineCode({ children }: { children: ReactNode }) {
  return <code className="font-mono text-[0.9em]">{children}</code>;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} target="_blank" rel="noopener noreferrer">
      {children} <Link.ExternalIcon />
      <span className="sr-only"> (opens in a new tab)</span>
    </Link>
  );
}

/** Account sources stay instructions-only: they need a Worker secret and an entry in deployment.json (spec 5.8, decision 62). */
function AccountSteps() {
  const snippet = `{ "id": "prod", "kind": "account", "label": "Acme - Production",\n  "accountId": "<account ID>", "secret": "SCAN_TOKEN_PROD" }`;
  return (
    <div className="flex min-w-0 flex-col gap-3 text-base">
      <p className="m-0">
        The easiest way is to run <InlineCode>npm run setup</InlineCode> in the project again and add the account under Accounts to scan. It
        asks for the token and deploys. To do it by hand:
      </p>
      <ol className="m-0 flex min-w-0 list-decimal flex-col gap-4 pl-5 text-base">
        <li className="min-w-0">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span>
              Create an <ExternalLink href="https://dash.cloudflare.com/?to=/:account/api-tokens">account API token</ExternalLink> with these read
              permissions:
            </span>
            <ul className="m-0 list-disc pl-5">
              {ACCOUNT_PERMISSIONS.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <span>To also check these certificates, add:</span>
            <ul className="m-0 list-disc pl-5">
              {OPTIONAL_PERMISSIONS.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <span>Give it an expiry date. This dashboard will remind you before it expires.</span>
          </div>
        </li>
        <li className="min-w-0">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span>Store it as a Worker secret:</span>
            <div className="w-0 min-w-full overflow-x-auto">
              <ClipboardText size="base" text={`npx wrangler secret put SCAN_TOKEN_PROD --name ${WORKER}`} />
            </div>
          </div>
        </li>
        <li className="min-w-0">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span>
              Add it to <InlineCode>sources</InlineCode> in <InlineCode>deployment.json</InlineCode>, then run{" "}
              <InlineCode>npm run deploy</InlineCode>:
            </span>
            <div className="w-0 min-w-full overflow-x-auto">
              <Code.Block lang="jsonc" code={snippet} />
            </div>
          </div>
        </li>
        <li>Select Scan now. The new source shows up here with its result.</li>
      </ol>
    </div>
  );
}

/** Decision 56: the steps to create a read-only user API token in the Cloudflare dashboard. */
function UserTokenSteps({ field }: { field: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ol className="m-0 flex min-w-0 list-decimal flex-col gap-3 pl-5 text-base">
        <li className="min-w-0">
          Open <ExternalLink href="https://dash.cloudflare.com/profile/api-tokens">My Profile &gt; API Tokens</ExternalLink> in the Cloudflare
          dashboard and select <span className="font-medium">Create token</span>. In the new Settings view it's under your profile icon &gt; Settings &gt; User
          settings &gt; API credentials &gt; API tokens.
        </li>
        <li className="min-w-0">
          Name it, for example <em>Credential expiry monitor (read-only)</em>. Select <span className="font-medium">Start from scratch</span>, then{" "}
          <span className="font-medium">Start with a User policy</span>.
        </li>
        <li className="min-w-0">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span>In the User policy, set these two permissions to Read and leave the others off:</span>
            <ul className="m-0 list-disc pl-5">
              <li>
                <span className="font-medium">API Tokens: Read</span>, so the monitor can list your tokens and their expiry dates
              </li>
              <li>
                <span className="font-medium">User Details: Read</span>, so it knows whose tokens they are
              </li>
            </ul>
          </div>
        </li>
        <li className="min-w-0">
          Under <span className="font-medium">Token expiration</span>, choose <span className="font-medium">1 year</span>. This dashboard reminds you before it expires.
        </li>
        <li className="min-w-0">
          Select <span className="font-medium">Continue to summary</span>, then <span className="font-medium">Create token</span>, and copy the token. It starts with{" "}
          <code className="font-mono text-[0.9em]">cfut_</code> and is only shown once.
        </li>
        <li className="min-w-0">
          <div className="flex min-w-0 flex-col gap-1.5">
            <span>Paste it here:</span>
            {field}
          </div>
        </li>
      </ol>
      <Collapsible.Root>
        <Collapsible.DefaultTrigger>Already have a token that's missing a permission?</Collapsible.DefaultTrigger>
        <Collapsible.DefaultPanel>
          <p className="m-0 max-w-prose text-base">
            In My Profile &gt; API Tokens, select <span className="font-medium">Edit</span> on the token. In its User policy, set <span className="font-medium">API Tokens</span> and{" "}
            <span className="font-medium">User Details</span> to Read, then select <span className="font-medium">Continue to summary</span> and <span className="font-medium">Update token</span>. The token
            value doesn't change, so paste the same value above.
          </p>
        </Collapsible.DefaultPanel>
      </Collapsible.Root>
    </div>
  );
}

/**
 * Spec 5.8. Account sources are instructions only (Worker secret and deploy). User tokens are pasted here and stored
 * encrypted (decision 56); viewers only see the user form. `open` follows `?add=1` / `?add=user`, `replace` `?replace=`.
 */
export function AddSourceDialog({
  open,
  initialKind = "account",
  replace,
  onOpenChange,
}: {
  open: boolean;
  initialKind?: "account" | "user";
  /** A dashboard source whose token is being replaced. */
  replace?: Source | null;
  onOpenChange: (open: boolean) => void;
}) {
  const isAdmin = useIsAdmin();
  const add = useAddUserToken();
  const scanUserTokens = useScanNow(USER_TOKENS_PAGE);
  const toasts = useKumoToastManager();
  const formId = useId();
  const fieldId = useId();
  // Errors move focus back to the field, so screen readers hear them (UI review 2026-12-15, #1).
  const focusField = () => requestAnimationFrame(() => document.getElementById(fieldId)?.focus());
  const [kind, setKind] = useState<"account" | "user">(initialKind);
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    if (!open) return;
    setKind(replace || !isAdmin ? "user" : initialKind);
    setToken("");
    setError(undefined);
    add.reset();
    // Reset only when the dialog opens.
  }, [open, initialKind, replace?.id, isAdmin]);
  const wide = useMediaQuery("(min-width: 640px)");
  const user = kind === "user";

  const submit = () => {
    const value = token.trim();
    if (!value || /\s/.test(value)) {
      setError(value ? "That doesn't look like an API token. Copy the whole value again, with no spaces." : "Paste the token.");
      focusField();
      return;
    }
    add.mutate(
      { token: value, ...(replace ? { replaceId: replace.id } : {}) },
      {
        onSuccess: (result) => {
          onOpenChange(false);
          toasts.add({
            variant: "success",
            title: result.replaced ? `Token replaced for ${result.email}. Scanning user API tokens now.` : `${result.email}'s user API tokens are now monitored. Scanning them now.`,
          });
          scanUserTokens.run();
        },
        onError: (e) => {
          setError(e instanceof ApiError && e.fields?.["token"] ? e.fields["token"] : undefined);
          focusField();
        },
      },
    );
  };

  const title = replace ? `Replace ${replace.label}'s token` : isAdmin ? "Add a source" : "Add your user API token";
  const description = user
    ? "Cloudflare only shows a user's API tokens to that user, so the monitor needs a read-only token from each person. It's checked with Cloudflare, stored encrypted, and only used to read token names and expiry dates."
    : "A source is a read-only API token stored as a Worker secret. You need deploy access to this Worker.";

  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={add.isPending}>
      <LayerDialog.Content size="lg">
        <LayerDialog.Title>{title}</LayerDialog.Title>
        <LayerDialog.Description>{description}</LayerDialog.Description>
        <LayerDialog.Body>
          <div className="flex min-w-0 flex-col gap-5">
            {isAdmin && !replace && (
              <Radio.Group
                // A fieldset is min-content wide by default, which pushed the dialog past narrow screens.
                className="min-w-0"
                legend="Kind"
                appearance="card"
                orientation={wide ? "horizontal" : "vertical"}
                value={kind}
                onValueChange={(value) => setKind(value as "account" | "user")}
              >
                <Radio.Item value="account" label="Account" description="Account API tokens, Access service tokens, and certificates in one account." />
                <Radio.Item value="user" label="User" description="One person's own user API tokens. Paste their read-only token here." />
              </Radio.Group>
            )}
            {user ? (
              <form
                id={formId}
                className="flex min-w-0 flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                <UserTokenSteps
                  field={
                    <>
                    <SensitiveInput
                      id={fieldId}
                      label="User API token"
                      description={
                        replace
                          ? `Paste a token created by ${replace.label}. It's checked with Cloudflare before it replaces the old one.`
                          : isAdmin
                            ? "It's checked with Cloudflare before it's saved. You can add someone else's token: its owner is shown as the source."
                            : "It's checked with Cloudflare before it's saved, and never shown again."
                      }
                      autoComplete="off"
                      spellCheck={false}
                      value={token}
                      onValueChange={(value) => {
                        setToken(value);
                        setError(undefined);
                      }}
                      error={error}
                      // readOnly, not disabled: disabling blurred the field and dropped focus to the page (review #1).
                      readOnly={add.isPending}
                    />
                    {/* Next to the field, so it's in view on a phone too (review #2). */}
                    {add.isError && !error && (
                      <div role="alert">
                        <Banner variant="error" size="sm" description={`Couldn't add the token. ${add.error.message}`} />
                      </div>
                    )}
                    <span className="sr-only" aria-live="polite">{add.isPending ? "Checking the token with Cloudflare…" : ""}</span>
                    </>
                  }
                />
              </form>
            ) : (
              <AccountSteps />
            )}
          </div>
        </LayerDialog.Body>
        {user && (
          <LayerDialog.Actions dismissLabel="Cancel">
            <LayerDialog.Action type="submit" form={formId} loading={add.isPending}>
              {replace ? "Replace token" : "Add token"}
            </LayerDialog.Action>
          </LayerDialog.Actions>
        )}
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Decision 56: stop monitoring a dashboard user token. `open` follows `?remove=`. */
export function RemoveSourceDialog({ source, onOpenChange }: { source: Source | null; onOpenChange: (open: boolean) => void }) {
  const remove = useRemoveSource();
  const toasts = useKumoToastManager();
  const me = useMe();
  const own = Boolean(source?.userEmail) && source?.userEmail?.toLowerCase() === me.data?.email.toLowerCase();
  useEffect(() => {
    if (source) remove.reset();
    // Reset only when a new source is chosen.
  }, [source?.id]);
  return (
    <LayerDialog.Alert open={Boolean(source)} onOpenChange={onOpenChange} dismissDisabled={remove.isPending}>
      <LayerDialog.Content size="sm">
        <LayerDialog.Title>{own ? "Stop monitoring your user API tokens?" : `Stop monitoring ${source?.label ?? "these"}'s user API tokens?`}</LayerDialog.Title>
        <LayerDialog.Description>
          {own
            ? "The stored token is deleted from this monitor, and your tokens leave the lists and stop alerting. The token itself stays in Cloudflare: delete it in My Profile > API Tokens if nothing else uses it."
            : `The stored token is deleted from this monitor, and these tokens leave the lists and stop alerting. The token itself stays in Cloudflare; only ${source?.label ?? "its owner"} can delete it there.`}
        </LayerDialog.Description>
        <LayerDialog.Body>
          <div>{remove.isError && <Banner variant="error" size="sm" description={remove.error.message} />}</div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action
            variant="destructive"
            loading={remove.isPending}
            onClick={() =>
              source &&
              remove.mutate(source.id, {
                onSuccess: () => {
                  onOpenChange(false);
                  toasts.add({ variant: "success", title: `${source.label}'s user API tokens aren't monitored anymore.` });
                },
              })
            }
          >
            Remove token
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
