import type { ReactNode } from "react";
import { Link } from "@cloudflare/kumo";
import {
  ArrowsClockwiseIcon,
  BellSlashIcon,
  CheckCircleIcon,
  ClockCounterClockwiseIcon,
  HourglassMediumIcon,
  InfinityIcon,
  ProhibitIcon,
  TrashIcon,
  WarningOctagonIcon,
  XCircleIcon,
} from "@phosphor-icons/react";
import { DAY_MS, MANAGED_CERT_TYPES, UPLOADED_CERT_TYPES, type CredentialType } from "../../../shared/credentials.ts";
import { TYPE_LABEL } from "../../../shared/labels.ts";
import type { CredentialDetail, Mute } from "../../api/types";
import { formatDate, formatGoDuration, formatRelative, formatTime } from "../../lib/format";

// Banner and "How to renew" copy from docs/ux/ux-spec.md section 5.2.

export interface BannerCopy {
  variant: "default" | "alert" | "error" | "secondary";
  icon: ReactNode;
  title: string;
  description: ReactNode;
}

/** "a.example.com", "a.example.com and b.example.com", or "a.example.com and 3 more hosts". */
const hostList = (hosts: string[]) =>
  hosts.length <= 1 ? (hosts[0] ?? "its hosts") : hosts.length === 2 ? `${hosts[0]} and ${hosts[1]}` : `${hosts[0]} and ${hosts.length - 1} more hosts`;

const durationText = (c: CredentialDetail) => {
  const d = c.serviceToken?.duration;
  if (!d || d === "forever") return "full";
  return formatGoDuration(d).replace(/ \(.*\)$/, "");
};

export function statusBanner(c: CredentialDetail, now: number): BannerCopy | null {
  const rel = c.expiresAt ? formatRelative(c.expiresAt, now) : "";
  // Expiring credentials always have an expiry date.
  const expiry = c.expiresAt ? formatDate(c.expiresAt) : "it expires";
  const hosts = c.certificate?.hosts ?? c.uploadedCertificate?.hosts ?? [];
  const window = c.renewalWindowDays ?? 30;
  const type = c.type;
  const typeLower = TYPE_LABEL[type].charAt(0).toLowerCase() + TYPE_LABEL[type].slice(1);

  switch (c.status) {
    case "removed": {
      const removedAt = c.removedAt ?? "";
      const keptUntil = formatDate(new Date(Date.parse(removedAt) + 30 * DAY_MS).toISOString());
      // Decision 55: the credential may still exist; the monitor just stopped scanning its source.
      if (c.removedReason === "source_removed") {
        return {
          variant: "secondary",
          icon: <TrashIcon weight="fill" />,
          title: "This credential isn't monitored anymore",
          description: `Its source was removed from the monitor on ${formatDate(removedAt)}, so it's no longer scanned or alerted on. It stays here until ${keptUntil} so links from alerts keep working. If the source is added back, its next scan restores it.`,
        };
      }
      return {
        variant: "secondary",
        icon: <TrashIcon weight="fill" />,
        title: "This credential no longer exists in Cloudflare",
        description: `It wasn't found in the scan on ${formatDate(removedAt)}. It stays here until ${keptUntil} so links from alerts keep working.`,
      };
    }
    case "attention":
      if (c.serviceToken?.leak) {
        const leak = c.serviceToken.leak;
        return {
          variant: "error",
          icon: <WarningOctagonIcon weight="fill" />,
          title: "Cloudflare turned off this service token after a leak report",
          description: (
            <>
              {leak.reporter} reported the Client Secret as leaked {formatRelative(leak.reportedAt, now)}. Rotate the secret, update the
              services that use it, then turn the token back on.
              {leak.url && (
                <>
                  {" "}
                  <Link href={leak.url} target="_blank" rel="noopener noreferrer">
                    View leak report <Link.ExternalIcon />
                    <span className="sr-only"> (opens in a new tab)</span>
                  </Link>
                </>
              )}
            </>
          ),
        };
      }
      if (!c.expiresAt) {
        // Decision 64: never issued, so there's nothing to renew and no date to fix it by.
        return {
          variant: "error",
          icon: <WarningOctagonIcon weight="fill" />,
          title: "Cloudflare never issued this certificate",
          description:
            type === "custom_hostname_certificate"
              ? `Cloudflare status: ${(c.certificate?.packStatus ?? "").replace(/_/g, " ")}. ${c.certificate?.validationErrors[0] ? `${c.certificate.validationErrors[0]}. ` : ""}Visitors to ${hostList(hosts)} don't get a certificate from Cloudflare until the hostname's owner fixes its validation. Delete the custom hostname if it's no longer used.`
              : `Cloudflare status: ${(c.certificate?.packStatus ?? "").replace(/_/g, " ")}. ${c.certificate?.validationErrors[0] ? `${c.certificate.validationErrors[0]}. ` : ""}${hostList(hosts)} ${hosts.length === 1 ? "doesn't" : "don't"} get a certificate from it, and no other certificate in the zone covers ${hosts.length === 1 ? "it" : "them"}. Fix its validation, or delete it if you don't need it.`,
        };
      }
      return {
        variant: "error",
        icon: <WarningOctagonIcon weight="fill" />,
        title: "Certificate renewal is failing",
        description: `Cloudflare status: ${(c.certificate?.packStatus ?? "").replace(/_/g, " ")}. ${c.certificate?.validationErrors[0] ? `${c.certificate.validationErrors[0]}. ` : ""}Fix validation in Edge Certificates before ${c.expiresAt ? formatDate(c.expiresAt) : "it expires"}.`,
      };
    case "expired":
      if (UPLOADED_CERT_TYPES.has(type)) {
        return {
          variant: "error",
          icon: <XCircleIcon weight="fill" />,
          title: `This certificate expired ${rel}`,
          description: UPLOADED_IMPACT[type] ?? "",
        };
      }
      if (MANAGED_CERT_TYPES.has(type)) {
        return {
          variant: "error",
          icon: <XCircleIcon weight="fill" />,
          title: `This certificate expired ${rel}`,
          description: `Visitors to ${hosts[0] ?? "its hosts"}${hosts.length > 1 ? ` and ${hosts.length - 1} more hosts` : ""} may see certificate errors unless another certificate covers them. Check the certificate in Edge Certificates.`,
        };
      }
      if (type === "service_token") {
        return {
          variant: "error",
          icon: <XCircleIcon weight="fill" />,
          title: `This service token expired ${rel}`,
          description: `Services that send it can no longer reach Access applications. Refresh it in Zero Trust to restart its ${durationText(c)} lifetime. The Client ID and secret stay the same.`,
        };
      }
      return {
        variant: "error",
        icon: <XCircleIcon weight="fill" />,
        title: `This token expired ${rel}`,
        description:
          "Anything that uses it now gets authentication errors from the Cloudflare API. Edit the token in Cloudflare to set a new expiry date, or delete it if nothing uses it.",
      };
    case "expiring":
      if (UPLOADED_CERT_TYPES.has(type)) {
        return {
          variant: "alert",
          icon: <HourglassMediumIcon weight="fill" className="text-kumo-warning" />,
          title: `This certificate expires ${rel}`,
          description: `Cloudflare doesn't renew ${typeLower}s. Replace it before ${expiry}. ${UPLOADED_IMPACT[type] ?? ""}`,
        };
      }
      if (MANAGED_CERT_TYPES.has(type)) {
        return {
          variant: "alert",
          icon: <HourglassMediumIcon weight="fill" className="text-kumo-warning" />,
          title: `This certificate hasn't renewed and expires ${rel}`,
          description: `Cloudflare started trying to renew it ${window} days before expiry. Check its validation status in Edge Certificates.`,
        };
      }
      if (type === "service_token") {
        return {
          variant: "alert",
          icon: <HourglassMediumIcon weight="fill" className="text-kumo-warning" />,
          title: `This service token expires ${rel}`,
          description: `Refresh it in Zero Trust before ${expiry} to restart its ${durationText(c)} lifetime. Nothing else changes.`,
        };
      }
      return {
        variant: "alert",
        icon: <HourglassMediumIcon weight="fill" className="text-kumo-warning" />,
        title: `This token expires ${rel}`,
        description: `Set a new expiry date before ${expiry}. If the token may have leaked, roll it instead.`,
      };
    case "renewing": {
      if (!c.expiresAt) {
        // First issuance: nothing has been issued yet, so there's nothing to renew.
        return {
          variant: "default",
          icon: <ArrowsClockwiseIcon weight="bold" />,
          title: "Cloudflare is issuing this certificate",
          description: `Cloudflare status: ${(c.certificate?.packStatus ?? "pending").replace(/_/g, " ")}. No certificate has been issued yet. If it stays pending, check its validation records in Edge Certificates.`,
        };
      }
      const first = c.effectiveThresholds[0] ?? 1;
      const at = c.expiresAt ? formatDate(new Date(Date.parse(c.expiresAt) - first * DAY_MS).toISOString()) : "";
      return {
        variant: "default",
        icon: <ArrowsClockwiseIcon weight="bold" />,
        title: "Cloudflare is renewing this certificate",
        description: `Renewal started ${window} days before expiry. No action is needed unless it still hasn't renewed on ${at}.`,
      };
    }
    case "no_expiry":
      return {
        variant: "alert",
        icon: <InfinityIcon weight="bold" className="text-kumo-warning" />,
        title: `This ${typeLower} never expires`,
        description:
          "Credentials without an expiry stay valid until someone deletes them. Set an expiry date in Cloudflare, or mute this credential if it's an approved exception.",
      };
    case "ok": {
      const covered = c.certificate?.coveredBy;
      if (!covered) return null;
      return {
        variant: "default",
        icon: <CheckCircleIcon weight="fill" />,
        title: "Covered by another certificate",
        description: `Cloudflare ${c.expiresAt ? "couldn't renew" : "never issued"} this certificate (${(c.certificate?.packStatus ?? "").replace(/_/g, " ")}), but visitors to ${hostList(hosts)} get the certificate for ${covered.hosts.join(", ")}, valid until ${formatDate(covered.expiresAt)}. It doesn't need action while that certificate covers ${hosts.length === 1 ? "it" : "them"}.`,
      };
    }
    case "disabled":
      return {
        variant: "secondary",
        icon: <ProhibitIcon weight="bold" />,
        title: `This ${typeLower} is turned off in Cloudflare`,
        description: "It can't be used, so it doesn't send alerts.",
      };
    default:
      return null;
  }
}

export const MUTE_REASON_LABEL: Record<Mute["reason"], string> = {
  intentional: "It's meant to expire",
  unused: "No longer used, will be deleted",
  planned: "Renewal is already planned",
  exception: "Approved exception (no expiry)",
  other: "Other",
};

export function mutedBanner(mute: Mute): BannerCopy {
  return {
    variant: "secondary",
    icon: <BellSlashIcon weight="fill" />,
    title: `Alerts are muted ${mute.until ? `until ${formatDate(mute.until)}` : "until this credential is renewed"}`,
    description: `Muted by ${mute.by} on ${formatDate(mute.at)}. Reason: ${MUTE_REASON_LABEL[mute.reason]}.${mute.note ? ` "${mute.note}"` : ""}`,
  };
}

export function notRefreshedBanner(c: CredentialDetail, now: number): BannerCopy | null {
  if (!c.notRefreshedReason) return null;
  const r = c.notRefreshedReason;
  return {
    variant: "alert",
    icon: <ClockCounterClockwiseIcon weight="bold" className="text-kumo-warning" />,
    title: "This credential wasn't refreshed in the last scan",
    description: `${r.sourceLabel} failed at ${formatTime(r.at)}: ${r.error}. The details below are from ${formatRelative(c.lastSeenAt, now)}.`,
  };
}

const UPLOADED_IMPACT: Partial<Record<CredentialType, string>> = {
  custom_certificate: "Visitors may see certificate errors once it expires. Upload a renewed certificate in Edge Certificates.",
  origin_certificate: "With Full (strict) SSL, Cloudflare can't connect to origins that use it once it expires. Install a new Origin CA certificate on the origin.",
  aop_certificate: "Origins that require Authenticated Origin Pulls reject Cloudflare's requests once it expires. Upload a new client certificate.",
  client_certificate: "Clients that present it fail mTLS checks once it expires. Issue a new client certificate and install it on the client.",
  mtls_certificate: "Worker mTLS bindings and origin pull settings that use it fail once it expires. Upload a replacement.",
  access_certificate: "Client certificates signed by this CA stop passing Access mTLS rules once it expires. Upload a new root CA.",
  gateway_certificate: "Devices that trust it see certificate errors for inspected HTTPS traffic once it expires. Deploy a new Gateway certificate.",
};

export function nextAlertText(c: CredentialDetail, now: number): string {
  if (c.removedAt) {
    return c.removedReason === "source_removed" ? "None. Its source was removed from the monitor." : "None. This credential no longer exists in Cloudflare.";
  }
  if (c.muted) return "None while muted";
  if (c.status === "disabled" || c.cloudflareState === "disabled") return "None. Turned-off credentials don't alert.";
  if (c.expiryAlertSentAt) return `None. Expiry alert sent ${formatDate(c.expiryAlertSentAt)}.`;
  if (c.certificate?.coveredBy && c.status === "ok") return "None while another certificate covers its hostnames.";
  if (!c.expiresAt && MANAGED_CERT_TYPES.has(c.type) && c.status === "attention") {
    // Decision 64: a never-issued pack gets one needs attention alert per episode.
    const sent = c.alerts.find((a) => a.kind === "attention");
    return sent ? `None. Needs attention alert sent ${formatDate(sent.createdAt)}.` : "A needs attention alert at the next scan.";
  }
  if (!c.expiresAt && MANAGED_CERT_TYPES.has(c.type)) return "None until a certificate is issued.";
  if (!c.expiresAt) return "None. Credentials without an expiry don't alert.";
  if (c.nextAlert) return `${formatRelative(c.nextAlert.at, now)} (${c.nextAlert.thresholdDays === 1 ? "1 day" : `${c.nextAlert.thresholdDays} days`} left)`;
  return "At expiry";
}

const RESTART_VALIDATION = "https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/manage-certificates/#restart-validation";

/** Decision 64: a certificate pack Cloudflare never issued because its validation timed out. */
function neverIssuedSteps(c: CredentialDetail): ReactNode[] {
  const zone = c.zoneName ?? "its zone";
  const hosts = hostList(c.certificate?.hosts ?? []);
  const covered = c.certificate?.coveredBy;
  if (covered && c.status === "ok") {
    const name = `the certificate for ${covered.hosts.join(", ")}`;
    return [
      <>
        Nothing is broken: visitors to {hosts} get{" "}
        {covered.credentialId ? <Link href={`/credentials/${encodeURIComponent(covered.credentialId)}`}>{name}</Link> : name}, valid until{" "}
        {formatDate(covered.expiresAt)}.
      </>,
      <>
        To clean up, select Open in Cloudflare and delete this certificate in Edge Certificates for {zone}. If it's a Total TLS certificate,
        deleting it opts this hostname out of Total TLS for good, even if you re-create its DNS record. That's fine while {name} covers it.
      </>,
      <>If that certificate stops covering these hostnames, this one needs action again and the monitor alerts.</>,
    ];
  }
  const method = c.certificate?.validationMethod;
  const fix =
    method === "http"
      ? <>It uses HTTP validation, so {hosts} must be proxied and reach Cloudflare over HTTP.</>
      : method === "txt"
        ? <>It uses TXT validation, so add the TXT records shown there to DNS.</>
        : <>With HTTP validation, {hosts} must be proxied and reach Cloudflare over HTTP; with TXT validation, its TXT records must be in DNS.</>;
  return [
    <>
      Select Open in Cloudflare to see its validation records in Edge Certificates for {zone}. {fix}
    </>,
    <>
      Then restart validation with the API, because the dashboard has no retry button.{" "}
      <Link href={RESTART_VALIDATION} target="_blank" rel="noopener noreferrer">
        How to restart validation <Link.ExternalIcon />
        <span className="sr-only"> (opens in a new tab)</span>
      </Link>
    </>,
    <>If nothing needs it, delete it in Edge Certificates instead.</>,
  ];
}

export function renewSteps(c: CredentialDetail): ReactNode[] {
  const account = c.scope.label ?? "this account";
  switch (c.type) {
    case "account_token":
      return [
        <>Select Open in Cloudflare. It opens Account API tokens for {account}. (In the newer Settings view: Manage account &gt; Settings &gt; Account API tokens.)</>,
        <>Find "{c.name}", select Edit, and set a new end date under TTL. The token value doesn't change, so nothing else needs updating.</>,
        <>If the token may have leaked, select Roll instead, then update everything that uses it.</>,
      ];
    case "user_token":
      return [
        <>Only {c.owner ?? "the token's owner"} can change this token. If that isn't you, send them this page.</>,
        <>In Cloudflare, go to My Profile &gt; API Tokens, find "{c.name}", select Edit, and set a new end date under TTL.</>,
        <>If the token may have leaked, select Roll instead, then update everything that uses it.</>,
      ];
    case "service_token":
      return [
        <>Select Open in Cloudflare. It opens Zero Trust &gt; Access controls &gt; Service credentials &gt; Service Tokens.</>,
        <>Find "{c.name}" and refresh it. The expiry resets to now plus {formatGoDuration(c.serviceToken?.duration ?? "8760h")}. The Client ID and secret don't change.</>,
        <>To change how long it lasts, select Edit and choose a new duration instead.</>,
      ];
    case "certificate":
      if (!c.expiresAt && c.certificate?.packStatus.endsWith("_timed_out")) return neverIssuedSteps(c);
      return [
        <>Cloudflare renews this certificate automatically, starting {c.renewalWindowDays ?? 30} days before it expires.</>,
        <>If it hasn't renewed, select Open in Cloudflare to see its status and validation records in Edge Certificates for {c.zoneName}.</>,
        <>
          If the status is "Validation timed out", restart validation with the API, because the dashboard has no retry button.{" "}
          <Link
            href="https://developers.cloudflare.com/ssl/edge-certificates/advanced-certificate-manager/manage-certificates/#restart-validation"
            target="_blank"
            rel="noopener noreferrer"
          >
            How to restart validation <Link.ExternalIcon />
            <span className="sr-only"> (opens in a new tab)</span>
          </Link>
        </>,
      ];
    case "custom_hostname_certificate":
      return [
        !c.expiresAt && c.certificate?.packStatus.endsWith("_timed_out") ? (
          <>Cloudflare never issued a certificate for this custom hostname, because its validation timed out. If the hostname is no longer used, delete the custom hostname instead.</>
        ) : (
          <>Cloudflare renews custom hostname certificates automatically, as long as the hostname still validates.</>
        ),
        <>Select Open in Cloudflare to see the hostname's certificate status and validation records in Custom Hostnames for {c.zoneName}.</>,
        <>If validation timed out, ask the hostname's owner to fix the validation record, then refresh validation for the custom hostname.</>,
      ];
    case "custom_certificate":
      return [
        <>Get a renewed certificate for {c.uploadedCertificate?.hosts[0] ?? "its hosts"} from your certificate authority.</>,
        <>Select Open in Cloudflare, find the certificate in Edge Certificates for {c.zoneName}, and upload the new certificate and private key to replace it.</>,
        <>Cloudflare doesn't renew uploaded certificates, so set a reminder for the next renewal too.</>,
      ];
    case "origin_certificate":
      return [
        <>Select Open in Cloudflare. It opens SSL/TLS &gt; Origin Server for {c.zoneName}.</>,
        <>Create a new Origin CA certificate for the same hostnames, install it on the origin server, and reload the server.</>,
        <>After traffic works with the new certificate, revoke the old one.</>,
      ];
    case "aop_certificate":
      return [
        <>Create a new client certificate for Authenticated Origin Pulls, or get one from your certificate authority.</>,
        <>Select Open in Cloudflare and upload it under SSL/TLS &gt; Origin Server &gt; Authenticated Origin Pulls for {c.zoneName}, then turn it on.</>,
        <>Update the origin to trust the new certificate's CA if it changed, then delete the old certificate.</>,
      ];
    case "client_certificate":
      return [
        <>Select Open in Cloudflare. It opens SSL/TLS &gt; Client Certificates for {c.zoneName}.</>,
        <>Create a new client certificate and install it on the device or service that uses {c.name}.</>,
        <>After the client uses the new certificate, revoke the old one.</>,
      ];
    case "mtls_certificate":
      return [
        <>Get a renewed certificate from the CA that issued "{c.name}".</>,
        <>Upload it as a new mTLS certificate, then update the Worker mTLS bindings or Authenticated Origin Pulls settings that use the old one.</>,
        <>Delete the old certificate after nothing references it.</>,
      ];
    case "access_certificate":
      return [
        <>Select Open in Cloudflare. It opens Zero Trust &gt; Access &gt; Service credentials &gt; Mutual TLS.</>,
        <>Upload the renewed root CA and associate it with the same hostnames{c.uploadedCertificate?.hosts.length ? ` (${c.uploadedCertificate.hosts.join(", ")})` : ""}.</>,
        <>Make sure client certificates are issued from the new CA before the old one expires, then remove the old CA.</>,
      ];
    case "gateway_certificate":
      return [
        <>Select Open in Cloudflare and go to the Gateway certificates in Zero Trust.</>,
        <>Generate a new Cloudflare-managed certificate or upload your own, and deploy it to every device that uses TLS inspection.</>,
        <>After devices trust the new certificate, activate it and turn off the old one.</>,
      ];
  }
}
