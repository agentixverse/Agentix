import { Separator } from "@radix-ui/react-separator";
import { usePathname } from "@/hooks/navigation";
import { Fragment } from "react";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "@/components/atoms/breadcrumb";
import { SidebarTrigger } from "@/components/atoms/sidebar";

/**
 * ── TWO THINGS THIS BREADCRUMB USED TO CLAIM (R24, rotation #14) ──────────
 *
 * 1. THAT EVERY PATH SEGMENT IS A PAGE. Crumbs were built by slicing the URL,
 *    and every non-final segment became a link. `/observatory` is not a route
 *    — there is no index under it, and the route tree has none — so on every
 *    Observatory page the first crumb pointed at nothing. Verified by clicking
 *    it: the app landed on `/observatory` rendering **"Not Found"**.
 *
 *    Same family as the R22 sidebar trap, reached a different way: there the
 *    href was `"#"`, here it is a real-looking path with no route behind it.
 *    Worth noting for the gate — `check:inert`'s new link half would NOT have
 *    caught this one, because `/observatory` is a perfectly plausible string.
 *    Only the route table knows, which is why GROUPING_SEGMENTS is explicit.
 *
 * 2. THAT A DATABASE ID IS A NAME. `/observatory/orbs/3` rendered its last
 *    crumb as bare **"3"**, sitting in the same slot that otherwise holds
 *    "Settings" or "Documentation". A number presented as a page title reads
 *    as a name, and the honest rendering is the one that reads as an id.
 *
 *    The real fix — showing the orb's NAME — needs the entity, which the
 *    header does not have and should not fetch. `#3` is what this component
 *    can truthfully say.
 */

/**
 * Path segments that group routes without being routes themselves.
 *
 * Deliberately a list rather than a route-table lookup: the tree is generated
 * and reshaped by the plugin, and a crumb quietly falling back to "not a link"
 * because a lookup shape changed would hide the next instance of this bug
 * instead of surfacing it.
 */
const GROUPING_SEGMENTS = new Set(["observatory"]);

/** Route names whose display form is not just capitalisation. */
const DISPLAY_NAMES: Record<string, string> = {
  observatory: "Observatory",
};

const formatPathSegment = (segment: string): string => {
  const withoutExtension = segment.replace(/\.[^/.]+$/, "");

  // A bare number is an id, not a title. Say so.
  if (/^\d+$/.test(withoutExtension)) return `#${withoutExtension}`;

  const mapped = DISPLAY_NAMES[withoutExtension.toLowerCase()];
  if (mapped) return mapped;

  return withoutExtension
    .split("-")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
};

const Header = () => {
  const pathname = usePathname();

  const segments = pathname?.slice(1).split("/").filter(Boolean) || [];

  return (
    <header className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-[[data-collapsible=icon]]/sidebar-wrapper:h-12 sticky top-0 z-10 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b">
      <div className="flex items-center gap-2 px-4">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mr-2 h-4" />
        <Breadcrumb>
          <BreadcrumbList>
            {segments.map((segment, index) => {
              const isLast = index === segments.length - 1;
              const href = "/" + segments.slice(0, index + 1).join("/");
              const formattedSegment = formatPathSegment(segment);
              // A grouping segment is shown for orientation and not offered as
              // somewhere to go, because there is nowhere to go.
              const isNavigable =
                !isLast && !GROUPING_SEGMENTS.has(segment.toLowerCase());

              return (
                <Fragment key={href}>
                  {index > 0 && <BreadcrumbSeparator className="hidden md:block" />}
                  {isLast ? (
                    <BreadcrumbItem>
                      <BreadcrumbPage>{formattedSegment}</BreadcrumbPage>
                    </BreadcrumbItem>
                  ) : isNavigable ? (
                    <BreadcrumbItem className="hidden md:block">
                      <BreadcrumbLink href={href}>{formattedSegment}</BreadcrumbLink>
                    </BreadcrumbItem>
                  ) : (
                    <BreadcrumbItem className="hidden md:block">
                      <span className="text-muted-foreground">
                        {formattedSegment}
                      </span>
                    </BreadcrumbItem>
                  )}
                </Fragment>
              );
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
    </header>
  );
};

export default Header;
