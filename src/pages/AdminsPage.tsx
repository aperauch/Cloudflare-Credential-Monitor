import { useEffect, useId, useState } from "react";
import { useSearchParams } from "react-router";
import { Badge, Banner, Button, Empty, Input, LayerCard, LayerDialog, SkeletonLine, Text, useKumoToastManager } from "@cloudflare/kumo";
import { InfoIcon, PlusIcon, UsersThreeIcon } from "@phosphor-icons/react";
import { ResourceListPage } from "../components/kumo/resource-list/resource-list";
import { ApiError } from "../api/client";
import { useAddAdmin, useAdmins, useIsAdmin, useMe, useRemoveAdmin } from "../api/queries";
import type { AdminEntry } from "../api/types";
import { ErrorBanner } from "../components/common";
import { RelativeTime } from "../components/RelativeTime";
import { formatDate } from "../lib/format";
import { useDocumentTitle } from "../lib/use-document-title";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function LastSeen({ at }: { at: string | null }) {
  return at ? (
    <>
      Last signed in <RelativeTime iso={at} />
    </>
  ) : (
    <>Hasn't signed in yet</>
  );
}

function AddAdminDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const add = useAddAdmin();
  const toasts = useKumoToastManager();
  const formId = useId();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    if (!open) return;
    setEmail("");
    setError(undefined);
    add.reset();
    // Reset only when the dialog opens.
  }, [open]);

  const submit = () => {
    const value = email.trim().toLowerCase();
    if (!EMAIL.test(value)) return setError("Enter a valid email address.");
    add.mutate(value, {
      onSuccess: () => {
        onOpenChange(false);
        toasts.add({ variant: "success", title: `${value} is now an admin.` });
      },
      onError: (e) => setError(e instanceof ApiError && e.fields?.["email"] ? e.fields["email"] : undefined),
    });
  };

  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={add.isPending}>
      <LayerDialog.Content size="sm">
        <LayerDialog.Title>Add admin</LayerDialog.Title>
        <LayerDialog.Description>
          Admins can change channels, thresholds, and mutes, and add or remove other admins.
        </LayerDialog.Description>
        <LayerDialog.Body>
          <form
            id={formId}
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {add.isError && !error && <Banner variant="error" size="sm" description={`Couldn't add the admin. ${add.error.message}`} />}
            <Input
              label="Email"
              type="email"
              autoComplete="off"
              placeholder="name@example.com"
              description="They also need to be allowed by the Cloudflare Access policy to sign in."
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setError(undefined);
              }}
              error={error}
              disabled={add.isPending}
            />
          </form>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action type="submit" form={formId} loading={add.isPending}>
            Add admin
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}

function RemoveAdminDialog({ email, onOpenChange }: { email: string | null; onOpenChange: (open: boolean) => void }) {
  const remove = useRemoveAdmin();
  const toasts = useKumoToastManager();
  useEffect(() => {
    if (email) remove.reset();
    // Reset only when a new email is chosen.
  }, [email]);
  return (
    <LayerDialog.Alert open={Boolean(email)} onOpenChange={onOpenChange} dismissDisabled={remove.isPending}>
      <LayerDialog.Content size="sm">
        <LayerDialog.Title>Remove {email ?? "this admin"}?</LayerDialog.Title>
        <LayerDialog.Description>They can still view the dashboard and run scans, but can't change settings.</LayerDialog.Description>
        <LayerDialog.Body>
          <div>{remove.isError && <Banner variant="error" size="sm" description={remove.error.message} />}</div>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action
            variant="destructive"
            loading={remove.isPending}
            onClick={() =>
              email &&
              remove.mutate(email, {
                onSuccess: () => {
                  onOpenChange(false);
                  toasts.add({ variant: "success", title: `${email} is no longer an admin.` });
                },
              })
            }
          >
            Remove admin
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Alert>
  );
}

function AdminRow({ admin, canEdit, isSelf, onRemove }: { admin: AdminEntry; canEdit: boolean; isSelf: boolean; onRemove: () => void }) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 truncate font-medium">{admin.email}</span>
          {isSelf && <Badge variant="outline">You</Badge>}
        </span>
        <span className="text-kumo-subtle">
          {admin.source === "config" ? "Set in ADMIN_EMAILS" : `Added by ${admin.addedBy ?? "an admin"}${admin.addedAt ? `, ${formatDate(admin.addedAt)}` : ""}`}
          {" · "}
          <LastSeen at={admin.lastSeenAt} />
        </span>
      </div>
      {canEdit && admin.source === "dashboard" && !isSelf && (
        <Button variant="secondary-destructive" size="sm" onClick={onRemove} className="w-full shrink-0 sm:w-auto">
          Remove admin
        </Button>
      )}
    </li>
  );
}

export function AdminsPage() {
  useDocumentTitle("Admins");
  const [params, setParams] = useSearchParams();
  const me = useMe();
  const isAdmin = useIsAdmin();
  const admins = useAdmins();
  const add = useAddAdmin();
  const toasts = useKumoToastManager();
  const data = admins.data;
  const myEmail = me.data?.email.toLowerCase() ?? "";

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

  const makeAdmin = (email: string) =>
    add.mutate(email, {
      onSuccess: () => toasts.add({ variant: "success", title: `${email} is now an admin.` }),
      onError: () => toasts.add({ variant: "error", title: `Couldn't make ${email} an admin. Try again.` }),
    });

  const viewers = data?.people.filter((p) => p.role === "viewer") ?? [];

  let body;
  if (admins.isError) {
    body = <ErrorBanner title="Couldn't load admins" error={admins.error} onRetry={() => void admins.refetch()} />;
  } else if (!data) {
    body = (
      <LayerCard className="px-4 py-3">
        <div className="flex flex-col gap-3">
          {Array.from({ length: 3 }, (_, i) => (
            <SkeletonLine key={i} minWidth={40} maxWidth={72} />
          ))}
        </div>
      </LayerCard>
    );
  } else {
    body = (
      <>
        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <Text as="h2" variant="heading">
              Admins
            </Text>
            {isAdmin && (
              <Button variant="primary" icon={PlusIcon} onClick={() => setParam("add", "1")} className="w-full sm:w-auto">
                Add admin
              </Button>
            )}
          </div>
          <LayerCard className="p-0">
            <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
              {data.admins.map((admin) => (
                <AdminRow
                  key={admin.email}
                  admin={admin}
                  canEdit={isAdmin}
                  isSelf={admin.email === myEmail}
                  onRemove={() => setParam("remove", admin.email)}
                />
              ))}
            </ul>
          </LayerCard>
          <p className="m-0 text-base text-kumo-subtle">
            Admins listed in deployment.json can't be removed here, so there's always at least one admin.
          </p>
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Text as="h2" variant="heading">
              Viewers who've signed in
            </Text>
            <p className="m-0 text-base text-kumo-subtle">
              Everyone the Access policy lets in can view the dashboard and run scans. People appear here after they sign in.
            </p>
          </div>
          {viewers.length === 0 ? (
            <Empty size="sm" icon={<UsersThreeIcon size={32} className="text-kumo-inactive" />} title="No viewers have signed in yet" />
          ) : (
            <LayerCard className="p-0">
              <ul className="m-0 list-none divide-y divide-kumo-hairline p-0">
                {viewers.map((person) => (
                  <li key={person.email} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="min-w-0 truncate font-medium">{person.email}</span>
                      <span className="text-kumo-subtle">
                        <LastSeen at={person.lastSeenAt} />
                      </span>
                    </div>
                    {isAdmin && (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={add.isPending && add.variables === person.email}
                        onClick={() => makeAdmin(person.email)}
                        className="w-full shrink-0 sm:w-auto"
                      >
                        Make admin
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </LayerCard>
          )}
        </section>
      </>
    );
  }

  return (
    <ResourceListPage
      title="Admins"
      description="Admins can change channels, thresholds, and mutes. Everyone else who can sign in can view the dashboard and run scans."
    >
      <div className="flex flex-col gap-6">
        {!isAdmin && me.data && (
          <Banner
            variant="secondary"
            icon={<InfoIcon weight="fill" />}
            title="You have view-only access"
            description="Ask an admin on this page if you need to change settings."
          />
        )}
        {body}
      </div>
      <AddAdminDialog open={isAdmin && params.get("add") === "1"} onOpenChange={(open) => setParam("add", open ? "1" : null)} />
      <RemoveAdminDialog email={isAdmin ? params.get("remove") : null} onOpenChange={(open) => !open && setParam("remove", null)} />
    </ResourceListPage>
  );
}
