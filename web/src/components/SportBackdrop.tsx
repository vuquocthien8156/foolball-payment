import React from "react";
import { groupKindOf } from "@/lib/groups";

interface SportBackdropProps {
  group?: { id?: string; sport?: string; kind?: string } | null;
  isDarkShell?: boolean;
}

/**
 * Visible yet clean inline SVG court-line backdrop per group sport/kind.
 * Zero network requests, adapts automatically to Light and Dark mode.
 * Skips pickleball (uses clean default dot theme).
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

  const glowStyle: React.CSSProperties = isFootball
    ? {
        background:
          "radial-gradient(ellipse 75% 48% at 50% -8%, hsl(145 75% 45% / 0.22), transparent 72%)",
      }
    : isBadminton
      ? {
          background:
            "radial-gradient(ellipse 75% 48% at 50% -8%, hsl(199 92% 52% / 0.22), transparent 72%)",
        }
      : {
          background:
            "radial-gradient(ellipse 75% 48% at 50% -8%, hsl(335 90% 60% / 0.2), transparent 72%)",
        };

  const maskStyle: React.CSSProperties = {
    WebkitMaskImage:
      "radial-gradient(ellipse 92% 88% at 50% 35%, black 35%, transparent 96%)",
    maskImage:
      "radial-gradient(ellipse 92% 88% at 50% 35%, black 35%, transparent 96%)",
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
        isDarkShell ? "opacity-85" : ""
      }`}
    >
      {/* Top ambient stadium/brand floodlight glow */}
      <div className="absolute inset-0" style={glowStyle} />

      {/* Subtle drifting spotlight beam */}
      <div className="spotlight-drift absolute -top-20 left-1/4 h-[420px] w-[420px] rounded-full bg-primary/10 blur-[110px]" />

      {/* Football pitch lines (2.5x clearer with radial vignette) */}
      {isFootball && (
        <svg
          style={maskStyle}
          className="absolute inset-0 h-full w-full text-emerald-700/[0.13] dark:text-emerald-400/[0.14]"
          viewBox="0 0 800 1000"
          preserveAspectRatio="xMidYMin slice"
          fill="none"
        >
          <rect x="40" y="20" width="720" height="960" rx="14" stroke="currentColor" strokeWidth="3" />
          <line x1="40" y1="500" x2="760" y2="500" stroke="currentColor" strokeWidth="3" />
          <circle cx="400" cy="500" r="95" stroke="currentColor" strokeWidth="3" />
          <circle cx="400" cy="500" r="6" fill="currentColor" />
          <rect x="200" y="20" width="400" height="150" stroke="currentColor" strokeWidth="3" />
          <rect x="300" y="20" width="200" height="58" stroke="currentColor" strokeWidth="2.5" />
          <path d="M320 170 A90 90 0 0 0 480 170" stroke="currentColor" strokeWidth="3" />
          <rect x="200" y="830" width="400" height="150" stroke="currentColor" strokeWidth="3" />
          <rect x="300" y="922" width="200" height="58" stroke="currentColor" strokeWidth="2.5" />
          <path d="M320 830 A90 90 0 0 1 480 830" stroke="currentColor" strokeWidth="3" />
        </svg>
      )}

      {/* Badminton court lines */}
      {isBadminton && (
        <svg
          style={maskStyle}
          className="absolute inset-0 h-full w-full text-sky-700/[0.13] dark:text-sky-400/[0.15]"
          viewBox="0 0 800 1000"
          preserveAspectRatio="xMidYMin slice"
          fill="none"
        >
          <rect x="110" y="40" width="580" height="920" stroke="currentColor" strokeWidth="3" />
          <line x1="158" y1="40" x2="158" y2="960" stroke="currentColor" strokeWidth="2.5" />
          <line x1="642" y1="40" x2="642" y2="960" stroke="currentColor" strokeWidth="2.5" />
          <line x1="110" y1="100" x2="690" y2="100" stroke="currentColor" strokeWidth="2.5" />
          <line x1="110" y1="900" x2="690" y2="900" stroke="currentColor" strokeWidth="2.5" />
          <line x1="90" y1="500" x2="710" y2="500" stroke="currentColor" strokeWidth="3.5" strokeDasharray="9 7" />
          <line x1="110" y1="360" x2="690" y2="360" stroke="currentColor" strokeWidth="2.5" />
          <line x1="110" y1="640" x2="690" y2="640" stroke="currentColor" strokeWidth="2.5" />
          <line x1="400" y1="40" x2="400" y2="360" stroke="currentColor" strokeWidth="2.5" />
          <line x1="400" y1="640" x2="400" y2="960" stroke="currentColor" strokeWidth="2.5" />
        </svg>
      )}

      {/* Shared bills ledger dot-grid */}
      {isSharedBills && (
        <svg
          style={maskStyle}
          className="absolute inset-0 h-full w-full text-primary/[0.14] dark:text-primary/[0.16]"
          width="100%"
          height="100%"
        >
          <defs>
            <pattern id="bunpay-ledger-dots" x="0" y="0" width="26" height="26" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1.6" fill="currentColor" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#bunpay-ledger-dots)" />
        </svg>
      )}

      {/* Minimal dot-grid fallback (pickleball skipped) */}
      {!isFootball && !isBadminton && !isSharedBills && (
        <svg
          style={maskStyle}
          className="absolute inset-0 h-full w-full text-foreground/[0.08] dark:text-foreground/[0.1]"
          width="100%"
          height="100%"
        >
          <defs>
            <pattern id="bunpay-default-dots" x="0" y="0" width="30" height="30" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1.4" fill="currentColor" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#bunpay-default-dots)" />
        </svg>
      )}

      {/* Breathing watermark emoji */}
      <span
        className="animate-gentle-float absolute -right-4 bottom-8 sm:right-8 sm:bottom-12 text-[125px] sm:text-[180px] leading-none opacity-[0.08] dark:opacity-[0.09]"
      >
        {watermarkEmoji}
      </span>
    </div>
  );
};
