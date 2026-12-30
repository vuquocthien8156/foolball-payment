const { randomBytes, createHash } = require("node:crypto");
const { resolveGroupRole } = require("./auth");
const { getGroupEmoji, groupIdOf, groupKindOf, isValidGroupId, publicUrlFor } = require("./groups");
const { reject } = require("./bills");
const hash = (value) => createHash("sha256").update(value).digest("hex");

const DEFAULT_WEB_URL = "https://thienbun-payment.web.app/public";
const HELP_TEXT = [
  "🤖 Các lệnh hỗ trợ:",
  "• /list — Xem danh sách thành viên đã liên kết",
  "• /debt — Kiểm tra nợ các trận chưa thanh toán",
  "• /matches — Xem lịch trận đang mở điểm danh",
  "• /info — Xem lịch & trường hợp gửi thông báo",
  "• /pause — Tạm tắt thông báo",
  "• /resume — Bật lại thông báo",
  "• /stop — Hủy liên kết tất cả thành viên",
  "• /stop <số> — Hủy liên kết 1 thành viên theo số trong /list",
  "• /help — Xem lại hướng dẫn này",
].join("\n");

const INFO_TEXT = [
  "🔔 Lịch & trường hợp gửi thông báo tự động (giờ VN):",
  "",
  "1. Mở điểm danh",
  "   • Khi: Ngay khi tạo trận mới (thủ công hoặc tự động theo lịch)",
  "   • Ai nhận: Tất cả thành viên đã liên kết (đang bật)",
  "",
  "2. Thay đổi lịch / sân / giờ đóng cổng",
  "   • Khi: Ngay khi quản trị viên sửa ngày, giờ, sân hoặc cổng điểm danh",
  "   • Ai nhận: Tất cả thành viên đã liên kết (đang bật)",
  "",
  "3. Nhắc điểm danh",
  "   • Khi: 09:00 sáng (≤ 3 ngày: mỗi ngày; > 3 ngày: cách ngày)",
  "   • Ai nhận: Chỉ người chưa điểm danh (bỏ qua nếu đã đủ người hoặc sát giờ đóng)",
  "",
  "4. Sắp đóng / Đã đóng cổng điểm danh",
  "   • Khi: Trước giờ đóng 4 tiếng và khi đến giờ đóng",
  "   • Ai nhận: Sắp đóng → người chưa điểm danh; Đã đóng → tất cả",
  "",
  "5. Admin thêm / hủy điểm danh hộ",
  "   • Khi: Ngay khi quản trị viên sửa điểm danh của bạn",
  "   • Ai nhận: Riêng thành viên bị ảnh hưởng",
  "",
  "6. Hủy trận",
  "   • Khi: Ngay khi quản trị viên hủy trận (kèm lý do nếu có)",
  "   • Ai nhận: Tất cả thành viên đã liên kết (đang bật)",
  "",
  "7. Bill trận mới / Cập nhật / Tạm ẩn bill",
  "   • Khi: Ngay khi công bố, điều chỉnh số tiền hoặc tạm ẩn bill đã công bố",
  "   • Ai nhận: Chỉ người bị ảnh hưởng hoặc còn tiền cần trả > 0 VND",
  "",
  "8. Xác nhận / Hoàn tác thanh toán",
  "   • Khi: Quản trị viên đánh dấu đã trả hoặc chuyển ngược về chưa trả",
  "   • Ai nhận: Riêng thành viên đó",
  "",
  "9. Nhắc nợ định kỳ",
  "   • Khi: 10:30 sáng mỗi 2 ngày",
  "   • Ai nhận: Chỉ riêng từng người còn nợ > 0 VND",
].join("\n");

const formatVnd = (n) => (typeof n === "number" ? n.toLocaleString("vi-VN") : "0");
const formatMatchDate = (dateLike) => {
  if (!dateLike) return "Không rõ";
  const d = typeof dateLike.toDate === "function" ? dateLike.toDate() : new Date(dateLike);
  if (isNaN(d.getTime())) return "Không rõ";
  return d.toLocaleString("vi-VN", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Ho_Chi_Minh",
  });
};
const truncateTelegram = (text) => (text.length > 3900 ? `${text.slice(0, 3890)}\n...` : text);
const sortChatEntries = (entries) =>
  [...entries]
    .filter((entry) => entry?.groupId && entry?.memberId)
    .sort((a, b) => `${a.groupId}_${a.memberId}`.localeCompare(`${b.groupId}_${b.memberId}`));

function createTelegramConnections({ db, FieldValue, client, now = () => new Date(), webBaseUrl = DEFAULT_WEB_URL }) {
  const settingsRef = (gid) => db.doc(`groups/${gid}/settings/telegram`);
  async function authorize(gid, uid) {
    if (!isValidGroupId(gid)) reject(400, "INVALID_GROUP");
    const [role, group] = await Promise.all([resolveGroupRole(db, uid, gid), db.doc(`groups/${gid}`).get()]);
    if (!role || !["owner", "manager"].includes(role.role)) reject(403, "GROUP_ACCESS_DENIED");
    if (!group.exists || group.data().status !== "active") reject(403, "GROUP_INACTIVE");
  }
  function checkAttempt(attempt, gid, uid) {
    if (!attempt || attempt.groupId !== gid || attempt.createdBy !== uid) reject(404, "CONNECTION_NOT_FOUND");
    if (attempt.expiresAt <= now().getTime()) reject(410, "CONNECTION_EXPIRED");
  }
  async function settings(gid, uid) {
    await authorize(gid, uid);
    const data = (await settingsRef(gid).get()).data() || {};
    return { configured: client.configured, enabled: !!data.enabled, chatId: data.chatId || null, chatLabel: data.chatLabel || "",
      topicId: data.topicId || null, events: data.events || ["opened", "due", "overdue"], version: data.version || 0,
      pendingAttemptId: data.pendingAttemptId || null, lastTestAt: data.lastTestAt ? { seconds: data.lastTestAt.seconds } : null, lastError: data.lastError || null };
  }
  async function create(gid, uid) {
    await authorize(gid, uid);
    const bot = await client.call("getMe");
    if (!bot.ok) reject(503, bot.error);
    const token = randomBytes(24).toString("base64url");
    const id = hash(token), expiresAt = now().getTime() + 600000;
    const ref = db.doc(`telegramConnections/${id}`);
    await db.runTransaction(async (tx) => {
      tx.set(ref, { groupId: gid, createdBy: uid, expiresAt, state: "waiting", createdAt: FieldValue.serverTimestamp() });
      tx.set(settingsRef(gid), { pendingAttemptId: id }, { merge: true });
    });
    return { id, expiresAt, url: `https://t.me/${bot.result.username}?startgroup=${token}`, command: `/start@${bot.result.username} ${token}` };
  }
  async function status(gid, id, uid) {
    await authorize(gid, uid);
    if (!/^[a-f0-9]{64}$/.test(id)) reject(400, "INVALID_CONNECTION");
    const attempt = (await db.doc(`telegramConnections/${id}`).get()).data();
    checkAttempt(attempt, gid, uid);
    return { id, state: attempt.state, expiresAt: attempt.expiresAt, chatLabel: attempt.chatLabel || null, chatId: attempt.chatId || null };
  }
  async function receive(update) {
    const membershipChange = update?.my_chat_member;
    if (Number.isSafeInteger(update?.update_id) && Number.isSafeInteger(membershipChange?.chat?.id) &&
        (["left", "kicked"].includes(membershipChange.new_chat_member?.status) ||
          (membershipChange.new_chat_member?.status === "restricted" && membershipChange.new_chat_member.can_send_messages === false))) {
      const chatId = String(membershipChange.chat.id);
      return db.runTransaction(async (tx) => {
        const claim = await tx.get(db.doc(`telegramDestinations/${chatId}`));
        if (!claim.exists) return { ignored: true };
        const ref = settingsRef(claim.data().groupId);
        const settings = await tx.get(ref);
        if (settings.data()?.chatId === chatId) tx.update(ref, { enabled: false, lastError: "BOT_ACCESS_DENIED" });
        return { ok: true };
      });
    }
    const message = update?.message;
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0 || !message || message.sender_chat || message.from?.is_bot ||
        !Number.isSafeInteger(message.from?.id) || !Number.isSafeInteger(message.chat?.id)) return { ignored: true };
    if (message.chat.type === "private") {
      return receivePrivate(update, message);
    }
    if (!["group", "supergroup"].includes(message.chat?.type)) return { ignored: true };
    const match = /^\/start(?:@([a-zA-Z0-9_]+))?\s+([a-zA-Z0-9_-]{22,64})$/.exec(message.text || "");
    if (!match) return { ignored: true };
    const bot = await client.call("getMe");
    if (!bot.ok) reject(503, bot.error);
    if (match[1] && match[1].toLowerCase() !== bot.result.username.toLowerCase()) return { ignored: true };
    const ref = db.doc(`telegramConnections/${hash(match[2])}`);
    const initial = (await ref.get()).data();
    if (!initial || initial.expiresAt <= now().getTime() || initial.state !== "waiting") return { ignored: true };
    const chatId = String(message.chat.id);
    const [admins, chat, membership] = await Promise.all([
      client.call("getChatAdministrators", { chat_id: chatId }), client.call("getChat", { chat_id: chatId }),
      client.call("getChatMember", { chat_id: chatId, user_id: bot.result.id }),
    ]);
    if (!admins.ok || !chat.ok || !membership.ok) reject(503, "TELEGRAM_VERIFICATION_FAILED");
    if (!admins.result.some((admin) => admin.user.id === message.from.id && ["creator", "administrator"].includes(admin.status)) ||
        !["group", "supergroup"].includes(chat.result.type) || ["left", "kicked"].includes(membership.result.status)) return { ignored: true };
    return db.runTransaction(async (tx) => {
      const receipt = db.doc(`telegramUpdates/${update.update_id}`);
      const [snap, prior, settings] = await tx.getAll(ref, receipt, settingsRef(initial.groupId));
      if (prior.exists || !snap.exists || snap.data().state !== "waiting" || snap.data().expiresAt <= now().getTime() || settings.data()?.pendingAttemptId !== ref.id) return { ignored: true };
      tx.update(ref, { state: "detected", chatId, chatLabel: chat.result.title || chatId, telegramSenderId: String(message.from.id) });
      tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
      return { ok: true };
    });
  }
  async function sendPrivateReply(chatId, text) {
    if (typeof client.sendDirect !== "function") return;
    try {
      await client.sendDirect({ chatId, text });
    } catch {
      // Best-effort confirmation DM; never break webhook ack.
    }
  }
  async function loadChatEntries(chatId) {
    const chatSnap = await db.doc(`memberNotificationChats/telegram_${chatId}`).get();
    if (!chatSnap.exists) return [];
    const chatData = chatSnap.data() || {};
    const raw = Object.values(chatData.members || {});
    if (raw.length === 0 && chatData.groupId && chatData.memberId) {
      raw.push({ groupId: chatData.groupId, memberId: chatData.memberId });
    }
    return sortChatEntries(raw);
  }

  async function enrichChatEntries(entries) {
    const groupIds = [...new Set(entries.map((e) => e.groupId))];
    const [subSnaps, memberSnaps, groupSnaps] = await Promise.all([
      Promise.all(entries.map((e) => db.doc(`memberNotificationSubs/${e.groupId}_${e.memberId}`).get())),
      Promise.all(entries.map((e) => db.doc(`members/${e.memberId}`).get())),
      Promise.all(groupIds.map((gid) => db.doc(`groups/${gid}`).get())),
    ]);
    const groupMap = new Map();
    groupIds.forEach((gid, idx) => {
      if (groupSnaps[idx].exists) groupMap.set(gid, groupSnaps[idx].data() || {});
    });
    return entries.map((entry, idx) => {
      const subData = subSnaps[idx].exists ? subSnaps[idx].data() || {} : {};
      const memberData = memberSnaps[idx].exists ? memberSnaps[idx].data() || {} : {};
      const groupData = groupMap.get(entry.groupId) || {};
      return {
        ...entry,
        key: `${entry.groupId}_${entry.memberId}`,
        memberName: memberData.name || entry.memberId,
        groupName: groupData.name || entry.groupId,
        groupData,
        enabled: subData.telegram?.chatId ? subData.telegram.enabled !== false : false,
        linked: Boolean(subData.telegram?.chatId),
      };
    });
  }

  async function receivePrivate(update, message) {
    if (message.chat.id <= 0) return { ignored: true };
    const text = (message.text || "").trim();
    const startMemMatch = /^\/start(?:@([a-zA-Z0-9_]+))?\s+mem_([a-zA-Z0-9_-]{22,64})$/.exec(text);
    const cmdMatch = /^\/(start|stop|list|me|pause|resume|debt|matches|info|help)(?:@([a-zA-Z0-9_]+))?(?:\s+(.*))?$/.exec(text);
    if (!startMemMatch && !cmdMatch) return { ignored: true };

    const botSuffix = startMemMatch ? startMemMatch[1] : cmdMatch[2];
    if (botSuffix) {
      const bot = await client.call("getMe");
      if (!bot.ok) reject(503, bot.error);
      if (botSuffix.toLowerCase() !== bot.result.username.toLowerCase()) return { ignored: true };
    }

    const chatId = String(message.chat.id);
    const receipt = db.doc(`telegramUpdates/${update.update_id}`);

    // Handle /start mem_<token> (single or multi-member deep link).
    if (startMemMatch) {
      const linkRef = db.doc(`memberNotificationLinks/${hash(startMemMatch[2])}`);
      const initial = (await linkRef.get()).data();
      if (!initial || initial.channel !== "telegram" || initial.state !== "waiting" || initial.expiresAt <= now().getTime()) {
        return { ignored: true };
      }

      const rawTargetIds =
        Array.isArray(initial.memberIds) && initial.memberIds.length > 0
          ? initial.memberIds
          : initial.memberId
            ? [initial.memberId]
            : [];
      const targetIds = [...new Set(rawTargetIds.filter((id) => typeof id === "string" && id.length > 0))];
      if (targetIds.length === 0) return { ignored: true };

      const chatRef = db.doc(`memberNotificationChats/telegram_${chatId}`);
      const subRefs = targetIds.map((mid) => db.doc(`memberNotificationSubs/${initial.groupId}_${mid}`));
      const memberRefs = targetIds.map((mid) => db.doc(`members/${mid}`));

      const outcome = await db.runTransaction(async (tx) => {
        const snaps = await tx.getAll(receipt, linkRef, chatRef, ...subRefs, ...memberRefs);
        const prior = snaps[0];
        const linkSnap = snaps[1];
        const chatSnap = snaps[2];
        const subSnaps = snaps.slice(3, 3 + targetIds.length);
        const memberSnaps = snaps.slice(3 + targetIds.length);

        if (prior.exists || !linkSnap.exists) return { ignored: true };
        const link = linkSnap.data();
        if (link.channel !== "telegram" || link.state !== "waiting" || link.expiresAt <= now().getTime()) {
          return { ignored: true };
        }

        const toLink = [];
        const alreadyLinkedNames = [];
        for (let i = 0; i < targetIds.length; i++) {
          const mid = targetIds[i];
          const existingSub = subSnaps[i].exists ? subSnaps[i].data() || {} : {};
          const memberName = memberSnaps[i].exists ? memberSnaps[i].data()?.name || mid : mid;
          if (existingSub.telegram?.chatId) {
            alreadyLinkedNames.push(memberName);
          } else {
            toLink.push({ memberId: mid, subRef: subRefs[i], existingSub, memberName });
          }
        }

        if (toLink.length === 0) {
          tx.update(linkRef, { state: "conflict", updatedAt: FieldValue.serverTimestamp() });
          tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
          return { ok: false, error: "ALREADY_LINKED", alreadyLinkedNames };
        }

        const existingMembers = chatSnap.exists ? { ...(chatSnap.data()?.members || {}) } : {};
        for (const item of toLink) {
          const subKey = `${link.groupId}_${item.memberId}`;
          existingMembers[subKey] = { groupId: link.groupId, memberId: item.memberId };
          tx.set(
            item.subRef,
            {
              groupId: link.groupId,
              memberId: item.memberId,
              events: {
                debt: item.existingSub.events?.debt !== false,
                match: item.existingSub.events?.match !== false,
              },
              telegram: {
                chatId,
                linkedAt: FieldValue.serverTimestamp(),
                enabled: true,
                lastError: null,
              },
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }

        tx.set(
          chatRef,
          {
            channel: "telegram",
            chatId,
            members: existingMembers,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        tx.update(linkRef, { state: "linked", linkedAt: FieldValue.serverTimestamp() });
        tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });

        return {
          ok: true,
          linkedNames: toLink.map((item) => item.memberName),
          alreadyLinkedNames,
          memberName: toLink[0].memberName,
        };
      });

      if (outcome.ok) {
        const lines = [
          `✅ Đã kết nối thông báo cho ${outcome.linkedNames.length} thành viên:`,
          ...outcome.linkedNames.map((n) => `• ${n}`),
        ];
        if (outcome.alreadyLinkedNames.length > 0) {
          lines.push(
            "",
            `⚠️ Bỏ qua (đã liên kết trước đó): ${outcome.alreadyLinkedNames.join(", ")}.`
          );
        }
        lines.push("", "Bạn sẽ nhận nhắc trận đấu và nhắc nợ cá nhân tại đây.", "", HELP_TEXT);
        await sendPrivateReply(chatId, truncateTelegram(lines.join("\n")));
      } else if (outcome.error === "ALREADY_LINKED") {
        await sendPrivateReply(
          chatId,
          "⚠️ Thành viên đã chọn đều đã được liên kết Telegram trước đó. Vui lòng gửi /stop từ tài khoản cũ hoặc nhờ quản trị viên hủy liên kết trước khi kết nối lại."
        );
      }
      return outcome;
    }

    const command = cmdMatch[1];
    const arg = (cmdMatch[3] || "").trim();

    if (command === "help" || command === "start" || command === "info") {
      const outcome = await db.runTransaction(async (tx) => {
        const prior = await tx.get(receipt);
        if (prior.exists) return { ignored: true };
        tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
        return { ok: true };
      });
      if (outcome.ok) await sendPrivateReply(chatId, command === "info" ? INFO_TEXT : HELP_TEXT);
      return outcome;
    }

    if (command === "stop") {
      const chatRef = db.doc(`memberNotificationChats/telegram_${chatId}`);
      const stopIndex = /^\d+$/.test(arg) ? Number(arg) : null;

      const outcome = await db.runTransaction(async (tx) => {
        const [prior, chatSnap] = await tx.getAll(receipt, chatRef);
        if (prior.exists) return { ignored: true };
        const chatData = chatSnap.exists ? chatSnap.data() || {} : {};
        const rawEntries = Object.values(chatData.members || {});
        if (rawEntries.length === 0 && chatData.groupId && chatData.memberId) {
          rawEntries.push({ groupId: chatData.groupId, memberId: chatData.memberId });
        }
        const entries = sortChatEntries(rawEntries);

        if (arg && stopIndex === null) {
          tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
          return { ok: true, invalidIndex: true, unlinked: 0 };
        }
        if (stopIndex !== null) {
          if (entries.length === 0 || stopIndex < 1 || stopIndex > entries.length) {
            tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
            return { ok: true, invalidIndex: true, total: entries.length, unlinked: 0 };
          }
          const target = entries[stopIndex - 1];
          const targetKey = `${target.groupId}_${target.memberId}`;
          const subRef = db.doc(`memberNotificationSubs/${targetKey}`);
          const memberRef = db.doc(`members/${target.memberId}`);
          const [subSnap, memberSnap] = await tx.getAll(subRef, memberRef);
          if (subSnap.exists && subSnap.data()?.telegram?.chatId === chatId) {
            tx.update(subRef, {
              telegram: { chatId: null, linkedAt: null, enabled: false, lastError: null },
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
          const nextMembers = { ...(chatData.members || {}) };
          delete nextMembers[targetKey];
          if (Object.keys(nextMembers).length === 0) {
            tx.delete(chatRef);
          } else {
            tx.update(chatRef, { members: nextMembers, updatedAt: FieldValue.serverTimestamp() });
          }
          tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
          const removedName = memberSnap.exists ? memberSnap.data()?.name || target.memberId : target.memberId;
          return { ok: true, unlinked: 1, removedName, remaining: Object.keys(nextMembers).length };
        }

        const subRefs = entries.map((entry) => db.doc(`memberNotificationSubs/${entry.groupId}_${entry.memberId}`));
        const subSnaps = subRefs.length > 0 ? await tx.getAll(...subRefs) : [];
        for (let i = 0; i < subRefs.length; i++) {
          const snap = subSnaps[i];
          if (snap.exists && snap.data()?.telegram?.chatId === chatId) {
            tx.update(subRefs[i], {
              telegram: { chatId: null, linkedAt: null, enabled: false, lastError: null },
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
        }
        if (chatSnap.exists) tx.delete(chatRef);
        tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
        return { ok: true, unlinked: subSnaps.length };
      });
      if (outcome.ok) {
        if (outcome.invalidIndex) {
          await sendPrivateReply(
            chatId,
            outcome.total > 0
              ? `⚠️ Số thứ tự không hợp lệ. Gửi /list để xem danh sách (1–${outcome.total}).`
              : "Hiện bạn không liên kết nhận thông báo nào."
          );
        } else if (outcome.removedName) {
          await sendPrivateReply(
            chatId,
            `✅ Đã hủy liên kết cho ${outcome.removedName}. Còn ${outcome.remaining} thành viên đang liên kết.`
          );
        } else {
          await sendPrivateReply(
            chatId,
            outcome.unlinked > 0
              ? "Đã hủy liên kết thông báo. Bạn sẽ không nhận tin nhắc trận hoặc nhắc nợ nữa. Có thể liên kết lại trên trang nhóm bất cứ lúc nào."
              : "Hiện bạn không liên kết nhận thông báo nào."
          );
        }
      }
      return outcome;
    }

    if (command === "pause" || command === "resume") {
      const targetEnabled = command === "resume";
      const chatRef = db.doc(`memberNotificationChats/telegram_${chatId}`);
      const outcome = await db.runTransaction(async (tx) => {
        const [prior, chatSnap] = await tx.getAll(receipt, chatRef);
        if (prior.exists) return { ignored: true };
        const chatData = chatSnap.exists ? chatSnap.data() || {} : {};
        const rawEntries = Object.values(chatData.members || {});
        if (rawEntries.length === 0 && chatData.groupId && chatData.memberId) {
          rawEntries.push({ groupId: chatData.groupId, memberId: chatData.memberId });
        }
        const entries = sortChatEntries(rawEntries);
        const subRefs = entries.map((e) => db.doc(`memberNotificationSubs/${e.groupId}_${e.memberId}`));
        const subSnaps = subRefs.length > 0 ? await tx.getAll(...subRefs) : [];
        let updated = 0;
        for (let i = 0; i < subRefs.length; i++) {
          if (subSnaps[i].exists && subSnaps[i].data()?.telegram?.chatId === chatId) {
            tx.update(subRefs[i], {
              "telegram.enabled": targetEnabled,
              ...(targetEnabled ? { "telegram.lastError": null } : {}),
              updatedAt: FieldValue.serverTimestamp(),
            });
            updated += 1;
          }
        }
        tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
        return { ok: true, updated };
      });
      if (outcome.ok) {
        if (outcome.updated === 0) {
          await sendPrivateReply(chatId, "Hiện bạn chưa liên kết thành viên nào.");
        } else if (targetEnabled) {
          await sendPrivateReply(chatId, `▶️ Đã bật lại thông báo cho ${outcome.updated} thành viên.`);
        } else {
          await sendPrivateReply(chatId, `⏸️ Đã tạm tắt thông báo cho ${outcome.updated} thành viên. Gửi /resume để bật lại.`);
        }
      }
      return outcome;
    }

    // Read-only commands: /list, /me, /debt, /matches
    const ack = await db.runTransaction(async (tx) => {
      const prior = await tx.get(receipt);
      if (prior.exists) return { ignored: true };
      tx.set(receipt, { processedAt: FieldValue.serverTimestamp() });
      return { ok: true };
    });
    if (!ack.ok) return ack;

    const entries = await loadChatEntries(chatId);
    if (entries.length === 0) {
      await sendPrivateReply(chatId, "Hiện bạn chưa liên kết thành viên nào. Hãy mở trang công khai của nhóm để kết nối Telegram.");
      return { ok: true, count: 0 };
    }
    const items = await enrichChatEntries(entries);

    if (command === "list" || command === "me") {
      const lines = [
        `📋 Thành viên đang liên kết (${items.length}):`,
        ...items.map((it, idx) => `${idx + 1}. ${it.memberName} (${it.groupName}) — ${it.enabled ? "🟢 Bật" : "⏸️ Tạm tắt"}`),
        "",
        "Gửi /stop <số> để hủy 1 người, hoặc /stop để hủy tất cả.",
      ];
      await sendPrivateReply(chatId, truncateTelegram(lines.join("\n")));
      return { ok: true, count: items.length };
    }

    if (command === "debt") {
      const publishedSnap = await db.collection("matches").where("status", "==", "PUBLISHED").get();
      const publishedMeta = new Map();
      for (const docSnap of publishedSnap.docs || []) {
        const d = docSnap.data() || {};
        if (d.isDeleted) continue;
        publishedMeta.set(docSnap.id, { groupId: groupIdOf(d), dateLabel: formatMatchDate(d.date) });
      }

      const uniqueMemberIds = [...new Set(items.map((it) => it.memberId))];
      const sharesByMember = new Map();
      await Promise.all(
        uniqueMemberIds.map(async (mid) => {
          const snap = await db.collectionGroup("shares").where("memberId", "==", mid).where("status", "==", "PENDING").get();
          sharesByMember.set(mid, snap.docs || []);
        })
      );

      const lines = ["💸 Tình trạng nợ hiện tại:"];
      let grandTotal = 0;
      let hasDebt = false;

      for (const it of items) {
        if (groupKindOf(it.groupData) !== "sports") continue;
        const shareDocs = sharesByMember.get(it.memberId) || [];
        const owed = [];
        let memberTotal = 0;
        for (const sd of shareDocs) {
          const s = sd.data() || {};
          const matchId = s.matchId || sd.ref?.parent?.parent?.id;
          const meta = matchId ? publishedMeta.get(matchId) : null;
          if (!meta || meta.groupId !== it.groupId) continue;
          const amt = Number(s.amount) || 0;
          if (amt <= 0) continue;
          owed.push({ dateLabel: meta.dateLabel, amount: amt });
          memberTotal += amt;
        }
        if (owed.length > 0) {
          hasDebt = true;
          grandTotal += memberTotal;
          lines.push("", `• ${it.memberName} (${it.groupName}): ${formatVnd(memberTotal)} VND`);
          for (const o of owed.slice(0, 5)) {
            lines.push(`  ↳ ${o.dateLabel}: ${formatVnd(o.amount)} VND`);
          }
          if (owed.length > 5) lines.push(`  ↳ ...và ${owed.length - 5} trận khác`);
          lines.push(`  👉 ${publicUrlFor(it.groupId, webBaseUrl)}/pay`);
        } else {
          lines.push("", `• ${it.memberName} (${it.groupName}): ✅ Không còn nợ`);
        }
      }

      if (hasDebt && items.length > 1) {
        lines.push("", `💵 Tổng cộng: ${formatVnd(grandTotal)} VND`);
      }
      await sendPrivateReply(chatId, truncateTelegram(lines.join("\n")));
      return { ok: true, count: items.length, total: grandTotal };
    }

    if (command === "matches") {
      const pendingSnap = await db.collection("matches").where("status", "==", "PENDING").get();
      const groupIds = new Set(items.map((it) => it.groupId));
      const openMatches = (pendingSnap.docs || [])
        .map((docSnap) => ({ id: docSnap.id, data: docSnap.data() || {} }))
        .filter((m) => !m.data.isDeleted && groupIds.has(groupIdOf(m.data)));

      if (openMatches.length === 0) {
        await sendPrivateReply(chatId, "📅 Hiện chưa có trận nào đang mở điểm danh.");
        return { ok: true, count: 0 };
      }

      const lines = ["📅 Trận đang mở điểm danh:"];
      for (const m of openMatches.slice(0, 5)) {
        const gid = groupIdOf(m.data);
        const groupMembers = items.filter((it) => it.groupId === gid);
        const groupName = groupMembers[0]?.groupName || gid;
        const emoji = getGroupEmoji(groupMembers[0]?.groupData);
        const venueLine = m.data.venueName ? ` (${m.data.venueName})` : "";
        lines.push("", `${emoji} ${groupName} — ${formatMatchDate(m.data.date)}${venueLine}`);
        const matchRef = db.collection("matches").doc(m.id);
        const statusParts = await Promise.all(
          groupMembers.map(async (gm) => {
            const [attSnap, notSnap] = await Promise.all([
              matchRef.collection("attendance").doc(gm.memberId).get(),
              matchRef.collection("not_attending").doc(gm.memberId).get(),
            ]);
            const label = attSnap.exists ? "✅ Đã điểm danh" : notSnap.exists ? "❌ Báo nghỉ" : "⏳ Chưa điểm danh";
            return `  • ${gm.memberName}: ${label}`;
          })
        );
        lines.push(...statusParts, `  👉 ${publicUrlFor(gid, webBaseUrl)}/attendance`);
      }
      await sendPrivateReply(chatId, truncateTelegram(lines.join("\n")));
      return { ok: true, count: openMatches.length };
    }

    return { ignored: true };
  }
  async function confirm(gid, id, uid) {
    await authorize(gid, uid);
    if (!/^[a-f0-9]{64}$/.test(id)) reject(400, "INVALID_CONNECTION");
    const ref = db.doc(`telegramConnections/${id}`);
    return db.runTransaction(async (tx) => {
      const [attempt, settings, account, group, membership] = await tx.getAll(ref, settingsRef(gid),
        db.doc(`platformAccounts/${uid}`), db.doc(`groups/${gid}`), db.doc(`groupMembers/${gid}_${uid}`));
      const data = attempt.data(), prior = settings.data() || {};
      checkAttempt(data, gid, uid);
      if (account.exists && account.data().status !== "active") reject(403, "GROUP_ACCESS_DENIED");
      if (!group.exists || group.data().status !== "active" || !(group.data().ownerUid === uid || account.data()?.role === "owner" || membership.data()?.role === "manager")) reject(403, "GROUP_ACCESS_DENIED");
      if (data.state === "connected" && prior.chatId === data.chatId) return { ok: true, duplicate: true };
      if (data.state !== "detected" || prior.pendingAttemptId !== id) reject(409, "CONNECTION_NOT_READY");
      const claimRef = db.doc(`telegramDestinations/${data.chatId}`);
      const claim = await tx.get(claimRef);
      const oldClaimRef = prior.chatId && prior.chatId !== data.chatId ? db.doc(`telegramDestinations/${prior.chatId}`) : null;
      const oldClaim = oldClaimRef ? await tx.get(oldClaimRef) : null;
      if (claim.exists && claim.data().groupId !== gid) reject(409, "DESTINATION_ALREADY_CONNECTED");
      if (oldClaim?.data()?.groupId === gid) tx.delete(oldClaimRef);
      tx.set(claimRef, { groupId: gid });
      tx.set(settingsRef(gid), { chatId: data.chatId, chatLabel: data.chatLabel, version: (prior.version || 0) + 1,
        enabled: false, topicId: null, lastTestVersion: null, lastError: null, pendingAttemptId: null, events: prior.events || ["opened", "due", "overdue"] }, { merge: true });
      tx.update(ref, { state: "connected", connectedAt: FieldValue.serverTimestamp() });
      return { ok: true };
    });
  }
  async function disconnect(gid, uid) {
    await authorize(gid, uid);
    await db.runTransaction(async (tx) => {
      const settings = await tx.get(settingsRef(gid));
      const data = settings.data() || {};
      const claimRef = data.chatId ? db.doc(`telegramDestinations/${data.chatId}`) : null;
      const claim = claimRef ? await tx.get(claimRef) : null;
      if (claim?.data()?.groupId === gid) tx.delete(claimRef);
      tx.set(settingsRef(gid), { enabled: false, chatId: null, chatLabel: "", pendingAttemptId: null, lastTestVersion: null, version: (data.version || 0) + 1 }, { merge: true });
    });
    return { ok: true };
  }
  async function save(gid, uid, input) {
    await authorize(gid, uid);
    if (typeof input.enabled !== "boolean" || !Array.isArray(input.events) || input.events.some((event) => !["opened", "due", "overdue"].includes(event)) ||
        (input.topicId != null && (!Number.isSafeInteger(input.topicId) || input.topicId <= 0)) || input.chatId !== undefined) reject(400, "INVALID_TELEGRAM_SETTINGS");
    await db.runTransaction(async (tx) => {
      const data = (await tx.get(settingsRef(gid))).data() || {};
      const topicChanged = (data.topicId || null) !== (input.topicId || null);
      if (input.enabled && (!data.chatId || !client.configured || topicChanged || data.lastTestVersion !== data.version || data.lastError)) reject(409, "SEND_TEST_BEFORE_ENABLING");
      tx.set(settingsRef(gid), { enabled: input.enabled, events: [...new Set(input.events)], topicId: input.topicId || null,
        ...(topicChanged ? { version: (data.version || 0) + 1, lastTestVersion: null } : {}), updatedBy: uid }, { merge: true });
    });
    return { ok: true };
  }
  async function test(gid, uid) {
    await authorize(gid, uid);
    const data = await db.runTransaction(async (tx) => {
      const saved = (await tx.get(settingsRef(gid))).data();
      if (!saved?.chatId) reject(409, "CONNECT_GROUP_FIRST");
      if (saved.lastTestRequestedAt && now().getTime() - saved.lastTestRequestedAt < 30000) reject(429, "TEST_COOLDOWN");
      tx.update(settingsRef(gid), { lastTestRequestedAt: now().getTime() });
      return saved;
    });
    const result = await client.send({ chatId: data.chatId, topicId: data.topicId, text: "Tin nhắn thử: nhóm chia tiền đã kết nối thành công. Không có khoản thu hay thanh toán nào được tạo." });
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(settingsRef(gid))).data();
      if (current?.version === data.version) tx.update(settingsRef(gid), { lastTestAt: FieldValue.serverTimestamp(), lastError: result.ok ? null : result.error, lastTestVersion: result.ok ? data.version : null });
    });
    if (!result.ok) reject(result.retryable ? 503 : 400, result.error);
    return { ok: true };
  }
  async function sampleBill(gid, uid) {
    await authorize(gid, uid);
    const data = await db.runTransaction(async (tx) => {
      const saved = (await tx.get(settingsRef(gid))).data();
      if (!saved?.chatId) reject(409, "CONNECT_GROUP_FIRST");
      return saved;
    });
    const sampleText = `📋 [Mẫu Thử] Netflix Premium — Tháng 11/2026\n⏰ Hạn thanh toán: 05/11/2026\n─────────────────────────\nChi tiết thanh toán:\n• Nguyễn Văn A: 104.000 VND\n  ↳ Kỳ này (11/2026): 52.000 VND\n  ↳ Nợ cũ tháng 10/2026: 52.000 VND\n• Trần Thị B: 52.000 VND\n• Lê Văn C: 52.000 VND\n─────────────────────────\n💰 Còn phải thu: 208.000 VND\n\n📌 Đây là tin nhắn mẫu thử định dạng bill từ hệ thống.`;
    const result = await client.send({ chatId: data.chatId, topicId: data.topicId, text: sampleText });
    if (!result.ok) reject(result.retryable ? 503 : 400, result.error);
    return { ok: true };
  }
  return { settings, create, status, receive, confirm, disconnect, save, test, sampleBill };
}

module.exports = { createTelegramConnections };
