import React, { useEffect, useRef } from "react";

interface BouncingItem {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rotation: number;
  vRot: number;
  size: number;
  emoji: string;
  alpha: number;
  bounces: number;
}

export interface SportBurstHandle {
  spawn: (originX: number, originY: number, emojis: string[], count?: number) => void;
}

interface SportBurstProps {
  burstRef: React.MutableRefObject<SportBurstHandle | null>;
}

/**
 * Zero-idle-cost canvas physics engine for bouncing sport balls, shuttlecocks, or coins.
 * Runs requestAnimationFrame only while items are alive on screen.
 */
export const SportBurst: React.FC<SportBurstProps> = ({ burstRef }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const itemsRef = useRef<BouncingItem[]>([]);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const tick = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        rafRef.current = null;
        return;
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        rafRef.current = null;
        return;
      }

      if (canvas.width !== window.innerWidth || canvas.height !== window.innerHeight) {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
      }

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const gravity = 0.55;
      const alive: BouncingItem[] = [];

      for (const p of itemsRef.current) {
        p.vy += gravity;
        p.x += p.vx;
        p.y += p.vy;
        p.rotation += p.vRot;

        const floorY = canvas.height - p.size * 0.6;
        if (p.y > floorY) {
          p.y = floorY;
          p.vy = -p.vy * 0.62;
          p.vx *= 0.88;
          p.vRot *= 0.8;
          p.bounces += 1;
        }
        if (p.x < p.size * 0.4) {
          p.x = p.size * 0.4;
          p.vx = Math.abs(p.vx) * 0.78;
        } else if (p.x > canvas.width - p.size * 0.4) {
          p.x = canvas.width - p.size * 0.4;
          p.vx = -Math.abs(p.vx) * 0.78;
        }

        if (p.bounces >= 2 || Math.abs(p.vy) < 1 && p.y >= floorY - 2) {
          p.alpha -= 0.032;
        }

        if (p.alpha > 0.03) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.alpha);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation);
          ctx.font = `${p.size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(p.emoji, 0, 0);
          ctx.restore();
          alive.push(p);
        }
      }

      itemsRef.current = alive;
      if (alive.length > 0) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        rafRef.current = null;
      }
    };

    burstRef.current = {
      spawn: (originX, originY, emojis, count = 6) => {
        if (prefersReduced) return;
        for (let i = 0; i < count; i++) {
          const angle = -Math.PI * (0.18 + Math.random() * 0.64);
          const speed = 7 + Math.random() * 9;
          itemsRef.current.push({
            x: originX,
            y: originY,
            vx: Math.cos(angle) * speed * (Math.random() < 0.5 ? -1 : 1) * 0.9,
            vy: -Math.abs(Math.sin(angle) * speed) - 2,
            rotation: Math.random() * Math.PI * 2,
            vRot: (Math.random() - 0.5) * 0.25,
            size: 24 + Math.random() * 14,
            emoji: emojis[Math.floor(Math.random() * emojis.length)],
            alpha: 1,
            bounces: 0,
          });
        }
        // Keep max particles bounded for smooth 60fps on mobile
        if (itemsRef.current.length > 48) {
          itemsRef.current = itemsRef.current.slice(-48);
        }
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(tick);
        }
      },
    };

    return () => {
      burstRef.current = null;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [burstRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-50 h-full w-full"
    />
  );
};
