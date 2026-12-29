const { groupKindOf, publicUrlFor, getGroupEmoji, getMatchNoun } = require("./groups");

const MEMBER_SUBS_COLLECTION = "memberNotificationSubs";
const DEFAULT_WEB_URL = "https://thienbun-payment.web.app/public";

const subDocId = (groupId, memberId) => `${groupId}_${memberId}`;

const defaultFormatVnd = (n) => {
  if (typeof n !== "number") return "0";
  return n.toLocaleString("vi-VN");
};

const defaultFormatMatchDate = (dateLike) => {
  if (!dateLike) return "Không rõ";
  const d = typeof dateLike.toDate === "function" ? dateLike.toDate() : new Date(dateLike);
  if (isNaN(d.getTime())) return "Không rõ";
  return d.toLocaleString("vi-VN", {
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Ho_Chi_Minh",
  });
};

/**
 * Channel-agnostic 1-on-1 member notification dispatcher.
 * v1 registers Telegram DM only. v2 (Facebook Messenger) plugs into `channels` without
 * changing event triggers, cron jobs, or UI flow.
 */
function createMemberNotifier({
  db,
  FieldValue,
  telegramClient = null,
  webBaseUrl = DEFAULT_WEB_URL,
  formatMatchDate = defaultFormatMatchDate,
  formatVnd = defaultFormatVnd,
  extraChannels = [],
} = {}) {
  const channels = [
    ...(telegramClient
      ? [
          {
            name: "telegram",
            isConfigured: () => Boolean(telegramClient.configured),
            isDeliverable: (sub) => Boolean(sub?.telegram?.enabled && sub?.telegram?.chatId),
            send: (sub, text) => telegramClient.sendDirect({ chatId: sub.telegram.chatId, text }),
          },
        ]
      : []),
    ...extraChannels,
  ];

  const isAnyChannelConfigured = () => channels.some((ch) => ch.isConfigured());

  async function disableChannel(subRef, channelName, errorCode) {
    try {
      await subRef.update({
        [`${channelName}.enabled`]: false,
        [`${channelName}.lastError`]: errorCode,
        updatedAt: FieldValue.serverTimestamp(),
      });
    } catch (err) {
      console.error(`[memberNotifier] Failed to disable ${channelName} on ${subRef.id}`, err);
    }
  }

  async function deliverToSub(subDoc, eventType, text) {
    const data = subDoc.data() || {};
    if (data.events?.[eventType] === false) return { sent: 0, disabled: 0, skipped: 1 };

    let sent = 0;
    let disabled = 0;
    let failed = 0;

    for (const ch of channels) {
      if (!ch.isConfigured() || !ch.isDeliverable(data)) continue;
      const result = await ch.send(data, text);
      if (result?.ok) {
        sent += 1;
      } else {
        failed += 1;
        if (result?.error === "BOT_ACCESS_DENIED") {
          disabled += 1;
          await disableChannel(subDoc.ref, ch.name, "BOT_ACCESS_DENIED");
        } else {
          console.error(`[memberNotifier] ${ch.name} delivery failed for ${subDoc.id}: ${result?.error || "UNKNOWN"}`);
        }
      }
    }

    return { sent, disabled, failed, skipped: 0 };
  }

  async function loadGroupSubs(groupId) {
    const snap = await db.collection(MEMBER_SUBS_COLLECTION).where("groupId", "==", groupId).get();
    return snap.docs || [];
  }

  async function resolveGroup(groupId, groupData) {
    if (groupData) return groupData;
    const snap = await db.collection("groups").doc(groupId).get();
    return snap.exists ? snap.data() : null;
  }

  function groupBaseUrl(groupId) {
    return publicUrlFor(groupId, webBaseUrl);
  }

  async function broadcastToGroup({ groupId, groupData, eventType, excludedMemberIds = null, text }) {
    if (!isAnyChannelConfigured()) return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const docs = await loadGroupSubs(groupId);
    let sent = 0;
    let disabled = 0;
    let failed = 0;

    for (const subDoc of docs) {
      const data = subDoc.data() || {};
      const memberId = data.memberId;
      if (excludedMemberIds && memberId && excludedMemberIds.has(memberId)) continue;
      const res = await deliverToSub(subDoc, eventType, text);
      sent += res.sent;
      disabled += res.disabled;
      failed += res.failed;
    }

    return { sent, disabled, failed, skipped: false };
  }

  async function sendMatchOpened({ groupId, match, groupData = null }) {
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const emoji = getGroupEmoji(resolvedGroup);
    const noun = getMatchNoun(resolvedGroup?.sport);
    const groupName = resolvedGroup?.name ? `[${resolvedGroup.name}] ` : "";
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;

    const text = [
      `${emoji} ${groupName}Đã mở điểm danh ${noun.single} mới!`,
      `📅 ${dateText}${venueLine}`,
      "",
      `Điểm danh tại: ${attendanceUrl}`,
      "",
      "Gửi /stop để ngừng nhận thông báo.",
    ].join("\n");

    return broadcastToGroup({ groupId, groupData: resolvedGroup, eventType: "match", text });
  }

  async function sendMatchReminder({
    groupId,
    match,
    groupData = null,
    excludedMemberIds = new Set(),
    daysUntil = null,
    attendingCount = 0,
  }) {
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const emoji = getGroupEmoji(resolvedGroup);
    const noun = getMatchNoun(resolvedGroup?.sport);
    const groupName = resolvedGroup?.name ? `[${resolvedGroup.name}] ` : "";
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const whenText =
      daysUntil === 0
        ? "Hôm nay"
        : daysUntil === 1
          ? "Ngày mai"
          : typeof daysUntil === "number"
            ? `Còn ${daysUntil} ngày`
            : "";
    const countLine = attendingCount > 0 ? `\n✅ Hiện đã có ${attendingCount} người điểm danh.` : "";
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;

    const text = [
      `${emoji} ${groupName}Nhắc điểm danh ${noun.single}${whenText ? ` (${whenText})` : ""}`,
      `📅 ${dateText}${venueLine}${countLine}`,
      "",
      `Bạn chưa điểm danh. Xác nhận tại: ${attendanceUrl}`,
      "",
      "Gửi /stop để ngừng nhận thông báo.",
    ].join("\n");

    return broadcastToGroup({
      groupId,
      groupData: resolvedGroup,
      eventType: "match",
      excludedMemberIds,
      text,
    });
  }

  async function sendMatchCancelled({ groupId, match, groupData = null, reason = "" }) {
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const noun = getMatchNoun(resolvedGroup?.sport);
    const groupName = resolvedGroup?.name ? `[${resolvedGroup.name}] ` : "";
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const cleanReason = typeof reason === "string" ? reason.trim() : "";
    const reasonLine = cleanReason ? `\n📝 Lý do: ${cleanReason}` : "";

    const text = [
      `❌ ${groupName}Đã hủy ${noun.single}`,
      `📅 ${dateText}${venueLine}${reasonLine}`,
      "",
      `Hẹn anh em ${noun.single} sau nhé!`,
    ].join("\n");

    return broadcastToGroup({ groupId, groupData: resolvedGroup, eventType: "match", text });
  }

  async function sendMemberDebt({ groupId, memberId, memberName = "", items = [], total = 0, groupData = null }) {
    if (!isAnyChannelConfigured()) return { sent: 0, disabled: 0, failed: 0, skipped: true };
    if (!memberId || !Array.isArray(items) || items.length === 0 || Number(total) <= 0) {
      return { sent: 0, disabled: 0, failed: 0, skipped: true };
    }
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const subRef = db.collection(MEMBER_SUBS_COLLECTION).doc(subDocId(groupId, memberId));
    const subDoc = await subRef.get();
    if (!subDoc.exists) return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const groupName = resolvedGroup?.name ? `[${resolvedGroup.name}] ` : "";
    const greeting = memberName ? `Chào ${memberName},` : "Chào bạn,";
    const lines = items.map((it) => `• ${it.dateLabel || "Trận đấu"}: ${formatVnd(Number(it.amount) || 0)} VND`);
    const payUrl = `${groupBaseUrl(groupId)}/pay`;

    const text = [
      `💸 ${groupName}Nhắc thanh toán`,
      greeting,
      `Bạn hiện còn ${items.length} trận chưa thanh toán (tổng ${formatVnd(Number(total) || 0)} VND):`,
      ...lines,
      "",
      `Thanh toán tại: ${payUrl}`,
      "",
      "Gửi /stop để ngừng nhận thông báo.",
    ].join("\n");

    const res = await deliverToSub(subDoc, "debt", text);
    return { ...res, skipped: res.skipped > 0 };
  }

  async function sendMemberMatchBill({
    groupId,
    memberId,
    memberName = "",
    match,
    amount = 0,
    paidByName = null,
    groupData = null,
  }) {
    if (!isAnyChannelConfigured()) return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const amountVnd = Number(amount) || 0;
    // Anti-spam: never notify a member who owes nothing (already PAID or exempt 0 VND).
    if (!memberId || amountVnd <= 0) {
      return { sent: 0, disabled: 0, failed: 0, skipped: true };
    }
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const subRef = db.collection(MEMBER_SUBS_COLLECTION).doc(subDocId(groupId, memberId));
    const subDoc = await subRef.get();
    if (!subDoc.exists) return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const emoji = getGroupEmoji(resolvedGroup);
    const noun = getMatchNoun(resolvedGroup?.sport);
    const groupName = resolvedGroup?.name ? `[${resolvedGroup.name}] ` : "";
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const payerLine = paidByName ? `\n👤 Người ứng tiền: ${paidByName}` : "";
    const greeting = memberName ? `Chào ${memberName},` : "Chào bạn,";
    const payUrl = `${groupBaseUrl(groupId)}/pay`;

    const text = [
      `${emoji} ${groupName}Đã công khai bill ${noun.single}`,
      greeting,
      `📅 ${dateText}${venueLine}${payerLine}`,
      `💰 Phần của bạn: ${formatVnd(amountVnd)} VND`,
      "",
      `Thanh toán tại: ${payUrl}`,
      "",
      "Gửi /stop để ngừng nhận thông báo.",
    ].join("\n");

    const res = await deliverToSub(subDoc, "debt", text);
    return { ...res, skipped: res.skipped > 0 };
  }

  return {
    sendMatchOpened,
    sendMatchReminder,
    sendMatchCancelled,
    sendMemberDebt,
    sendMemberMatchBill,
  };
}

module.exports = {
  createMemberNotifier,
  MEMBER_SUBS_COLLECTION,
  subDocId,
};
