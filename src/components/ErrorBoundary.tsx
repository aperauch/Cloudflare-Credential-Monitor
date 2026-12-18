import { Component, type ErrorInfo, type ReactNode } from "react";
import { Banner } from "@cloudflare/kumo";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { PageContainer } from "./PageContainer";

/** Keeps a rendering error in one screen from blanking the whole app; the sidebar stays usable. */
export class ScreenErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Screen crashed", error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <PageContainer>
        <Banner
          variant="error"
          icon={<WarningCircleIcon weight="fill" />}
          title="This page couldn't be shown"
          description="Something went wrong while showing this page. Reload to try again. Scans and alerts keep running on their own."
          action={<Banner.Action variant="secondary" onClick={() => window.location.reload()}>Reload</Banner.Action>}
        />
      </PageContainer>
    );
  }
}
