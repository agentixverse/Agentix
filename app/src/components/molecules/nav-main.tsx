import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronRight, type LucideIcon } from "lucide-react";
import Link from "@/components/atoms/link";
import { usePathname } from "@/hooks/navigation";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/atoms/collapsible";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/atoms/sidebar";
import { cn } from "@/utils";

const EASE_OUT_EXPO = [0.16, 1, 0.3, 1] as const;

/**
 * ── WHAT THIS NAV USED TO GET WRONG (R22) ─────────────────────────────────
 *
 * 1. THE OBSERVATORY ROW WAS A TRAP. It carried `url: "#"` and the whole
 *    collapsible trigger was wrapped in a `<Link>`, so the only way to expand
 *    the group was to click a link. TanStack Router resolves `to="#"`
 *    RELATIVE to the current route, so the href was a different broken path on
 *    every page — `/dashboard/#` on the dashboard, `/observatory/orbs/#` on
 *    the orbs page. Clicked from the orbs list it navigated to
 *    `/observatory/orbs/` and rendered an empty shell: the group would not
 *    open, and the page the user was standing on was destroyed.
 *
 *    A group header is not a destination. It has no `url` now, and the trigger
 *    is not a link — expanding cannot navigate anywhere.
 *
 * 2. NOTHING HIGHLIGHTED ANYWHERE EXCEPT FIVE EXACT PATHS. Active state was
 *    `pathname === item.url`, so every route below a top-level one lit
 *    nothing at all. Verified on screen: on `/observatory/orbs` the sidebar
 *    had zero highlighted rows — the navigation could not answer "where am I",
 *    which is the one question it exists to answer. Sub-items had no active
 *    treatment at all, and the group was closed even while you were inside it.
 *
 *    Now: a leaf matches its own path or anything under it, a sub-item does
 *    the same, and a group opens when the current route is inside it.
 *
 * 3. `usePathname()` WAS CALLED INSIDE `.map()`. It survived only because the
 *    item list is a module constant of fixed length — the hook order was
 *    stable by luck, not by construction. One conditional nav entry and the
 *    hook order changes between renders. Hoisted.
 */

/** A destination. Has a url, has no children. */
interface NavLeaf {
  title: string;
  url: string;
  icon: LucideIcon;
}

/** A group header. Has children, and deliberately no url — it is not a place. */
interface NavGroup {
  title: string;
  icon: LucideIcon;
  items: { title: string; url: string }[];
}

export type NavItem = NavLeaf | NavGroup;

const isGroup = (item: NavItem): item is NavGroup => "items" in item;

/** True when `pathname` is the route itself or anything nested under it. */
const covers = (pathname: string, url: string) =>
  pathname === url || pathname.startsWith(`${url}/`);

function NavGroupItem({
  item,
  pathname,
  isCollapsed,
  prefersReducedMotion,
}: {
  item: NavGroup;
  pathname: string;
  isCollapsed: boolean;
  prefersReducedMotion: boolean;
}) {
  const insideGroup = item.items.some((sub) => covers(pathname, sub.url));
  const [flyoutOpen, setFlyoutOpen] = React.useState(false);
  const [flyoutTop, setFlyoutTop] = React.useState(96);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const timerRef = React.useRef<number | null>(null);

  const openFlyout = React.useCallback(() => {
    if (!isCollapsed) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) {
      setFlyoutTop(Math.max(48, Math.min(rect.top, window.innerHeight - 260)));
    }
    setFlyoutOpen(true);
  }, [isCollapsed]);

  const scheduleCloseFlyout = React.useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setFlyoutOpen(false);
      timerRef.current = null;
    }, 150);
  }, []);

  React.useEffect(() => {
    if (!isCollapsed) setFlyoutOpen(false);
  }, [isCollapsed]);

  React.useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  return (
    <Collapsible
      asChild
      defaultOpen={insideGroup}
      className="group/collapsible"
    >
      <SidebarMenuItem
        className={cn(
          "rounded-md mb-1 text-gray-600 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-50",
          insideGroup && "text-gray-900 dark:text-gray-50",
        )}
      >
        <CollapsibleTrigger asChild>
          <SidebarMenuButton
            ref={triggerRef}
            tooltip={isCollapsed ? undefined : item.title}
            onMouseEnter={openFlyout}
            onMouseLeave={scheduleCloseFlyout}
            className={cn(
              "rounded-md mb-1 transition-colors hover:bg-gray-100 dark:hover:bg-gray-800",
              insideGroup && "bg-gray-100 dark:bg-gray-800",
            )}
          >
            <item.icon />
            <span>{item.title}</span>
            <ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
          </SidebarMenuButton>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <SidebarMenuSub>
            {item.items.map((subItem) => (
              <SidebarMenuSubItem key={subItem.title}>
                <SidebarMenuSubButton
                  asChild
                  isActive={covers(pathname, subItem.url)}
                >
                  <Link href={subItem.url}>
                    <span>{subItem.title}</span>
                  </Link>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            ))}
          </SidebarMenuSub>
        </CollapsibleContent>

        {/* Collapsed Hover Flyout — matches collapsed-space-flyout */}
        <AnimatePresence initial={false}>
          {isCollapsed && flyoutOpen && (
            <motion.div
              key={`collapsed-nav-flyout-${item.title}`}
              data-testid={`collapsed-nav-flyout-${item.title.toLowerCase()}`}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onMouseEnter={openFlyout}
              onMouseLeave={scheduleCloseFlyout}
              initial={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.97, translateX: -4 }
              }
              animate={{ opacity: 1, scale: 1, translateX: 0 }}
              exit={
                prefersReducedMotion
                  ? { opacity: 0 }
                  : { opacity: 0, scale: 0.97, translateX: -4 }
              }
              transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
              style={{ top: flyoutTop }}
              className="fixed left-[calc(var(--sidebar-width-icon)+8px)] z-50 w-52 origin-left overflow-hidden rounded-xl border border-border/80 bg-popover text-popover-foreground shadow-[0_4px_16px_-4px_rgba(0,0,0,0.28),0_1px_2px_rgba(0,0,0,0.08)]"
            >
              <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
                <item.icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span className="truncate text-sm font-medium text-foreground">
                  {item.title}
                </span>
              </div>
              <ul className="flex flex-col gap-0.5 p-1.5">
                {item.items.map((subItem) => {
                  const active = covers(pathname, subItem.url);
                  return (
                    <li key={subItem.title}>
                      <Link
                        href={subItem.url}
                        onClick={() => setFlyoutOpen(false)}
                        className={cn(
                          "flex items-center rounded-lg px-2.5 py-1.5 text-sm transition-colors duration-150",
                          active
                            ? "bg-accent font-medium text-accent-foreground"
                            : "text-foreground/80 hover:bg-accent/70 hover:text-accent-foreground",
                        )}
                      >
                        <span>{subItem.title}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
      </SidebarMenuItem>
    </Collapsible>
  );
}

export function NavMain({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  const { state: sidebarState } = useSidebar();
  const isCollapsed = sidebarState === "collapsed";
  const prefersReducedMotion = !!useReducedMotion();

  return (
    <SidebarGroup className="py-1.5">
      <SidebarMenu>
        {items.map((item) => {
          if (isGroup(item)) {
            return (
              <NavGroupItem
                key={item.title}
                item={item}
                pathname={pathname}
                isCollapsed={isCollapsed}
                prefersReducedMotion={prefersReducedMotion}
              />
            );
          }

          const isActive = covers(pathname, item.url);
          return (
            <SidebarMenuItem key={item.title}>
              {/*
                asChild: the leaf row must be ONE link. The old shape (`<a>` wrapping a
                native `<button>`) nested two interactive elements — the button swallowed
                the click and the anchor's navigation never fired, so nav clicks did
                nothing. The sub-items above already use this shape.
              */}
              <SidebarMenuButton
                asChild
                tooltip={item.title}
                className={cn(
                  "rounded-md mb-1 text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-50",
                  isActive &&
                    "bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-50",
                )}
              >
                {item.url.startsWith("https://") ? (
                  <a href={item.url} target="_blank" rel="noreferrer"><item.icon /><span>{item.title}</span></a>
                ) : (
                  <Link href={item.url}><item.icon /><span>{item.title}</span></Link>
                )}
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
