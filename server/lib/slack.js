// Slack notification helper.
// Posts to a group channel or a configured Incoming Webhook.
// Silent fail when not configured so the app keeps working without Slack.

const axios = require("axios");
const cfg = require("./slackConfig");
const { isMuted } = require("./mute");

const WEBHOOK_URL = process.env.SLACK_WEBHOOK_URL;
const BOT_TOKEN = process.env.SLACK_BOT_TOKEN;
let rawUrl = process.env.SLACK_PUBLIC_WEB_URL || "https://thienbun-payment.web.app/public";
if (rawUrl.endsWith("/")) {
  rawUrl = rawUrl.slice(0, -1);
}
if (!rawUrl.endsWith("/public")) {
  rawUrl = rawUrl + "/public";
}
const PUBLIC_WEB_URL = rawUrl;
const TZ = cfg.TIMEZONE;

const isConfigured = (target) => target?.channelId ? Boolean(BOT_TOKEN) : Boolean(target?.webhookUrl || WEBHOOK_URL);

const formatVnd = (n) => {
  if (typeof n !== "number") return "0";
  return n.toLocaleString("vi-VN");
};

// Coerce Firestore Timestamp / Date / string / millis → Date.
const toDate = (dateLike) => {
  if (!dateLike) return null;
  const d =
    typeof dateLike.toDate === "function" ? dateLike.toDate() : new Date(dateLike);
  return isNaN(d.getTime()) ? null : d;
};

// Extract wall-clock hour & minute as observed in TZ.
// Server runs in UTC, so getHours() returns UTC hour — wrong for our users.
const getTimePartsInTz = (d) => {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return { h, m };
};

const formatMatchDate = (dateLike) => {
  const d = toDate(dateLike);
  if (!d) return "Không rõ";
  const weekday = d
    .toLocaleDateString("vi-VN", { weekday: "long", timeZone: TZ })
    .replace(/^./, (c) => c.toUpperCase());
  const date = d.toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: TZ,
  });
  const { h, m } = getTimePartsInTz(d);
  if (h === 0 && m === 0) return `${weekday} · ${date}`;
  const time = d.toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: TZ,
  });
  return `${weekday} · ${date} · ${time}`;
};

// Date-only label (e.g. "07/06/2026") for FCM bodies & contexts where time isn't relevant.
const formatMatchDateOnly = (dateLike) => {
  const d = toDate(dateLike);
  if (!d) return "Không rõ";
  return d.toLocaleDateString("vi-VN", { timeZone: TZ });
};

const formatTimestamp = (ts) => {
  const d = toDate(ts);
  if (!d) return "";
  return d.toLocaleString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    timeZone: TZ,
  });
};

/**
 * Send raw payload to Slack webhook.
 * @param {object} payload Slack message payload (text or blocks).
 * @returns {Promise<boolean>} true if posted, false if skipped/failed.
 */
const postToSlackDetailed = async (payload, target) => {
  if (isMuted()) { console.log("[muted] slack", payload.text ?? ""); return { ok: true, muted: true }; }
  if (!isConfigured(target)) {
    console.warn(target?.channelId ? "[slack] SLACK_BOT_TOKEN not set — skipping" : "[slack] SLACK_WEBHOOK_URL not set — skipping");
    return { ok: false, error: "not_configured" };
  }
  try {
    if (target?.channelId) {
      const res = await axios.post("https://slack.com/api/chat.postMessage", { ...payload, channel: target.channelId }, {
        headers: { Authorization: `Bearer ${BOT_TOKEN}`, "Content-Type": "application/json; charset=utf-8" }, timeout: 10000,
      });
      if (res.data?.ok === false) {
        console.warn("[slack] chat.postMessage failed:", res.data.error);
        return { ok: false, error: res.data.error };
      }
    } else await axios.post(target?.webhookUrl || WEBHOOK_URL, payload, {
      headers: { "Content-Type": "application/json" }, timeout: 10000,
    });
    return { ok: true };
  } catch (err) {
    console.error("[slack] post failed:", err.message);
    return { ok: false, error: err.message };
  }
};
const postToSlack = async (payload, target) => (await postToSlackDetailed(payload, target)).ok;

/**
 * Quick text message.
 */
const sendText = (text, target) => postToSlack({ text }, target);

/**
 * Build a compact Slack context block for a member with optional 20x20 avatar.
 * Falls back to 👤 emoji when no valid HTTPS avatarUrl is present.
 */
const buildMemberContextBlock = ({ name, avatarUrl, text }) => {
  const hasAvatar = typeof avatarUrl === "string" && avatarUrl.startsWith("https://");
  if (!hasAvatar) {
    return {
      type: "section",
      text: { type: "mrkdwn", text: `👤 ${text}` },
    };
  }
  return {
    type: "context",
    elements: [
      { type: "image", image_url: avatarUrl, alt_text: name || "Member" },
      { type: "mrkdwn", text },
    ],
  };
};

/**
 * Block Kit message with sections + optional CTA button.
 * @param {object} opts
 * @param {string} opts.headerText
 * @param {string} [opts.bodyMarkdown]
 * @param {Array<object>} [opts.extraBlocks] Additional blocks inserted after bodyMarkdown.
 * @param {string} [opts.footerMarkdown] Optional section placed after extraBlocks.
 * @param {Array<{title: string, value: string}>} [opts.fields]
 * @param {{label: string, url: string, style?: 'primary'|'danger'}} [opts.cta]
 * @param {string} [opts.fallbackText] Text shown in notifications.
 */
const sendBlock = (
  { headerText, bodyMarkdown, extraBlocks, footerMarkdown, fields, cta, fallbackText },
  target
) => {
  const blocks = [];

  if (headerText) {
    blocks.push({
      type: "header",
      text: { type: "plain_text", text: headerText, emoji: true },
    });
  }

  if (bodyMarkdown) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: bodyMarkdown },
    });
  }

  if (Array.isArray(extraBlocks) && extraBlocks.length > 0) {
    blocks.push(...extraBlocks);
  }

  if (footerMarkdown) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: footerMarkdown },
    });
  }

  if (fields && fields.length > 0) {
    // Slack section.fields max 10 items
    const safeFields = fields.slice(0, 10).map((f) => ({
      type: "mrkdwn",
      text: `*${f.title}*\n${f.value}`,
    }));
    blocks.push({ type: "section", fields: safeFields });
  }

  if (cta) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: cta.label, emoji: true },
          url: cta.url,
          ...(cta.style ? { style: cta.style } : {}),
        },
      ],
    });
  }

  return postToSlack({
    text: fallbackText || headerText || "Football Notify",
    blocks,
  }, target);
};

module.exports = {
  isConfigured,
  postToSlack,
  postToSlackDetailed,
  sendText,
  sendBlock,
  buildMemberContextBlock,
  formatVnd,
  formatMatchDate,
  formatMatchDateOnly,
  formatTimestamp,
  PUBLIC_WEB_URL,
};
