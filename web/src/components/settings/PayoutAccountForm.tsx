import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { Loader2, Save, QrCode } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const VN_BANKS = [
  { bin: "970422", name: "MBBank (Quân Đội)" },
  { bin: "970436", name: "Vietcombank" },
  { bin: "970407", name: "Techcombank" },
  { bin: "970415", name: "VietinBank" },
  { bin: "970418", name: "BIDV" },
  { bin: "970432", name: "VPBank" },
  { bin: "970416", name: "ACB" },
  { bin: "970423", name: "TPBank" },
  { bin: "970454", name: "VietCapitalBank" },
];

type PayoutAccountFormProps = {
  /** GET endpoint returning { bankBin, bankName, accountNumber, accountHolder, qrCodeUrl }. */
  loadUrl: string;
  /** PUT endpoint accepting the same fields. */
  saveUrl: string;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
};

/** Refund (payout) bank account form, shared by account settings and legacy group settings. */
export const PayoutAccountForm = ({ loadUrl, saveUrl, onSaved, onDirtyChange }: PayoutAccountFormProps) => {
  const { toast } = useToast();
  const [payoutLoading, setPayoutLoading] = useState(true);
  const [payoutSaving, setPayoutSaving] = useState(false);
  const [savedPayout, setSavedPayout] = useState<string | null>(null);
  const [payoutError, setPayoutError] = useState("");
  const [bankBin, setBankBin] = useState("");
  const [bankName, setBankName] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [accountHolder, setAccountHolder] = useState("");
  const [qrCodeUrl, setQrCodeUrl] = useState("");

  useEffect(() => {
    let cancelled = false;
    setPayoutLoading(true);
    apiRequest("GET", loadUrl)
      .then((data) => {
        if (cancelled) return;
        setBankBin(data.bankBin || "");
        setBankName(data.bankName || "");
        setAccountNumber(data.accountNumber || "");
        setAccountHolder(data.accountHolder || "");
        setQrCodeUrl(data.qrCodeUrl || "");
        setSavedPayout(JSON.stringify([data.bankBin || "", data.bankName || "", data.accountNumber || "", data.accountHolder || "", data.qrCodeUrl || ""]));
      })
      .catch(() => { if (!cancelled) toast({ variant: "destructive", title: "Không thể tải cấu hình nhận hoàn tiền" }); })
      .finally(() => { if (!cancelled) setPayoutLoading(false); });
    return () => { cancelled = true; };
  }, [loadUrl, toast]);

  const payoutDirty = savedPayout !== null && savedPayout !== JSON.stringify([bankBin, bankName, accountNumber, accountHolder, qrCodeUrl]);
  useEffect(() => {
    onDirtyChange?.(payoutDirty);
  }, [payoutDirty, onDirtyChange]);

  const handlePayoutSave = async () => {
    setPayoutSaving(true);
    setPayoutError("");
    try {
      await apiRequest("PUT", saveUrl, {
        bankBin,
        bankName,
        accountNumber,
        accountHolder,
        qrCodeUrl,
      });
      toast({ title: "Đã lưu thông tin nhận hoàn tiền" });
      setSavedPayout(JSON.stringify([bankBin, bankName, accountNumber, accountHolder, qrCodeUrl]));
      onSaved?.();
    } catch (error) {
      const code = error instanceof Error ? error.message : "";
      setPayoutError(code === "INVALID_ACCOUNT_NUMBER" ? "Số tài khoản không hợp lệ (4-30 ký tự chữ hoặc số)." : "Không thể lưu thông tin ngân hàng. Vui lòng thử lại.");
      toast({ variant: "destructive", title: "Lỗi lưu thông tin nhận hoàn tiền" });
    } finally {
      setPayoutSaving(false);
    }
  };

  if (payoutLoading) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground p-4">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Đang tải thông tin...</span>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {payoutError ? <p role="alert" className="text-sm text-destructive">{payoutError}</p> : null}
      {payoutDirty ? <p role="status" className="text-xs">Có thay đổi thông tin ngân hàng chưa lưu</p> : null}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label htmlFor="bank-select">Ngân hàng</Label>
          <Select
            value={bankBin}
            onValueChange={(val) => {
              setBankBin(val);
              const b = VN_BANKS.find((item) => item.bin === val);
              if (b) setBankName(b.name);
            }}
          >
            <SelectTrigger id="bank-select">
              <SelectValue placeholder="Chọn ngân hàng..." />
            </SelectTrigger>
            <SelectContent>
              {VN_BANKS.map((b) => (
                <SelectItem key={b.bin} value={b.bin}>
                  {b.name} ({b.bin})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="account-number">Số tài khoản</Label>
          <Input
            id="account-number"
            placeholder="VD: 0987654321..."
            value={accountNumber}
            onChange={(e) => setAccountNumber(e.target.value)}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <Label htmlFor="account-holder">Tên chủ tài khoản</Label>
          <Input
            id="account-holder"
            placeholder="VD: NGUYEN VAN A"
            value={accountHolder}
            onChange={(e) => setAccountHolder(e.target.value.toUpperCase())}
          />
        </div>
        <div>
          <Label htmlFor="qr-custom-url">Link ảnh QR tùy chỉnh (Không bắt buộc)</Label>
          <Input
            id="qr-custom-url"
            placeholder="https://... hoặc để trống để tạo VietQR tự động"
            value={qrCodeUrl}
            onChange={(e) => setQrCodeUrl(e.target.value)}
          />
        </div>
      </div>

      {bankBin && accountNumber && (
        <div className="p-4 rounded-lg border bg-muted/30 flex flex-col sm:flex-row items-center gap-4">
          <img
            src={
              qrCodeUrl ||
              `https://img.vietqr.io/image/${bankBin}-${accountNumber}-compact.png?amount=500000&addInfo=HOAN%20TIEN%20SAN&accountName=${encodeURIComponent(
                accountHolder || ""
              )}`
            }
            alt="VietQR Preview"
            className="w-32 h-32 object-contain rounded bg-white p-1 border shadow-xs"
            onError={(e) => {
              (e.currentTarget as HTMLImageElement).style.display = "none";
            }}
          />
          <div className="text-sm space-y-1">
            <p className="font-semibold text-foreground flex items-center gap-1.5">
              <QrCode className="h-4 w-4 text-emerald-600" />
              Xem trước VietQR mẫu
            </p>
            <p className="text-muted-foreground text-xs">
              {bankName} - Số TK: <span className="font-mono font-medium">{accountNumber}</span>
            </p>
            <p className="text-muted-foreground text-xs">
              Chủ tài khoản: <span className="font-semibold">{accountHolder || "CHƯA NHẬP"}</span>
            </p>
            <p className="text-xs text-emerald-600 dark:text-emerald-400">
              ✓ Mã VietQR sẽ tự động đính kèm số tiền và nội dung hoàn tiền sân khi thanh toán.
            </p>
          </div>
        </div>
      )}

      <Button onClick={handlePayoutSave} disabled={payoutSaving}>
        {payoutSaving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
        Lưu thông tin hoàn tiền
      </Button>
    </div>
  );
};
