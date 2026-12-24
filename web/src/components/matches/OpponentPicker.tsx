import { useState } from "react";
import { Copy, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface Opponent {
  id: string;
  name: string;
  opponentTeam?: string;
}

interface OpponentPickerProps {
  opponents: Opponent[];
  selectedId: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onCreate: (teamName: string, payerName: string) => Promise<boolean>;
  onCopyLink: () => void;
}

/** Match mode: pick a saved opponent or add a new one (team name + payer). */
export const OpponentPicker = ({
  opponents,
  selectedId,
  disabled,
  onSelect,
  onCreate,
  onCopyLink,
}: OpponentPickerProps) => {
  const [teamName, setTeamName] = useState("");
  const [payerName, setPayerName] = useState("");
  const [isAdding, setIsAdding] = useState(false);

  const handleAdd = async () => {
    setIsAdding(true);
    if (await onCreate(teamName.trim(), payerName.trim())) {
      setTeamName("");
      setPayerName("");
    }
    setIsAdding(false);
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="opponent">Đối thủ đã lưu</Label>
        <div className="flex gap-2">
          <select
            id="opponent"
            className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            value={selectedId}
            disabled={disabled}
            onChange={(e) => onSelect(e.target.value)}
          >
            <option value="">Chọn đối thủ</option>
            {opponents.map((opponent) => (
              <option key={opponent.id} value={opponent.id}>
                {opponent.name}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || !selectedId}
            onClick={onCopyLink}
          >
            <Copy className="h-4 w-4 mr-2" />
            Copy link
          </Button>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Input
          aria-label="Tên đội đối thủ"
          placeholder="Tên đội đối thủ"
          value={teamName}
          onChange={(e) => setTeamName(e.target.value)}
        />
        <Input
          aria-label="Người đại diện trả tiền"
          placeholder="Người đại diện trả tiền"
          value={payerName}
          onChange={(e) => setPayerName(e.target.value)}
        />
        <Button
          type="button"
          disabled={disabled || isAdding || !teamName.trim() || !payerName.trim()}
          onClick={handleAdd}
        >
          <Plus className="h-4 w-4 mr-2" />
          Thêm đối thủ
        </Button>
      </div>
    </div>
  );
};
