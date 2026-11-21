import { Link as RouterLink, type LinkComponentProps } from "@tanstack/react-router";
import * as React from "react";

type RouterToProp = LinkComponentProps<"a">["to"];

type NextCompatLinkProps = Omit<LinkComponentProps<"a">, "to" | "href"> & {
  /** next/link style prop; forwarded to TanStack Router's `to`. */
  href: string;
};

/**
 * Drop-in replacement for `next/link`.
 *
 * Accepts the `href` prop the Next-era components use and forwards it to
 * TanStack Router's `<Link to>`, keeping client-side navigation + preloading.
 */
const Link = React.forwardRef<HTMLAnchorElement, NextCompatLinkProps>(
  function Link({ href, ...props }, ref) {
    return <RouterLink ref={ref} to={href as RouterToProp} {...props} />;
  },
);

export default Link;
