import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  DropdownMenu,
  Empty,
  LayerCard,
  SkeletonLine,
  Switch,
  Table,
  Text,
  useKumoToastManager,
} from "@cloudflare/kumo";
import { DotsThreeIcon, EnvelopeSimpleIcon, InfoIcon, PaperPlaneTiltIcon, PlusIcon, WarningIcon } from "@phosphor-icons/react";
import { THRESHOLD_GROUPS, THRESHOLD_OPTIONS, type ThresholdKey } from "../../shared/credentials.ts";
import { ResourceListPage } from "../components/kumo/resource-list/resource-list";
import { useChannels, useIsAdmin, useSaveChannel, useSaveSettings, useSettings, useTestChannel } from "../api/queries";
import type { Channel, Settings } from "../api/types";
import { ErrorBanner, SkeletonRows } from "../components/common";
import { RelativeTime } from "../components/RelativeTime";
import { formatDate, formatRelative } from "../lib/format";
import { useDocumentTitle } from "../lib/use-document-title";
import { useNow } from "../lib/use-now";
import { ChannelDialog, ConfirmChannelDialog } from "./notifications/ChannelDialogs";
import { EmailDeliveryDialog, EmailDeliverySection, RemoveMicrosoft365Dialog } from "./notifications/EmailDelivery";

const MAX_CHANNELS = 20;

function destination(channel: Channel) {
  if (channel.type === "email") {
    const r = channel.recipients ?? [];
    return r.slice(0, 2).join(", ") + (r.length > 2 ? ` +${r.length - 2} more` : "");
  }
  return channel.webhook?.urlDisplay ?? "";
}

/** Recipients truncate, but the "+{n} more" count always stays visible (spec 4.2). */
function Recipients({ channel }: { channel: Channel }) {
  const r = channel.recipients ?? [];
  return (
    <span className="flex min-w-0 gap-1">
      <span className="min-w-0 truncate">{r.slice(0, 2).join(", ")}</span>
      {r.length > 2 && <span className="shrink-0">+{r.length - 2} more</span>}
    </span>
  );
}

function LastDelivery({ channel }: { channel: Channel }) {
  const d = channel.lastDelivery;
  if (!d) return <span className="text-kumo-subtle">No deliveries yet</span>;
  return (
    <span className="flex flex-col">
      <span className={d.status === "failed" ? "text-kumo-danger" : ""}>
        {d.status === "sent" ? "Sent" : "Failed"} <RelativeTime iso={d.at} />
      </span>
      {d.error && <span className="text-kumo-danger">{d.error}</span>}
    </span>
  );
}

// Kumo's Table.Head renders a <th> but doesn't type `scope`.
const ROW_HEADER = { scope: "row" } as object;

/** What each threshold group covers (decision 46). */
const GROUP_HINT: Record<ThresholdKey, string> = {
  apiTokens: "Account and user API tokens",
  serviceTokens: "Zero Trust Access service tokens",
  certificates: "Universal, advanced, and custom hostname",
  customCertificates: "Certificates you upload to Edge Certificates",
  originCertificates: "Origin CA and Authenticated Origin Pulls",
  mtlsCertificates: "API Shield client and account mTLS certificates",
  accessCertificates: "Root CAs for Access mutual TLS",
  gatewayCertificates: "Root CAs for Gateway TLS inspection",
};

function ThresholdsCard({ settings, isAdmin }: { settings: Settings; isAdmin: boolean }) {
  const save = useSaveSettings();
  const toasts = useKumoToastManager();
  const [thresholds, setThresholds] = useState<Settings["thresholds"]>(settings.thresholds);
  const [sourceAlerts, setSourceAlerts] = useState(settings.sourceFailureAlerts);
  const [errors, setErrors] = useState<Partial<Record<ThresholdKey, string>>>({});

  useEffect(() => {
    setThresholds(settings.thresholds);
    setSourceAlerts(settings.sourceFailureAlerts);
  }, [settings]);

  const dirty =
    JSON.stringify(thresholds) !== JSON.stringify(settings.thresholds) || sourceAlerts !== settings.sourceFailureAlerts;

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const toggle = (key: ThresholdKey, days: number, on: boolean) => {
    setThresholds((t) => {
      const values = on ? [...new Set([...t[key], days])] : t[key].filter((d) => d !== days);
      return { ...t, [key]: values.sort((a, b) => b - a) };
    });
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const submit = () => {
    const next: typeof errors = {};
    for (const g of THRESHOLD_GROUPS) {
      // Edge certificates always alert at 1 day.
      if (g.key !== "certificates" && thresholds[g.key].length === 0) next[g.key] = "Select at least 1 threshold.";
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    save.mutate(
      { thresholds, sourceFailureAlerts: sourceAlerts },
      { onSuccess: () => toasts.add({ variant: "success", title: "Thresholds saved. They apply from the next scan." }) },
    );
  };

  return (
    <LayerCard className="px-5 py-4">
      <div className="flex flex-col gap-5">
        <p className="m-0 text-base">
          An alert is sent when a credential has this many days left. Expiry, leaked service tokens, and failed certificate renewals always
          alert.
        </p>
        {save.isError && <Banner variant="error" size="sm" description={`Couldn't save thresholds. ${save.error.message}`} />}
        {/* Below 1280px: one checkbox group per credential type, so nothing scrolls sideways. */}
        <div className="flex flex-col gap-5 xl:hidden">
          {THRESHOLD_GROUPS.map((g) => {
            const managed = g.key === "certificates";
            return (
              <Checkbox.Group
                key={g.key}
                legend={g.label}
                description={GROUP_HINT[g.key]}
                orientation="horizontal"
                value={(managed ? [...new Set([...thresholds[g.key], 1])] : thresholds[g.key]).map(String)}
                allValues={THRESHOLD_OPTIONS.map(String)}
                onValueChange={(next) => {
                  const numbers = next.map(Number);
                  setThresholds((t) => ({ ...t, [g.key]: (managed ? [...new Set([...numbers, 1])] : numbers).sort((a, b) => b - a) }));
                  setErrors((e) => ({ ...e, [g.key]: undefined }));
                }}
                error={errors[g.key]}
                disabled={!isAdmin || save.isPending}
              >
                {THRESHOLD_OPTIONS.map((days) => (
                  <Checkbox.Item
                    key={days}
                    value={String(days)}
                    label={managed && days === 1 ? "1 day (always on)" : days === 1 ? "1 day" : `${days} days`}
                    disabled={managed && days === 1}
                  />
                ))}
              </Checkbox.Group>
            );
          })}
        </div>
        {/* 1280px and wider: a table with a row per credential type and a column per threshold. */}
        <div className="hidden w-0 min-w-full overflow-x-auto rounded-lg ring ring-kumo-line xl:block">
          <Table>
            <Table.Header variant="compact">
              <Table.Row>
                <Table.Head sticky="left">Credential type</Table.Head>
                {THRESHOLD_OPTIONS.map((days) => (
                  <Table.Head key={days} className="text-center whitespace-nowrap">
                    {days === 1 ? "1 day" : `${days} days`}
                  </Table.Head>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {THRESHOLD_GROUPS.map((g) => {
                const managed = g.key === "certificates";
                return (
                  <Table.Row key={g.key}>
                    {/* A row header, so each checkbox is announced with its credential type and threshold. */}
                    <Table.Head
                      sticky="left"
                      // Row headers sit in striped body rows: use the row's background, like Kumo's sticky cells.
                      className="min-w-56 bg-(--kumo-table-row-bg) font-normal before:to-(--kumo-table-row-bg)"
                      {...ROW_HEADER}
                    >
                      <span className="flex flex-col gap-0.5 py-1">
                        <span className="font-medium text-kumo-default">{g.label}</span>
                        <span className="text-kumo-subtle">{GROUP_HINT[g.key]}</span>
                        {errors[g.key] && (
                          <span role="alert" className="text-kumo-danger">
                            {errors[g.key]}
                          </span>
                        )}
                      </span>
                    </Table.Head>
                    {THRESHOLD_OPTIONS.map((days) => {
                      const always = managed && days === 1;
                      return (
                        <Table.Cell key={days} className="text-center">
                          <span className="inline-flex justify-center">
                            <Checkbox
                              aria-label={`${g.label}: ${days === 1 ? "1 day" : `${days} days`}${always ? " (always on)" : ""}`}
                              checked={always || thresholds[g.key].includes(days)}
                              onCheckedChange={(on: boolean) => toggle(g.key, days, on)}
                              disabled={always || !isAdmin || save.isPending}
                              variant={errors[g.key] ? "error" : "default"}
                            />
                          </span>
                        </Table.Cell>
                      );
                    })}
                  </Table.Row>
                );
              })}
            </Table.Body>
          </Table>
        </div>
        <p className="m-0 -mt-2 text-base text-kumo-subtle">
          Cloudflare-managed edge certificates renew automatically, so their thresholds only apply after the renewal window starts: 30 days
          before expiry for <span className="whitespace-nowrap">3-month</span> and <span className="whitespace-nowrap">1-year</span> certificates, 7 days for{" "}
          <span className="whitespace-nowrap">1-month</span>, and 3 days for <span className="whitespace-nowrap">2-week</span> certificates. 1 day always applies.
          Cloudflare doesn't renew the other certificates, so every selected threshold applies.
        </p>
        <Switch
          label="Alert when a source has errors 2 scans in a row"
          checked={sourceAlerts}
          onCheckedChange={setSourceAlerts}
          disabled={!isAdmin || save.isPending}
        />
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span className="text-base text-kumo-subtle">
            {settings.updatedBy && settings.updatedAt ? `Last changed by ${settings.updatedBy}, ${formatDate(settings.updatedAt)}` : ""}
          </span>
          {isAdmin && (
            <Button variant="secondary" disabled={!dirty} loading={save.isPending} onClick={submit} className="w-full justify-center sm:w-auto">
              Save thresholds
            </Button>
          )}
        </div>
      </div>
    </LayerCard>
  );
}

export function NotificationsPage() {
  useDocumentTitle("Notifications");
  const [params, setParams] = useSearchParams();
  const isAdmin = useIsAdmin();
  const now = useNow();
  const channels = useChannels();
  const settings = useSettings();
  const test = useTestChannel();
  const save = useSaveChannel();
  const toasts = useKumoToastManager();

  const list = channels.data ?? [];
  const enabledCount = list.filter((c) => c.enabled).length;
  const setParam = (key: string, value: string | null) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );

  const channelParam = isAdmin ? params.get("channel") : null;
  const editing = channelParam && channelParam !== "new" ? list.find((c) => c.id === channelParam) : undefined;
  const [confirmAction, confirmId] = (isAdmin ? (params.get("confirm") ?? "") : "").split(":");
  const confirming = list.find((c) => c.id === confirmId);

  const sendTest = (channel: Channel) =>
    test.mutate(
      { id: channel.id },
      {
        onSuccess: (result) =>
          toasts.add(
            result.ok
              ? { variant: "success", title: `Test sent to ${channel.name}.` }
              : {
                  variant: "error",
                  title: `Test to ${channel.name} failed: ${result.message}.`,
                  actions: [{ children: "Edit channel", onClick: () => setParam("channel", channel.id) }],
                },
          ),
      },
    );

  const setEnabled = (channel: Channel, enabled: boolean) => {
    if (!enabled && channel.enabled && enabledCount === 1) return setParam("confirm", `off:${channel.id}`);
    save.mutate(
      { id: channel.id, input: { enabled } },
      {
        onSuccess: () =>
          toasts.add({
            variant: "success",
            title: enabled ? `${channel.name} turned on.` : `${channel.name} turned off. It won't get alerts until you turn it on.`,
          }),
        onError: () => toasts.add({ variant: "error", title: `Couldn't turn ${enabled ? "on" : "off"} ${channel.name}. Try again.` }),
      },
    );
  };

  const failing = list.flatMap((channel) => (channel.lastDelivery?.status === "failed" ? [{ channel, last: channel.lastDelivery }] : []));
  const banners = [];
  if (!isAdmin) {
    banners.push(
      <Banner key="viewer" variant="secondary" icon={<InfoIcon weight="fill" />} title="You have view-only access"
        description="Admins can change channels, email delivery, and thresholds. If you need access, ask one of the admins listed on the Admins page." />,
    );
  }
  if (settings.data && settings.data.alertFrom === null && list.some((c) => c.type === "email")) {
    banners.push(
      <Banner key="sender" variant="error" icon={<WarningIcon weight="fill" />} title="Email alerts can't be sent"
        description={isAdmin ? "Email delivery isn't set up. See Email delivery below." : "Email delivery isn't set up. Ask an admin to set it up under Email delivery below."} />,
    );
  }
  failing.slice(0, 3).forEach(({ channel: c, last }) =>
    banners.push(
      <Banner key={`fail-${c.id}`} variant="alert" className="text-kumo-default" icon={<WarningIcon weight="fill" className="text-kumo-warning" />} title={`${c.name} failed its last delivery`}
        description={`${last.error ?? "Delivery failed"}, ${formatRelative(last.at, now)}. Check its ${c.type === "email" ? "recipients" : "URL and auth header"}, then send a test.`} />,
    ),
  );
  if (failing.length > 3) {
    banners.push(<Banner key="fail-more" variant="alert" className="text-kumo-default" description={`and ${failing.length - 3} more channels failed`} />);
  }

  const bothFailed = channels.isError && settings.isError;
  let channelsSection;
  if (channels.isError) {
    channelsSection = <Banner variant="error" size="sm" description="Couldn't load channels." action={<Banner.Action variant="secondary" onClick={() => void channels.refetch()}>Try again</Banner.Action>} />;
  } else if (channels.data && list.length === 0) {
    channelsSection = (
      <Empty
        icon={<EnvelopeSimpleIcon size={48} className="text-kumo-inactive" />}
        title="No channels yet"
        description={isAdmin ? "Alerts can't reach anyone until you add an email or webhook channel." : "Alerts can't reach anyone until you add an email or webhook channel. Ask an admin to add one."}
        contents={isAdmin ? <Button variant="primary" icon={PlusIcon} onClick={() => setParam("channel", "new")}>Add channel</Button> : undefined}
      />
    );
  } else {
    const menu = (c: Channel) =>
      isAdmin && (
        <DropdownMenu>
          <DropdownMenu.Trigger
            render={<Button variant="ghost" shape="square" size="sm" icon={<DotsThreeIcon size={16} weight="bold" />} aria-label={`Actions for ${c.name}`} />}
          />
          <DropdownMenu.Content align="end">
            <DropdownMenu.Item icon={PaperPlaneTiltIcon} onClick={() => sendTest(c)}>Send test</DropdownMenu.Item>
            <DropdownMenu.Item onClick={() => setParam("channel", c.id)}>Edit</DropdownMenu.Item>
            <DropdownMenu.Item onClick={() => setEnabled(c, !c.enabled)}>{c.enabled ? "Turn off" : "Turn on"}</DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Item variant="danger" onClick={() => setParam("confirm", `delete:${c.id}`)}>Delete</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu>
      );
    channelsSection = (
      <>
        <LayerCard className="hidden p-0 md:block">
          <Table layout="fixed">
            <colgroup>
              <col className="w-[220px]" />
              <col className="w-[104px]" />
              <col />
              <col className="w-[104px]" />
              <col className="w-[200px]" />
              <col className="w-[56px]" />
            </colgroup>
            <Table.Header variant="compact">
              <Table.Row>
                <Table.Head>Name</Table.Head>
                <Table.Head>Type</Table.Head>
                <Table.Head>Destination</Table.Head>
                <Table.Head>Status</Table.Head>
                <Table.Head>Last delivery</Table.Head>
                <Table.Head><span className="sr-only">Actions</span></Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {channels.isPending ? (
                <SkeletonRows columns={6} rows={3} />
              ) : (
                list.map((c) => (
                  <Table.Row key={c.id}>
                    <Table.Cell><span className="block truncate font-medium" title={c.name}>{c.name}</span></Table.Cell>
                    <Table.Cell>{c.type === "email" ? "Email" : "Webhook"}</Table.Cell>
                    <Table.Cell>
                      <div className="flex min-w-0 flex-col">
                        {c.type === "email" ? (
                          <Recipients channel={c} />
                        ) : (
                          <Text variant="mono-secondary" truncate>{destination(c)}</Text>
                        )}
                        {c.webhook && (c.webhook.hasAuthHeader || c.webhook.hasSigningSecret) && (
                          <span className="text-kumo-subtle">
                            {[c.webhook.hasAuthHeader && "Auth header set", c.webhook.hasSigningSecret && "Signed"].filter(Boolean).join(" · ")}
                          </span>
                        )}
                      </div>
                    </Table.Cell>
                    <Table.Cell>
                      <Badge appearance="dot" variant={c.enabled ? "success" : "neutral"}>{c.enabled ? "On" : "Off"}</Badge>
                    </Table.Cell>
                    <Table.Cell><LastDelivery channel={c} /></Table.Cell>
                    <Table.Cell>{menu(c)}</Table.Cell>
                  </Table.Row>
                ))
              )}
            </Table.Body>
          </Table>
        </LayerCard>
        <LayerCard className="p-0 md:hidden">
          <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
            {list.map((c) => (
              <li key={c.id} className="flex items-start gap-2 px-4 py-3">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium">{c.name}</span>
                    <Badge appearance="dot" variant={c.enabled ? "success" : "neutral"}>{c.enabled ? "On" : "Off"}</Badge>
                  </span>
                  <span className="truncate text-kumo-subtle">{c.type === "email" ? "Email" : "Webhook"} · {destination(c)}</span>
                  <LastDelivery channel={c} />
                </div>
                {menu(c)}
              </li>
            ))}
          </ul>
        </LayerCard>
      </>
    );
  }

  return (
    <ResourceListPage
      title="Notifications"
      description="Where alerts go and when they're sent. Each channel gets at most one digest per scan."
    >
      <div className="flex flex-col gap-6">
        {bothFailed ? (
          <ErrorBanner
            title="Couldn't load notification settings"
            error={channels.error}
            detail="Alerts already set up keep working. Try again in a moment."
            onRetry={() => {
              void channels.refetch();
              void settings.refetch();
            }}
          />
        ) : (
          <>
            {banners.length > 0 && <div className="flex flex-col gap-3">{banners}</div>}
            <section className="flex flex-col gap-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <Text as="h2" variant="heading">Channels</Text>
                {isAdmin && list.length > 0 &&
                  (list.length >= MAX_CHANNELS ? (
                    <span className="text-base text-kumo-subtle">You've reached the limit of 20 channels. Delete one to add another.</span>
                  ) : (
                    <Button variant="primary" icon={PlusIcon} onClick={() => setParam("channel", "new")} className="w-full justify-center sm:w-auto">Add channel</Button>
                  ))}
              </div>
              {channelsSection}
            </section>
            <EmailDeliverySection isAdmin={isAdmin} onChange={() => setParam("email", "1")} onRemove={() => setParam("email", "remove")} />
            <section className="flex flex-col gap-3">
              <Text as="h2" variant="heading">Alert thresholds</Text>
              {settings.isError ? (
                <Banner variant="error" size="sm" description="Couldn't load thresholds." action={<Banner.Action variant="secondary" onClick={() => void settings.refetch()}>Try again</Banner.Action>} />
              ) : settings.data ? (
                <ThresholdsCard settings={settings.data} isAdmin={isAdmin} />
              ) : (
                <LayerCard className="px-5 py-4">
                  <div className="flex flex-col gap-4">
                    {Array.from({ length: 4 }, (_, i) => (
                      <SkeletonLine key={i} minWidth={40} maxWidth={80} />
                    ))}
                  </div>
                </LayerCard>
              )}
            </section>
          </>
        )}
      </div>
      <ChannelDialog open={Boolean(channelParam) && (channelParam === "new" || Boolean(editing))} channel={editing} onOpenChange={(open) => !open && setParam("channel", null)} />
      <EmailDeliveryDialog open={isAdmin && params.get("email") === "1"} onOpenChange={(open) => !open && setParam("email", null)} />
      <RemoveMicrosoft365Dialog open={isAdmin && params.get("email") === "remove"} onOpenChange={(open) => !open && setParam("email", null)} />
      <ConfirmChannelDialog
        action={confirming && (confirmAction === "delete" || confirmAction === "off") ? confirmAction : null}
        channel={confirming}
        lastEnabled={Boolean(confirming?.enabled) && enabledCount === 1}
        onOpenChange={(open) => !open && setParam("confirm", null)}
      />
    </ResourceListPage>
  );
}
