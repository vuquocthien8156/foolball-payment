import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

type AvatarSize = "xs" | "sm" | "md" | "lg" | "xl";

const SIZE_CLASSES: Record<AvatarSize, string> = {
  xs: "h-6 w-6 text-[10px]",
  sm: "h-8 w-8 text-xs",
  md: "h-10 w-10 text-sm",
  lg: "h-12 w-12 text-base",
  xl: "h-16 w-16 text-xl",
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

  return (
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
}
