import { Outlet, NavLink, useNavigate, useLocation } from 'react-router-dom';
import { ErrorBoundary } from './ErrorBoundary';
import { LoadingState } from './ui';
import { SiteOutboxIndicator, SiteOutboxSync } from './SiteOutbox';
import {
  Avatar, Dropdown, DropdownTrigger, DropdownMenu, DropdownItem,
  Chip, Tooltip, Button, Badge, Popover, PopoverTrigger, PopoverContent,
} from '@heroui/react';
import {
  FiHome, FiFolder, FiSettings, FiLogOut, FiChevronDown, FiShield, FiUser,
  FiMenu, FiPieChart, FiBell, FiUsers, FiCheck, FiTarget, FiBriefcase,
  FiCheckSquare, FiPackage, FiX, FiBarChart2, FiGrid, FiTrendingUp,
  FiRss, FiTool, FiDollarSign, FiMessageSquare, FiFileText, FiColumns, FiCalendar, FiGlobe,
} from 'react-icons/fi';
import type { IconType } from 'react-icons';
import { Suspense, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '../store/authStore';
import { useDisclosure } from '@heroui/react';
import api from '../lib/api';
import MfaSetupModal from './MfaSetupModal';
import MfaStepUpModal from './MfaStepUpModal';
import { useNotifications, useMarkNotificationsRead, useNotificationsSocket } from '../hooks/useApi';

const roleLabel = (r: string) => r.replace(/_/g, ' ');

/**
 * The person's main role, plus a count of the other roles they hold. Showing only the main
 * role made a Viewer who also holds Sales and Marketing look read-only, while every edit
 * button in the app was (rightly) shown to them (9 Dec 2026).
 */
function RoleBadge({ role, roles }: { role: string; roles?: string[] }) {
  const others = (roles ?? []).filter((r) => r !== role);
  const chip = (
    <Chip size="sm" variant="flat" color="primary">
      {roleLabel(role)}{others.length > 0 && <span className="tabular-nums"> +{others.length}</span>}
    </Chip>
  );
  if (others.length === 0) return chip;
  return (
    <Tooltip content={`Also: ${others.map(roleLabel).join(', ')}`}>
      <span tabIndex={0} aria-label={`Roles: ${[role, ...others].map(roleLabel).join(', ')}`}>{chip}</span>
    </Tooltip>
  );
}

const BASE_NAV_ITEMS = [
  { label: 'Dashboard', icon: FiHome, pathKey: 'dashboard', permission: 'project:view' },
  { label: 'Projects', icon: FiFolder, path: '/projects', permission: 'project:view' },
  { label: 'Updates', icon: FiRss, path: '/updates', permission: 'updateBoard:view' },
  { label: 'Site Tracker', icon: FiColumns, path: '/site-tracker', permission: 'siteTracker:view' },
  { label: 'Inventory', icon: FiPackage, path: '/inventory', permission: 'unit:view' },
  // December plan, phase 5: every sale and lease by month, with what was paid and when.
  { label: 'Deals & Collections', icon: FiDollarSign, path: '/collections', anyPermission: ['sales:view', 'lease:view', 'financial:view'] },
  { label: 'Fit-Out & Payments', icon: FiGrid, path: '/interior', permission: 'interior:view' },
  { label: 'Cash Flow', icon: FiTrendingUp, path: '/cashflow', permission: 'financial:view' },
  { label: 'Leads', icon: FiTarget, path: '/leads', permission: 'lead:view' },
  { label: 'Ads & Campaigns', icon: FiBarChart2, path: '/campaigns', permission: 'campaign:view' },
  { label: 'Website', icon: FiGlobe, path: '/website', section: true, permission: 'website:view' },
  { label: 'Investors', icon: FiBriefcase, path: '/investors', permission: 'investor:view' },
  { label: 'Brokers', icon: FiUsers, path: '/brokers', permission: 'broker:view' },
  // Any-of: the Reports hub holds four independently gated report tabs, so the link
  // shows when the viewer can see at least one of them. This was a role list, which
  // let CONSTRUCTION and VIEWER through to a page where every tab was empty.
  { label: 'Reports', icon: FiPieChart, pathKey: 'reports', anyPermission: ['financial:view', 'sales:view', 'lease:view', 'loan:view', 'milestone:view'] },
  { label: 'Admin', icon: FiUsers, path: '/admin', permission: 'user:manage' },
];

const pageKey = (pathname: string) => (/^\/website(\/|$)/.test(pathname) ? '/website' : pathname);

function getDashPath(role: string) {
  if (['SUPER_ADMIN', 'FOUNDER', 'EXECUTIVE'].includes(role)) return '/dashboard/founder';
  if (['CONSTRUCTION', 'PROJECT_MANAGER'].includes(role)) return '/dashboard/construction';
  if (['SALES', 'MARKETING'].includes(role)) return '/dashboard/sales';
  return '/';
}

/**
 * Where the "Reports" nav item points.
 *
 * Driven by permissions, not by role name, because the destinations are themselves
 * permission-gated and the two lists drifted: PROJECT_MANAGER was sent to
 * /reports/construction, which required financial:view — a permission PROJECT_MANAGER does
 * not hold. The link was visible and clicking it bounced them silently back to "/".
 *
 * /reports/construction's own route gate was later loosened from financial:view to
 * milestone:view (ConstructionReportsPage self-gates its Budget & Cost / Draw Requests tabs
 * on the finer permission each actually needs — Milestone & Schedule needs nothing beyond
 * milestone:view), so CONSTRUCTION/PROJECT_MANAGER now route here too instead of falling
 * through to the generic hub.
 *
 * Ordered most-specific first; /reports is the hub and gates each of its tabs itself.
 */
function getReportsPath(hasPermission: (p: string) => boolean) {
  if (hasPermission('financial:view')) return '/reports/founder';
  if (hasPermission('sales:view')) return '/reports/sales';
  if (hasPermission('milestone:view')) return '/reports/construction';
  return '/reports';
}

/**
 * Notification rows carry one of ~35 `NotificationType` values (schema.prisma) — far too
 * many to give each its own icon. Grouped into broad buckets by prefix instead, extending
 * the same department-color convention the Comments feature already uses (MARKETING
 * purple / SALES blue / FINANCIAL green, see CLAUDE.md) rather than inventing a new
 * palette. Anything unmatched (a future type added here before this list is) falls back to
 * a plain bell rather than breaking.
 */
const NOTIF_CATEGORIES: { test: (t: string) => boolean; icon: IconType; bg: string; fg: string }[] = [
  { test: (t) => t.startsWith('MILESTONE') || t.startsWith('INTERIOR') || t.startsWith('SNAG'), icon: FiTool, bg: 'bg-amber-100', fg: 'text-amber-700' },
  { test: (t) => t.startsWith('LOAN') || t.startsWith('DRAW') || t.startsWith('BUDGET') || t.startsWith('PAYMENT') || t === 'TI_DISBURSED', icon: FiDollarSign, bg: 'bg-green-100', fg: 'text-green-700' },
  { test: (t) => t.startsWith('LEAD'), icon: FiTarget, bg: 'bg-purple-100', fg: 'text-purple-700' },
  { test: (t) => t.startsWith('COMMENT'), icon: FiMessageSquare, bg: 'bg-gray-100', fg: 'text-gray-600' },
  { test: (t) => t.startsWith('DOCUMENT'), icon: FiFileText, bg: 'bg-gray-200', fg: 'text-gray-700' },
  { test: (t) => t.startsWith('UPDATE_BOARD'), icon: FiRss, bg: 'bg-indigo-100', fg: 'text-indigo-700' },
  { test: (t) => t.startsWith('TASK'), icon: FiCheckSquare, bg: 'bg-teal-100', fg: 'text-teal-700' },
  { test: (t) => t.startsWith('LEASE') || t.startsWith('UNIT') || t.startsWith('FREE_RENT') || t === 'DEPOSIT_OUTSTANDING' || t === 'RENT_OVERDUE', icon: FiHome, bg: 'bg-blue-100', fg: 'text-blue-700' },
  { test: (t) => t.startsWith('HISTORY_DELETION'), icon: FiShield, bg: 'bg-red-100', fg: 'text-red-700' },
];
const DEFAULT_NOTIF_CATEGORY = { icon: FiBell, bg: 'bg-gray-100', fg: 'text-gray-500' };

function notifCategory(type: string) {
  return NOTIF_CATEGORIES.find((c) => c.test(type)) ?? DEFAULT_NOTIF_CATEGORY;
}

function NotificationPanel() {
  const { data } = useNotifications(20);
  const markRead = useMarkNotificationsRead();
  const navigate = useNavigate();

  const notifications = (data?.notifications as any[]) || [];
  // Same reason as the badge: gating this control on the fetched page meant that a user
  // whose newest 20 were read but who still had older unread ones saw no "Mark all read"
  // at all — the only way to clear them was to scroll back and open each one.
  const unreadCount = (data?.unreadCount as number) ?? 0;

  return (
    <div className="w-[min(340px,90vw)]">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
        <div className="flex items-baseline gap-2">
          <p className="font-semibold text-sm text-gray-700">Notifications</p>
          {unreadCount > 0 && (
            <span className="text-[11px] text-gray-500">{unreadCount} unread</span>
          )}
        </div>
        {unreadCount > 0 && (
          <button
            className="text-xs text-blue-600 hover:underline disabled:opacity-50"
            disabled={markRead.isPending}
            onClick={() => markRead.mutate(undefined)}
          >
            Mark all read
          </button>
        )}
      </div>
      <div className="max-h-[60vh] sm:max-h-[380px] overflow-auto">
        {notifications.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-gray-500">
            <FiBell className="text-2xl mb-2" />
            <p className="text-sm">No notifications</p>
          </div>
        ) : (
          notifications.map((n: any) => {
            const cat = notifCategory(n.type ?? '');
            const CatIcon = cat.icon;
            return (
              <div
                key={n.id}
                className={`px-4 py-3 border-b border-gray-50 cursor-pointer hover:bg-gray-50 transition-colors ${!n.readAt ? 'bg-blue-50/40' : ''}`}
                onClick={() => {
                  if (!n.readAt) markRead.mutate([n.id]);
                  if (n.link) navigate(n.link);
                }}
              >
                <div className="flex gap-2.5 items-start">
                  <span className={`flex items-center justify-center shrink-0 h-7 w-7 rounded-full ${cat.bg} ${cat.fg}`}>
                    <CatIcon size={13} />
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-xs font-medium text-gray-800 leading-tight">{n.title}</p>
                      {!n.readAt && <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />}
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5 line-clamp-2">{n.body}</p>
                    <p className="text-[11px] text-gray-500 mt-1">
                      {new Date(n.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    </p>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
      <div className="px-4 py-2 border-t border-gray-100">
        <button
          className="text-xs text-blue-600 hover:underline w-full text-center"
          onClick={() => navigate('/settings/notifications')}
        >
          Notification Settings
        </button>
      </div>
    </div>
  );
}

/**
 * Sidebar.
 *
 * Two modes:
 *   - Desktop (lg+): inline 60px (collapsed) or 220px (expanded). Persists across navigation.
 *   - Mobile (<lg):  off-canvas drawer; hidden by default. Tapping the hamburger slides
 *                    it in with a backdrop. Tapping a nav item or backdrop closes it.
 *
 * Why off-canvas: on a 375px screen, even a 60px sidebar takes 16% of the width and
 * shrinks the content area to a point where 2-column grids barely fit.
 */
function Sidebar({
  collapsed,
  mobileOpen,
  onMobileClose,
}: {
  collapsed: boolean;
  mobileOpen: boolean;
  onMobileClose: () => void;
}) {
  const { hasPermission, hasAnyPermission, user } = useAuthStore();
  const role = user?.role ?? '';
  const dashPath = getDashPath(role);
  const reportsPath = getReportsPath(hasPermission);

  const navItems = BASE_NAV_ITEMS.map((item) => ({
    ...item,
    path: item.path ?? (item.pathKey === 'dashboard' ? dashPath : item.pathKey === 'reports' ? reportsPath : '/'),
  }));

  // Lock body scroll while the mobile drawer is open
  useEffect(() => {
    if (mobileOpen) {
      const orig = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => { document.body.style.overflow = orig; };
    }
  }, [mobileOpen]);

  const navList = (
    // flex-1 + min-h-0 makes THIS the scrolling region rather than the whole sidebar.
    // Without min-h-0 a flex child refuses to shrink below its content height and the
    // overflow silently moves back up to the <nav>, which is the bug this fixes.
    <div className="flex flex-col gap-1 px-2 flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
      {navItems.map((item) => {
        if (item.permission && !hasPermission(item.permission)) return null;
        if (item.anyPermission && !hasAnyPermission(...item.anyPermission)) return null;
        const Icon = item.icon;
        const isDashItem = item.pathKey === 'dashboard';
        const isReportsItem = item.pathKey === 'reports';
        return (
          <Tooltip key={item.path} content={collapsed ? item.label : ''} placement="right" isDisabled={!collapsed}>
            <NavLink
              to={item.path}
              end={!isDashItem && !isReportsItem && !item.section}
              onClick={onMobileClose}
              className={({ isActive }) => {
                const active = isActive
                  || (isDashItem && (window.location.pathname.startsWith('/dashboard') || window.location.pathname === '/'))
                  || (isReportsItem && window.location.pathname.startsWith('/reports'));
                return `flex items-center gap-3 px-3 py-2.5 rounded-md text-sm font-medium transition-colors min-h-[44px] ${active
                    ? 'bg-blue-50 text-blue-600 font-semibold'
                    : 'text-gray-600 hover:bg-gray-100 active:bg-gray-200'
                  }`;
              }}
            >
              <Icon className="text-lg shrink-0" />
              {!collapsed && <span className="whitespace-nowrap">{item.label}</span>}
            </NavLink>
          </Tooltip>
        );
      })}
    </div>
  );

  const userFooter = !collapsed && user && (
    // Was `absolute bottom-4`. The <nav> is not a positioned ancestor, so this resolved
    // against the viewport and sat on top of the last nav item — with enough entries to
    // overflow (FOUNDER sees every one) "Admin" was permanently half-covered by the role
    // chip and could not be scrolled clear. In normal flow as a shrink-0 flex child it is
    // always visible and never overlaps, which is what the mobile drawer already did.
    <div className="shrink-0 px-4 pt-3 pb-4 border-t border-gray-200 bg-white">
      <div className="flex items-center gap-2 flex-wrap">
        <RoleBadge role={user.role} roles={user.roles} />
        {user.mfaEnabled && (
          <Tooltip content="MFA enabled">
            <span><FiShield className="text-green-500 text-xs" /></span>
          </Tooltip>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop sidebar — inline, persistent */}
      <nav
        className={`${collapsed ? 'w-[60px]' : 'w-[220px]'} hidden lg:flex lg:flex-col sticky top-0 h-screen bg-white border-r border-gray-200 transition-all duration-200 overflow-hidden pt-4 shrink-0`}
      >
        <div className={`${collapsed ? 'px-2 justify-center' : 'px-4 justify-start'} flex items-center mb-8 shrink-0`}>
          {collapsed ? (
            <img src="/logomark-blue.png" alt="Prime Developers" className="h-8 w-8 object-contain shrink-0" />
          ) : (
            <img src="/logo-full-blue.png" alt="Prime Developers" className="h-10 object-contain" />
          )}
        </div>
        {navList}
        {userFooter}
      </nav>

      {/* Mobile drawer — off-canvas with backdrop */}
      <div
        className={`lg:hidden fixed inset-0 z-50 transition-opacity ${mobileOpen ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
        aria-hidden={!mobileOpen}
      >
        {/* Backdrop */}
        <button
          type="button"
          aria-label="Close menu"
          onClick={onMobileClose}
          className="absolute inset-0 bg-black/40"
        />
        {/* Drawer panel */}
        <aside
          className={`absolute left-0 top-0 h-full w-[260px] max-w-[80vw] bg-white shadow-xl flex flex-col transition-transform ${mobileOpen ? 'translate-x-0' : '-translate-x-full'}`}
          style={{ paddingTop: 'env(safe-area-inset-top)' }}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <img src="/logo-full-blue.png" alt="Prime Developers" className="h-9 object-contain" />
            <Button isIconOnly variant="light" size="sm" onPress={onMobileClose} aria-label="Close menu">
              <FiX />
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto py-3">
            <div className="flex flex-col gap-1 px-2">
              {navItems.map((item) => {
                if (item.permission && !hasPermission(item.permission)) return null;
                if (item.anyPermission && !hasAnyPermission(...item.anyPermission)) return null;
                const Icon = item.icon;
                const isDashItem = item.pathKey === 'dashboard';
                const isReportsItem = item.pathKey === 'reports';
                return (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    end={!isDashItem && !isReportsItem}
                    onClick={onMobileClose}
                    className={({ isActive }) => {
                      const active = isActive
                        || (isDashItem && (window.location.pathname.startsWith('/dashboard') || window.location.pathname === '/'))
                        || (isReportsItem && window.location.pathname.startsWith('/reports'));
                      return `flex items-center gap-3 px-4 py-3 rounded-md text-sm font-medium transition-colors min-h-[48px] ${active
                          ? 'bg-blue-50 text-blue-600 font-semibold'
                          : 'text-gray-700 hover:bg-gray-100 active:bg-gray-200'
                        }`;
                    }}
                  >
                    <Icon className="text-lg shrink-0" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </div>
          </div>
          {user && (
            <div className="px-4 py-3 border-t border-gray-100" style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 0.75rem)' }}>
              <div className="flex items-center gap-2 flex-wrap">
                <RoleBadge role={user.role} roles={user.roles} />
                {user.mfaEnabled && <FiShield className="text-green-500 text-xs" aria-label="MFA enabled" />}
              </div>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

function TopBar({ onToggleSidebar }: { onToggleSidebar: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user, logout, hasPermission } = useAuthStore();
  const { isOpen: isMfaOpen, onOpen: onMfaOpen, onClose: onMfaClose } = useDisclosure();
  const { data: notifData } = useNotifications(20);
  useNotificationsSocket(); // establishes real-time push; falls back to stale polling silently

  // Count unread from the SERVER's tally, not from the 20 rows this panel fetched.
  // Filtering the page counts only what happens to be on it, so once a user has more
  // than 20 notifications the badge reports whatever share of the newest 20 is unread —
  // it reads 0 while 200 older ones are still unread, then jumps back to non-zero as
  // soon as a new notification pushes an older unread row into view. That is why the
  // bell appeared to "forget" that everything had been marked read.
  const unreadCount = (notifData?.unreadCount as number) ?? 0;

  const handleLogout = async () => {
    try {
      await api.post('/auth/logout');
    } catch { /* ignore */ }
    logout();
    // Navigation alone doesn't remount the QueryClient — without this, cached
    // dashboard/leads/reports data from THIS user's session (fresh within its
    // 30s staleTime) would render for whoever signs in next on the same tab.
    queryClient.clear();
    navigate('/login');
  };

  return (
    <header
      className="h-14 bg-white border-b border-gray-200 flex items-center px-3 sm:px-4 justify-between sticky top-0 z-30"
      style={{ paddingTop: 'env(safe-area-inset-top)' }}
    >
      <div className="flex items-center gap-2">
        <Button
          isIconOnly
          variant="light"
          size="sm"
          onPress={onToggleSidebar}
          aria-label="Toggle navigation menu"
        >
          <FiMenu />
        </Button>
        {/* Logo on mobile only — hidden on lg where the sidebar shows it */}
        <img src="/logomark-blue.png" alt="Prime Developers" className="h-7 w-7 object-contain lg:hidden" />
      </div>

      <div className="flex items-center gap-1 sm:gap-2">
        {/* Site updates written with no signal, still on this device. */}
        <SiteOutboxIndicator />
        <Popover placement="bottom-end" offset={8}>
          <PopoverTrigger>
            <Button
              isIconOnly
              variant="light"
              size="sm"
              aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
            >
              <Badge
                content={unreadCount > 0 ? (unreadCount > 9 ? '9+' : unreadCount) : undefined}
                color="danger"
                size="sm"
                isInvisible={unreadCount === 0}
              >
                <FiBell className={unreadCount > 0 ? 'text-blue-600' : 'text-gray-600'} fill={unreadCount > 0 ? 'currentColor' : 'none'} />
              </Badge>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="p-0 shadow-lg rounded-xl overflow-hidden border border-gray-200">
            <NotificationPanel />
          </PopoverContent>
        </Popover>

        <Dropdown placement="bottom-end">
          <DropdownTrigger>
            <button className="flex items-center gap-2 cursor-pointer outline-none px-1 py-1 rounded-md hover:bg-gray-50 min-h-[40px] focus-visible:ring-2 focus-visible:ring-blue-500">
              <Avatar size="sm" name={user?.name} src={user?.avatarUrl} />
              <span className="text-sm font-medium hidden md:block max-w-[120px] truncate">{user?.name}</span>
              {user?.mfaEnabled && (
                <Tooltip content="MFA enabled">
                  <span className="hidden sm:inline"><FiShield className="text-green-500 text-xs" /></span>
                </Tooltip>
              )}
              <FiChevronDown size={14} className="hidden sm:inline" />
            </button>
          </DropdownTrigger>
          <DropdownMenu aria-label="User menu">
            {[
              <DropdownItem key="profile" startContent={<FiUser />} onPress={() => navigate('/profile')}>
                My Profile
              </DropdownItem>,
              <DropdownItem key="mfa" startContent={<FiShield />} onPress={onMfaOpen}>
                {user?.mfaEnabled ? 'MFA Settings' : 'Set Up MFA'}
                {user?.mfaEnabled && (
                  <Chip size="sm" color="success" variant="flat" className="ml-2 text-[11px]">Active</Chip>
                )}
              </DropdownItem>,
              <DropdownItem key="notif-settings" startContent={<FiBell />} onPress={() => navigate('/settings/notifications')}>
                Notification Settings
              </DropdownItem>,
              // Out of the sidebar since 10 Dec 2026: admins manage everyone's hours on the
              // Admin page, and each host sets their own here. (A list, because the menu's
              // children can't be a conditional `false`.)
              ...(hasPermission('siteVisit:view') ? [
                <DropdownItem key="availability" startContent={<FiCalendar />} onPress={() => navigate('/settings/availability')}>
                  My Visit Availability
                </DropdownItem>,
              ] : []),
              <DropdownItem key="signout" startContent={<FiLogOut />} onPress={handleLogout} color="danger">
                Sign Out
              </DropdownItem>,
            ]}
          </DropdownMenu>
        </Dropdown>
      </div>

      <MfaSetupModal isOpen={isMfaOpen} onClose={onMfaClose} />
    </header>
  );
}

function MfaBanner() {
  const { user } = useAuthStore();
  const { isOpen, onOpen, onClose } = useDisclosure();

  // MARKETING since 9 Dec 2026: Prime's ad agency signs in with Marketing accounts from
  // outside the company and enters the spend figures, so it gets the same nudge.
  const shouldPrompt = !user?.mfaEnabled && ['SUPER_ADMIN', 'FOUNDER', 'EXECUTIVE', 'FINANCE', 'ACCOUNTING', 'MARKETING'].includes(user?.role ?? '');

  // The modal must stay mounted even after shouldPrompt flips false mid-flow: enabling
  // MFA updates user.mfaEnabled immediately (so the banner can disappear without a
  // reload), but that same flip used to unmount an early-return'd MfaBanner — and the
  // modal along with it — before its own "MFA Enabled" success step ever rendered.
  return (
    <>
      {shouldPrompt && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-start gap-2 text-sm text-amber-700">
            <FiShield className="shrink-0 mt-0.5" />
            <span>
              <strong>Recommended:</strong> Enable two-factor auth to protect your {user?.role?.replace('_', ' ')} account.
            </span>
          </div>
          <Button size="sm" color="warning" variant="flat" onPress={onOpen} className="self-start sm:self-auto">
            Set Up Now
          </Button>
        </div>
      )}
      <MfaSetupModal isOpen={isOpen} onClose={onClose} />
    </>
  );
}

/**
 * Re-read the signed-in user's roles and permissions once per app load.
 *
 * The persisted copy is the one captured at sign-in, so an admin's role change or a new
 * per-person grant (e.g. Ads & Campaigns) only reached the menu after the person signed
 * out and back in — while the API, which re-reads them every request, already allowed it.
 * Best-effort: on failure the stored copy stays, and a real 401 is the interceptor's job.
 */
function useSyncPermissions() {
  const patchUser = useAuthStore((s) => s.patchUser);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  useEffect(() => {
    if (!isAuthenticated) return;
    let cancelled = false;
    api.get('/auth/me')
      .then(({ data }) => {
        if (cancelled || !Array.isArray(data?.permissions)) return;
        patchUser({
          permissions: data.permissions,
          ...(Array.isArray(data.roles) ? { roles: data.roles } : {}),
          ...(typeof data.role === 'string' ? { role: data.role } : {}),
        });
      })
      .catch(() => { /* keep the stored permissions */ });
    return () => { cancelled = true; };
  }, [isAuthenticated, patchUser]);
}

export default function Layout() {
  useSyncPermissions();
  // Desktop collapse state (only matters at lg+)
  const [collapsed, setCollapsed] = useState(false);
  // Mobile drawer state (only matters below lg)
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();

  const handleToggle = () => {
    // The hamburger does double duty: toggles desktop sidebar, opens mobile drawer.
    // matchMedia is the source of truth — relying on innerWidth misses zoom changes.
    if (window.matchMedia('(min-width: 1024px)').matches) {
      setCollapsed((c) => !c);
    } else {
      setMobileOpen(true);
    }
  };

  return (
    <div className="flex min-h-[100dvh]">
      <Sidebar
        collapsed={collapsed}
        mobileOpen={mobileOpen}
        onMobileClose={() => setMobileOpen(false)}
      />
      <div className="flex flex-col flex-1 min-w-0">
        <TopBar onToggleSidebar={handleToggle} />
        <MfaBanner />
        {/* No `overflow-auto` here. It never actually scrolled — main grows with its
            content and the DOCUMENT is the scroller (the sidebar's own `sticky top-0`
            depends on that too). All it did was make main a scroll container, which
            silently became the containing block for any `position: sticky` inside a page
            and stopped it ever sticking. Wide content scrolls in its own
            `overflow-x-auto` wrapper instead, which is where that belongs. */}
        <main
          className="flex-1 p-4 md:p-6 bg-gray-50"
          style={{ paddingBottom: 'max(env(safe-area-inset-bottom), 1rem)' }}
        >
          {/* Per-page boundary: a render throw on one page shows the fallback in the
              content area only — the sidebar/topbar stay intact. Keyed by pathname so
              navigating to another route remounts it and clears the caught error. The
              website editor is one page: remounting it on every tab would download the
              site's content again, and it has a boundary of its own inside. */}
          <ErrorBoundary key={pageKey(location.pathname)} section="page">
            {/* Pages load on demand (utils/lazyPage); the sidebar and top bar stay put
                while a page's code arrives. */}
            <Suspense fallback={<LoadingState />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      <MfaStepUpModal />
      <SiteOutboxSync />
    </div>
  );
}
