// Bank transfer memo for field refunds. The same memo is shown in the VietQR
// dialog and in the settlement history, so a member can match the two.

const MEMO_MAX_LENGTH = 25;
const CODE_LENGTH = 6;

/** Code of one transfer. One match keeps its ID prefix; several matches hash their IDs. */
export function getTransferCode(matchIds: string[]): string {
  if (matchIds.length === 1) {
    return matchIds[0].replace(/[^a-zA-Z0-9]/g, "").slice(0, CODE_LENGTH).toUpperCase();
  }
  // FNV-1a: the same set of matches always gets the same code.
  let hash = 0x811c9dc5;
  for (const char of [...matchIds].sort().join("|")) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return (hash >>> 0).toString(36).toUpperCase().padStart(CODE_LENGTH, "0").slice(-CODE_LENGTH);
}

// "18T12" reads as 18 December; "/" is not kept in a bank memo.
function formatMemoDate(value: any): string {
  if (!value) return "";
  const date = value?.toDate ? value.toDate() : new Date(value);
  if (isNaN(date.getTime())) return "";
  return `${String(date.getDate()).padStart(2, "0")}T${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function buildTransferMemo(matches: { id: string; date?: any }[]): string {
  const code = getTransferCode(matches.map((m) => m.id));
  const subject = matches.length === 1 ? formatMemoDate(matches[0].date) : `${matches.length}TRAN`;
  const memo = ["HOAN SAN", subject, "MA", code].filter(Boolean).join(" ");
  // Very large batches drop "SAN" so the code is never cut.
  return memo.length <= MEMO_MAX_LENGTH ? memo : `HOAN ${subject} MA ${code}`;
}

export interface TransferHistoryGroup<T> {
  key: string;
  memo: string | null;
  code: string | null;
  total: number | null;
  count: number | null;
  items: T[];
}

/** Groups history rows that were paid with one transfer. Rows without a memo stay single. */
export function groupSettlementHistory<
  T extends {
    id: string;
    groupId?: string;
    paidOutAt?: string | null;
    payoutTransferMemo?: string | null;
    payoutTransferTotal?: number | null;
    payoutTransferCount?: number | null;
  },
>(history: T[]): TransferHistoryGroup<T>[] {
  const groups = new Map<string, TransferHistoryGroup<T>>();
  for (const item of history) {
    const memo = item.payoutTransferMemo || null;
    const key = memo ? `${item.groupId}|${memo}|${item.paidOutAt}` : item.id;
    const group = groups.get(key);
    if (group) {
      group.items.push(item);
      continue;
    }
    groups.set(key, {
      key,
      memo,
      code: memo ? memo.split(" ").pop()! : null,
      total: memo ? item.payoutTransferTotal ?? null : null,
      count: memo ? item.payoutTransferCount ?? null : null,
      items: [item],
    });
  }
  return Array.from(groups.values());
}
