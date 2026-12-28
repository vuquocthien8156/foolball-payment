import React from "react";
import { groupKindOf } from "@/lib/groups";

interface SportBackdropProps {
  group?: { id?: string; sport?: string; kind?: string } | null;
  isDarkShell?: boolean;
}

/**
 * Lightweight inline SVG court-line backdrop per group sport/kind.
 * Zero network requests, adapts automatically to Light and Dark mode.
 * Skips pickleball (uses clean default theme).
 */
export const SportBackdrop: React.FC<SportBackdropProps> = ({
  group,
  isDarkShell = false,
}) => {
  const kind = groupKindOf(group);
  const sport = group?.sport;

  const isFootball = kind === "sports" && (sport === "football" || !sport);
  const isBadminton = kind === "sports" && sport === "badminton";
  const isSharedBills = kind === "shared_bills";

  // Ambient floodlight glow color (very soft so readability stays crisp)
  const glowStyle: React.CSSProperties = isFootball
    ? {
        background:
          "radial-gradient(ellipse 65% 42% at 50% -6%, hsl(142 70% 45% / 0.14), transparent 72%)",
      }
    : isBadminton
      ? {
          background:
            "radial-gradient(ellipse 65% 42% at 50% -6%, hsl(199 89% 48% / 0.14), transparent 72%)",
        }
      : {
          background:
            "radial-gradient(ellipse 65% 42% at 50% -6%, hsl(335 90% 60% / 0.12), transparent 72%)",
        };

  const watermarkEmoji = isFootball
    ? "⚽"
    : isBadminton
      ? "🏸"
      : isSharedBills
        ? "🧾"
        : "🏆";

  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none fixed inset-0 z-0 overflow-hidden select-none ${
        isDarkShell ? "opacity-80" : ""
      }`}
    >
      {/* Top ambient stadium/brand glow */}
      <div className="absolute inset-0" style={glowStyle} />

      {/* Football pitch lines */}
      {isFootball && (
        <svg
          className="absolute inset-0 h-full w-full text-emerald-700/[0.06] dark:text-emerald-400/[0.07]"
          viewBox="0 0 800 1000"
          preserveAspectRatio="xMidYMin slice"
          fill="none"
        >
          <rect x="40" y="20" width="720" height="960" rx="12" stroke="currentColor" strokeWidth="2.5" />
          <line x1="40" y1="500" x2="760" y2="500" stroke="currentColor" strokeWidth="2.5" />
          <circle cx="400" cy="500" r="95" stroke="currentColor" strokeWidth="2.5" />
          <circle cx="400" cy="500" r="5" fill="currentColor" />
          {/* Top penalty box */}
          <rect x="200" y="20" width="400" height="150" stroke="currentColor" strokeWidth="2.5" />
          <rect x="300" y="20" width="200" height="58" stroke="currentColor" strokeWidth="2" />
          <path d="M320 170 A90 90 0 0 0 480 170" stroke="currentColor" strokeWidth="2.5" />
          {/* Bottom penalty box */}
          <rect x="200" y="830" width="400" height="150" stroke="currentColor" strokeWidth="2.5" />
          <rect x="300" y="922" width="200" height="58" stroke="currentColor" strokeWidth="2" />
          <path d="M320 830 A90 90 0 0 1 480 830" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      )}

      {/* Badminton court lines */}
      {isBadminton && (
        <svg
          className="absolute inset-0 h-full w-full text-sky-700/[0.06] dark:text-sky-400/[0.08]"
          viewBox="0 0 800 1000"
          preserveAspectRatio="xMidYMin slice"
          fill="none"
        >
          <rect x="110" y="40" width="580" height="920" stroke="currentColor" strokeWidth="2.5" />
          {/* Singles sidelines */}
          <line x1="158" y1="40" x2="158" y2="960" stroke="currentColor" strokeWidth="2" />
          <line x1="642" y1="40" x2="642" y2="960" stroke="currentColor" strokeWidth="2" />
          {/* Doubles back service lines */}
          <line x1="110" y1="100" x2="690" y2="100" stroke="currentColor" strokeWidth="2" />
          <line x1="110" y1="900" x2="690" y2="900" stroke="currentColor" strokeWidth="2" />
          {/* Net line */}
          <line x1="90" y1="500" x2="710" y2="500" stroke="currentColor" strokeWidth="3" strokeDasharray="8 6" />
          {/* Short service lines */}
          <line x1="110" y1="360" x2="690" y2="360" stroke="currentColor" strokeWidth="2" />
          <line x1="110" y1="640" x2="690" y2="640" stroke="currentColor" strokeWidth="2" />
          {/* Center service lines */}
          <line x1="400" y1="40" x2="400" y2="360" stroke="currentColor" strokeWidth="2" />
          <line x1="400" y1="640" x2="400" y2="960" stroke="currentColor" strokeWidth="2" />
        </svg>
      )}

      {/* Shared bills subtle ledger dot-grid */}
      {isSharedBills && (
        <svg className="absolute inset-0 h-full w-full text-primary/[0.08] dark:text-primary/[0.1]" width="100%" height="100%">
          <defs>
            <pattern id="bunpay-ledger-dots" x="0" y="0" width="28" height="28" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1.4" fill="currentColor" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#bunpay-ledger-dots)" />
        </svg>
      )}

      {/* Minimal geometric dot-grid for other sports (pickleball skipped) */}
      {!isFootball && !isBadminton && !isSharedBills && (
        <svg className="absolute inset-0 h-full w-full text-foreground/[0.04] dark:text-foreground/[0.06]" width="100%" height="100%">
          <defs>
            <pattern id="bunpay-default-dots" x="0" y="0" width="32" height="32" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1.2" fill="currentColor" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#bunpay-default-dots)" />
        </svg>
      )}

      {/* Subtle breathing watermark emoji */}
      <span
        className="animate-gentle-float absolute -right-6 top-16 sm:right-6 sm:top-20 text-[120px] sm:text-[170px] leading-none opacity-[0.045] dark:opacity-[0.055]"
      >
        {watermarkEmoji}
      </span>
    </div>
  );
};
