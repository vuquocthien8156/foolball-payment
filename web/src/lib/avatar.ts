import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { storage } from "@/lib/firebase";

const AVATAR_SIZE = 256;
const AVATAR_QUALITY = 0.8;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

/**
 * Center-crop an image file to 1:1 square, resize to 256x256,
 * and compress as WebP (with JPEG fallback) to minimize storage size.
 */
export async function processAvatarFile(
  file: File
): Promise<{ blob: Blob; contentType: string }> {
  if (!file.type.startsWith("image/")) {
    throw new Error("File must be an image");
  }

  const img = await loadImage(file);
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const side = Math.min(srcW, srcH);
  const sx = Math.floor((srcW - side) / 2);
  const sy = Math.floor((srcH - side) / 2);

  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context unavailable");
  }

  ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);

  let blob = await canvasToBlob(canvas, "image/webp", AVATAR_QUALITY);
  let contentType = "image/webp";

  if (!blob || blob.type !== "image/webp") {
    blob = await canvasToBlob(canvas, "image/jpeg", AVATAR_QUALITY);
    contentType = "image/jpeg";
  }

  if (!blob) {
    throw new Error("Failed to encode avatar image");
  }

  return { blob, contentType };
}

const FUN_AVATAR_EMOJIS = [
  "🤡", "🗿", "🤪", "🥴", "🥸", "👹",
  "👺", "👽", "💩", "👻", "💀", "😈",
  "🤑", "🤓", "🫠", "🫡", "🦍", "🦐",
  "🦑", "🐓", "🐷", "🐸", "🍌", "🌶️",
  "🧄", "🥔", "🪿", "🦝",
] as const;

const FUN_AVATAR_BG_HEX = [
  "ffd5dc", "ffdfbf", "c0aede", "b6e3f4",
  "d1d4f9", "bbf7d0", "fef08a", "fecdd3",
  "e9d5ff", "bae6fd", "fed7aa", "f5d0fe",
] as const;

const FUN_AVATAR_GRADIENTS = [
  "bg-gradient-to-br from-rose-400 to-orange-300",
  "bg-gradient-to-br from-emerald-400 to-teal-300",
  "bg-gradient-to-br from-sky-400 to-indigo-400",
  "bg-gradient-to-br from-amber-400 to-yellow-300",
  "bg-gradient-to-br from-violet-400 to-fuchsia-400",
  "bg-gradient-to-br from-cyan-400 to-blue-400",
  "bg-gradient-to-br from-pink-400 to-rose-400",
  "bg-gradient-to-br from-lime-400 to-emerald-400",
  "bg-gradient-to-br from-orange-400 to-amber-300",
  "bg-gradient-to-br from-indigo-400 to-purple-400",
  "bg-gradient-to-br from-teal-400 to-cyan-300",
  "bg-gradient-to-br from-fuchsia-400 to-pink-300",
] as const;

function hashString(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Pick a deterministic, hilariously goofy avatar for members without an uploaded photo.
 * Uses DiceBear v9 "croodles" hand-drawn chaotic doodle SVGs with instant meme emoji fallback.
 */
export function getFunAvatar(seed: string): { emoji: string; gradient: string; url: string } {
  const normalized = (seed || "?").trim().toLowerCase() || "?";
  const h = hashString(normalized);
  const bg = FUN_AVATAR_BG_HEX[(h >>> 5) % FUN_AVATAR_BG_HEX.length];
  const url = `https://api.dicebear.com/9.x/croodles/svg?seed=${encodeURIComponent(normalized)}&backgroundColor=${bg}&scale=110`;
  return {
    emoji: FUN_AVATAR_EMOJIS[h % FUN_AVATAR_EMOJIS.length],
    gradient: FUN_AVATAR_GRADIENTS[(h >>> 5) % FUN_AVATAR_GRADIENTS.length],
    url,
  };
}

/**
 * Resolve a member's effective avatar URL:
 * prefer the group-specific member avatar, falling back to the linked account avatar.
 */
export function resolveMemberAvatarUrl(member?: {
  avatarUrl?: string | null;
  accountAvatarUrl?: string | null;
} | null): string | undefined {
  if (!member) return undefined;
  return member.avatarUrl || member.accountAvatarUrl || undefined;
}

/**
 * Upload a resized member avatar to a fixed path (overwriting previous version)
 * and return a cache-busted download URL.
 */
export async function uploadMemberAvatar(
  groupId: string,
  memberId: string,
  file: File
): Promise<string> {
  const { blob, contentType } = await processAvatarFile(file);
  const avatarRef = ref(storage, `groups/${groupId}/avatars/${memberId}`);

  await uploadBytes(avatarRef, blob, {
    contentType,
    cacheControl: "public, max-age=31536000",
  });

  const url = await getDownloadURL(avatarRef);
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}v=${Date.now()}`;
}

/**
 * Upload a resized global account avatar to a fixed path (overwriting previous version)
 * and return a cache-busted download URL.
 */
export async function uploadAccountAvatar(
  uid: string,
  file: File
): Promise<string> {
  const { blob, contentType } = await processAvatarFile(file);
  const avatarRef = ref(storage, `accounts/${uid}/avatar`);

  await uploadBytes(avatarRef, blob, {
    contentType,
    cacheControl: "public, max-age=31536000",
  });

  const url = await getDownloadURL(avatarRef);
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}v=${Date.now()}`;
}
