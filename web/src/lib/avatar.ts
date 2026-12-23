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

/**
 * Upload a resized avatar to a fixed path (overwriting previous version)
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
