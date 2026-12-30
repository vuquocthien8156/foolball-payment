const express = require("express");
const { randomBytes, createHash } = require("node:crypto");
const { createAuthMiddleware } = require("./auth");
const { createTelegramClient } = require("./telegram");
const { groupIdOf, groupKindOf, isValidGroupId } = require("./groups");
const { MEMBER_SUBS_COLLECTION, subDocId } = require("./memberNotifier");

const MEMBER_LINKS_COLLECTION = "memberNotificationLinks";
const MEMBER_CHATS_COLLECTION = "memberNotificationChats";
const SUPPORTED_CHANNELS = ["telegram"];
const LINK_TTL_MS = 10 * 60 * 1000;
const MAX_MEMBERS_PER_LINK = 20;

const hash = (value) => createHash("sha256").update(value).digest("hex");
const validId = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 128 && value !== "." && value !== ".." && !value.includes("/");
const reject = (status, message) => {
  throw Object.assign(new Error(message), { status });
};

function sanitizeChannelStatus(channelData, { includeLinkedAt = false } = {}) {
  const linked = Boolean(channelData?.chatId);
  const enabled = Boolean(linked && channelData?.enabled !== false);
  const base = {
    linked,
    enabled,
    lastError: channelData?.lastError || null,
  };
  if (includeLinkedAt) {
    base.linkedAt = channelData?.linkedAt?.seconds ? { seconds: channelData.linkedAt.seconds } : null;
  }
  return base;
}

function sanitizeSub(data, { includeLinkedAt = false } = {}) {
  const channels = {};
  for (const ch of SUPPORTED_CHANNELS) {
    channels[ch] = sanitizeChannelStatus(data?.[ch], { includeLinkedAt });
  }
  return {
    events: {
      debt: data?.events?.debt !== false,
      match: data?.events?.match !== false,
    },
    channels,
  };
}

function createMemberNotifyRouter({
  db,
  auth,
  FieldValue,
  env = process.env,
  clientFactory = createTelegramClient,
  now = () => new Date(),
}) {
  const router = express.Router();
  const { requireUser, requireGroupRole } = createAuthMiddleware({ db, auth });
  const getClient = () => clientFactory({ token: env.TELEGRAM_BOT_TOKEN });

  const route = (handler) => async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (error) {
      if (!error.status) console.error("Member notify operation failed", error);
      res.status(error.status || 500).json(
        error.payload || { error: error.status ? error.message : "INTERNAL_ERROR" }
      );
    }
  };

  async function assertActiveSportsGroup(groupId) {
    if (!isValidGroupId(groupId)) reject(400, "INVALID_GROUP");
    const groupSnap = await db.doc(`groups/${groupId}`).get();
    if (!groupSnap.exists) reject(404, "GROUP_NOT_FOUND");
    const data = groupSnap.data();
    if (data.status !== "active") reject(403, "GROUP_INACTIVE");
    if (groupKindOf(data) !== "sports") reject(400, "SPORTS_NOT_SUPPORTED");
    return data;
  }

  // Public: create a one-time deep link for one or more members to self-register.
  // Anti-spoofing: blocks overwriting any already-linked member (409 ALREADY_LINKED).
  router.post(
    "/public/:groupId/notifications/link",
    route(async (req) => {
      const groupId = req.params.groupId;
      const { memberId, memberIds: rawMemberIds, channel = "telegram" } = req.body || {};
      if (!SUPPORTED_CHANNELS.includes(channel)) reject(400, "UNSUPPORTED_CHANNEL");

      let requestedIds;
      if (Array.isArray(rawMemberIds)) {
        requestedIds = rawMemberIds;
      } else if (rawMemberIds !== undefined) {
        reject(400, "INVALID_MEMBER");
      } else {
        requestedIds = [memberId];
      }

      if (requestedIds.length === 0 || requestedIds.some((id) => !validId(id))) {
        reject(400, "INVALID_MEMBER");
      }
      const memberIds = [...new Set(requestedIds)];
      if (memberIds.length > MAX_MEMBERS_PER_LINK) {
        reject(400, "TOO_MANY_MEMBERS");
      }

      await assertActiveSportsGroup(groupId);

      const memberSnaps = await Promise.all(memberIds.map((id) => db.doc(`members/${id}`).get()));
      for (const memberSnap of memberSnaps) {
        if (!memberSnap.exists) reject(404, "MEMBER_NOT_FOUND");
        const memberData = memberSnap.data();
        if (groupIdOf(memberData) !== groupId || memberData.isOpponent) reject(404, "MEMBER_NOT_FOUND");
      }

      const subSnaps = await Promise.all(
        memberIds.map((id) => db.doc(`${MEMBER_SUBS_COLLECTION}/${subDocId(groupId, id)}`).get())
      );
      const alreadyLinkedMemberIds = memberIds.filter(
        (_id, idx) => subSnaps[idx].exists && Boolean(subSnaps[idx].data()?.[channel]?.chatId)
      );
      if (alreadyLinkedMemberIds.length > 0) {
        const err = Object.assign(new Error("ALREADY_LINKED"), {
          status: 409,
          payload: { error: "ALREADY_LINKED", alreadyLinkedMemberIds },
        });
        throw err;
      }

      const client = getClient();
      if (!client.configured) reject(503, "BOT_NOT_CONFIGURED");
      const bot = await client.call("getMe");
      if (!bot.ok || !bot.result?.username) reject(503, bot.error || "BOT_UNAVAILABLE");

      const token = randomBytes(24).toString("base64url");
      const linkId = hash(token);
      const expiresAt = now().getTime() + LINK_TTL_MS;

      await db.doc(`${MEMBER_LINKS_COLLECTION}/${linkId}`).set({
        groupId,
        memberId: memberIds[0],
        memberIds,
        channel,
        state: "waiting",
        expiresAt,
        createdAt: FieldValue.serverTimestamp(),
      });

      return {
        url: `https://t.me/${bot.result.username}?start=mem_${token}`,
        expiresAt,
        memberIds,
      };
    })
  );

  // Public: group-wide linked/enabled flags only (never exposes chatId or linkedAt).
  router.get(
    "/public/:groupId/notifications-summary",
    route(async (req) => {
      const groupId = req.params.groupId;
      await assertActiveSportsGroup(groupId);

      const snap = await db.collection(MEMBER_SUBS_COLLECTION).where("groupId", "==", groupId).get();
      const items = snap.docs.map((docSnap) => {
        const data = docSnap.data() || {};
        const tg = sanitizeChannelStatus(data.telegram, { includeLinkedAt: false });
        return {
          memberId: data.memberId,
          linked: tg.linked,
          enabled: tg.enabled,
        };
      });
      return { items };
    })
  );

  // Public: status only (never exposes chatId).
  router.get(
    "/public/:groupId/notifications/:memberId",
    route(async (req) => {
      const { groupId, memberId } = req.params;
      if (!validId(memberId)) reject(400, "INVALID_MEMBER");
      await assertActiveSportsGroup(groupId);

      const memberSnap = await db.doc(`members/${memberId}`).get();
      if (!memberSnap.exists || groupIdOf(memberSnap.data()) !== groupId) reject(404, "MEMBER_NOT_FOUND");

      const subSnap = await db.doc(`${MEMBER_SUBS_COLLECTION}/${subDocId(groupId, memberId)}`).get();
      return sanitizeSub(subSnap.exists ? subSnap.data() : null, { includeLinkedAt: false });
    })
  );

  // Manager/Owner: list notification statuses for all subscribed members in a group (never exposes chatId).
  router.get(
    "/groups/:groupId/member-notifications",
    requireUser,
    requireGroupRole({ manager: true }),
    route(async (req) => {
      const groupId = req.params.groupId;
      await assertActiveSportsGroup(groupId);

      const snap = await db.collection(MEMBER_SUBS_COLLECTION).where("groupId", "==", groupId).get();
      const items = snap.docs.map((docSnap) => {
        const data = docSnap.data() || {};
        return {
          memberId: data.memberId,
          ...sanitizeSub(data, { includeLinkedAt: true }),
        };
      });
      return { items };
    })
  );

  // Manager/Owner: unlink a member's channel so they can re-link later.
  router.delete(
    "/groups/:groupId/members/:memberId/notifications/:channel",
    requireUser,
    requireGroupRole({ manager: true }),
    route(async (req) => {
      const { groupId, memberId, channel } = req.params;
      if (!validId(memberId)) reject(400, "INVALID_MEMBER");
      if (!SUPPORTED_CHANNELS.includes(channel)) reject(400, "UNSUPPORTED_CHANNEL");
      await assertActiveSportsGroup(groupId);

      const key = subDocId(groupId, memberId);
      const subRef = db.doc(`${MEMBER_SUBS_COLLECTION}/${key}`);

      await db.runTransaction(async (tx) => {
        const subSnap = await tx.get(subRef);
        if (!subSnap.exists) return;
        const chatId = subSnap.data()?.[channel]?.chatId;
        const chatRef = chatId ? db.doc(`${MEMBER_CHATS_COLLECTION}/${channel}_${chatId}`) : null;
        const chatSnap = chatRef ? await tx.get(chatRef) : null;

        if (chatRef && chatSnap?.exists) {
          const existingMembers = { ...(chatSnap.data()?.members || {}) };
          delete existingMembers[key];
          if (Object.keys(existingMembers).length === 0) {
            tx.delete(chatRef);
          } else {
            tx.update(chatRef, { members: existingMembers, updatedAt: FieldValue.serverTimestamp() });
          }
        }

        tx.update(subRef, {
          [channel]: { chatId: null, linkedAt: null, enabled: false, lastError: null },
          updatedAt: FieldValue.serverTimestamp(),
        });
      });

      return { ok: true };
    })
  );

  return router;
}

module.exports = {
  createMemberNotifyRouter,
  MEMBER_LINKS_COLLECTION,
  MEMBER_CHATS_COLLECTION,
  SUPPORTED_CHANNELS,
  LINK_TTL_MS,
  MAX_MEMBERS_PER_LINK,
};
