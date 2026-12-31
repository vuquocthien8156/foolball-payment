# Implementation Plans

## Current group platform work

PWA auto-update & API security hardening: [PWA Auto-Update & API Security Hardening v1](pwa-update-and-api-security-hardening-v1.md) (2026-12-31) fixes Firebase Hosting glob cache headers, puts `NetworkFirst` before precache in `sw.js`, adds `AppUpdateWatcher`, logs the `probe6726` / `Thông` API probe incident, locks down `/notify/member-action` and `/payment/cancel/:orderCode`, adds rate limits + real-IP `security_event` logging, and records a read-only `firestore.rules` audit.

Notification coverage across all fronts: [Notification coverage v1](notification-coverage-v1.md) (2026-12-30) closes silent-change gaps for match reschedules/updates, published bill edits, admin attendance overrides, manual payment/revert, attendance close alerts, manual schedule runs, shared bill voids/reversals/PayOS payments, `/notify/manual` group scoping, and Telegram modal event lists.

Member accounts, unified login & invite links: [Member accounts and login v1](member-accounts-and-login-v1.md) (2026-12-30) adds username/email unified login, random 8-char temp password + forced first-login change, 1-time invite links, delegated Group Manager account controls, `/me` portal, and dual-audit pay-on-behalf history.

Member Telegram 1-on-1 notifications: [Member Telegram notifications v1](member-telegram-notifications-v1.md) (2026-12-29) adds self-registered Telegram DMs for sports matches (debt reminders, match opened/reminder/cancelled) with a channel-agnostic schema ready for Facebook Messenger v2.

Settlement transfer memo: [Settlement transfer memo v1](settlement-transfer-memo-v1.md) (2026-12-24) gives each refund transfer a readable memo with a match code, and shows the same memo and total in History.

Latest master plan: [Group Platform v4 — Multi-Tenant Ownership, Settlement & Automation](group-platform-v4-tenancy-settlement-automation.md) (2026-10-23) records the architecture for RBAC, custom group slugs, match settlement & payout workflow to managers, auto-attendance cron jobs, and multi-template configs.

Shared bills governance: [Shared Bills Settlement, Roles & Multi-Tier Payer Reconciliation](shared-bills-settlement-reconciliation-v1.md) (2026-10-24) records the two-tier settlement model (Super Admin -> Manager -> Member), gross collection vs net offset, and API contracts.

PayOS consolidation & settlement evolution: [Shared Bills Consolidation, Subscription Catch-Up & Platform Settlement](shared-bills-consolidation-and-platform-settlement-v1.md) (2026-10-24) records multi-period consolidation, subscription catch-up, collection progress flags, and 1-click Super Admin member linking.
 
Expense engine alignment & subsidies: [General Subsidy/Deduction & Shared Bill Synchronization](subsidy-deduction-and-shared-bill-sync-v1.md) (2026-10-24) records generalized subsidy/deductions, safe recalculation on paid matches, and the rule to reuse the expense engine across Shared Bills.

Account payout, bank ledger & PWA fixes: [Account Payout, Bank Balance Ledger & PWA Fixes](account-payout-bank-ledger-pwa-fixes-v1.md) (2026-12-03) moves the refund account to the platform account, auto-tracks the platform bank balance through a ledger (PayOS in, super admin refunds out), auto-marks the super admin share PAID, and fixes per-group PWA install + history count.
PayOS reconciliation: [PayOS Transaction Reconciliation](payos-reconcile-v1.md) (2026-12-03) compares our PayOS orders with PayOS status, flags paid-but-unrecorded / underpaid / share mismatches, and lets managers record missed payments.
Platform Owner fronted & auto-paid reconciliation: [Owner Fronted Matches & Bank Auto-Paid Reconciliation View](owner-reconciliation-view-v1.md) (2026-12-04) gives the Platform Owner one clean view across all groups for owner-fronted matches, real PayOS inflow vs. `SYSTEM_AUTO` / `MANUAL` cash marks, and owner `SYSTEM_AUTO` shares in other matches.

Settlement net offset & audit history: [Settlement Net Offset, Payer Transparency & Audit History](settlement-net-offset-and-history-reconciliation-v1.md) (2026-10-28) records automated net offset for member payers, transparent 3-line settlement cards, audit history ledger, and public Pay UI cleanup.

Production execution: [Group production rollout v1](group-production-rollout-v1.md)
records the user's 2026-10-22 authorization, ordered tasks and live evidence.

Start with [Group platform — v3](group-platform-v3.md) (rev 5, 2026-10-20). It
holds user decisions, constants, schemas, routing, data scope, payments, Slack,
security stages, test strategy, runbook, progress, the **core scope, Football-only
features and deferred list (§15)**, and the **sport type + feature registry (§16)**. Each phase
file has small slices; every slice lists files, changes, tests, command,
acceptance, and an Evidence line.

1. [Phase 1 — Football Zigvy Group foundation](group-phase-1-v1.md): `/g/:groupId`
   routes, sports + feature registry (Football features kept for Football Zigvy
   only, light group filter), `groupId` on core data, migration script, payment
   group, indexes.
2. [Phase 2 — Platform accounts, groups, per-group Slack, security](group-phase-2-v1.md):
   owner-issued accounts, user-created groups with a sport, Slack bot + channel ID per group, Release A (MVP,
   trusted users), then Release B (locked rules). Account-only login is selected
   for this release (D15, 2026-10-21); member login is deferred.
3. [Phase 3 — Simple group funds ledger (deferred)](group-phase-3-v1.md):
   collected, owner-recorded transfers back, balance.

## UI refinements

- [Matches UI refinement v1](matches-ui-v1.md): independent panel scrolling and grouped actions.
- [Groups page sections & action hierarchy v1](groups-page-sections-and-actions-v1.md): sport vs shared bills sections, filter bar, and user avatar dropdown.

## Historical plans

- [Group/free collection v1](group-free-collections-v1.md): manual QR proposal;
  not the selected approach.
- [Group foundation v2](group-free-collections-v2.md): phased exploration before
  the shared payOS/KLB and owner-provisioned account decisions.
- [Existing match, attendance, and payment work](match-attendance-pay-v1.md):
  previous implementation evidence and regression constraints; preserve it.
