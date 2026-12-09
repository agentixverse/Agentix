import { Separator } from "@radix-ui/react-separator";
import { PanelBottom, PanelRight, SquareMenu } from "lucide-react";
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
import { useMissionPanelsStore } from "@/stores/mission-panels-store";
import { useMissionSurfacesStore } from "@/stores/mission-surfaces-store";
import { useOrbSurfacesStore } from "@/stores/orb-surfaces-store";
import { useInstanceSurfacesStore } from "@/stores/instance-surfaces-store";
import { useStrategyPanelsStore } from "@/stores/strategy-panels-store";
import { cn } from "@/utils";
import { useRightPaneOpen } from "@/components/molecules/right-pane";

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
  const rightPaneOpen = useRightPaneOpen();

  const segments = pathname?.slice(1).split("/").filter(Boolean) || [];

  return (
    <header className="flex h-11 shrink-0 items-center justify-between gap-2 sticky top-0 z-30 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 border-b">
      <div className="flex items-center gap-2 px-4 min-w-0">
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

      {/* The page's panel toggles live in the header only while no right pane is open; an open pane carries
          them in its own top bar, at the same top-right spot (molecules/right-pane.tsx). */}
      {rightPaneOpen ? null : (
        <div className="pr-3">
          <PaneToggles />
        </div>
      )}
    </header>
  );
};

export default Header;

/**
 * The current page's panel toggles (bottom panel, right pane, the mission inspector). One component, shown by
 * the header when no right pane is open and by the open pane's top bar otherwise, always at the top-right.
 */
export function PaneToggles() {
  const pathname = usePathname();
  const {
    chartOpen,
    inspectorOpen,
    toggleChart,
    toggleInspector,
  } = useMissionPanelsStore();

  const {
    open: paneSurfacesOpen,
    setOpen: setPaneSurfacesOpen,
  } = useMissionSurfacesStore();

  const {
    open: orbSurfacesOpen,
    setOpen: setOrbSurfacesOpen,
  } = useOrbSurfacesStore();
  const { open: instancePaneOpen, setOpen: setInstancePaneOpen } = useInstanceSurfacesStore();

  const {
    bottomOpen: strategyBottomOpen,
    inspectorOpen: strategyInspectorOpen,
    toggleBottom: toggleStrategyBottom,
    toggleInspector: toggleStrategyInspector,
  } = useStrategyPanelsStore();

  const isMissionDetail = /^\/missions\/\d+(?:\/|$)/.test(pathname ?? "");
  const isStrategyDetail = /^\/observatory\/strategies\/[^/]+(?:\/|$)/.test(pathname ?? "");
  const isOrbDetail = /^\/observatory\/orbs\/\d+(?:\/|$)/.test(pathname ?? "");
  const isInstanceDetail = /^\/observatory\/instances\/\d+(?:\/|$)/.test(pathname ?? "");

  return (
    <>
      {isMissionDetail && (
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={toggleInspector}
            aria-pressed={inspectorOpen}
            title={inspectorOpen ? "Hide mission inspector" : "Show mission inspector"}
            aria-label={inspectorOpen ? "Hide mission inspector" : "Show mission inspector"}
            data-testid="toggle-inspector-panel"
            className={cn(
              "grid size-7 place-items-center rounded-lg transition-colors cursor-pointer",
              inspectorOpen
                ? "bg-accent/90 text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <SquareMenu className="size-4" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={toggleChart}
            aria-pressed={chartOpen}
            title={chartOpen ? "Hide chart panel" : "Show chart panel"}
            aria-label={chartOpen ? "Hide chart panel" : "Show chart panel"}
            data-testid="toggle-chart-panel"
            className={cn(
              "grid size-7 place-items-center rounded-lg transition-colors cursor-pointer",
              chartOpen
                ? "bg-accent/90 text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <PanelBottom className="size-4" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => setPaneSurfacesOpen(!paneSurfacesOpen)}
            aria-pressed={paneSurfacesOpen}
            title={paneSurfacesOpen ? "Hide right pane drawer" : "Show right pane drawer"}
            aria-label={paneSurfacesOpen ? "Hide right pane drawer" : "Show right pane drawer"}
            data-testid="toggle-pane-drawer"
            className={cn(
              "grid size-7 place-items-center rounded-lg transition-colors cursor-pointer",
              paneSurfacesOpen
                ? "bg-accent/90 text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <PanelRight className="size-4" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {isStrategyDetail && (
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={toggleStrategyBottom}
            aria-pressed={strategyBottomOpen}
            title={strategyBottomOpen ? "Hide bottom drawer" : "Show bottom drawer"}
            aria-label="Toggle bottom drawer"
            data-testid="toggle-strategy-bottom"
            className={cn(
              "grid size-7 place-items-center rounded-lg transition-colors cursor-pointer",
              strategyBottomOpen
                ? "bg-accent/90 text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <PanelBottom className="size-4" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={toggleStrategyInspector}
            aria-pressed={strategyInspectorOpen}
            title={strategyInspectorOpen ? "Hide inspector" : "Show inspector"}
            aria-label="Toggle right inspector"
            data-testid="toggle-strategy-inspector"
            className={cn(
              "grid size-7 place-items-center rounded-lg transition-colors cursor-pointer",
              strategyInspectorOpen
                ? "bg-accent/90 text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <PanelRight className="size-4" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {isOrbDetail && (
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setOrbSurfacesOpen(!orbSurfacesOpen)}
            aria-pressed={orbSurfacesOpen}
            title={orbSurfacesOpen ? "Hide surfaces panel" : "Show surfaces panel"}
            aria-label={orbSurfacesOpen ? "Hide surfaces panel" : "Show surfaces panel"}
            data-testid="toggle-orb-surfaces-panel"
            className={cn(
              "grid size-7 place-items-center rounded-lg transition-colors cursor-pointer",
              orbSurfacesOpen
                ? "bg-accent/90 text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <PanelRight className="size-4" strokeWidth={1.75} />
          </button>
        </div>
      )}

      {isInstanceDetail && (
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setInstancePaneOpen(!instancePaneOpen)}
            aria-pressed={instancePaneOpen}
            title={instancePaneOpen ? "Hide thread settings" : "Show thread settings"}
            aria-label={instancePaneOpen ? "Hide thread settings" : "Show thread settings"}
            data-testid="toggle-instance-pane"
            className={cn(
              "grid size-7 place-items-center rounded-lg transition-colors cursor-pointer",
              instancePaneOpen
                ? "bg-accent/90 text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <PanelRight className="size-4" strokeWidth={1.75} />
          </button>
        </div>
      )}
    </>
  );
}
