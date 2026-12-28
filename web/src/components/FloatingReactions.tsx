import { useState, useCallback } from "react";
import { cn } from "@/lib/utils";

interface FloatingEmoji {
  id: number;
  emoji: string;
  leftPct: number;
}

const REACTIONS = ["🔥", "⚽", "👏", "💯"];

let nextId = 1;

/**
 * Lightweight client-side floating emoji reaction bar for public pages.
 * Uses CSS transform/opacity only (zero backend writes).
 */
export const FloatingReactions = ({ className }: { className?: string }) => {
  const [items, setItems] = useState<FloatingEmoji[]>([]);

  const trigger = useCallback((emoji: string) => {
    const id = nextId++;
    const leftPct = 20 + Math.random() * 60;
    setItems((prev) => [...prev.slice(-14), { id, emoji, leftPct }]);
    setTimeout(() => {
      setItems((prev) => prev.filter((item) => item.id !== id));
    }, 1250);
  }, []);

  return (
    <div className={cn("relative inline-flex items-center justify-center", className)}>
      <div className="pointer-events-none fixed inset-x-0 bottom-20 z-50 h-40 overflow-hidden">
        {items.map((item) => (
          <span
            key={item.id}
            style={{
              left: `${item.leftPct}%`,
              animation: "reaction-float 1.2s ease-out forwards",
            }}
            className="absolute bottom-0 text-3xl select-none"
          >
            {item.emoji}
          </span>
        ))}
      </div>
      <div className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-card/90 backdrop-blur-sm px-2 py-1 shadow-xs">
        {REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => trigger(emoji)}
            aria-label={`React ${emoji}`}
            className="h-8 w-8 rounded-full text-base flex items-center justify-center hover:bg-accent active:scale-125 transition-transform cursor-pointer"
          >
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
};
