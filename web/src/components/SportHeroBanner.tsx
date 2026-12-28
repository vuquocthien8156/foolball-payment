import React, { useRef, useState } from "react";
import { getGroupEmoji, groupKindOf } from "@/lib/groups";
import { SportBurst, type SportBurstHandle } from "@/components/SportBurst";
import { cn } from "@/lib/utils";

interface SportHeroBannerProps {
  group?: { id?: string; name?: string; sport?: string; kind?: string } | null;
  title: string;
  subtitle: string;
}

/**
 * Rich sport-themed hero banner with animated comet trajectory arc
 * and interactive tap-to-bounce physics mini-game (no pickleball).
 */
export const SportHeroBanner: React.FC<SportHeroBannerProps> = ({
  group,
  title,
  subtitle,
}) => {
  const kind = groupKindOf(group);
  const sport = group?.sport;
  const isFootball = kind === "sports" && (sport === "football" || !sport);
  const isBadminton = kind === "sports" && sport === "badminton";
  const isSharedBills = kind === "shared_bills";

  const emoji = getGroupEmoji(group);
  const burstRef = useRef<SportBurstHandle | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const resetTimerRef = useRef<number | null>(null);
  const [combo, setCombo] = useState(0);
  const [bounceKey, setBounceKey] = useState(0);

  const burstEmojis = isFootball
    ? ["⚽", "🔥", "🥅", "✨"]
    : isBadminton
      ? ["🏸", "⚡", "🔥", "✨"]
      : isSharedBills
        ? ["💸", "🪙", "🧾", "✨"]
        : ["🏆", "🔥", "✨", "🎉"];

  const hypeLabel = isFootball
    ? "GOAL!!"
    : isBadminton
      ? "SMASH!!"
      : isSharedBills
        ? "CHING!!"
        : "BOOM!!";

  const handleTap = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      burstRef.current?.spawn(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
        burstEmojis,
        combo >= 5 ? 8 : 5
      );
    }
    setCombo((c) => c + 1);
    setBounceKey((k) => k + 1);
    if (resetTimerRef.current) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => setCombo(0), 2200);
  };

  const bannerGradient = isFootball
    ? "from-emerald-600 via-emerald-700 to-teal-900 dark:from-emerald-950 dark:via-emerald-900/95 dark:to-teal-950 border-emerald-400/30 dark:border-emerald-500/25"
    : isBadminton
      ? "from-sky-600 via-blue-600 to-indigo-800 dark:from-sky-950 dark:via-blue-950 dark:to-indigo-950 border-sky-400/30 dark:border-sky-500/25"
      : isSharedBills
        ? "from-pink-500 via-rose-500 to-fuchsia-700 dark:from-pink-950 dark:via-rose-950 dark:to-zinc-950 border-pink-300/30 dark:border-pink-500/25"
        : "from-zinc-700 via-zinc-800 to-zinc-900 dark:from-zinc-900 dark:via-zinc-900 dark:to-black border-white/15";

  const arcEmoji = isFootball ? "⚽" : isBadminton ? "🏸" : isSharedBills ? "💸" : "✨";

  return (
    <>
      <SportBurst burstRef={burstRef} />
      <header
        className={cn(
          "relative overflow-hidden rounded-2xl sm:rounded-3xl border bg-gradient-to-br p-4 sm:p-6 text-white shadow-lg animate-fade-up",
          bannerGradient
        )}
      >
        {/* Crisp decorative court / pattern lines inside banner */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          {isFootball && (
            <svg
              className="absolute right-0 top-0 h-full w-64 sm:w-80 text-white/20"
              viewBox="0 0 260 140"
              fill="none"
              preserveAspectRatio="xMaxYMid slice"
            >
              <circle cx="220" cy="70" r="46" stroke="currentColor" strokeWidth="2" />
              <circle cx="220" cy="70" r="4" fill="currentColor" />
              <line x1="220" y1="0" x2="220" y2="140" stroke="currentColor" strokeWidth="2" />
              <rect x="120" y="18" width="140" height="104" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" />
            </svg>
          )}
          {isBadminton && (
            <svg
              className="absolute right-0 top-0 h-full w-64 sm:w-80 text-white/20"
              viewBox="0 0 260 140"
              fill="none"
              preserveAspectRatio="xMaxYMid slice"
            >
              <rect x="20" y="16" width="220" height="108" stroke="currentColor" strokeWidth="2" />
              <line x1="130" y1="8" x2="130" y2="132" stroke="currentColor" strokeWidth="2.5" strokeDasharray="6 5" />
              <line x1="20" y1="70" x2="240" y2="70" stroke="currentColor" strokeWidth="1.5" />
              <line x1="88" y1="16" x2="88" y2="124" stroke="currentColor" strokeWidth="1.5" />
              <line x1="172" y1="16" x2="172" y2="124" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          )}
          {isSharedBills && (
            <svg
              className="absolute right-0 top-0 h-full w-64 sm:w-80 text-white/15"
              viewBox="0 0 260 140"
              fill="none"
              preserveAspectRatio="xMaxYMid slice"
            >
              <circle cx="215" cy="24" r="68" stroke="currentColor" strokeWidth="2" strokeDasharray="5 5" />
              <circle cx="215" cy="24" r="42" stroke="currentColor" strokeWidth="1.5" />
            </svg>
          )}

          {/* Animated looping comet arc */}
          <svg
            className="absolute right-2 sm:right-8 bottom-0 h-20 w-44 sm:h-24 sm:w-56 text-white/35"
            viewBox="0 0 220 90"
            fill="none"
          >
            <path
              id="hero-flight-arc"
              d="M 10 82 Q 110 -12 208 58"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="6 6"
              strokeLinecap="round"
            />
          </svg>
          <span
            aria-hidden="true"
            className="hero-arc-runner absolute right-2 sm:right-8 bottom-0 h-20 w-44 sm:h-24 sm:w-56"
          >
            <span className="hero-arc-icon text-lg sm:text-xl drop-shadow-[0_0_8px_rgba(255,255,255,0.65)]">
              {arcEmoji}
            </span>
          </span>

          {/* Soft stadium spotlight sweep */}
          <div className="hero-light-sweep absolute inset-y-0 -left-1/3 w-1/3 bg-gradient-to-r from-transparent via-white/15 to-transparent" />
        </div>

        {/* Main interactive row */}
        <div className="relative z-10 flex items-center gap-3.5 sm:gap-5 min-w-0">
          <div className="relative shrink-0">
            <button
              key={bounceKey}
              ref={btnRef}
              type="button"
              onClick={handleTap}
              aria-label={`Tap ${title}`}
              title="Tap!"
              className={cn(
                "h-14 w-14 sm:h-16 sm:w-16 rounded-2xl bg-white/20 hover:bg-white/30 border border-white/30 backdrop-blur-sm flex items-center justify-center text-3xl sm:text-4xl shadow-inner cursor-pointer active:scale-90 transition-transform",
                bounceKey > 0 && "animate-pop-in"
              )}
            >
              <span role="img" aria-hidden="true">
                {emoji}
              </span>
            </button>
            {combo > 0 && (
              <span
                key={`combo-${combo}`}
                className="animate-pop-in pointer-events-none absolute -top-3 -right-3 rounded-full bg-amber-400 text-zinc-950 font-black text-[10px] sm:text-[11px] px-2 py-0.5 shadow-md whitespace-nowrap"
              >
                {combo >= 5 ? hypeLabel : `x${combo}!`}
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1 pr-10 sm:pr-28">
            <h1 className="text-xl sm:text-3xl font-extrabold tracking-tight text-white drop-shadow-xs truncate">
              {title}
            </h1>
            <p className="text-xs sm:text-sm text-white/85 mt-0.5 line-clamp-2">
              {subtitle}
            </p>
          </div>
        </div>
      </header>
    </>
  );
};
