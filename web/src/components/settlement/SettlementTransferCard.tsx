import type { ReactNode } from "react";
import { Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { formatVnd } from "@/lib/bills";
import type { TransferHistoryGroup } from "@/lib/settlementMemo";

interface SettlementTransferCardProps {
  transfer: TransferHistoryGroup<unknown>;
  children: ReactNode;
}

/** Puts the matches of one bank transfer under its code, memo and total. */
export function SettlementTransferCard({ transfer, children }: SettlementTransferCardProps) {
  const { memo, code, total, count, items } = transfer;

  // Rows saved before transfer memos keep their old layout.
  if (!memo) return <>{children}</>;

  return (
    <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2">
      <div className="flex flex-col gap-1 px-1 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">
            Mã: <strong className="font-mono text-foreground">{code}</strong>
          </span>
          {total !== null && (
            <span className="text-muted-foreground">
              Tổng CK: <strong className="text-foreground">{formatVnd(total)}</strong>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-muted-foreground">Nội dung CK:</span>
          <span className="font-mono font-bold text-foreground">{memo}</span>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            title="Sao chép nội dung chuyển khoản"
            onClick={() => {
              navigator.clipboard.writeText(memo);
              toast({ title: "Đã sao chép nội dung chuyển khoản" });
            }}
          >
            <Copy className="h-3 w-3" />
          </Button>
        </div>
        {count !== null && items.length < count && (
          <p className="text-[10px] text-amber-600 dark:text-amber-400">
            Đang hiển thị {items.length}/{count} trận của lần chuyển khoản này.
          </p>
        )}
      </div>
      {children}
    </div>
  );
}
