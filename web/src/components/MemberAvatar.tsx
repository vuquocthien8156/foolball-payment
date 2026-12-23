import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import { cn } from "@/lib/utils";

type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "h-6 w-6 text-[10px]",
  sm: "h-8 w-8 text-xs",
  md: "h-10 w-10 text-sm",
  lg: "h-12 w-12 text-base",
  xl: "h-16 w-16 text-xl",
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
}

export function MemberAvatar({
  name,
  avatarUrl,
  size = "md",
  className,
  fallbackClassName,
}: MemberAvatarProps) {
  const initial = (name || "?").trim().charAt(0).toUpperCase() || "?";

  const avatar = (
    <Avatar className={cn(SIZE_CLASSES[size], "shrink-0", className)}>
      {avatarUrl ? (
        <AvatarImage src={avatarUrl} alt={name} className="object-cover" />
      ) : null}
      <AvatarFallback
        className={cn(
          "bg-primary/15 text-primary font-semibold select-none",
          fallbackClassName
        )}
      >
        {initial}
      </AvatarFallback>
    </Avatar>
  );

  if (!avatarUrl) return avatar;

  return (
    <HoverCard openDelay={150} closeDelay={50}>
      <HoverCardTrigger asChild>{avatar}</HoverCardTrigger>
      <HoverCardContent
        side="top"
        className="w-auto p-1.5 rounded-full pointer-events-none"
      >
        <img
          src={avatarUrl}
          alt={name}
          className={cn(
            PREVIEW_CLASSES[size],
            "rounded-full object-cover aspect-square"
          )}
        />
      </HoverCardContent>
    </HoverCard>
  );
}
