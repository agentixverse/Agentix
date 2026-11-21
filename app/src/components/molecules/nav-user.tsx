import { ChevronsUpDown, LogOut, Settings2 } from "lucide-react";

import { useAuth } from "@/api/hooks/use-auth";
import { Avatar, AvatarFallback } from "@/components/atoms/avatar";
import Link from "@/components/atoms/link";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/atoms/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/atoms/sidebar";

/**
 * ── THE THREE BUTTONS THAT DID NOTHING (R22) ──────────────────────────────
 * This menu shipped four items below the identity block. Exactly one of them
 * had an `onClick`:
 *
 *     Account            — no handler
 *     Notifications      — no handler
 *     Disable Platform   — no handler
 *     Log Out            — logout()
 *
 * The first two were shadcn template rows. The third was ours, and it is the
 * reason this file needed a whole audit rather than a deletion: on an
 * autonomous trading system, a menu item reading "Disable Platform" is a KILL
 * SWITCH. Someone who wants the agent to stop trading — the one moment where
 * being wrong costs real money — clicks it, sees the menu close, and believes
 * the platform is off. Nothing happened. Nothing was ever wired to happen;
 * there is no disable route to wire it to.
 *
 * An inert button that claims to stop trading is worse than no button, because
 * no button sends the user to look for the real control.
 *
 * `Account` and `Notifications` are gone too — one destination, `/settings`,
 * genuinely exists and covers both, so the menu offers it once and honestly
 * instead of twice and inertly. Every remaining item does what it says.
 *
 * The avatar image went with them: `/avatars/shadcn.jpg` never existed and
 * `User` carries no avatar, so the initial-letter fallback was always the real
 * rendering. It is now the only rendering, with no 404 behind it.
 */
export function NavUser({
  user,
}: {
  user: {
    name: string | null;
    email: string | null;
  };
}) {
  const { isMobile } = useSidebar();
  const { logout } = useAuth();

  // "Signed in" is what we know before the profile arrives. A fabricated
  // address would be a wrong answer to "which account is this".
  const displayName = user.name ?? "Signed in";
  const initial = user.name?.substring(0, 1).toUpperCase() ?? "·";

  const identity = (
    <>
      <Avatar className="h-8 w-8 rounded-lg">
        <AvatarFallback className="rounded-lg">{initial}</AvatarFallback>
      </Avatar>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-semibold">{displayName}</span>
        {user.email && <span className="truncate text-xs">{user.email}</span>}
      </div>
    </>
  );

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              {identity}
              <ChevronsUpDown className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                {identity}
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link href="/settings">
                <Settings2 />
                Settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={logout}>
              <LogOut />
              Log Out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
