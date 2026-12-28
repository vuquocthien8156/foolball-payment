import { useLocation } from "react-router-dom";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { getFunAvatar } from "@/lib/avatar";
import { cn } from "@/lib/utils";

type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "h-6 w-6 text-xs",
  sm: "h-8 w-8 text-base",
  md: "h-10 w-10 text-xl",
  lg: "h-12 w-12 text-2xl",
  xl: "h-16 w-16 text-3xl",
};

const INITIAL_SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "text-[10px]",
  sm: "text-xs",
  md: "text-sm",
  lg: "text-base",
  xl: "text-xl",
};

// Hover preview is about 4x the avatar size.
const PREVIEW_CLASSES: Record<AvatarSize, string> = {
  xs: "h-24 w-24",
  sm: "h-32 w-32",
  md: "h-40 w-40",
  lg: "h-48 w-48",
  xl: "h-64 w-64",
};

interface MemberAvatarProps {
  name: string;
  avatarUrl?: string;
  size?: AvatarSize;
  className?: string;
  fallbackClassName?: string;
  /** Override whether to show a fun mascot fallback. Defaults to true on /public routes only. */
  funFallback?: boolean;
}

export function MemberAvatar({
  name,
  avatarUrl,
  size = "md",
  className,
  fallbackClassName,
  funFallback,
}: MemberAvatarProps) {
  const { pathname } = useLocation();
  const isPublicRoute = /\/public(\/|$)/.test(pathname);
  const useFunFallback = funFallback ?? isPublicRoute;

  const initial = (name || "?").trim().charAt(0).toUpperCase() || "?";
  const fun = !avatarUrl && useFunFallback ? getFunAvatar(name) : null;
  const resolvedSrc = avatarUrl || fun?.url;

  const avatar = (
    <Avatar
      className={cn(
        SIZE_CLASSES[size],
        "shrink-0",
        fun && "transition-transform duration-200 hover:scale-110 hover:rotate-6",
        className
      )}
    >
      {resolvedSrc ? (
        <AvatarImage
          src={resolvedSrc}
          alt={name}
          className="object-cover"
          loading="lazy"
        />
      ) : null}
      <AvatarFallback
        className={cn(
          fun
            ? cn(fun.gradient, "text-white shadow-inner select-none leading-none")
            : cn("bg-primary/15 text-primary font-semibold select-none", INITIAL_SIZE_CLASSES[size]),
          !fun && fallbackClassName
        )}
      >
        {fun ? (
          <span role="img" aria-label={name}>
            {fun.emoji}
          </span>
        ) : (
          initial
        )}
      </AvatarFallback>
    </Avatar>
  );

  if (!resolvedSrc) return avatar;

  return (
    <HoverCard openDelay={150} closeDelay={50}>
      <HoverCardTrigger asChild>{avatar}</HoverCardTrigger>
      <HoverCardContent
        side="top"
        className="w-auto p-1.5 rounded-full pointer-events-none"
      >
        <img
          src={resolvedSrc}
          alt={name}
          className={cn(
            PREVIEW_CLASSES[size],
            "rounded-full object-cover aspect-square bg-white"
          )}
        />
      </HoverCardContent>
    </HoverCard>
  );
}
