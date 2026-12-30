const { groupKindOf, publicUrlFor, getMatchNoun } = require("./groups");

const MEMBER_SUBS_COLLECTION = "memberNotificationSubs";
const DEFAULT_WEB_URL = "https://thienbun-payment.web.app/public";
const DIVIDER = "──────────────────";

function formatHeader(emoji, tag, resolvedGroup) {
  const groupName = resolvedGroup?.name ? ` • ${resolvedGroup.name}` : "";
  return `${emoji} [${tag}]${groupName}`;
}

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
    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;

    const text = [
      formatHeader("🟢", "MỞ ĐIỂM DANH", resolvedGroup),
      DIVIDER,
      `📅 ${noun.capitalized}: ${dateText}${venueLine}`,
      "",
      "👉 Điểm danh tại:",
      attendanceUrl,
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
    const noun = getMatchNoun(resolvedGroup?.sport);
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
    const whenLine = whenText ? `⏳ ${whenText}\n` : "";
    const countLine = attendingCount > 0 ? `\n✅ Đã điểm danh: ${attendingCount} người` : "";
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;

    const text = [
      formatHeader("⏰", "NHẮC ĐIỂM DANH", resolvedGroup),
      DIVIDER,
      `${whenLine}📅 ${noun.capitalized}: ${dateText}${venueLine}${countLine}`,
      "",
      "⚠️ Bạn chưa điểm danh — xác nhận tại:",
      attendanceUrl,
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
    const tag = `HỦY ${noun.single.toUpperCase()}`;
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const cleanReason = typeof reason === "string" ? reason.trim() : "";
    const reasonLine = cleanReason ? `\n📝 Lý do: ${cleanReason}` : "";

    const text = [
      formatHeader("🔴", tag, resolvedGroup),
      DIVIDER,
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

    const greeting = memberName ? `Chào ${memberName},` : "Chào bạn,";
    const lines = items.map((it) => `• ${it.dateLabel || "Trận đấu"}: ${formatVnd(Number(it.amount) || 0)} VND`);
    const payUrl = `${groupBaseUrl(groupId)}/pay`;

    const text = [
      formatHeader("💸", "NHẮC NỢ", resolvedGroup),
      DIVIDER,
      greeting,
      `Còn ${items.length} trận chưa thanh toán:`,
      ...lines,
      `💵 Tổng cần trả: ${formatVnd(Number(total) || 0)} VND`,
      "",
      "👉 Thanh toán tại:",
      payUrl,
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

    const noun = getMatchNoun(resolvedGroup?.sport);
    const tag = `BILL ${noun.single.toUpperCase()} MỚI`;
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const payerLine = paidByName ? `\n👤 Người ứng: ${paidByName}` : "";
    const greeting = memberName ? `Chào ${memberName},` : "Chào bạn,";
    const payUrl = `${groupBaseUrl(groupId)}/pay`;

    const text = [
      formatHeader("🧾", tag, resolvedGroup),
      DIVIDER,
      greeting,
      `📅 ${dateText}${venueLine}${payerLine}`,
      `💰 Phần của bạn: ${formatVnd(amountVnd)} VND`,
      "",
      "👉 Thanh toán tại:",
      payUrl,
      "",
      "Gửi /stop để ngừng nhận thông báo.",
    ].join("\n");

    const res = await deliverToSub(subDoc, "debt", text);
    return { ...res, skipped: res.skipped > 0 };
  }

  async function sendMatchUpdated({ groupId, match, changeLines = [], groupData = null }) {
    if (!Array.isArray(changeLines) || changeLines.length === 0) {
      return { sent: 0, disabled: 0, failed: 0, skipped: true };
    }
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;

    const text = [
      formatHeader("🔄", `CẬP NHẬT LỊCH ${noun.single.toUpperCase()}`, resolvedGroup),
      DIVIDER,
      ...changeLines.map((line) => `• ${line}`),
      "",
      `📅 Lịch mới: ${dateText}`,
      ...(match?.venueName ? [`📍 ${match.venueName}`] : []),
      "",
      "⚠️ Vui lòng kiểm tra và cập nhật lại điểm danh nếu cần:",
      attendanceUrl,
      "",
      "Gửi /stop để ngừng nhận thông báo.",
    ].join("\n");

    return broadcastToGroup({ groupId, groupData: resolvedGroup, eventType: "match", text });
  }

  async function sendMatchClosingSoon({
    groupId,
    match,
    groupData = null,
    excludedMemberIds = new Set(),
    remainingLabel = "",
    closingLabel = "",
    attendingCount = 0,
    isReminderOnly = false,
  }) {
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;
    const tag = isReminderOnly ? "SẮP CHỐT SÂN" : "SẮP ĐÓNG ĐIỂM DANH";

    const text = [
      formatHeader("⏰", tag, resolvedGroup),
      DIVIDER,
      `📅 ${noun.capitalized}: ${dateText}${venueLine}`,
      ...(closingLabel ? [`🚪 Mốc ${isReminderOnly ? "nhắc chốt" : "đóng cổng"}: ${closingLabel}${remainingLabel ? ` (còn ${remainingLabel})` : ""}`] : []),
      `👥 Đã điểm danh: ${attendingCount} người`,
      "",
      isReminderOnly
        ? "👉 Bạn chưa điểm danh — cập nhật sớm để chốt sân (cổng vẫn mở sau mốc này):"
        : "⚠️ Bạn chưa điểm danh — xác nhận ngay trước khi đóng cổng:",
      attendanceUrl,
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

  async function sendMatchClosed({
    groupId,
    match,
    groupData = null,
    attendingCount = 0,
    notAttendingCount = 0,
    isReminderOnly = false,
  }) {
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const venueLine = match?.venueName ? `\n📍 ${match.venueName}` : "";
    const tag = isReminderOnly ? "MỐC CHỐT SÂN" : "ĐÃ ĐÓNG ĐIỂM DANH";
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;

    const text = [
      formatHeader(isReminderOnly ? "📋" : "🔒", tag, resolvedGroup),
      DIVIDER,
      `📅 ${noun.capitalized}: ${dateText}${venueLine}`,
      `👥 Tham gia: ${attendingCount} người${notAttendingCount > 0 ? ` • Báo vắng: ${notAttendingCount} người` : ""}`,
      ...(isReminderOnly
        ? ["", "💡 Cổng điểm danh vẫn mở nếu bạn muốn đăng ký thêm:", attendanceUrl]
        : ["", `Hẹn anh em ra ${noun.venue}!`]),
    ].join("\n");

    return broadcastToGroup({ groupId, groupData: resolvedGroup, eventType: "match", text });
  }

  async function sendAttendanceAdminChanged({
    groupId,
    memberId,
    memberName = "",
    match,
    action,
    groupData = null,
  }) {
    if (!isAnyChannelConfigured() || !memberId || !["added", "removed"].includes(action)) {
      return { sent: 0, disabled: 0, failed: 0, skipped: true };
    }
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const subRef = db.collection(MEMBER_SUBS_COLLECTION).doc(subDocId(groupId, memberId));
    const subDoc = await subRef.get();
    if (!subDoc.exists) return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const greeting = memberName ? `Chào ${memberName},` : "Chào bạn,";
    const attendanceUrl = `${groupBaseUrl(groupId)}/attendance`;
    const isAdded = action === "added";

    const text = [
      formatHeader(isAdded ? "✅" : "⚠️", isAdded ? "ADMIN ĐÃ ĐIỂM DANH HỘ" : "ADMIN ĐÃ HỦY ĐIỂM DANH", resolvedGroup),
      DIVIDER,
      greeting,
      `Quản trị viên đã ${isAdded ? "thêm bạn vào danh sách tham gia" : "xóa bạn khỏi danh sách tham gia"}.`,
      `📅 ${noun.capitalized}: ${dateText}${match?.venueName ? `\n📍 ${match.venueName}` : ""}`,
      "",
      "Nếu có nhầm lẫn, vui lòng kiểm tra tại:",
      attendanceUrl,
    ].join("\n");

    const res = await deliverToSub(subDoc, "match", text);
    return { ...res, skipped: res.skipped > 0 };
  }

  async function sendMatchUnpublished({ groupId, match, groupData = null, reason = "" }) {
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const cleanReason = typeof reason === "string" ? reason.trim() : "";

    const text = [
      formatHeader("🔒", `TẠM ẨN BILL ${noun.single.toUpperCase()}`, resolvedGroup),
      DIVIDER,
      `📅 ${noun.capitalized}: ${dateText}${match?.venueName ? `\n📍 ${match.venueName}` : ""}`,
      ...(cleanReason ? [`📝 Lý do: ${cleanReason}`] : []),
      "",
      "Bill tạm ẩn để quản trị viên điều chỉnh. Vui lòng chờ thông báo mới trước khi chuyển khoản.",
    ].join("\n");

    return broadcastToGroup({ groupId, groupData: resolvedGroup, eventType: "debt", text });
  }

  async function sendMatchBillUpdated({
    groupId,
    memberId,
    memberName = "",
    match,
    changeType,
    oldAmount = 0,
    newAmount = 0,
    groupData = null,
  }) {
    if (!isAnyChannelConfigured() || !memberId || !["added", "changed", "removed"].includes(changeType)) {
      return { sent: 0, disabled: 0, failed: 0, skipped: true };
    }
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const subRef = db.collection(MEMBER_SUBS_COLLECTION).doc(subDocId(groupId, memberId));
    const subDoc = await subRef.get();
    if (!subDoc.exists) return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const greeting = memberName ? `Chào ${memberName},` : "Chào bạn,";
    const payUrl = `${groupBaseUrl(groupId)}/pay`;

    const detailLine =
      changeType === "removed"
        ? `❌ Phần của bạn đã được xóa khỏi bill (trước đó: ${formatVnd(Number(oldAmount) || 0)} VND).`
        : changeType === "added"
          ? `➕ Bạn vừa được thêm vào bill: ${formatVnd(Number(newAmount) || 0)} VND.`
          : `✏️ Số tiền của bạn đã thay đổi: ${formatVnd(Number(oldAmount) || 0)} → ${formatVnd(Number(newAmount) || 0)} VND.`;

    const text = [
      formatHeader("📝", `CẬP NHẬT BILL ${noun.single.toUpperCase()}`, resolvedGroup),
      DIVIDER,
      greeting,
      `📅 ${noun.capitalized}: ${dateText}${match?.venueName ? `\n📍 ${match.venueName}` : ""}`,
      detailLine,
      ...(changeType === "removed" ? [] : ["", "👉 Kiểm tra / thanh toán tại:", payUrl]),
    ].join("\n");

    const res = await deliverToSub(subDoc, "debt", text);
    return { ...res, skipped: res.skipped > 0 };
  }

  async function sendShareStatusChanged({
    groupId,
    memberId,
    memberName = "",
    match,
    status,
    amount = 0,
    reason = "",
    groupData = null,
  }) {
    if (!isAnyChannelConfigured() || !memberId || !["PAID", "PENDING"].includes(status)) {
      return { sent: 0, disabled: 0, failed: 0, skipped: true };
    }
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const subRef = db.collection(MEMBER_SUBS_COLLECTION).doc(subDocId(groupId, memberId));
    const subDoc = await subRef.get();
    if (!subDoc.exists) return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const noun = getMatchNoun(resolvedGroup?.sport);
    const dateText = formatMatchDate(match?.date);
    const greeting = memberName ? `Chào ${memberName},` : "Chào bạn,";
    const cleanReason = typeof reason === "string" ? reason.trim() : "";
    const isPaid = status === "PAID";
    const payUrl = `${groupBaseUrl(groupId)}/pay`;

    const text = [
      formatHeader(isPaid ? "✅" : "⚠️", isPaid ? "XÁC NHẬN ĐÃ THANH TOÁN" : "HOÀN TÁC THANH TOÁN", resolvedGroup),
      DIVIDER,
      greeting,
      `📅 ${noun.capitalized}: ${dateText}`,
      `💰 Số tiền: ${formatVnd(Number(amount) || 0)} VND`,
      ...(cleanReason ? [`📝 Lý do: ${cleanReason}`] : []),
      ...(isPaid
        ? ["", "Cảm ơn bạn đã thanh toán!"]
        : ["", "Trạng thái đã chuyển về CHƯA TRẢ. Nếu có nhầm lẫn, vui lòng liên hệ quản trị viên hoặc kiểm tra tại:", payUrl]),
    ].join("\n");

    const res = await deliverToSub(subDoc, "debt", text);
    return { ...res, skipped: res.skipped > 0 };
  }

  async function sendManualBroadcast({ groupId, title = "Thông báo", body = "", groupData = null }) {
    if (!body || !String(body).trim()) return { sent: 0, disabled: 0, failed: 0, skipped: true };
    const resolvedGroup = await resolveGroup(groupId, groupData);
    if (groupKindOf(resolvedGroup) !== "sports") return { sent: 0, disabled: 0, failed: 0, skipped: true };

    const text = [
      formatHeader("📢", String(title || "THÔNG BÁO").trim().toUpperCase(), resolvedGroup),
      DIVIDER,
      String(body).trim(),
    ].join("\n");

    return broadcastToGroup({ groupId, groupData: resolvedGroup, eventType: "match", text });
  }

  return {
    sendMatchOpened,
    sendMatchReminder,
    sendMatchCancelled,
    sendMatchUpdated,
    sendMatchClosingSoon,
    sendMatchClosed,
    sendAttendanceAdminChanged,
    sendMatchUnpublished,
    sendMatchBillUpdated,
    sendShareStatusChanged,
    sendMemberDebt,
    sendMemberMatchBill,
    sendManualBroadcast,
  };
}

module.exports = {
  createMemberNotifier,
  MEMBER_SUBS_COLLECTION,
  subDocId,
};
