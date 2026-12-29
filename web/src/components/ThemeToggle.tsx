import React, { useRef } from "react";
import { useTheme } from "next-themes";
import { Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

interface ThemeToggleProps {
  variant?: "default" | "on-primary";
  className?: string;
}

type ViewTransitionDoc = Document & {
  startViewTransition?: (cb: () => void) => { ready: Promise<void> };
};

export const ThemeToggle: React.FC<ThemeToggleProps> = ({
  variant = "default",
  className,
}) => {
  const { theme = "system", resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const triggerRef = useRef<HTMLButtonElement>(null);

  const applyThemeWithRipple = (next: "system" | "light" | "dark") => {
    const doc = document as ViewTransitionDoc;
    const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (!doc.startViewTransition || prefersReduced || !triggerRef.current) {
      setTheme(next);
      return;
    }

    const rect = triggerRef.current.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const maxRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    const transition = doc.startViewTransition(() => {
      setTheme(next);
    });

    transition.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${maxRadius}px at ${x}px ${y}px)`,
            ],
          },
          {
            duration: 420,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            pseudoElement: "::view-transition-new(root)",
          }
        );
      })
      .catch(() => {});
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant={variant === "on-primary" ? "ghost" : "outline"}
          size="icon"
          aria-label="Toggle theme"
          title="Theme"
          className={cn(
            "h-8 w-8 rounded-full shrink-0 active:scale-90 transition-transform",
            variant === "on-primary"
              ? "bg-white/15 hover:bg-white/25 text-white border border-white/20 backdrop-blur-sm"
              : "bg-background/90 border-border/80 text-foreground hover:bg-muted",
            className
          )}
        >
          {isDark ? (
            <Moon className="h-3.5 w-3.5" />
          ) : (
            <Sun className="h-3.5 w-3.5" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[132px]">
        <DropdownMenuItem
          onClick={() => applyThemeWithRipple("system")}
          className={cn("gap-2 cursor-pointer", theme === "system" && "bg-accent font-medium")}
        >
          <Monitor className="h-4 w-4" />
          <span>System</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => applyThemeWithRipple("light")}
          className={cn("gap-2 cursor-pointer", theme === "light" && "bg-accent font-medium")}
        >
          <Sun className="h-4 w-4" />
          <span>Light</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => applyThemeWithRipple("dark")}
          className={cn("gap-2 cursor-pointer", theme === "dark" && "bg-accent font-medium")}
        >
          <Moon className="h-4 w-4" />
          <span>Dark</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
