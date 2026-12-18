import type { ReactNode } from "react";
import { SkeletonLine } from "@cloudflare/kumo";

/** Same container as the ResourceListPage block, for pages that don't use the block (spec 5.2). */
export function PageContainer({ children }: { children: ReactNode }) {
  return (
    <div className="h-full w-full bg-kumo-overlay">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-6 p-6 md:p-8 lg:px-10 lg:py-9">{children}</div>
    </div>
  );
}

/** Shown while a screen's code loads. */
export function PageFallback() {
  return (
    <PageContainer>
      {/* SkeletonLine widths are percentages of the container, not pixels. */}
      <SkeletonLine minWidth={20} maxWidth={30} blockHeight={32} />
      <SkeletonLine minWidth={40} maxWidth={65} />
    </PageContainer>
  );
}
