import { useEffect, useId, useState } from "react";
import {
  Banner,
  Button,
  Collapsible,
  Input,
  LayerDialog,
  Radio,
  SensitiveInput,
  Switch,
  TagInput,
  Text,
  useKumoToastManager,
} from "@cloudflare/kumo";
import { CheckCircleIcon, PaperPlaneTiltIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useDeleteChannel, useSaveChannel, useTestChannel } from "../../api/queries";
import type { Channel, ChannelInput, TestResult } from "../../api/types";
import { formatTime } from "../../lib/format";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HEADER_NAME = /^[A-Za-z0-9-]+$/;
type SecretState = "keep" | "replace" | "remove";

interface Errors {
  name?: string;
  recipients?: string;
  url?: string;
  headerName?: string;
  headerValue?: string;
}

/** Spec 5.9.1. `channel` is undefined when adding. `open` follows `?channel=`. */
export function ChannelDialog({
  open,
  channel,
  onOpenChange,
}: {
  open: boolean;
  channel: Channel | undefined;
  onOpenChange: (open: boolean) => void;
}) {
  const save = useSaveChannel();
  const test = useTestChannel();
  const toasts = useKumoToastManager();
  const formId = useId();
  const editing = Boolean(channel);

  const [type, setType] = useState<"email" | "webhook">("email");
  const [name, setName] = useState("");
  const [recipients, setRecipients] = useState<string[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [url, setUrl] = useState("");
  const [replaceUrl, setReplaceUrl] = useState(false);
  const [headerName, setHeaderName] = useState("");
  const [headerValue, setHeaderValue] = useState("");
  const [headerState, setHeaderState] = useState<SecretState>("replace");
  const [signingSecret, setSigningSecret] = useState("");
  const [secretState, setSecretState] = useState<SecretState>("replace");
  const [errors, setErrors] = useState<Errors>({});
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!open) return;
    setType(channel?.type ?? "email");
    setName(channel?.name ?? "");
    setRecipients(channel?.recipients ?? []);
    setEnabled(channel?.enabled ?? true);
    setUrl("");
    setReplaceUrl(!channel);
    setHeaderName(channel?.webhook?.authHeaderName ?? "");
    setHeaderValue("");
    setHeaderState(channel?.webhook?.hasAuthHeader ? "keep" : "replace");
    setSigningSecret("");
    setSecretState(channel?.webhook?.hasSigningSecret ? "keep" : "replace");
    setErrors({});
    setTestResult(null);
    setDirty(false);
    save.reset();
  }, [open, channel?.id]);

  const touch = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setDirty(true);
  };

  const validate = (): boolean => {
    const next: Errors = {};
    if (!name.trim()) next.name = "Enter a name.";
    if (type === "email" && recipients.length === 0) next.recipients = "Add at least 1 recipient.";
    if (type === "webhook" && (replaceUrl || !editing) && !/^https:\/\/\S+/.test(url)) next.url = "Enter a URL that starts with https://.";
    if (type === "webhook" && headerName && !HEADER_NAME.test(headerName)) next.headerName = "Header names can only use letters, numbers, and hyphens.";
    if (type === "webhook" && headerName && headerState === "replace" && !headerValue) next.headerValue = "Enter a header value, or clear the header name.";
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const draft = (): ChannelInput => {
    const input: ChannelInput = { name: name.trim(), type, enabled };
    if (type === "email") input.recipients = recipients;
    if (type === "webhook") {
      input.webhook = { authHeaderName: headerName || null };
      if (replaceUrl || !editing) input.webhook.url = url;
      if (headerState === "replace" && headerValue) input.webhook.authHeaderValue = headerValue;
      if (headerState === "remove") input.webhook.authHeaderValue = null;
      if (secretState === "replace" && signingSecret) input.webhook.signingSecret = signingSecret;
      if (secretState === "remove") input.webhook.signingSecret = null;
    }
    return input;
  };

  const sendTest = () => {
    if (!validate()) return;
    test.mutate({ id: channel?.id, draft: draft() }, { onSuccess: setTestResult, onError: (e) => setTestResult({ ok: false, message: e.message, httpStatus: null, at: new Date().toISOString() }) });
  };

  const submit = () => {
    if (!validate()) return;
    save.mutate(
      { id: channel?.id, input: draft() },
      {
        onSuccess: (saved) => {
          onOpenChange(false);
          toasts.add({ variant: "success", title: `${saved.name} saved.` });
        },
      },
    );
  };

  const close = (next: boolean) => {
    if (!next && dirty && !save.isPending && !window.confirm("Discard changes to this channel?")) return;
    onOpenChange(next);
  };

  const secretControl = (
    label: string,
    state: SecretState,
    setState: (s: SecretState) => void,
    value: string,
    setValue: (v: string) => void,
    description: string,
    error?: string,
  ) =>
    state === "replace" ? (
      <SensitiveInput
        label={label}
        description={description}
        value={value}
        onChange={(e) => touch(setValue)(e.target.value)}
        autoComplete="off"
        error={error}
      />
    ) : (
      <div className="flex flex-col gap-1.5">
        <Text as="span" bold>{label}</Text>
        <div className="flex items-center gap-2">
          <span className="text-base text-kumo-subtle">{state === "keep" ? "Set" : "Will be removed"}</span>
          <Button size="sm" onClick={() => touch(setState)("replace")}>Replace</Button>
          {state === "keep" && <Button size="sm" variant="secondary-destructive" onClick={() => touch(setState)("remove")}>Remove</Button>}
        </div>
      </div>
    );

  return (
    <LayerDialog.Root open={open} onOpenChange={close} dismissDisabled={save.isPending}>
      <LayerDialog.Content size="base">
        <LayerDialog.Title>{editing ? `Edit ${channel?.name}` : "Add channel"}</LayerDialog.Title>
        <LayerDialog.Description>Each channel gets at most one digest per scan, listing every new alert.</LayerDialog.Description>
        <LayerDialog.Body>
          <form
            id={formId}
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {save.isError && <Banner variant="error" size="sm" description={`Couldn't save the channel. ${save.error.message}`} />}
            {editing ? (
              <p className="m-0 text-base">Type: {type === "email" ? "Email" : "Webhook"}</p>
            ) : (
              <Radio.Group legend="Type" appearance="segmented" value={type} onValueChange={(v) => touch(setType)(v as "email" | "webhook")}>
                <Radio.Item value="email" label="Email" />
                <Radio.Item value="webhook" label="Webhook" />
              </Radio.Group>
            )}
            <Input
              label="Name"
              placeholder="Security team email"
              maxLength={60}
              value={name}
              onChange={(e) => touch(setName)(e.target.value)}
              onBlur={() => setErrors((x) => ({ ...x, name: name.trim() ? undefined : "Enter a name." }))}
              error={errors.name}
            />
            {type === "email" ? (
              <TagInput
                label="Recipients"
                description="Up to 20 addresses. Press Enter after each one."
                value={recipients}
                onValueChange={(value) => {
                  touch(setRecipients)(value);
                  setErrors((x) => ({ ...x, recipients: undefined }));
                }}
                maxValues={20}
                validateValue={(value) => EMAIL.test(value)}
                labels={{
                  invalidValue: (value) => `${value} isn't a valid email address.`,
                  maxValuesReached: () => "Add up to 20 recipients.",
                }}
                error={errors.recipients}
              />
            ) : (
              <>
                {editing && !replaceUrl ? (
                  <div className="flex flex-col gap-1.5">
                    <Text as="span" bold>URL</Text>
                    <div className="flex items-center gap-2">
                      <Text variant="mono-secondary">{channel?.webhook?.urlDisplay}</Text>
                      <Button size="sm" onClick={() => touch(setReplaceUrl)(true)}>Replace URL</Button>
                    </div>
                  </div>
                ) : (
                  <Input
                    label="URL"
                    type="url"
                    placeholder="https://"
                    description={
                      editing && (channel?.webhook?.hasAuthHeader || channel?.webhook?.hasSigningSecret)
                        ? "Must use HTTPS. If the host changes, enter the header value and signing secret again."
                        : "Must use HTTPS. Stored encrypted. After saving, only the host is shown."
                    }
                    value={url}
                    onChange={(e) => touch(setUrl)(e.target.value)}
                    error={errors.url}
                  />
                )}
                <Collapsible.Root defaultOpen={Boolean(channel?.webhook?.hasAuthHeader || channel?.webhook?.hasSigningSecret)}>
                  <Collapsible.DefaultTrigger>Authentication (optional)</Collapsible.DefaultTrigger>
                  <Collapsible.DefaultPanel>
                    <div className="flex flex-col gap-4 pt-2">
                      <Input label="Header name" placeholder="Authorization" value={headerName} onChange={(e) => touch(setHeaderName)(e.target.value)} error={errors.headerName} />
                      {secretControl("Header value", headerState, setHeaderState, headerValue, setHeaderValue, "For example: Splunk <HEC token>. Stored encrypted and never shown again.", errors.headerValue)}
                      {secretControl("Signing secret", secretState, setSecretState, signingSecret, setSigningSecret, "If set, each request has an X-Signature-256 header: an HMAC-SHA256 of the body.")}
                    </div>
                  </Collapsible.DefaultPanel>
                </Collapsible.Root>
              </>
            )}
            <Switch label="On" checked={enabled} onCheckedChange={touch(setEnabled)} />
            <div className="flex flex-col gap-2" aria-live="polite">
              <div>
                <Button icon={PaperPlaneTiltIcon} loading={test.isPending} onClick={sendTest}>Send test</Button>
              </div>
              {testResult && (
                <Banner
                  size="sm"
                  variant={testResult.ok ? "default" : "error"}
                  icon={testResult.ok ? <CheckCircleIcon weight="fill" /> : <WarningCircleIcon weight="fill" />}
                  description={
                    testResult.ok
                      ? type === "email"
                        ? `Test sent to ${recipients.length} recipients at ${formatTime(testResult.at)}. Check that it arrived.`
                        : `Test delivered at ${formatTime(testResult.at)}: ${testResult.message}.`
                      : `Test failed: ${testResult.message}. Check the details and try again.`
                  }
                />
              )}
            </div>
          </form>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action type="submit" form={formId} loading={save.isPending}>
            {editing ? "Save changes" : "Save channel"}
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

/** Spec 5.9.2. `open` follows `?confirm=delete:<id>` or `?confirm=off:<id>`. */
export function ConfirmChannelDialog({
  action,
  channel,
  lastEnabled,
  onOpenChange,
}: {
  action: "delete" | "off" | null;
  channel: Channel | undefined;
  lastEnabled: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const remove = useDeleteChannel();
  const save = useSaveChannel();
  const toasts = useKumoToastManager();
  const pending = remove.isPending || save.isPending;
  const error = remove.error ?? save.error;
  const name = channel?.name ?? "this channel";

  useEffect(() => {
    if (action) {
      remove.reset();
      save.reset();
    }
  }, [action]);

  const confirm = () => {
    if (!channel) return;
    if (action === "delete") {
      remove.mutate(channel.id, {
        onSuccess: () => {
          onOpenChange(false);
          toasts.add({ variant: "success", title: `${name} deleted.` });
        },
      });
    } else {
      save.mutate(
        { id: channel.id, input: { enabled: false } },
        {
          onSuccess: () => {
            onOpenChange(false);
            toasts.add({ variant: "success", title: `${name} turned off. It won't get alerts until you turn it on.` });
          },
        },
      );
    }
  };

  const off = action === "off";
  return (
    <LayerDialog.Alert open={Boolean(action && channel)} onOpenChange={onOpenChange} dismissDisabled={pending}>
      <LayerDialog.Content size="sm">
        <LayerDialog.Title>{off ? "Turn off all alerts?" : `Delete ${name}?`}</LayerDialog.Title>
        <LayerDialog.Description>
          {off
            ? `${name} is your only channel that's on. After you turn it off, nobody gets alerts.`
            : "Alerts will stop going to this channel. Its delivery history stays in Alert history."}
        </LayerDialog.Description>
        {/* Kumo's alert dialog requires exactly one Body, even when it's empty. */}
        <LayerDialog.Body>
          <div className="flex flex-col gap-3">
            {error && (
              <Banner variant="error" size="sm" description={`Couldn't ${off ? "turn off" : "delete"} ${name}. ${error.message}`} />
            )}
            {!off && lastEnabled && (
              <Banner variant="alert" className="text-kumo-default" size="sm" description="This is your only channel that's on. After this, nobody gets alerts." />
            )}
          </div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action variant="destructive" loading={pending} onClick={confirm}>
            {off ? "Turn off channel" : "Delete channel"}
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}
