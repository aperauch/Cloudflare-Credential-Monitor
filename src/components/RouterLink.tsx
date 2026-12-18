import { forwardRef } from "react";
import { Link } from "react-router";
import type { LinkComponentProps } from "@cloudflare/kumo";

const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

/** Lets Kumo links (Sidebar, Breadcrumbs, LinkButton, Banner.Action) use client-side routing. */
export const RouterLink = forwardRef<HTMLAnchorElement, LinkComponentProps>(function RouterLink(
  { href, to, ...rest },
  ref,
) {
  const target = href ?? to ?? "";
  if (EXTERNAL.test(target)) return <a ref={ref} href={target} {...rest} />;
  return <Link ref={ref} to={target} {...rest} />;
});
