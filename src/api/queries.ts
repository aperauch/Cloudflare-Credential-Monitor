import { keepPreviousData, skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "./client";
import { now as clockNow } from "../lib/clock";
import type {
  AddUserTokenInput,
  AddUserTokenResponse,
  AdminsResponse,
  AlertsResponse,
  Channel,
  ChannelInput,
  CredentialDetail,
  CredentialsResponse,
  EmailDelivery,
  EmailDeliveryInput,
  Me,
  Mute,
  OAuthResponse,
  OverviewResponse,
  ScanRunDetail,
  ScanRunSummary,
  Settings,
  SourcesResponse,
  StatusResponse,
  TestResult,
} from "./types";

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: ({ signal }) => apiRequest<Me>("/api/me", { signal }), staleTime: Infinity });
}

export function useStatus() {
  return useQuery({
    queryKey: ["status"],
    queryFn: ({ signal }) => apiRequest<StatusResponse>("/api/status", { signal }),
    // Poll while a scan runs (spec 4.3). The server reports a stalled run as Interrupted.
    refetchInterval: (query) => (query.state.data?.running ? 5_000 : false),
  });
}

export function useIsAdmin(): boolean {
  return useMe().data?.role === "admin";
}

export function useCredentials() {
  return useQuery({ queryKey: ["credentials"], queryFn: ({ signal }) => apiRequest<CredentialsResponse>("/api/credentials", { signal }) });
}

/** Overview for a preset ("7d", computed at fetch time so it stays current) or a fixed range. */
export function useOverview(range: { preset: string | null; from: number; to: number }, offsetMinutes: number) {
  return useQuery({
    queryKey: range.preset ? ["overview", range.preset, offsetMinutes] : ["overview", range.from, range.to, offsetMinutes],
    queryFn: ({ signal }) => {
      const span = range.to - range.from;
      const to = range.preset ? clockNow() : range.to;
      const params = new URLSearchParams({
        from: new Date(range.preset ? to - span : range.from).toISOString(),
        to: new Date(to).toISOString(),
        offset: String(offsetMinutes),
      });
      return apiRequest<OverviewResponse>(`/api/overview?${params}`, { signal });
    },
    placeholderData: keepPreviousData,
  });
}

export function useCredential(id: string) {
  return useQuery({
    queryKey: ["credential", id],
    queryFn: ({ signal }) => apiRequest<CredentialDetail>(`/api/credentials/${encodeURIComponent(id)}`, { signal }),
  });
}

export interface AlertFilters {
  status: string;
  channel: string;
  credential: string;
  q: string;
  page: number;
}

export function useAlerts(filters: AlertFilters) {
  const params = new URLSearchParams();
  if (filters.status !== "all") params.set("status", filters.status);
  if (filters.channel) params.set("channel", filters.channel);
  if (filters.credential) params.set("credential", filters.credential);
  if (filters.q) params.set("q", filters.q);
  if (filters.page > 1) params.set("page", String(filters.page));
  const qs = params.toString();
  return useQuery({
    queryKey: ["alerts", qs],
    queryFn: ({ signal }) => apiRequest<AlertsResponse>(`/api/alerts${qs ? `?${qs}` : ""}`, { signal }),
    placeholderData: keepPreviousData,
  });
}

/** Decision 63: OAuth sign-ins and Access applications with managed OAuth. */
export function useOAuth(enabled = true) {
  return useQuery({ queryKey: ["oauth"], queryFn: ({ signal }) => apiRequest<OAuthResponse>("/api/oauth", { signal }), enabled });
}

export function useSources() {
  return useQuery({ queryKey: ["sources"], queryFn: ({ signal }) => apiRequest<SourcesResponse>("/api/sources", { signal }) });
}

const invalidateSources = (client: ReturnType<typeof useQueryClient>) => {
  void client.invalidateQueries({ queryKey: ["sources"] });
  void client.invalidateQueries({ queryKey: ["status"] });
  void client.invalidateQueries({ queryKey: ["credentials"] });
};

/** Decision 56: add (or replace) a user API token from the dashboard. */
export function useAddUserToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: AddUserTokenInput) => apiRequest<AddUserTokenResponse>("/api/sources/user-tokens", { method: "POST", body: input }),
    onSuccess: () => invalidateSources(client),
  });
}

export function useRemoveSource() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/api/sources/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSettled: () => invalidateSources(client),
  });
}

export function useScanRun(id: string | null) {
  return useQuery({
    queryKey: ["scan", id],
    queryFn: id ? ({ signal }) => apiRequest<ScanRunDetail>(`/api/scans/${encodeURIComponent(id)}`, { signal }) : skipToken,
  });
}

export function useChannels() {
  return useQuery({ queryKey: ["channels"], queryFn: ({ signal }) => apiRequest<Channel[]>("/api/channels", { signal }) });
}

export function useSettings() {
  return useQuery({ queryKey: ["settings"], queryFn: ({ signal }) => apiRequest<Settings>("/api/settings", { signal }) });
}

// ---------------------------------------------------------------- mutations

/** One mutation key per scan scope (decision 45): "all" or a type page slug. */
export const scanMutationKey = (scope: string | null) => ["scan", scope ?? "all"];

/** `scope` is a type page slug for a scan of only that page's credentials; null scans every credential. */
export function useRunScan(scope: string | null = null) {
  const client = useQueryClient();
  return useMutation({
    mutationKey: scanMutationKey(scope),
    mutationFn: () => apiRequest<ScanRunSummary>("/api/scans", { method: "POST", body: scope ? { scope } : {} }),
    // The server records the run before scanning, so a status refetch starts the 5 s polling (spec 4.3).
    onMutate: () => {
      setTimeout(() => void client.invalidateQueries({ queryKey: ["status"] }), 750);
    },
    onSettled: () => client.invalidateQueries(),
  });
}

export interface MuteInput {
  reason: Mute["reason"];
  note: string | null;
  until: string | null;
}

export function useMuteCredential(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: MuteInput) =>
      apiRequest<CredentialDetail>(`/api/credentials/${encodeURIComponent(id)}/mute`, { method: "POST", body: input }),
    onSuccess: (detail) => {
      client.setQueryData(["credential", id], detail);
      void client.invalidateQueries({ queryKey: ["credentials"] });
      void client.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

export function useUnmuteCredential(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<CredentialDetail>(`/api/credentials/${encodeURIComponent(id)}/mute`, { method: "DELETE" }),
    onSuccess: (detail) => {
      client.setQueryData(["credential", id], detail);
      void client.invalidateQueries({ queryKey: ["credentials"] });
      void client.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

export function useRetryDeliveries() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<{ attempted: number; sent: number; failed: number }>("/api/alerts/retry", { method: "POST" }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ["alerts"] });
      void client.invalidateQueries({ queryKey: ["status"] });
    },
  });
}

const invalidateChannels = (client: ReturnType<typeof useQueryClient>) => {
  void client.invalidateQueries({ queryKey: ["channels"] });
  void client.invalidateQueries({ queryKey: ["status"] });
};

export function useSaveChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: ChannelInput | Partial<ChannelInput> }) =>
      id
        ? apiRequest<Channel>(`/api/channels/${id}`, { method: "PATCH", body: input })
        : apiRequest<Channel>("/api/channels", { method: "POST", body: input }),
    onSettled: () => invalidateChannels(client),
  });
}

export function useDeleteChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/api/channels/${id}`, { method: "DELETE" }),
    onSettled: () => invalidateChannels(client),
  });
}

export function useTestChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, draft }: { id?: string; draft?: ChannelInput }) =>
      draft
        ? apiRequest<TestResult>("/api/channels/test", { method: "POST", body: { ...draft, id } })
        : apiRequest<TestResult>(`/api/channels/${id}/test`, { method: "POST" }),
    onSettled: () => void client.invalidateQueries({ queryKey: ["channels"] }),
  });
}

export function useSaveSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: Pick<Settings, "thresholds" | "sourceFailureAlerts">) =>
      apiRequest<Settings>("/api/settings", { method: "PUT", body: input }),
    onSuccess: (settings) => client.setQueryData(["settings"], settings),
  });
}

// ---------------------------------------------------------------- email delivery (decision 58)

export function useEmailDelivery() {
  return useQuery({ queryKey: ["email-delivery"], queryFn: ({ signal }) => apiRequest<EmailDelivery>("/api/settings/email", { signal }) });
}

export function useSaveEmailDelivery() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: EmailDeliveryInput) => apiRequest<EmailDelivery>("/api/settings/email", { method: "PUT", body: input }),
    onSuccess: (data) => {
      client.setQueryData(["email-delivery"], data);
      void client.invalidateQueries({ queryKey: ["settings"] });
    },
  });
}

/** Deletes the Microsoft 365 settings and stored client secret (decision 59). */
export function useRemoveMicrosoft365() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<EmailDelivery>("/api/settings/email/microsoft365", { method: "DELETE" }),
    onSuccess: (data) => {
      client.setQueryData(["email-delivery"], data);
      void client.invalidateQueries({ queryKey: ["settings"] });
    },
  });
}

/** Without a draft, tests the saved setting. The test goes to the signed-in admin. */
export function useTestEmailDelivery() {
  return useMutation({
    mutationFn: (draft?: EmailDeliveryInput) => apiRequest<TestResult>("/api/settings/email/test", { method: "POST", body: draft ? { draft } : {} }),
  });
}

// ---------------------------------------------------------------- admins (decision 35)

export function useAdmins() {
  return useQuery({ queryKey: ["admins"], queryFn: ({ signal }) => apiRequest<AdminsResponse>("/api/admins", { signal }) });
}

export function useAddAdmin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => apiRequest<AdminsResponse>("/api/admins", { method: "POST", body: { email } }),
    onSuccess: (data) => client.setQueryData(["admins"], data),
  });
}

export function useRemoveAdmin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => apiRequest<AdminsResponse>(`/api/admins/${encodeURIComponent(email)}`, { method: "DELETE" }),
    onSuccess: (data) => client.setQueryData(["admins"], data),
  });
}

