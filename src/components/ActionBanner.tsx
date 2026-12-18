import type { ComponentProps } from "react";
import { Banner } from "@cloudflare/kumo";
import { useIsDesktop } from "../lib/use-media-query";

/** Kumo Banner whose actions move under the text below 768px, so the text isn't squeezed into a narrow column (spec 9). */
export function ActionBanner({ action, description, ...props }: ComponentProps<typeof Banner>) {
  const desktop = useIsDesktop();
  if (desktop || !action) return <Banner action={action} description={description} {...props} />;
  return (
    <Banner
      {...props}
      description={
        <span className="flex flex-col gap-2">
          {description && <span>{description}</span>}
          <span className="flex flex-wrap gap-2">{action}</span>
        </span>
      }
    />
  );
}
