"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LogOut, Menu, PanelLeftClose, PanelLeftOpen, Settings, TriangleAlert, UserRound } from "lucide-react";
import { useSidebar } from "@/hooks/use-sidebar";
import { useMinusStock } from "@/hooks/use-minus-stock";
import { cn } from "@/lib/utils";
import { ChequePromiseDueBell } from "@/components/party/cheque-promise-due-bell";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { getInitials } from "@/lib/utils-user";
import { useAuthStore } from "@/stores/auth-store";
import { useI18n } from "@/hooks/use-i18n";
import type { MessageKey } from "@/lib/i18n/messages";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { ThemeToggle } from "./theme-toggle";
import { LanguageToggle } from "./language-toggle";
import { NAV_ITEMS } from "./nav-items";
import { SidebarBrand, SidebarNav } from "./sidebar";
import dynamic from "next/dynamic";

/**
 * The topbar renders on every dashboard page, so anything imported here ships
 * in every route's bundle. The calculator is used by a minority of sessions,
 * so it loads on demand instead.
 *
 * ssr:false because it touches browser-only APIs.
 */
const SimpleCalculator = dynamic(
  () => import("./simple-calculator").then((m) => m.SimpleCalculator),
  { ssr: false }
);
import { QuickNotes } from "./quick-notes";
import { DesktopSyncStatus } from "./desktop-sync-status";

function currentTitleKey(pathname: string | null): MessageKey {
  if (!pathname) return "nav.dashboard";

  for (const item of [...NAV_ITEMS].filter((i) => i.ready !== false).reverse()) {
    if (item.children?.length) {
      const child = [...item.children]
        .reverse()
        .find((c) =>
          c.exact
            ? pathname === c.href
            : pathname === c.href || pathname.startsWith(`${c.href}/`)
        );
      if (child) return child.labelKey;
    }
    if (item.href === "/dashboard" ? pathname === item.href : pathname.startsWith(item.href)) {
      return item.labelKey;
    }
  }
  return "nav.dashboard";
}

export function Topbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { t, isUrdu } = useI18n();
  const sidebar = useSidebar();
  const minus = useMinusStock();
  const alert = minus.length > 0;
  const SidebarIcon = sidebar.hidden ? PanelLeftOpen : PanelLeftClose;
  const user = useAuthStore((s) => s.user);
  const clear = useAuthStore((s) => s.clear);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await api.post("/auth/logout");
    } catch {
      // clear local session even if the request fails
    } finally {
      clear();
      setLoggingOut(false);
      toast.success(t("topbar.signedOut"));
      router.replace("/");
    }
  }

  return (
    <header
      className={cn(
        "flex h-[4.75rem] shrink-0 items-center gap-3 border-b border-sidebar-border px-4 sm:px-6",
        // Red and blinking, with no way to dismiss, while any product is in minus.
        alert ? "stock-minus-blink text-white" : "bg-sidebar text-sidebar-foreground"
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn("md:hidden", alert ? "text-white" : "text-sidebar-foreground")}
          onClick={() => setMobileOpen(true)}
          aria-label={t("topbar.openNav")}
        >
          <Menu className="size-5" />
        </Button>
        <Button
          variant="outline"
          size="sm"
          className={cn(
            "hidden shrink-0 gap-1.5 md:inline-flex",
            alert ? "border-white bg-white text-red-700" : "border-primary text-primary"
          )}
          onClick={sidebar.toggle}
          aria-expanded={!sidebar.hidden}
        >
          <SidebarIcon className="size-5 rtl:-scale-x-100" />
          {sidebar.hidden ? t("topbar.showMenu") : t("topbar.hideMenu")}
        </Button>
        {alert ? (
          <>
            <TriangleAlert className="size-6 shrink-0" />
            <p role="alert" className="min-w-0 truncate text-lg font-bold">
              {t("stockGuard.banner")}
            </p>
            <Link
              href="/dashboard/production/new"
              className="shrink-0 rounded-md bg-white px-3 py-1.5 text-sm font-bold text-red-700"
            >
              {t("stockGuard.create")}
            </Link>
          </>
        ) : (
          <div className="min-w-0">
            <h2 className="text-nameplate truncate text-xl leading-snug">
              {t(currentTitleKey(pathname))}
            </h2>
          </div>
        )}
      </div>

      <div
        className={cn(
          "flex shrink-0 items-center gap-2 sm:gap-3",
          // Keeps the icons readable on the red header.
          alert && "rounded-full bg-sidebar px-2 py-1 text-sidebar-foreground"
        )}
      >
        <SimpleCalculator />
        <QuickNotes />
        <ChequePromiseDueBell />
        <DesktopSyncStatus />
        {user && (
          <Badge
            variant="secondary"
            className="font-data hidden h-7 border-0 bg-sidebar-accent px-2.5 text-sm tracking-wider uppercase text-sidebar-accent-foreground sm:inline-flex"
          >
            {user.role}
          </Badge>
        )}
        <LanguageToggle />
        <ThemeToggle />

        <DropdownMenu>
          <DropdownMenuTrigger
            className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-primary"
            aria-label="Account menu"
          >
            <Avatar className="size-10 border border-sidebar-border">
              <AvatarFallback className="bg-sidebar-accent font-data text-sm text-sidebar-accent-foreground">
                {user ? getInitials(user.name) : "—"}
              </AvatarFallback>
            </Avatar>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="font-normal">
                <p className="truncate text-base font-medium text-foreground">
                  {user?.name ?? t("topbar.account")}
                </p>
                <p className="font-data truncate text-sm text-muted-foreground">
                  {user?.email}
                </p>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => router.push("/dashboard/profile")}
              className="cursor-pointer gap-2"
            >
              <UserRound className="size-4" />
              {t("topbar.profile")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => router.push("/dashboard/settings")}
              className="cursor-pointer gap-2"
            >
              <Settings className="size-4" />
              {t("topbar.settings")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={handleLogout}
              disabled={loggingOut}
              variant="destructive"
              className="cursor-pointer gap-2"
            >
              <LogOut className="size-4" />
              {t("topbar.signOut")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent
          side={isUrdu ? "right" : "left"}
          className="w-60 gap-0 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground"
          showCloseButton
        >
          <SheetHeader className="sr-only">
            <SheetTitle>{t("topbar.openNav")}</SheetTitle>
          </SheetHeader>
          <SidebarBrand />
          <SidebarNav onNavigate={() => setMobileOpen(false)} />
          <div className="border-t border-sidebar-border px-5 py-3">
            <Link
              href="/dashboard/settings"
              onClick={() => setMobileOpen(false)}
              className="font-data text-[10px] tracking-widest text-sidebar-foreground/40 hover:text-sidebar-foreground/70"
            >
              {t("brand.build")}
            </Link>
          </div>
        </SheetContent>
      </Sheet>
    </header>
  );
}
