import { useEffect, useRef } from "react";
import { MemberAvatar } from "@/components/MemberAvatar";
import { cn } from "@/lib/utils";

export type AttendanceTransition =
  | "attend_new"
  | "attend_hero"
  | "comeback"
  | "cancel_attend"
  | "mark_absent";

export interface AttendanceEffectEvent {
  id: number;
  transition: AttendanceTransition;
  memberId: string;
  memberName: string;
  avatarUrl?: string;
  originX: number;
  originY: number;
  stampLabel: string;
}

export const HAPPY_ANIMALS = ["🐶", "🦊", "🦁", "🐰", "🐸", "🦄", "🐯", "🐱"];
export const BREAK_ANIMALS = ["🐧", "🦆", "🦀", "🐹", "🙈", "😿", "🦔"];
export const SLEEPY_ANIMALS = ["🦥", "🐼", "🐨", "🐢", "🐻", "🦉"];

function hashString(input: string): number {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function getMemberAnimal(
  memberId: string,
  mood: "happy" | "break" | "sleepy"
): string {
  const list =
    mood === "happy"
      ? HAPPY_ANIMALS
      : mood === "break"
      ? BREAK_ANIMALS
      : SLEEPY_ANIMALS;
  return list[hashString(memberId) % list.length];
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/* -------------------------------------------------------------------------- */
/*                                 Heart SVGs                                 */
/* -------------------------------------------------------------------------- */

/** Cracked heart (default / not yet checked in): slightly parted halves. */
export function CrackedHeartIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 44"
      fill="none"
      className={cn("w-5 h-5", className)}
      aria-hidden="true"
    >
      {/* Left half */}
      <path
        d="M22.5 39.2L8.4 25.4C2.6 19.6 2.8 10.1 8.8 5.4c4.7-3.7 10.8-2.2 14.3 2.3l-2.4 6.2 4.3 5.1-3.8 6.4 2.4 5.5-1.1 8.3z"
        fill="currentColor"
        fillOpacity="0.22"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinejoin="round"
        transform="translate(-1.2, 0) rotate(-3 15 22)"
      />
      {/* Right half */}
      <path
        d="M25.5 39.2l14.1-13.8c5.8-5.8 5.6-15.3-.4-20-4.7-3.7-10.8-2.2-14.3 2.3l2.4 6.2-4.3 5.1 3.8 6.4-2.4 5.5 1.1 8.3z"
        fill="currentColor"
        fillOpacity="0.16"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinejoin="round"
        transform="translate(1.2, 0) rotate(3 33 22)"
      />
    </svg>
  );
}

/** Broken split heart (absent): separated, tilted, muted halves. */
export function BrokenHeartIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 54 44"
      fill="none"
      className={cn("w-5 h-5", className)}
      aria-hidden="true"
    >
      {/* Left half tilted away */}
      <path
        d="M24 38.5L10.4 25.1C4.9 19.6 5.1 10.5 10.8 6c4.5-3.5 10.4-2 13.7 2.4l-2.3 5.9 4 4.8-3.6 6.2 2.2 5.2-1 8z"
        fill="currentColor"
        fillOpacity="0.45"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
        transform="translate(-3.5, 1.5) rotate(-12 16 24)"
      />
      {/* Right half tilted away */}
      <path
        d="M30 38.5l13.6-13.4c5.5-5.5 5.3-14.6-.4-19.1-4.5-3.5-10.4-2-13.7 2.4l2.3 5.9-4 4.8 3.6 6.2-2.2 5.2 1 8z"
        fill="currentColor"
        fillOpacity="0.35"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
        transform="translate(3.5, 2) rotate(13 38 24)"
      />
    </svg>
  );
}

/** Full glowing heart (attending). */
export function GlowingHeartIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 44"
      fill="none"
      className={cn("w-5 h-5", className)}
      aria-hidden="true"
    >
      <path
        d="M24 40.5S5.5 29.2 5.5 14.9C5.5 8.6 10.4 3.8 16.4 3.8c3.3 0 6.1 1.6 7.6 4.1 1.5-2.5 4.3-4.1 7.6-4.1 6 0 10.9 4.8 10.9 11.1C42.5 29.2 24 40.5 24 40.5z"
        fill="currentColor"
      />
      <path
        d="M14.5 10.5c-2 .8-3.4 2.7-3.6 4.9"
        stroke="#fff"
        strokeOpacity="0.7"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Subtle large watermark behind each attendance card. */
export function HeartWatermark({
  status,
  className,
}: {
  status: "attending" | "not_attending" | "neutral";
  className?: string;
}) {
  if (status === "attending") {
    return (
      <GlowingHeartIcon
        className={cn(
          "pointer-events-none select-none w-28 h-28 text-emerald-500/[0.09] dark:text-emerald-400/[0.11] -rotate-12",
          className
        )}
      />
    );
  }
  if (status === "not_attending") {
    return (
      <BrokenHeartIcon
        className={cn(
          "pointer-events-none select-none w-28 h-28 text-slate-500/[0.14] dark:text-slate-300/[0.10] rotate-6",
          className
        )}
      />
    );
  }
  return (
    <CrackedHeartIcon
      className={cn(
        "pointer-events-none select-none w-24 h-24 text-rose-400/[0.13] dark:text-rose-300/[0.10] -rotate-6",
        className
      )}
    />
  );
}

/* -------------------------------------------------------------------------- */
/*                               Canvas Particles                             */
/* -------------------------------------------------------------------------- */

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  gravity: number;
  alpha: number;
  decay: number;
  size: number;
  rotation: number;
  rotationSpeed: number;
  color: string;
  kind: "confetti" | "heart" | "sparkle" | "shard" | "drop" | "emoji";
  emoji?: string;
}

function drawHeartPath(ctx: CanvasRenderingContext2D, size: number) {
  ctx.beginPath();
  const s = size;
  ctx.moveTo(0, s * 0.35);
  ctx.bezierCurveTo(0, -s * 0.15, -s * 0.7, -s * 0.15, -s * 0.7, s * 0.3);
  ctx.bezierCurveTo(-s * 0.7, s * 0.75, 0, s * 1.05, 0, s * 1.25);
  ctx.bezierCurveTo(0, s * 1.05, s * 0.7, s * 0.75, s * 0.7, s * 0.3);
  ctx.bezierCurveTo(s * 0.7, -s * 0.15, 0, -s * 0.15, 0, s * 0.35);
  ctx.closePath();
}

export function AttendanceBurst({
  event,
}: {
  event: AttendanceEffectEvent | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!event || prefersReducedMotion()) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const isPositive =
      event.transition === "attend_new" ||
      event.transition === "attend_hero" ||
      event.transition === "comeback";
    const isCancel = event.transition === "cancel_attend";

    const originX =
      event.transition === "attend_new" ||
      event.transition === "comeback" ||
      event.transition === "cancel_attend"
        ? width / 2
        : event.originX || width / 2;
    const originY =
      event.transition === "attend_new" ||
      event.transition === "comeback" ||
      event.transition === "cancel_attend"
        ? height / 2
        : event.originY || height / 2;

    const happyColors = [
      "#EC4899",
      "#F43F5E",
      "#10B981",
      "#34D399",
      "#FBBF24",
      "#F59E0B",
      "#A78BFA",
    ];
    const sadColors = ["#64748B", "#94A3B8", "#475569", "#CBD5E1", "#6B7280"];
    const particles: Particle[] = [];

    if (isPositive) {
      const count = event.transition === "comeback" ? 68 : event.transition === "attend_new" ? 56 : 38;
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 3.5 + Math.random() * 8.5;
        const roll = Math.random();
        const kind: Particle["kind"] =
          roll < 0.35 ? "heart" : roll < 0.55 ? "sparkle" : "confetti";
        particles.push({
          x: originX + (Math.random() - 0.5) * 40,
          y: originY + (Math.random() - 0.5) * 30,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - (3.5 + Math.random() * 4.2),
          gravity: 0.16,
          alpha: 1,
          decay: 0.006 + Math.random() * 0.005,
          size: kind === "heart" ? 7 + Math.random() * 6 : 5 + Math.random() * 5,
          rotation: Math.random() * Math.PI * 2,
          rotationSpeed: (Math.random() - 0.5) * 0.16,
          color: happyColors[Math.floor(Math.random() * happyColors.length)],
          kind,
        });
      }
      // Floating happy animal emojis
      const emojiPool = [
        getMemberAnimal(event.memberId, "happy"),
        ...HAPPY_ANIMALS,
      ];
      const animalCount = event.transition === "attend_hero" ? 5 : 8;
      for (let i = 0; i < animalCount; i++) {
        const spread = (i / Math.max(animalCount - 1, 1) - 0.5) * Math.PI * 1.3;
        const speed = 4.2 + Math.random() * 3.8;
        particles.push({
          x: originX + (Math.random() - 0.5) * 50,
          y: originY - 10 + (Math.random() - 0.5) * 20,
          vx: Math.sin(spread) * speed * 1.3,
          vy: -Math.abs(Math.cos(spread)) * speed - 2.5,
          gravity: 0.11,
          alpha: 1,
          decay: 0.005 + Math.random() * 0.0025,
          size: 24 + Math.random() * 10,
          rotation: (Math.random() - 0.5) * 0.35,
          rotationSpeed: (Math.random() - 0.5) * 0.04,
          color: "#000",
          kind: "emoji",
          emoji: emojiPool[i % emojiPool.length],
        });
      }
    } else {
      // Cancel attend (more dramatic) or mark absent (gentle gloomy)
      const count = isCancel ? 38 : 20;
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = isCancel ? 2.5 + Math.random() * 6 : 1.2 + Math.random() * 2.8;
        particles.push({
          x: originX + (Math.random() - 0.5) * 40,
          y: originY + (Math.random() - 0.5) * 20,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - (isCancel ? 2.5 : 0.8),
          gravity: isCancel ? 0.24 : 0.14,
          alpha: 0.95,
          decay: isCancel ? 0.0075 + Math.random() * 0.004 : 0.012 + Math.random() * 0.006,
          size: 6 + Math.random() * 6,
          rotation: Math.random() * Math.PI * 2,
          rotationSpeed: (Math.random() - 0.5) * 0.2,
          color: sadColors[Math.floor(Math.random() * sadColors.length)],
          kind: isCancel ? "shard" : "drop",
        });
      }
      const animalPool = isCancel
        ? [getMemberAnimal(event.memberId, "break"), ...BREAK_ANIMALS]
        : [getMemberAnimal(event.memberId, "sleepy"), ...SLEEPY_ANIMALS];
      const extraEmojis = isCancel ? ["💔", "💨", "🌧️"] : ["💤", "☁️", "💧"];
      const totalEmojis = isCancel ? 8 : 5;
      for (let i = 0; i < totalEmojis; i++) {
        const spread = (i / Math.max(totalEmojis - 1, 1) - 0.5) * Math.PI * 1.25;
        particles.push({
          x: originX + (Math.random() - 0.5) * 50,
          y: originY - 12 + (Math.random() - 0.5) * 20,
          vx: Math.sin(spread) * (isCancel ? 4.4 : 2.6),
          vy: -2.5 - Math.random() * (isCancel ? 3.5 : 1.5),
          gravity: isCancel ? 0.18 : 0.09,
          alpha: 1,
          decay: isCancel ? 0.006 + Math.random() * 0.0025 : 0.009 + Math.random() * 0.003,
          size: isCancel ? 24 + Math.random() * 8 : 22 + Math.random() * 6,
          rotation: (Math.random() - 0.5) * 0.4,
          rotationSpeed: (Math.random() - 0.5) * (isCancel ? 0.08 : 0.03),
          color: "#000",
          kind: "emoji",
          emoji: i % 3 === 2 ? extraEmojis[i % extraEmojis.length] : animalPool[i % animalPool.length],
        });
      }
    }

    let rafId = 0;
    const tick = () => {
      ctx.clearRect(0, 0, width, height);
      let alive = 0;

      for (const p of particles) {
        if (p.alpha <= 0.02) continue;
        alive++;
        p.x += p.vx;
        p.y += p.vy;
        p.vy += p.gravity;
        p.vx *= 0.985;
        p.rotation += p.rotationSpeed;
        p.alpha -= p.decay;

        ctx.save();
        ctx.globalAlpha = Math.max(0, p.alpha);
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);

        if (p.kind === "emoji" && p.emoji) {
          ctx.font = `${Math.round(p.size)}px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(p.emoji, 0, 0);
        } else if (p.kind === "heart") {
          ctx.fillStyle = p.color;
          drawHeartPath(ctx, p.size);
          ctx.fill();
        } else if (p.kind === "sparkle") {
          ctx.fillStyle = p.color;
          ctx.beginPath();
          for (let j = 0; j < 4; j++) {
            const a = (j * Math.PI) / 2;
            ctx.lineTo(Math.cos(a) * p.size, Math.sin(a) * p.size);
            ctx.lineTo(
              Math.cos(a + Math.PI / 4) * (p.size * 0.28),
              Math.sin(a + Math.PI / 4) * (p.size * 0.28)
            );
          }
          ctx.closePath();
          ctx.fill();
        } else if (p.kind === "shard") {
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.moveTo(0, -p.size);
          ctx.lineTo(p.size * 0.65, p.size * 0.2);
          ctx.lineTo(-p.size * 0.45, p.size * 0.85);
          ctx.closePath();
          ctx.fill();
        } else if (p.kind === "drop") {
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size * 0.36, p.size * 0.68, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = p.color;
          ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
        }
        ctx.restore();
      }

      if (alive > 0) {
        rafId = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, width, height);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      ctx.clearRect(0, 0, width, height);
    };
  }, [event]);

  if (!event) return null;

  return (
    <canvas
      ref={canvasRef}
      className="fixed inset-0 z-[70] pointer-events-none"
      aria-hidden="true"
    />
  );
}

/* -------------------------------------------------------------------------- */
/*                     Center Zoom / Join / Split Overlay                     */
/* -------------------------------------------------------------------------- */

function OverlayMemberCardBody({
  name,
  avatarUrl,
  animal,
  tone,
}: {
  name: string;
  avatarUrl?: string;
  animal: string;
  tone: "happy" | "broken";
}) {
  return (
    <div
      className={cn(
        "relative w-[270px] sm:w-[310px] rounded-2xl border-2 p-6 flex flex-col items-center text-center shadow-2xl overflow-hidden",
        tone === "happy"
          ? "bg-gradient-to-br from-emerald-50 via-white to-pink-50 dark:from-emerald-950/95 dark:via-background dark:to-pink-950/90 border-emerald-400"
          : "bg-gradient-to-br from-slate-200 via-slate-100 to-slate-300 dark:from-slate-800 dark:via-slate-900 dark:to-slate-800 border-slate-400 grayscale"
      )}
    >
      <div className="relative mb-3">
        <MemberAvatar
          name={name}
          avatarUrl={avatarUrl}
          size="xl"
          className={cn(
            "h-20 w-20 ring-4 shadow-md",
            tone === "happy" ? "ring-emerald-400/70" : "ring-slate-400/70"
          )}
        />
        <span
          className="absolute -bottom-1 -right-2 text-2xl leading-none drop-shadow-sm"
          aria-hidden="true"
        >
          {animal}
        </span>
      </div>
      <p className="font-black text-xl tracking-tight text-foreground truncate max-w-full">
        {name}
      </p>
      <div className="h-10 mt-1" />
    </div>
  );
}

export function AttendanceOverlay({
  event,
  onDismiss,
}: {
  event: AttendanceEffectEvent | null;
  onDismiss: () => void;
}) {
  const showOverlay =
    event &&
    !prefersReducedMotion() &&
    (event.transition === "attend_new" ||
      event.transition === "comeback" ||
      event.transition === "cancel_attend");

  useEffect(() => {
    if (!showOverlay || !event) return;
    const duration = event.transition === "cancel_attend" ? 2800 : 3000;
    const timer = window.setTimeout(onDismiss, duration);
    return () => window.clearTimeout(timer);
  }, [showOverlay, event, onDismiss]);

  if (!showOverlay || !event) return null;

  const isCancel = event.transition === "cancel_attend";
  const isComeback = event.transition === "comeback";
  const happyAnimal = getMemberAnimal(event.memberId, "happy");
  const breakAnimal = getMemberAnimal(event.memberId, "break");

  return (
    <div
      className={cn(
        "fixed inset-0 z-[60] flex items-center justify-center p-4 cursor-pointer select-none",
        isCancel
          ? "bg-slate-950/35 backdrop-blur-[2px] att-fade-in"
          : "bg-black/25 backdrop-blur-[2px] att-fade-in"
      )}
      onClick={onDismiss}
      role="status"
      aria-live="polite"
    >
      {isCancel ? (
        <div className="relative flex flex-col items-center">
          {/* Card split into left & right halves */}
          <div className="relative w-[270px] sm:w-[310px] h-[196px]">
            <div
              className="absolute inset-0 att-split-left"
              style={{ clipPath: "inset(0 50% 0 0)" }}
            >
              <OverlayMemberCardBody
                name={event.memberName}
                avatarUrl={event.avatarUrl}
                animal={breakAnimal}
                tone="broken"
              />
            </div>
            <div
              className="absolute inset-0 att-split-right"
              style={{ clipPath: "inset(0 0 0 50%)" }}
            >
              <OverlayMemberCardBody
                name={event.memberName}
                avatarUrl={event.avatarUrl}
                animal={breakAnimal}
                tone="broken"
              />
            </div>
            {/* Lightning crack flash along the seam */}
            <svg
              viewBox="0 0 40 200"
              className="absolute left-1/2 top-0 -translate-x-1/2 h-full w-10 att-crack-flash pointer-events-none"
              aria-hidden="true"
            >
              <path
                d="M20 0 L12 42 L28 78 L10 122 L26 158 L18 200"
                fill="none"
                stroke="#F8FAFC"
                strokeWidth="4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {/* Broken heart center */}
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <BrokenHeartIcon className="w-16 h-16 text-slate-600 drop-shadow-lg att-pop-in" />
            </div>
          </div>

          <div className="mt-4 px-5 py-1.5 rounded-full bg-slate-800/95 text-slate-100 font-black tracking-wider text-sm shadow-xl border border-slate-500/60 att-pop-in">
            {breakAnimal} {event.stampLabel}
          </div>
        </div>
      ) : (
        <div className="relative flex flex-col items-center">
          {/* Expanding glow halo */}
          <div
            className={cn(
              "absolute inset-0 rounded-full blur-2xl opacity-70 pointer-events-none att-ring-pulse",
              isComeback
                ? "bg-gradient-to-tr from-amber-300 via-pink-400 to-emerald-300"
                : "bg-gradient-to-tr from-emerald-300 via-pink-300 to-rose-400"
            )}
          />

          <div className="relative att-bounce-joy">
            <OverlayMemberCardBody
              name={event.memberName}
              avatarUrl={event.avatarUrl}
              animal={happyAnimal}
              tone="happy"
            />

            {/* Two cracked halves magnetically joining into a glowing heart */}
            <div className="absolute left-1/2 -top-8 -translate-x-1/2 w-20 h-16 flex items-center justify-center pointer-events-none">
              <svg
                viewBox="0 0 48 44"
                className="absolute w-14 h-14 text-rose-500 att-heart-left-join drop-shadow-md"
                aria-hidden="true"
              >
                <path
                  d="M24 40.5S5.5 29.2 5.5 14.9C5.5 8.6 10.4 3.8 16.4 3.8c3.3 0 6.1 1.6 7.6 4.1V40.5z"
                  fill="currentColor"
                />
              </svg>
              <svg
                viewBox="0 0 48 44"
                className="absolute w-14 h-14 text-pink-500 att-heart-right-join drop-shadow-md"
                aria-hidden="true"
              >
                <path
                  d="M24 7.9c1.5-2.5 4.3-4.1 7.6-4.1 6 0 10.9 4.8 10.9 11.1C42.5 29.2 24 40.5 24 40.5V7.9z"
                  fill="currentColor"
                />
              </svg>
              <GlowingHeartIcon className="absolute w-16 h-16 text-rose-500 att-heart-flash drop-shadow-[0_0_18px_rgba(244,63,94,0.8)]" />
            </div>

            {/* Stamp badge inside bottom of card */}
            <div
              className={cn(
                "absolute bottom-4 left-1/2 -translate-x-1/2 whitespace-nowrap px-4 py-1 rounded-full text-xs font-black tracking-wider text-white shadow-lg att-stamp-in",
                isComeback
                  ? "bg-gradient-to-r from-amber-500 via-pink-500 to-emerald-500"
                  : "bg-gradient-to-r from-emerald-500 to-pink-500"
              )}
            >
              {event.stampLabel}
            </div>
          </div>

          {/* Floating cheerful animals around card */}
          <span
            className="absolute -left-8 top-4 text-3xl att-animal-pop pointer-events-none"
            style={{ animationDelay: "80ms" }}
            aria-hidden="true"
          >
            {happyAnimal}
          </span>
          <span
            className="absolute -right-8 top-10 text-3xl att-animal-pop pointer-events-none"
            style={{ animationDelay: "160ms" }}
            aria-hidden="true"
          >
            ✨
          </span>
        </div>
      )}
    </div>
  );
}
