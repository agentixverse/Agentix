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
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/atoms/sidebar";
import { cn } from "@/utils";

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

export function NavMain({ items }: { items: NavItem[] }) {
  const pathname = usePathname();

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Platform</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => {
          if (isGroup(item)) {
            const insideGroup = item.items.some((sub) => covers(pathname, sub.url));
            return (
              <Collapsible
                key={item.title}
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
                      tooltip={item.title}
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
                </SidebarMenuItem>
              </Collapsible>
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
                <Link href={item.url}>
                  <item.icon />
                  <span>{item.title}</span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </SidebarGroup>
  );
}
