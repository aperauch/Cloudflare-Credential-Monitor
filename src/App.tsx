import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router";
import { lazy } from "react";
import { LinkProvider, Toasty, TooltipProvider } from "@cloudflare/kumo";
import { ApiError, SessionExpiredError } from "./api/client";
import { markSessionExpired } from "./lib/session";
import { RouterLink } from "./components/RouterLink";
import { AppShell } from "./components/shell/AppShell";
import { ScreenErrorBoundary } from "./components/ErrorBoundary";
import { NotFoundPage } from "./pages/NotFoundPage";
import { TYPE_PAGES } from "../shared/labels.ts";

// Screens load on demand to keep the initial JavaScript under budget (spec 11).
const OverviewPage = lazy(() => import("./pages/OverviewPage").then((m) => ({ default: m.OverviewPage })));
const CredentialsPage = lazy(() => import("./pages/CredentialsPage").then((m) => ({ default: m.CredentialsPage })));
const CredentialDetailPage = lazy(() => import("./pages/CredentialDetailPage").then((m) => ({ default: m.CredentialDetailPage })));
const AlertHistoryPage = lazy(() => import("./pages/AlertHistoryPage").then((m) => ({ default: m.AlertHistoryPage })));
const SourcesPage = lazy(() => import("./pages/SourcesPage").then((m) => ({ default: m.SourcesPage })));
const OAuthPage = lazy(() => import("./pages/OAuthPage").then((m) => ({ default: m.OAuthPage })));
const AdminsPage = lazy(() => import("./pages/AdminsPage").then((m) => ({ default: m.AdminsPage })));
const NotificationsPage = lazy(() => import("./pages/NotificationsPage").then((m) => ({ default: m.NotificationsPage })));

const onError = (error: unknown) => {
  if (error instanceof SessionExpiredError) markSessionExpired();
};

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      // Spec 4.3: refetch on window focus when the last fetch is more than 60 s old.
      staleTime: 60_000,
      refetchOnWindowFocus: true,
      retry: (failureCount, error) =>
        failureCount < 1 &&
        !(error instanceof SessionExpiredError) &&
        !(error instanceof ApiError && error.status < 500),
    },
  },
});

function RootLayout() {
  return (
    <LinkProvider component={RouterLink}>
      {/* Last resort: the shell itself failing to render. Each screen also has its own boundary. */}
      <ScreenErrorBoundary>
        <AppShell />
      </ScreenErrorBoundary>
    </LinkProvider>
  );
}

// Declarative mode: the app has no loaders or actions, so the data router isn't needed.
export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Toasty>
          <BrowserRouter>
            <Routes>
              <Route element={<RootLayout />}>
                <Route index element={<OverviewPage />} />
                <Route path="credentials" element={<CredentialsPage />} />
                {TYPE_PAGES.map((page) => (
                  <Route key={page.slug} path={page.slug} element={<CredentialsPage key={page.slug} page={page} />} />
                ))}
                <Route path="credentials/:id" element={<CredentialDetailPage />} />
                <Route path="alerts" element={<AlertHistoryPage />} />
                <Route path="oauth" element={<OAuthPage />} />
                <Route path="sources" element={<SourcesPage />} />
                <Route path="notifications" element={<NotificationsPage />} />
                <Route path="admins" element={<AdminsPage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </Toasty>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
