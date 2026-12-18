// Email delivery (decision 58): Cloudflare Email Service or the organization's Microsoft 365, chosen by an admin.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  Banner,
  Button,
  Code,
  Collapsible,
  Input,
  InlineCopyText,
  LayerCard,
  LayerDialog,
  Link,
  Radio,
  SensitiveInput,
  SkeletonLine,
  Text,
  useKumoToastManager,
} from "@cloudflare/kumo";
import { CheckCircleIcon, PaperPlaneTiltIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { DAY_MS } from "../../../shared/credentials.ts";
import { ApiError } from "../../api/client";
import { useEmailDelivery, useMe, useRemoveMicrosoft365, useSaveEmailDelivery, useTestEmailDelivery } from "../../api/queries";
import type { EmailDelivery as EmailDeliveryData, EmailDeliveryInput, GraphCloud, TestResult } from "../../api/types";
import { CredentialStatusBadge } from "../../components/status";
import { formatDate } from "../../lib/format";
import { useMediaQuery } from "../../lib/use-media-query";
import { useNow } from "../../lib/use-now";

export const CLOUD_LABEL: Record<GraphCloud, string> = { global: "Global or GCC", usgov: "GCC High", dod: "DoD" };

/** Same rule as the Worker: the address goes into a Graph URL and the PowerShell commands in the setup steps. */
const SENDER = /^[a-z0-9._+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const Mono = ({ children }: { children: ReactNode }) => <code className="font-mono text-[0.9em]">{children}</code>;

/** "expired", "expiring" (30 days or less), or null, for the admin-entered client secret expiry. */
function secretState(expires: string | null, now: number): "expired" | "expiring" | null {
  if (!expires) return null;
  const left = Date.parse(`${expires}T23:59:59Z`) - now;
  return left <= 0 ? "expired" : left <= 30 * DAY_MS ? "expiring" : null;
}

const expiryDate = (date: string) => formatDate(`${date}T12:00:00Z`);

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:gap-4">
      <dt className="w-36 shrink-0 text-kumo-subtle">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** The Notifications section: what sends email now, and (for admins) Change and Send test email. */
export function EmailDeliverySection({ isAdmin, onChange, onRemove }: { isAdmin: boolean; onChange: () => void; onRemove: () => void }) {
  const delivery = useEmailDelivery();
  const test = useTestEmailDelivery();
  const me = useMe();
  const toasts = useKumoToastManager();
  const now = useNow();
  const testButtonId = useId();
  const d = delivery.data;
  const m = d?.microsoft365;
  const secret = d?.provider === "microsoft365" && m ? secretState(m.secretExpiresAt, now) : null;

  const sendTest = () =>
    test.mutate(undefined, {
      onSuccess: (r) =>
        toasts.add(
          r.ok
            ? { variant: "success", title: `Test email sent to ${me.data?.email ?? "you"}.` }
            : { variant: "error", title: `Test email failed: ${r.message}`, actions: [{ children: "Change", onClick: onChange }] },
        ),
      // The server's message, for example the test limit (429).
      onError: (e) => toasts.add({ variant: "error", title: `Test email failed: ${e.message}` }),
      // The button blurs while it loads; put focus back (UI review 2026-12-15 email delivery, #10).
      onSettled: () => requestAnimationFrame(() => document.getElementById(testButtonId)?.focus()),
    });

  const notSetUp: ReactNode | null = !d || d.from
    ? null
    : d.provider === "microsoft365"
      ? isAdmin
        ? "Email can't be sent: Microsoft 365 isn't set up yet. Select Change to set it up."
        : "Email can't be sent: Microsoft 365 isn't set up yet. Ask an admin to set it up here."
      : isAdmin
        ? <>Email can't be sent: Cloudflare Email Service has no sender address. Set <Mono>email.from</Mono> in <Mono>deployment.json</Mono> to an address on a domain onboarded to Email Service and deploy, or switch to Microsoft 365.</>
        : "Email can't be sent: email delivery isn't set up. Ask an admin to set it up here.";

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <Text as="h2" variant="heading">Email delivery</Text>
          <p className="m-0 text-base text-kumo-subtle">How email channels send their digests.</p>
        </div>
        {isAdmin && d && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button id={testButtonId} variant="secondary" icon={PaperPlaneTiltIcon} loading={test.isPending} disabled={!d.from} onClick={sendTest} className="w-full justify-center sm:w-auto">
              Send test email
            </Button>
            <Button variant="secondary" onClick={onChange} className="w-full justify-center sm:w-auto">Change</Button>
          </div>
        )}
      </div>
      {delivery.isError ? (
        <Banner variant="error" size="sm" description="Couldn't load the email delivery setting." action={<Banner.Action variant="secondary" onClick={() => void delivery.refetch()}>Try again</Banner.Action>} />
      ) : !d ? (
        <LayerCard className="px-5 py-4" aria-busy="true">
          <span className="sr-only">Loading the email delivery setting</span>
          <div className="flex flex-col gap-3">
            {/* SkeletonLine widths are percentages: a label column, then a value. */}
            {[45, 35, 55].map((value) => (
              <div key={value} className="flex gap-4">
                <SkeletonLine minWidth={15} maxWidth={15} />
                <SkeletonLine minWidth={value - 10} maxWidth={value} />
              </div>
            ))}
          </div>
        </LayerCard>
      ) : (
        <LayerCard className="flex flex-col gap-3 px-5 py-4">
          {notSetUp && <Banner variant="error" size="sm" description={notSetUp} />}
          {secret && m?.secretExpiresAt && (
            <Banner
              variant={secret === "expired" ? "error" : "alert"}
              size="sm"
              className={secret === "expired" ? undefined : "text-kumo-default"}
              description={`The Microsoft 365 client secret ${secret === "expired" ? "expired" : "expires"} on ${expiryDate(m.secretExpiresAt)}. ${
                isAdmin ? "Create a new secret in Microsoft Entra, then select Change and paste it." : "Ask an admin to create a new secret in Microsoft Entra and update it here."
              }`}
            />
          )}
          <dl className="m-0 flex flex-col gap-2 text-base">
            <Row label="Sent with">
              {d.provider === "microsoft365" ? `Microsoft 365 (Microsoft Graph)${m ? ` · ${CLOUD_LABEL[m.cloud]}` : ""}` : "Cloudflare Email Service"}
            </Row>
            <Row label="From">{d.from ?? <span className="text-kumo-danger">Not set</span>}</Row>
            {d.provider === "microsoft365" && m && (
              <>
                <Row label="Tenant"><InlineCopyText value={m.tenantId}>{m.tenantId}</InlineCopyText></Row>
                <Row label="App (client) ID"><InlineCopyText value={m.clientId}>{m.clientId}</InlineCopyText></Row>
                <Row label="Client secret">
                  <span className="flex flex-wrap items-center gap-2">
                    <span>
                      {m.hasClientSecret ? "Set" : <span className="text-kumo-danger">Not set</span>}
                      {m.secretExpiresAt && <span className="text-kumo-subtle"> · expires {expiryDate(m.secretExpiresAt)}</span>}
                    </span>
                    {secret && <CredentialStatusBadge status={secret} />}
                  </span>
                </Row>
              </>
            )}
            {d.provider === "cloudflare" && (
              <Row label="Configured in">
                <Mono>deployment.json</Mono> (<Mono>email.from</Mono> and <Mono>email.allowedRecipients</Mono>)
              </Row>
            )}
          </dl>
          {d.updatedBy && d.updatedAt && (
            <p className="m-0 text-base text-kumo-subtle">Last changed by {d.updatedBy}, {formatDate(d.updatedAt)}</p>
          )}
          {/* Decision 59: a secret that's no longer used is removed, not left in D1. */}
          {isAdmin && m && (
            <span>
              <Button variant="secondary-destructive" size="sm" onClick={onRemove}>Remove Microsoft 365 settings</Button>
            </span>
          )}
        </LayerCard>
      )}
    </section>
  );
}

type FieldKey = "provider" | "cloud" | "tenantId" | "clientId" | "clientSecret" | "sender" | "secretExpiresAt";
type Errors = Partial<Record<FieldKey, string>>;
/** Fields in the order they appear, for focusing the first one with an error. */
const FIELD_ORDER: FieldKey[] = ["provider", "cloud", "tenantId", "clientId", "clientSecret", "sender", "secretExpiresAt"];

function SetupSteps({ clientId, sender }: { clientId: string; sender: string }) {
  const app = clientId || "<Application (client) ID>";
  const mailbox = sender || "<sender mailbox>";
  const commands = [
    "Connect-ExchangeOnline",
    `New-ServicePrincipal -AppId ${app} -ObjectId <Enterprise application object ID> -DisplayName "Credential expiry monitor"`,
    `New-ManagementScope -Name "Credential expiry monitor sender" -RecipientRestrictionFilter "PrimarySmtpAddress -eq '${mailbox}'"`,
    `New-ManagementRoleAssignment -App ${app} -Role "Application Mail.Send" -CustomResourceScope "Credential expiry monitor sender"`,
    `Test-ServicePrincipalAuthorization -Identity ${app} -Resource ${mailbox}`,
  ].join("\n");
  return (
    <ol className="m-0 flex min-w-0 list-decimal flex-col gap-3 pl-5 text-base">
      <li className="min-w-0">
        Create a <span className="font-medium">shared mailbox</span> for the sender, for example <em>credential-alerts@</em> your domain (Exchange admin center &gt;
        Recipients &gt; Mailboxes &gt; Add a shared mailbox). Shared mailboxes don't need a license.
      </li>
      <li className="min-w-0">
        In the{" "}
        <Link href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noopener noreferrer">
          Microsoft Entra admin center <Link.ExternalIcon />
          <span className="sr-only"> (opens in a new tab)</span>
        </Link>
        , go to <span className="font-medium">App registrations</span> &gt; <span className="font-medium">New registration</span>. Name it <em>Credential expiry monitor</em>, single tenant,
        no redirect URI. Copy the <span className="font-medium">Application (client) ID</span> and <span className="font-medium">Directory (tenant) ID</span> into the fields above.
      </li>
      <li className="min-w-0">
        Under <span className="font-medium">Certificates &amp; secrets</span>, select <span className="font-medium">New client secret</span>. Copy its <span className="font-medium">Value</span> (not the
        Secret ID) and note when it expires.
      </li>
      <li className="min-w-0">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span>
            Don't add <span className="font-medium">Mail.Send</span> under API permissions: that lets the app send as anyone in the organization. Instead, an Exchange
            admin allows it to send only as the sender mailbox, with RBAC for Applications in Exchange Online PowerShell. Use the Object ID from{" "}
            <span className="font-medium">Enterprise applications</span>, not App registrations:
          </span>
          {/* The code box itself scrolls, so the commands stay inside its border (review #6). */}
          <div className="w-0 min-w-full [&>div]:overflow-x-auto">
            <Code.Block lang="bash" code={commands} />
          </div>
          <span className="text-kumo-subtle">
            The last command should show <Mono>InScope</Mono> True. A new assignment can take up to 2 hours to apply.
          </span>
        </div>
      </li>
      <li className="min-w-0">
        Recommended: an Exchange admin adds a <span className="font-medium">mail flow rule</span> that rejects messages from the sender mailbox to
        recipients outside your organization. Microsoft 365 has no recipient allowlist for apps, so this keeps alerts to your own staff even if an admin
        account here is misused.
      </li>
      <li className="min-w-0">Select <span className="font-medium">Send test</span> below. When the test arrives, select <span className="font-medium">Save</span>.</li>
    </ol>
  );
}

/** Admin dialog. Saving checks the tenant, app, and secret with Microsoft; Send test also checks sending rights. */
export function EmailDeliveryDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const delivery = useEmailDelivery();
  const save = useSaveEmailDelivery();
  const test = useTestEmailDelivery();
  const me = useMe();
  const toasts = useKumoToastManager();
  const formId = useId();
  const wide = useMediaQuery("(min-width: 640px)");
  const d: EmailDeliveryData | undefined = delivery.data;

  const [provider, setProvider] = useState<"cloudflare" | "microsoft365">("microsoft365");
  const [cloud, setCloud] = useState<GraphCloud>("global");
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [sender, setSender] = useState("");
  const [secret, setSecret] = useState("");
  const [replaceSecret, setReplaceSecret] = useState(true);
  const [expires, setExpires] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const fieldId = (key: FieldKey) => `${formId}-${key}`;
  const alertRef = useRef<HTMLDivElement>(null);
  const testRef = useRef<HTMLDivElement>(null);

  /** Focuses a field by key; for a radio group, its checked radio. */
  const focusField = (key: FieldKey): boolean => {
    const el = document.getElementById(fieldId(key));
    const target = !el || el.matches("input, button") ? el : (el.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]') ?? el.querySelector<HTMLElement>('[role="radio"]'));
    if (!target) return false;
    target.scrollIntoView({ block: "nearest" });
    target.focus({ preventScroll: true });
    return true;
  };

  // After an error or a test, focus goes somewhere useful: Save and Send test blur while loading, and on a phone the
  // dialog body can be scrolled away from the message (UI reviews 2026-12-15).
  const [reveal, setReveal] = useState<{ n: number; after: "save" | "test" }>({ n: 0, after: "save" });
  useEffect(() => {
    if (!reveal.n) return;
    const key = FIELD_ORDER.find((k) => errors[k]);
    if (key && focusField(key)) return;
    if (alertRef.current) {
      alertRef.current.scrollIntoView({ block: "nearest" });
      return alertRef.current.focus();
    }
    testRef.current?.scrollIntoView({ block: "nearest" });
    if (reveal.after === "test") testRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [reveal]);
  const revealResult = (after: "save" | "test") => setReveal((r) => ({ n: r.n + 1, after }));

  useEffect(() => {
    if (!open) {
      // Nothing pasted stays in memory after the dialog closes (spec 12), including in the mutation variables.
      setSecret("");
      save.reset();
      test.reset();
      return;
    }
    if (!d) return;
    const m = d.microsoft365;
    setProvider(d.provider);
    setCloud(m?.cloud ?? "global");
    setTenantId(m?.tenantId ?? "");
    setClientId(m?.clientId ?? "");
    setSender(m?.sender ?? "");
    setSecret("");
    setReplaceSecret(!m?.hasClientSecret);
    setExpires(m?.secretExpiresAt ?? "");
    setErrors({});
    setTestResult(null);
    save.reset();
    test.reset();
    // Reset only when the dialog opens.
  }, [open, d?.updatedAt]);

  const m365 = provider === "microsoft365";
  // A stored secret only works for the same tenant, app, and cloud (the server asks for it again otherwise).
  const appChanged = Boolean(d?.microsoft365) && (d?.microsoft365?.tenantId !== tenantId.trim().toLowerCase() || d?.microsoft365?.clientId !== clientId.trim().toLowerCase() || d?.microsoft365?.cloud !== cloud);
  const needSecret = replaceSecret || appChanged;
  // The Worker refuses Cloudflare without ALERT_FROM; offer it only when it can send, or when it's what's saved now.
  const cloudflareUsable = Boolean(d?.cloudflareAvailable && d.cloudflareFrom);

  const draft = (): EmailDeliveryInput =>
    m365
      ? {
          provider,
          microsoft365: {
            cloud,
            tenantId: tenantId.trim(),
            clientId: clientId.trim(),
            sender: sender.trim(),
            secretExpiresAt: expires || null,
            ...(needSecret && secret.trim() ? { clientSecret: secret.trim() } : {}),
          },
        }
      : { provider };

  const validate = (): boolean => {
    const next: Errors = {};
    if (m365) {
      if (!tenantId.trim()) next.tenantId = "Enter the Directory (tenant) ID.";
      if (!clientId.trim()) next.clientId = "Enter the Application (client) ID.";
      if (!sender.trim()) next.sender = "Enter the mailbox address emails come from.";
      else if (!SENDER.test(sender.trim())) next.sender = "Use only letters, numbers, and . _ + - before the @, for example credential-alerts@agency.gov.";
      if (needSecret && !secret.trim()) next.clientSecret = appChanged && !replaceSecret ? "Enter the client secret again: the tenant, app, or cloud changed." : "Paste the client secret's Value.";
      // Decision 59: a new secret comes with its expiry date, so this page can warn before it expires.
      if (needSecret && !expires) next.secretExpiresAt = "Enter when this secret expires. Certificates & secrets in Entra shows it.";
    }
    setErrors(next);
    const ok = Object.keys(next).length === 0;
    if (!ok) revealResult("save");
    return ok;
  };

  const showError = (e: unknown, after: "save" | "test") => {
    if (e instanceof ApiError && e.fields) {
      setErrors(e.fields as Errors);
      // A rejected secret is cleared, so the field is a plain, focusable input again rather than a masked one (review #2).
      if (e.fields["clientSecret"]) setSecret("");
    }
    revealResult(after);
  };

  const submit = () => {
    if (!validate()) return;
    save.mutate(draft(), {
      onSuccess: (saved) => {
        onOpenChange(false);
        toasts.add({ variant: "success", title: saved.provider === "microsoft365" ? `Email now goes out through Microsoft 365 from ${saved.from}.` : "Email now goes out through Cloudflare Email Service." });
      },
      onError: (e) => showError(e, "save"),
    });
  };

  const sendTest = () => {
    if (!validate()) return;
    setTestResult(null);
    test.mutate(draft(), {
      onSuccess: (result) => {
        setTestResult(result);
        revealResult("test");
      },
      onError: (e) => {
        showError(e, "test");
        if (!(e instanceof ApiError && e.fields)) setTestResult({ ok: false, message: e.message, httpStatus: null, at: new Date().toISOString() });
      },
    });
  };

  // "Replace" unmounts, and the dialog then moves focus to itself; afterwards, focus the field that replaced it (review #9).
  const [focusSecret, setFocusSecret] = useState(0);
  useEffect(() => {
    if (!focusSecret) return;
    const timer = setTimeout(() => document.getElementById(fieldId("clientSecret"))?.focus(), 0);
    return () => clearTimeout(timer);
  }, [focusSecret]);
  const replace = () => {
    setReplaceSecret(true);
    // A new secret has its own expiry date.
    setExpires("");
    setFocusSecret((n) => n + 1);
  };

  const busy = save.isPending || test.isPending;
  const fieldError = (key: FieldKey) => errors[key];
  const invalid = (key: FieldKey) => (errors[key] ? true : undefined);
  const clear = (key: FieldKey) => setErrors((x) => ({ ...x, [key]: undefined }));
  const saveErrorWithoutField = save.isError && !(save.error instanceof ApiError && save.error.fields);

  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={busy}>
      <LayerDialog.Content size="lg">
        <LayerDialog.Title>Email delivery</LayerDialog.Title>
        <LayerDialog.Description>How email channels send their digests. The client secret is stored encrypted and never shown again.</LayerDialog.Description>
        <LayerDialog.Body>
          <form
            id={formId}
            // The dialog's own checks and messages, not the browser's (review #3).
            noValidate
            className="flex min-w-0 flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <div id={fieldId("provider")} className="min-w-0">
              <Radio.Group
                className="min-w-0"
                legend="Send with"
                appearance="card"
                orientation={wide ? "horizontal" : "vertical"}
                value={provider}
                onValueChange={(v) => {
                  setProvider(v as typeof provider);
                  setTestResult(null);
                  clear("provider");
                }}
                error={fieldError("provider")}
              >
                <Radio.Item
                  value="microsoft365"
                  label="Microsoft 365"
                  description="Sends from a mailbox in your organization's Microsoft 365 tenant through Microsoft Graph. Your own mail system, SPF, DKIM, and DMARC apply."
                />
                <Radio.Item
                  value="cloudflare"
                  label="Cloudflare Email Service"
                  disabled={!cloudflareUsable && d?.provider !== "cloudflare"}
                  description={
                    !d?.cloudflareAvailable
                      ? "Not available: deployment.json doesn't set up Email Service."
                      : !d.cloudflareFrom
                        ? "Can't send: there's no sender address (email.from in deployment.json)."
                        : `Sends from ${d.cloudflareFrom} through the Worker's Email Service binding. Set in deployment.json.`
                  }
                />
              </Radio.Group>
            </div>

            {m365 && (
              <>
                <div id={fieldId("cloud")}>
                  <Radio.Group legend="Microsoft 365 cloud" appearance="segmented" value={cloud} onValueChange={(v) => { setCloud(v as GraphCloud); clear("cloud"); }} error={fieldError("cloud")}>
                    <Radio.Item value="global" label={CLOUD_LABEL.global} />
                    <Radio.Item value="usgov" label={CLOUD_LABEL.usgov} />
                    <Radio.Item value="dod" label={CLOUD_LABEL.dod} />
                  </Radio.Group>
                </div>
                {/* One ID per row, so a whole GUID is visible to check against Entra (review #5). */}
                <Input
                  id={fieldId("tenantId")}
                  label="Directory (tenant) ID"
                  placeholder="00000000-0000-0000-0000-000000000000"
                  autoComplete="off"
                  spellCheck={false}
                  value={tenantId}
                  onChange={(e) => {
                    setTenantId(e.target.value);
                    clear("tenantId");
                  }}
                  error={fieldError("tenantId")}
                  aria-invalid={invalid("tenantId")}
                  readOnly={busy}
                />
                <Input
                  id={fieldId("clientId")}
                  label="Application (client) ID"
                  placeholder="00000000-0000-0000-0000-000000000000"
                  autoComplete="off"
                  spellCheck={false}
                  value={clientId}
                  onChange={(e) => {
                    setClientId(e.target.value);
                    clear("clientId");
                  }}
                  error={fieldError("clientId")}
                  aria-invalid={invalid("clientId")}
                  readOnly={busy}
                />
                {needSecret ? (
                  <SensitiveInput
                    id={fieldId("clientSecret")}
                    label="Client secret"
                    description={appChanged && !replaceSecret ? "The tenant, app, or cloud changed, so enter the secret again." : "The secret's Value from Certificates & secrets."}
                    autoComplete="off"
                    spellCheck={false}
                    value={secret}
                    onValueChange={(v) => {
                      setSecret(v);
                      clear("clientSecret");
                    }}
                    error={fieldError("clientSecret")}
                    aria-invalid={invalid("clientSecret")}
                    readOnly={busy}
                  />
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <Text as="span" bold>Client secret</Text>
                    <div className="flex items-center gap-2">
                      <span className="text-base text-kumo-subtle">Set</span>
                      <Button id={fieldId("clientSecret")} size="sm" aria-label="Replace client secret" onClick={replace}>Replace</Button>
                    </div>
                    {fieldError("clientSecret") && <span className="text-base text-kumo-danger">{fieldError("clientSecret")}</span>}
                  </div>
                )}
                <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
                  <Input
                    id={fieldId("sender")}
                    label="Sender mailbox"
                    type="email"
                    placeholder="credential-alerts@agency.gov"
                    autoComplete="off"
                    value={sender}
                    onChange={(e) => {
                      setSender(e.target.value);
                      clear("sender");
                    }}
                    error={fieldError("sender")}
                    aria-invalid={invalid("sender")}
                    readOnly={busy}
                  />
                  <Input
                    id={fieldId("secretExpiresAt")}
                    label={needSecret ? "Client secret expires" : "Client secret expires (optional)"}
                    type="date"
                    description={needSecret ? "From Certificates & secrets in Entra. This page warns 30 days before." : "This page warns 30 days before."}
                    value={expires}
                    onChange={(e) => {
                      setExpires(e.target.value);
                      clear("secretExpiresAt");
                    }}
                    error={fieldError("secretExpiresAt")}
                    aria-invalid={invalid("secretExpiresAt")}
                    readOnly={busy}
                  />
                </div>
                {/* Keyed: the dialog can open from the URL before the setting loads, and defaultOpen only applies on mount. */}
                <Collapsible.Root key={d?.microsoft365 ? "edit" : "setup"} defaultOpen={!d?.microsoft365}>
                  <Collapsible.DefaultTrigger>Set up Microsoft 365</Collapsible.DefaultTrigger>
                  <Collapsible.DefaultPanel>
                    <SetupSteps clientId={clientId.trim()} sender={sender.trim()} />
                  </Collapsible.DefaultPanel>
                </Collapsible.Root>
              </>
            )}

            {/* Like the channel dialog: Send test sits above its result, and the result is announced. */}
            <div ref={testRef} className="flex flex-col gap-2" aria-live="polite">
              <div className="flex flex-wrap items-center gap-2">
                <Button icon={PaperPlaneTiltIcon} loading={test.isPending} disabled={save.isPending} onClick={sendTest}>
                  Send test
                </Button>
                <span className="text-base text-kumo-subtle">Sends a test email to {me.data?.email ?? "you"}.</span>
              </div>
              {/* Loading buttons lose their text, so say what's happening (review #11). */}
              <span className="sr-only">{test.isPending ? "Sending a test email…" : save.isPending ? "Checking the settings with Microsoft…" : ""}</span>
              {testResult && (
                <Banner
                  variant={testResult.ok ? "default" : "error"}
                  size="sm"
                  icon={testResult.ok ? <CheckCircleIcon weight="fill" /> : <WarningCircleIcon weight="fill" />}
                  title={testResult.ok ? `Test email sent to ${me.data?.email ?? "you"}` : "Test email failed"}
                  description={testResult.ok ? "Check that it arrived, then save." : testResult.message}
                />
              )}
            </div>
            {/* Last in the form, next to Save, so it's in view after scrolling (UI review 2026-12-15, #2). */}
            {saveErrorWithoutField && (
              <div ref={alertRef} role="alert" tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-kumo-focus">
                <Banner variant="error" size="sm" description={`Couldn't save. ${save.error.message}`} />
              </div>
            )}
          </form>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action type="submit" form={formId} loading={save.isPending} disabled={test.isPending}>
            Save
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Confirms deleting the Microsoft 365 settings and stored client secret (decision 59). */
export function RemoveMicrosoft365Dialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const delivery = useEmailDelivery();
  const remove = useRemoveMicrosoft365();
  const toasts = useKumoToastManager();
  const d = delivery.data;
  const active = d?.provider === "microsoft365";
  const cloudflareUsable = Boolean(d?.cloudflareAvailable && d.cloudflareFrom);
  useEffect(() => {
    if (open) remove.reset();
    // Reset only when the dialog opens.
  }, [open]);
  const effect = !active
    ? "Email keeps going out through Cloudflare Email Service."
    : cloudflareUsable
      ? `Email switches to Cloudflare Email Service, from ${d?.cloudflareFrom ?? "ALERT_FROM"}.`
      : "Email alerts stop until someone sets up Microsoft 365 again, because this Worker can't send through Cloudflare Email Service.";
  return (
    <LayerDialog.Alert open={open && Boolean(d?.microsoft365)} onOpenChange={onOpenChange} dismissDisabled={remove.isPending}>
      <LayerDialog.Content size="sm">
        <LayerDialog.Title>Remove the Microsoft 365 settings?</LayerDialog.Title>
        <LayerDialog.Description>
          {`The tenant, app, sender, and stored client secret are deleted from this monitor. ${effect} The app registration stays in Microsoft Entra: delete its client secret there too.`}
        </LayerDialog.Description>
        <LayerDialog.Body>
          <div>{remove.isError && <Banner variant="error" size="sm" description={`Couldn't remove the settings. ${remove.error.message}`} />}</div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action
            variant="destructive"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(undefined, {
                onSuccess: (saved) => {
                  onOpenChange(false);
                  toasts.add({
                    variant: "success",
                    title: saved.provider === "cloudflare" ? "Microsoft 365 settings removed. Email goes out through Cloudflare Email Service." : "Microsoft 365 settings removed. Email can't be sent until it's set up again.",
                  });
                },
              })
            }
          >
            Remove
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
