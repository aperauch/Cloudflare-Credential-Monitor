import { useEffect, useId, useState } from "react";
import { Banner, Input, InputArea, LayerDialog, Radio, Select, useKumoToastManager } from "@cloudflare/kumo";
import { DAY_MS } from "../../../shared/credentials.ts";
import { useMuteCredential } from "../../api/queries";
import type { CredentialDetail, Mute } from "../../api/types";
import { now } from "../../lib/clock";
import { MUTE_REASON_LABEL } from "./copy";

type Until = "renewed" | "7" | "30" | "90" | "date";
const UNTIL_ITEMS: { value: Until; label: string }[] = [
  { value: "renewed", label: "It's renewed or deleted" },
  { value: "7", label: "7 days from now" },
  { value: "30", label: "30 days from now" },
  { value: "90", label: "90 days from now" },
  { value: "date", label: "A specific date" },
];

const toDateInput = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Spec 5.6. Always rendered; `open` follows `?mute=1` (never conditionally rendered). */
export function MuteDialog({
  credential,
  open,
  onOpenChange,
}: {
  credential: CredentialDetail | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const mute = useMuteCredential(credential?.id ?? "");
  const toasts = useKumoToastManager();
  const formId = useId();
  const noExpiry = credential?.status === "no_expiry";
  const reasons: Mute["reason"][] = [noExpiry ? "exception" : "intentional", "unused", "planned", "other"];

  const [reason, setReason] = useState<Mute["reason"] | "">("");
  const [note, setNote] = useState("");
  const [until, setUntil] = useState<Until>("renewed");
  const [date, setDate] = useState("");
  const [errors, setErrors] = useState<{ reason?: string; note?: string; date?: string }>({});

  useEffect(() => {
    if (!open) return;
    setReason("");
    setNote("");
    setUntil("renewed");
    setDate("");
    setErrors({});
    mute.reset();
  }, [open]);

  const validate = () => {
    const next: typeof errors = {};
    if (!reason) next.reason = "Choose a reason.";
    if (reason === "other" && !note.trim()) next.note = "Add a note when the reason is Other.";
    if (until === "date" && (!date || Date.parse(date) <= now())) next.date = "Choose a date after today.";
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const submit = () => {
    if (!credential || !validate()) return;
    const untilIso =
      until === "renewed" ? null : until === "date" ? new Date(`${date}T00:00:00`).toISOString() : new Date(now() + Number(until) * DAY_MS).toISOString();
    mute.mutate(
      { reason: reason as Mute["reason"], note: note.trim() || null, until: untilIso },
      {
        onSuccess: () => {
          onOpenChange(false);
          toasts.add({ variant: "success", title: `Alerts muted for ${credential.name}.` });
        },
      },
    );
  };

  return (
    <LayerDialog.Root open={open} onOpenChange={onOpenChange} dismissDisabled={mute.isPending}>
      <LayerDialog.Content size="sm">
        <LayerDialog.Title>Mute alerts for {credential?.name ?? "this credential"}</LayerDialog.Title>
        <LayerDialog.Description>
          {noExpiry
            ? "Muted credentials are hidden from the No expiry list. Muting ends automatically if the credential gets an expiry date."
            : "Muted credentials don't send alerts and are hidden from Needs action. Muting ends automatically when the credential is renewed."}
        </LayerDialog.Description>
        <LayerDialog.Body>
          <form
            id={formId}
            className="flex flex-col gap-5"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {mute.isError && (
              <Banner variant="error" size="sm" description={`Couldn't mute alerts. ${mute.error.message}`} />
            )}
            <Radio.Group
              legend="Reason"
              value={reason}
              onValueChange={(value) => setReason(value as Mute["reason"])}
              error={errors.reason}
              disabled={mute.isPending}
            >
              {reasons.map((r) => (
                <Radio.Item key={r} value={r} label={MUTE_REASON_LABEL[r]} />
              ))}
            </Radio.Group>
            <InputArea
              label="Note"
              description="Everyone who can see this dashboard can read it."
              value={note}
              onValueChange={setNote}
              error={errors.note}
              autoResize
              minRows={2}
              maxRows={5}
              maxLength={280}
              disabled={mute.isPending}
            />
            <Select
              label="Mute until"
              className="w-full"
              value={until}
              onValueChange={(value) => setUntil(value as Until)}
              items={UNTIL_ITEMS}
              disabled={mute.isPending}
            />
            {until === "date" && (
              <Input
                type="date"
                label="Date"
                value={date}
                min={toDateInput(now() + DAY_MS)}
                max={toDateInput(now() + 365 * DAY_MS)}
                onChange={(event) => setDate(event.target.value)}
                error={errors.date}
                disabled={mute.isPending}
              />
            )}
          </form>
        </LayerDialog.Body>
        <LayerDialog.Actions dismissLabel="Cancel">
          <LayerDialog.Action type="submit" form={formId} loading={mute.isPending}>
            Mute alerts
          </LayerDialog.Action>
        </LayerDialog.Actions>
      </LayerDialog.Content>
    </LayerDialog.Root>
  );
}
