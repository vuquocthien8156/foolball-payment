import React, { Suspense, useEffect } from "react";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { AppUpdateWatcher } from "./components/AppUpdateWatcher";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "./contexts/AuthContext";
import { useGroupRole } from "./hooks/useGroupRole";
import { usePlatformAccount } from "./hooks/usePlatformAccount";
import { signOut } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { GroupProvider, useGroup, useGroupPath } from "./contexts/GroupContext";
import { DEFAULT_GROUP_ID, groupPath, resolveLegacyRedirect, groupKindOf, isValidGroupId } from "./lib/groups";
import { FeatureKey, hasFeature } from "./lib/features";

// Lazy load components
const AdminLayout = React.lazy(() => import("./components/AdminLayout"));
const Members = React.lazy(() => import("./pages/Members"));
const SetupMatch = React.lazy(() => import("./pages/SetupMatch"));
const Pay = React.lazy(() => import("./pages/Pay"));
const PaymentSuccess = React.lazy(() => import("./pages/PaymentSuccess"));
const PaymentCancel = React.lazy(() => import("./pages/PaymentCancel"));
const Dashboard = React.lazy(() => import("./pages/Dashboard"));
const Login = React.lazy(() => import("./pages/Login"));
const NotFound = React.lazy(() => import("./pages/NotFound"));
const Matches = React.lazy(() => import("./pages/Matches"));
const Attendance = React.lazy(() => import("./pages/Attendance"));
const TeamLocked = React.lazy(() => import("./pages/TeamLocked"));
const PublicPortal = React.lazy(() => import("./pages/PublicPortal"));
const PublicRatings = React.lazy(() => import("./pages/PublicRatings"));
const PublicElo = React.lazy(() => import("./pages/PublicElo"));
const ScoringMatches = React.lazy(() => import("./pages/ScoringMatches"));
const LiveNotes = React.lazy(() => import("./pages/LiveNotes"));
const Config = React.lazy(() => import("./pages/Config"));
const Groups = React.lazy(() => import("./pages/Groups"));
const PlatformLogin = React.lazy(() => import("./pages/PlatformLogin"));
const PlatformAccounts = React.lazy(() => import("./pages/PlatformAccounts"));
const FirstPassword = React.lazy(() => import("./pages/FirstPassword"));
const InviteAccept = React.lazy(() => import("./pages/InviteAccept"));
const GroupJoin = React.lazy(() => import("./pages/GroupJoin"));
const MemberHome = React.lazy(() => import("./pages/MemberHome"));
const Bills = React.lazy(() => import("./pages/Bills"));
const BillDetails = React.lazy(() => import("./pages/BillDetails"));
const BillHistory = React.lazy(() => import("./pages/BillHistory"));
const Subscriptions = React.lazy(() => import("./pages/Subscriptions"));
const SharedBillMembers = React.lazy(() => import("./pages/SharedBillMembers"));

const queryClient = new QueryClient();

const LoadingSplash = () => (
  <div className="fixed inset-0 flex items-center justify-center bg-background">
    <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary"></div>
  </div>
);

export const AccountRoute = ({ children }: { children: JSX.Element }) => {
  const { user, loading: authLoading } = useAuth();
  const { account, loading } = usePlatformAccount();
  useEffect(() => {
    if (!authLoading && user && !loading && !account) void signOut(auth);
  }, [authLoading, user, loading, account]);
  if (authLoading) return <LoadingSplash />;
  if (!user) return <Navigate to="/login" replace />;
  if (loading) return <LoadingSplash />;
  if (!account) return <p role="alert" className="p-6">Tài khoản không có quyền truy cập. Đang đăng xuất…</p>;
  if (account.mustChangePassword) return <Navigate to="/first-password" replace />;
  return children;
};

export const FirstPasswordRoute = ({ children }: { children: JSX.Element }) => {
  const { user, loading: authLoading } = useAuth();
  const { account, loading } = usePlatformAccount();
  if (authLoading) return <LoadingSplash />;
  if (!user) return <Navigate to="/login" replace />;
  if (loading) return <LoadingSplash />;
  if (!account) return <Navigate to="/login" replace />;
  if (!account.mustChangePassword) return <Navigate to={account.role === "member" ? "/me" : "/platform"} replace />;
  return children;
};

export const PlatformRoute = ({ ownerOnly = false, children }: { ownerOnly?: boolean; children: JSX.Element }) => {
  const { user, loading: authLoading } = useAuth();
  const { account, loading } = usePlatformAccount();
  useEffect(() => {
    if (!authLoading && user && !loading && !account) void signOut(auth);
  }, [authLoading, user, loading, account]);
  if (authLoading) return <LoadingSplash />;
  if (!user) return <Navigate to="/login" replace />;
  if (loading) return <LoadingSplash />;
  if (!account) return <p role="alert" className="p-6">Tài khoản không có quyền truy cập nền tảng. Đang đăng xuất…</p>;
  if (account.mustChangePassword) return <Navigate to="/first-password" replace />;
  if (account.role === "member") return <Navigate to="/me" replace />;
  if (ownerOnly && account.role !== "owner") return <Navigate to="/platform" replace />;
  return children;
};

const AdminProtectedRoute = ({ children }: { children: JSX.Element }) => {
  const groupPath = useGroupPath();
  const { user, loading: authLoading } = useAuth();
  const { groupId, group } = useGroup();
  const { role, loading } = useGroupRole(groupId);
  const { account, loading: accLoading } = usePlatformAccount();

  if (authLoading) return <LoadingSplash />;
  if (!user) return <Navigate to="/login" replace />;
  if (loading || accLoading) return <LoadingSplash />;
  if (account?.mustChangePassword) return <Navigate to="/first-password" replace />;

  const canAccess = role !== null;
  if (!canAccess) return <Navigate to={groupKindOf(group) === "shared_bills" ? "/me" : groupPath("public")} replace />;
  return children;
};

const TabGuard = ({
  tabKey,
  children,
}: {
  tabKey: string;
  children: JSX.Element;
}) => {
  const groupPath = useGroupPath();
  const { groupId, group } = useGroup();
  const { isManager, tabs, loading } = useGroupRole(groupId);
  if (loading) return <LoadingSplash />;
  if (groupKindOf(group) === "shared_bills" && ["matches", "scoring", "live"].includes(tabKey)) return <NotFound />;
  const allowed = isManager || tabs.includes(tabKey);
  return allowed ? children : <Navigate to={groupPath("admin")} replace />;
};

const AdminHomeRedirect = () => {
  const groupPath = useGroupPath();
  const { groupId, group, loading: groupLoading } = useGroup();
  const { isManager, tabs, loading } = useGroupRole(groupId);
  if (loading || groupLoading) return <LoadingSplash />;
  if (groupKindOf(group) === "shared_bills") return <Navigate to={isManager ? groupPath("admin/bills") : "/platform"} replace />;
  if (isManager) return <Navigate to={groupPath("admin/matches")} replace />;
  const order = ["scoring", "live", "matches", "members"];
  const target = order.find((t) => tabs.includes(t) &&
    (t !== "scoring" || hasFeature(groupId, group, "scoring")) &&
    (t !== "live" || hasFeature(groupId, group, "liveNotes")));
  return target ? (
    <Navigate
      to={groupPath(`admin/${target}`)}
      replace
    />
  ) : (
    <Navigate to={groupPath("public")} replace />
  );
};

export const LegacyRedirect = () => {
  const location = useLocation();
  return <Navigate to={resolveLegacyRedirect(location.pathname, location.search) ?? groupPath(DEFAULT_GROUP_ID, "public")} replace />;
};

export const LegacyPaymentRedirect = ({ type }: { type: "cancel" | "success" | "pay" }) => {
  const location = useLocation();
  const lastGroupId = typeof localStorage !== "undefined" ? localStorage.getItem("lastActiveGroupId") : null;
  const targetGroupId = lastGroupId && isValidGroupId(lastGroupId) ? lastGroupId : DEFAULT_GROUP_ID;
  const subPath = type === "pay" ? "public/pay" : `public/payment-${type}`;
  return <Navigate to={groupPath(targetGroupId, subPath) + location.search} replace />;
};

export const RequireFeature = ({ feature, children }: { feature: FeatureKey; children: JSX.Element }) => {
  const { groupId, group, loading } = useGroup();
  if (loading) return <LoadingSplash />;
  return hasFeature(groupId, group, feature) ? children : <NotFound />;
};

export const SharedBillRoute = ({ children }: { children: JSX.Element }): JSX.Element => {
  const { groupId, group, loading } = useGroup();
  const { isManager, loading: roleLoading } = useGroupRole(groupId);
  if (loading || roleLoading) return <LoadingSplash />;
  return groupKindOf(group) === "shared_bills" && isManager ? children : <NotFound />;
};

const GroupMembersPage = (): JSX.Element => {
  const { group } = useGroup();
  return groupKindOf(group) === "shared_bills" ? <SharedBillRoute><SharedBillMembers /></SharedBillRoute> : <Members />;
};

const SportsOnlyRoute = ({ children }: { children: JSX.Element }): JSX.Element => {
  const { group, loading } = useGroup();
  if (loading) return <LoadingSplash />;
  return groupKindOf(group) === "sports" ? children : <NotFound />;
};

const PayRoute = (): JSX.Element => {
  const { group, loading } = useGroup();
  const groupPath = useGroupPath();
  if (loading) return <LoadingSplash />;
  return groupKindOf(group) === "shared_bills" ? <Navigate to={groupPath("public")} replace /> : <Pay />;
};

const PublicGroupOutlet = (): JSX.Element => {
  const { loading, groupId, group } = useGroup();
  // Point the PWA manifest at this group so "Install app" opens the right group.
  useEffect(() => {
    if (!groupId) return;
    const href = `/api/public/${encodeURIComponent(groupId)}/manifest.webmanifest`;
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "manifest";
      document.head.appendChild(link);
    }
    if (link.getAttribute("href") !== href) link.setAttribute("href", href);
    if (group?.name) {
      let title = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
      if (!title) {
        title = document.createElement("meta");
        title.name = "apple-mobile-web-app-title";
        document.head.appendChild(title);
      }
      title.content = group.name;
    }
  }, [groupId, group?.name]);
  if (loading) return <LoadingSplash />;
  return <Outlet />;
};

const RootRedirect = () => {
  const { user, loading } = useAuth();
  const { role, loading: rolesLoading } = useGroupRole(DEFAULT_GROUP_ID);
  const { account, loading: platformLoading } = usePlatformAccount();

  if (loading || (user && (rolesLoading || platformLoading))) return <LoadingSplash />;
  if (user && account?.mustChangePassword) return <Navigate to="/first-password" replace />;
  if (user && account?.role === "member") return <Navigate to="/me" replace />;
  if (user && account) return <Navigate to="/platform" replace />;
  if (user && role) return <Navigate to={groupPath(DEFAULT_GROUP_ID, "admin")} replace />;
  return <Navigate to={groupPath(DEFAULT_GROUP_ID, "public")} replace />;
};

const App = () => {
  return (
    <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <AppUpdateWatcher />
          <BrowserRouter>
            <Suspense fallback={<LoadingSplash />}>
              <Routes>
                <Route path="/login" element={<Login />} />
                <Route path="/first-password" element={<FirstPasswordRoute><FirstPassword /></FirstPasswordRoute>} />
                <Route path="/invite/:token" element={<InviteAccept />} />
                <Route path="/join/:token" element={<GroupJoin />} />
                <Route path="/me" element={<AccountRoute><MemberHome /></AccountRoute>} />
                <Route path="/platform/login" element={<PlatformLogin />} />
                <Route path="/platform" element={<PlatformRoute><Groups /></PlatformRoute>} />
                <Route path="/platform/accounts" element={<PlatformRoute ownerOnly><PlatformAccounts /></PlatformRoute>} />
                <Route path="/payment-cancel" element={<LegacyPaymentRedirect type="cancel" />} />
                <Route path="/payment-success" element={<LegacyPaymentRedirect type="success" />} />
                <Route path="/pay" element={<LegacyPaymentRedirect type="pay" />} />
                <Route path="/public/*" element={<LegacyRedirect />} />
                <Route path="/admin/*" element={<LegacyRedirect />} />
                <Route path="/g/:groupId" element={<GroupProvider><Outlet /></GroupProvider>}>
                <Route index element={<Navigate to="public" replace />} />
                <Route
                  path="login"
                  element={<Login />}
                />
                {/* Public Routes under /public */}
                <Route path="public" element={<PublicGroupOutlet />}>
                  <Route index element={<PublicPortal />} />
                  <Route path="pay" element={<PayRoute />} />
                  <Route path="payment-success" element={<PaymentSuccess />} />
                  <Route path="payment-cancel" element={<PaymentCancel />} />
                  <Route path="attendance" element={<SportsOnlyRoute><Attendance /></SportsOnlyRoute>} />
                  <Route path="team-locked" element={<RequireFeature feature="teamPropose"><TeamLocked /></RequireFeature>} />
                  <Route path="ratings" element={<RequireFeature feature="ratings"><PublicRatings /></RequireFeature>} />
                  <Route path="elo" element={<SportsOnlyRoute><PublicElo /></SportsOnlyRoute>} />
                </Route>

                {/* Protected Admin Routes */}
                <Route
                  path="admin"
                  element={
                    <AdminProtectedRoute>
                      <AdminLayout />
                    </AdminProtectedRoute>
                  }
                >
                  <Route index element={<AdminHomeRedirect />} />
                  {/*
                  <Route
                    path="dashboard"
                    element={
                      <TabGuard tabKey="dashboard">
                        <Dashboard />
                      </TabGuard>
                    }
                  />
                  */}
                  <Route
                    path="setup"
                    element={
                      <TabGuard tabKey="matches">
                        <SetupMatch />
                      </TabGuard>
                    }
                  />
                  <Route
                    path="setup/:matchId"
                    element={
                      <TabGuard tabKey="matches">
                        <SetupMatch />
                      </TabGuard>
                    }
                  />
                  <Route
                    path="members"
                    element={
                      <TabGuard tabKey="members">
                        <GroupMembersPage />
                      </TabGuard>
                    }
                  />
                  <Route path="bills" element={<SharedBillRoute><Bills /></SharedBillRoute>} />
                  <Route path="bills/:billId" element={<SharedBillRoute><BillDetails /></SharedBillRoute>} />
                  <Route path="subscriptions" element={<SharedBillRoute><Subscriptions /></SharedBillRoute>} />
                  <Route path="bill-history" element={<SharedBillRoute><BillHistory /></SharedBillRoute>} />
                  <Route
                    path="matches"
                    element={
                      <TabGuard tabKey="matches">
                        <Matches />
                      </TabGuard>
                    }
                  />
                  <Route
                    path="scoring"
                    element={
                      <TabGuard tabKey="scoring">
                        <RequireFeature feature="scoring"><ScoringMatches /></RequireFeature>
                      </TabGuard>
                    }
                  />
                  <Route
                    path="live"
                    element={
                      <TabGuard tabKey="live">
                        <RequireFeature feature="liveNotes"><LiveNotes /></RequireFeature>
                      </TabGuard>
                    }
                  />
                  <Route
                    path="config"
                    element={
                      <TabGuard tabKey="members">
                        <Config />
                      </TabGuard>
                    }
                  />
                </Route>
                </Route>

                {/* Root path redirect */}
                <Route path="/" element={<RootRedirect />} />

                {/* ADD ALL CUSTOM ROUTES ABOVE THE CATCH-ALL "*" ROUTE */}
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
        </TooltipProvider>
      </QueryClientProvider>
  );
};

export default App;
