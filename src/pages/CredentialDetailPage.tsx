import type { ReactNode } from "react";
import { useParams, useSearchParams } from "react-router";
import {
  Banner,
  Breadcrumbs,
  Button,
  Empty,
  InlineCopyText,
  LayerCard,
  Link,
  LinkButton,
  SkeletonLine,
  Table,
  Text,
  useKumoToastManager,
} from "@cloudflare/kumo";
import { ArrowSquareOutIcon, BellIcon, BellSlashIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { CA_LABEL, TYPE_LABEL, VALIDITY_LABEL } from "../../shared/labels.ts";
import { ApiError } from "../api/client";
import { useCredential, useIsAdmin, useStatus, useUnmuteCredential } from "../api/queries";
import type { CredentialDetail } from "../api/types";
import { DeliveryList, alertLabel } from "../components/alerts";
import { ActionBanner } from "../components/ActionBanner";
import { OverflowList } from "../components/OverflowList";
import { ErrorBanner, Field } from "../components/common";
import { PageBanners } from "../components/PageBanners";
import { PageContainer } from "../components/PageContainer";
import { RelativeTime } from "../components/RelativeTime";
import { AlertStatusBadge, CredentialStatusBadge, MutedBadge } from "../components/status";
import { formatAbsolute, formatDate, formatGoDuration, formatNumber, notIssuedLabel, truncateMiddle } from "../lib/format";
import { MANAGED_CERT_TYPES } from "../../shared/credentials.ts";
import { useDocumentTitle } from "../lib/use-document-title";
import { lastListUrl } from "../lib/list-url";
import { useNow } from "../lib/use-now";
import { MuteDialog } from "./detail/MuteDialog";
import { UsageSection } from "./detail/UsageSection";
import { mutedBanner, nextAlertText, notRefreshedBanner, renewSteps, statusBanner, type BannerCopy } from "./detail/copy";

const Copyable = ({ value }: { value: string }) => (
  <InlineCopyText value={value} variant="mono-secondary">
    {truncateMiddle(value)}
  </InlineCopyText>
);


function CardBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <LayerCard className="px-5 py-4">
      <div className="flex flex-col gap-3">
        <Text as="h2" variant="heading">
          {title}
        </Text>
        <dl className="m-0 flex flex-col gap-2.5">{children}</dl>
      </div>
    </LayerCard>
  );
}

const banner = (copy: BannerCopy | null, key: string, action?: ReactNode) =>
  copy && (
    <ActionBanner
      key={key}
      variant={copy.variant}
      // Kumo's light-mode warning text is below 4.5:1 on its tint; the icon keeps the warning color.
      className={copy.variant === "alert" ? "text-kumo-default" : undefined}
      icon={copy.icon}
      title={copy.title}
      description={copy.description}
      action={action}
    />
  );

function Details({ c }: { c: CredentialDetail }) {
  const account = c.scope.kind === "account";
  const rows: ReactNode[] = [];
  const add = (label: string, value: ReactNode) => rows.push(<Field key={label} label={label}>{value}</Field>);

  const u = c.uploadedCertificate;
  if (u) {
    add("Certificate ID", <Copyable value={c.cloudflareId} />);
    if (u.kind) add("Kind", u.kind);
    if (c.zoneName) add("Zone", c.zoneName);
    add("Account", c.scope.label ?? "—");
    if (u.hosts.length) add("Hosts", <OverflowList items={u.hosts} visible={10} more={(n) => `Show all ${n} hosts`} lines />);
    else if (u.commonName) add("Common name", u.commonName);
    add("Issuer", u.issuer ?? "—");
    if (u.validityDays) add("Validity", `${formatNumber(u.validityDays)} days`);
    if (u.signature) add("Signature", u.signature);
    if (u.serialNumber) add("Serial number", <Copyable value={u.serialNumber} />);
    if (u.ca !== null) add("CA certificate", u.ca ? "Yes" : "No");
    if (u.inUse !== null) add("In use", u.inUse ? "Yes, this is the active certificate" : "No");
  } else if (MANAGED_CERT_TYPES.has(c.type) && c.certificate) {
    add(c.type === "certificate" ? "Pack ID" : "Custom hostname ID", <Copyable value={c.cloudflareId} />);
    add("Zone", c.zoneName ?? "—");
    add("Account", c.scope.label ?? "—");
    add("Hosts", <OverflowList items={c.certificate.hosts} visible={10} more={(n) => `Show all ${n} hosts`} lines />);
    add("Validity", c.certificate.validityDays ? VALIDITY_LABEL[c.certificate.validityDays] : "Unknown");
    add("Certificate authority", c.certificate.certificateAuthority ? CA_LABEL[c.certificate.certificateAuthority] : "—");
    add("Validation method", c.certificate.validationMethod?.toUpperCase() ?? "—");
    const covered = c.certificate.coveredBy;
    if (covered) {
      const name = `${covered.packType === "universal" ? "Universal" : "Advanced"} certificate for ${covered.hosts.join(", ")}`;
      add(
        "Covered by",
        <>
          {covered.credentialId ? <Link href={`/credentials/${encodeURIComponent(covered.credentialId)}`}>{name}</Link> : name}
          <br />
          <span className="text-kumo-subtle">Valid until {formatDate(covered.expiresAt)}</span>
        </>,
      );
    }
  } else {
    add("Token ID", <Copyable value={c.cloudflareId} />);
    if (c.token) add("Token", <Text variant="mono-secondary">{c.identifier}</Text>);
    if (c.serviceToken) add("Client ID", <Copyable value={c.serviceToken.clientId} />);
    if (account) {
      add("Account", c.scope.label ?? "—");
      add("Account ID", <Copyable value={c.scope.id} />);
    }
    if (c.type === "account_token") add("Created by", c.owner ?? "Unknown");
    if (c.type === "user_token")
      add("Owner", <>{c.owner} <span className="text-kumo-subtle">· Only the owner can change this token</span></>);
    if (c.modifiedAt) add("Modified", formatDate(c.modifiedAt));
    if (c.token) {
      add("Permissions", <OverflowList items={c.token.permissions} visible={5} more={(n) => `Show all ${n}`} />);
      add("IP filter", c.token.ipRanges ? `Restricted to ${c.token.ipRanges} IP ranges` : "No IP restriction");
    }
    if (c.serviceToken) {
      add("Duration", formatGoDuration(c.serviceToken.duration));
      const tags = Object.entries(c.serviceToken.tags);
      add("Tags", tags.length ? tags.map(([k, v]) => `${k}: ${v}`).join(", ") : "No tags");
    }
  }
  add("Cloudflare status", c.cloudflareState ? c.cloudflareState.charAt(0).toUpperCase() + c.cloudflareState.slice(1).replace(/_/g, " ") : "—");
  return <CardBlock title="Details">{rows}</CardBlock>;
}

function DetailSkeleton() {
  return (
    <>
      <SkeletonLine minWidth={44} maxWidth={64} blockHeight={32} />
      <div className="grid gap-6 lg:grid-cols-2">
        {[0, 1].map((card) => (
          <LayerCard key={card} className="px-5 py-4">
            <div className="flex flex-col gap-3">
              {Array.from({ length: 6 }, (_, i) => (
                <SkeletonLine key={i} minWidth={24} maxWidth={52} />
              ))}
            </div>
          </LayerCard>
        ))}
      </div>
    </>
  );
}

export function CredentialDetailPage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const query = useCredential(id);
  const status = useStatus();
  const isAdmin = useIsAdmin();
  const now = useNow();
  const toasts = useKumoToastManager();
  const unmute = useUnmuteCredential(id);
  const c = query.data;
  useDocumentTitle(c?.name ?? "Credential details");

  const muteOpen = isAdmin && params.get("mute") === "1";
  const setMuteOpen = (open: boolean) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (open) next.set("mute", "1");
        else next.delete("mute");
        return next;
      },
      { replace: true },
    );

  const notFound = query.error instanceof ApiError && query.error.status === 404;
  const doUnmute = () =>
    unmute.mutate(undefined, {
      onSuccess: () => toasts.add({ variant: "success", title: `Alerts are back on for ${c?.name}.` }),
      onError: () =>
        toasts.add({
          variant: "error",
          title: `Couldn't unmute ${c?.name}. Try again.`,
          actions: [{ children: "Try again", onClick: doUnmute }],
        }),
    });

  let content: ReactNode;
  if (query.isPending) {
    content = <DetailSkeleton />;
  } else if (notFound) {
    content = (
      <Empty
        size="lg"
        icon={<MagnifyingGlassIcon size={64} className="text-kumo-inactive" />}
        title="Credential not found"
        description="It may have been removed from Cloudflare more than 30 days ago, or the link is incomplete."
        contents={<LinkButton href="/credentials">Back to credentials</LinkButton>}
      />
    );
  } else if (query.isError || !c) {
    content = <ErrorBanner title="Couldn't load this credential" error={query.error} onRetry={() => void query.refetch()} />;
  } else {
    const removed = Boolean(c.removedAt);
    const banners = [
      status.data && <PageBanners key="page" status={status.data} scan={false} />,
      banner(statusBanner(c, now), "status"),
      c.mute && banner(mutedBanner(c.mute), "muted"),
      banner(notRefreshedBanner(c, now), "not-refreshed", <Banner.Action variant="secondary" href="/sources">View sources</Banner.Action>),
    ].filter(Boolean);

    content = (
      <>
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-heading m-0 text-3xl font-semibold min-w-0 wrap-anywhere">{c.name ?? "Unnamed token"}</h1>
              <CredentialStatusBadge status={c.status} />
              {c.muted && <MutedBadge />}
            </div>
            <p className="m-0 text-base text-kumo-subtle">
              {TYPE_LABEL[c.type]} · {c.scope.label ?? c.scope.id}
              {c.zoneName ? ` · ${c.zoneName}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            {isAdmin && !removed && (c.muted ? (
              <Button variant="secondary" icon={BellIcon} loading={unmute.isPending} onClick={doUnmute}>Unmute</Button>
            ) : (
              <Button variant="secondary" icon={BellSlashIcon} onClick={() => setMuteOpen(true)}>Mute</Button>
            ))}
            {/* First and full width on mobile, last (primary on the right) on desktop (spec 5.2). */}
            <LinkButton
              href={c.cloudflareUrl}
              external
              variant={removed ? "secondary" : "primary"}
              icon={ArrowSquareOutIcon}
              className="order-first flex-1 md:order-none md:flex-none"
            >
              Open in Cloudflare
              <span className="sr-only"> (opens in a new tab)</span>
            </LinkButton>
          </div>
        </div>

        {banners.length > 0 && <div className="flex flex-col gap-3">{banners}</div>}

        <div className="grid gap-6 lg:grid-cols-2">
          <CardBlock title="Expiry">
            <Field label="Expires">
              {c.expiresAt ? (
                <>
                  {formatAbsolute(c.expiresAt)}
                  <br />
                  <span className="text-kumo-subtle"><RelativeTime iso={c.expiresAt} focusable /></span>
                </>
              ) : (
                MANAGED_CERT_TYPES.has(c.type) ? (
                  <>
                    {notIssuedLabel(c.status)}
                    {c.status !== "renewing" && c.statusReason && (
                      <>
                        <br />
                        <span className="text-kumo-subtle">{c.statusReason}</span>
                      </>
                    )}
                  </>
                ) : (
                  "No expiry"
                )
              )}
            </Field>
            {c.lastUsedApplicable && (
              <Field label="Last used">
                {c.lastUsedAt ? (
                  <>
                    {formatDate(c.lastUsedAt)} (<RelativeTime iso={c.lastUsedAt} focusable />)
                  </>
                ) : (
                  "No recorded use"
                )}
              </Field>
            )}
            <Field label="Created">{c.createdAt ? formatDate(c.createdAt) : "—"}</Field>
            <Field label="Thresholds">
              {c.effectiveThresholds.length ? `${c.effectiveThresholds.join(", ")} days, expiry` : "Expiry only"}
            </Field>
            <Field label="Next alert">{nextAlertText(c, now)}</Field>
          </CardBlock>
          <Details c={c} />
        </div>

        {c.usageDetail && <UsageSection usage={c.usageDetail} />}

        {c.certificate && (
          <section className="flex flex-col gap-1.5">
            <Text as="h2" variant="heading">Certificates</Text>
            {c.certificate.certificates.length === 0 ? (
              <Text variant="secondary">{c.status === "renewing" ? "No certificates issued yet" : "No certificates issued"}</Text>
            ) : (
              <LayerCard className="p-0">
                <Table>
                  <Table.Header variant="compact">
                    <Table.Row>
                      <Table.Head>Signature</Table.Head>
                      <Table.Head>Expires</Table.Head>
                      <Table.Head>Status</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {c.certificate.certificates.map((cert) => (
                      <Table.Row key={cert.id}>
                        <Table.Cell>{cert.signature ?? "—"}</Table.Cell>
                        <Table.Cell>{cert.expiresAt ? formatDate(cert.expiresAt) : "—"}</Table.Cell>
                        <Table.Cell>{cert.status.charAt(0).toUpperCase() + cert.status.slice(1)}</Table.Cell>
                      </Table.Row>
                    ))}
                  </Table.Body>
                </Table>
              </LayerCard>
            )}
          </section>
        )}

        <section className="flex flex-col gap-1.5">
          <Text as="h2" variant="heading">{MANAGED_CERT_TYPES.has(c.type) && !c.expiresAt && c.status !== "renewing" ? "What to do" : "How to renew"}</Text>
          <ol className="m-0 flex max-w-prose list-decimal flex-col gap-1.5 pl-5 text-base">
            {renewSteps(c).map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </section>

        <section className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <Text as="h2" variant="heading">Alert history</Text>
            {c.alertsTotal > 0 && (
              <Link href={`/alerts?credential=${c.id}`} className="text-base">
                {c.alertsTotal > c.alerts.length ? `View all ${c.alertsTotal} alerts` : "View all alerts"}
              </Link>
            )}
          </div>
          {c.alerts.length === 0 ? (
            <Empty size="sm" title="No alerts sent for this credential yet" />
          ) : (
            <>
            <LayerCard className="hidden p-0 md:block">
              <Table>
                <Table.Header variant="compact">
                  <Table.Row>
                    <Table.Head>Sent</Table.Head>
                    <Table.Head>Alert</Table.Head>
                    <Table.Head>Delivery</Table.Head>
                    <Table.Head>Status</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {c.alerts.map((alert) => (
                    <Table.Row key={alert.id}>
                      <Table.Cell>{formatAbsolute(alert.createdAt)}</Table.Cell>
                      <Table.Cell>{alertLabel(alert, c.type)}</Table.Cell>
                      <Table.Cell>
                        <DeliveryList deliveries={alert.deliveries} status={alert.status} />
                      </Table.Cell>
                      <Table.Cell>
                        <AlertStatusBadge status={alert.status} />
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </LayerCard>
            <LayerCard className="p-0 md:hidden">
              <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
                {c.alerts.map((alert) => (
                  <li key={alert.id} className="flex flex-col gap-1.5 px-4 py-3">
                    <span className="flex items-center justify-between gap-2">
                      <AlertStatusBadge status={alert.status} />
                      <span className="text-kumo-subtle">{formatAbsolute(alert.createdAt)}</span>
                    </span>
                    <span>{alertLabel(alert, c.type)}</span>
                    <DeliveryList deliveries={alert.deliveries} status={alert.status} />
                  </li>
                ))}
              </ul>
            </LayerCard>
            </>
          )}
        </section>
      </>
    );
  }

  return (
    <PageContainer>
      <Breadcrumbs>
        <Breadcrumbs.Link href={lastListUrl()}>Credentials</Breadcrumbs.Link>
        <Breadcrumbs.Separator />
        <Breadcrumbs.Current loading={query.isPending}>{notFound ? "Not found" : (c?.name ?? id)}</Breadcrumbs.Current>
      </Breadcrumbs>
      {content}
      <MuteDialog credential={c} open={muteOpen} onOpenChange={setMuteOpen} />
    </PageContainer>
  );
}
