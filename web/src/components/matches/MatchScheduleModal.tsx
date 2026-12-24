import { useState, useEffect, useCallback } from "react";
import { useGroup } from "@/contexts/GroupContext";
import { apiRequest } from "@/lib/api";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/hooks/use-toast";
import { SHEET_ON_PHONE } from "@/lib/utils";
import { Loader2, MoreHorizontal, Plus } from "lucide-react";

const DAYS_OF_WEEK = [
  { value: 1, label: "Thứ 2" },
  { value: 2, label: "Thứ 3" },
  { value: 3, label: "Thứ 4" },
  { value: 4, label: "Thứ 5" },
  { value: 5, label: "Thứ 6" },
  { value: 6, label: "Thứ 7" },
  { value: 0, label: "Chủ nhật" },
];

const HOURS = Array.from({ length: 16 }, (_, i) => i + 7); // 07:00 to 22:00

// Editor keys that are not template ids.
const GROUP_SCHEDULE = "group";
const NO_TEMPLATE = "none";

interface Schedule {
  enabled: boolean;
  dayOfWeek: number;
  createHour: number;
  matchDayOfWeek: number;
  matchTime: string;
}

interface GroupSchedule extends Schedule {
  templateId: string | null;
}

interface MatchTemplate {
  id: string;
  name: string;
  isDefault?: boolean;
  venueName?: string;
  totalAmount?: number;
  schedule?: Schedule | null;
  [key: string]: any;
}

interface MatchScheduleModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: "schedules" | "templates";
}

const scheduleOf = (saved?: Partial<Schedule> | null): Schedule => ({
  enabled: saved ? Boolean(saved.enabled) : true,
  dayOfWeek: saved?.dayOfWeek ?? 2,
  createHour: saved?.createHour ?? 9,
  matchDayOfWeek: saved?.matchDayOfWeek ?? 4,
  matchTime: saved?.matchTime || "19:00",
});

const dayLabelOf = (day: number) =>
  DAYS_OF_WEEK.find((d) => d.value === day)?.label || `Thứ ${day + 1}`;

const hourLabelOf = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

// Same rule as the server: the next such weekday in Vietnam time (UTC+7).
const nextMatchDateLabel = (matchDayOfWeek: number, matchTime: string) => {
  const [hours, minutes] = matchTime.split(":").map((v) => parseInt(v, 10) || 0);
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  let daysAhead = (matchDayOfWeek - now.getUTCDay() + 7) % 7;
  const passed = now.getUTCHours() * 60 + now.getUTCMinutes() >= hours * 60 + minutes;
  if (daysAhead === 0 && passed) daysAhead = 7;
  const target = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000);
  return `${dayLabelOf(matchDayOfWeek)} ${target.getUTCDate()}/${target.getUTCMonth() + 1} lúc ${matchTime}`;
};

function DaySelect({ id, value, onChange }: { id: string; value: number; onChange: (day: number) => void }) {
  return (
    <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {DAYS_OF_WEEK.map((d) => (
          <SelectItem key={d.value} value={String(d.value)}>
            {d.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function MatchScheduleModal({
  isOpen,
  onClose,
  initialTab = "schedules",
}: MatchScheduleModalProps) {
  const { groupId, group } = useGroup();
  const matchDayText = group?.sport === "badminton" ? "Ngày đánh cầu" : "Ngày đá";

  const [activeTab, setActiveTab] = useState<"schedules" | "templates">(initialTab);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  // null when the group has never saved a group-wide schedule.
  const [groupSchedule, setGroupSchedule] = useState<GroupSchedule | null>(null);
  const [templates, setTemplates] = useState<MatchTemplate[]>([]);
  // The open editor: GROUP_SCHEDULE, a template id, or "" when adding before choosing.
  const [editing, setEditing] = useState<string | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const [draft, setDraft] = useState<Schedule>(scheduleOf());
  const [draftTemplateId, setDraftTemplateId] = useState(NO_TEMPLATE);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [runTarget, setRunTarget] = useState<{ templateId: string | null; schedule: Schedule } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: "schedule" | "template"; key: string } | null>(null);

  const loadData = useCallback(async () => {
    if (!groupId || !isOpen) return;
    setLoading(true);
    try {
      const [scheduleData, templatesData] = await Promise.all([
        apiRequest("GET", `/groups/${groupId}/settings/schedule`),
        apiRequest("GET", `/groups/${groupId}/templates`),
      ]);
      setGroupSchedule(
        scheduleData?.exists
          ? { ...scheduleOf(scheduleData), templateId: scheduleData.templateId || null }
          : null,
      );
      if (Array.isArray(templatesData)) {
        setTemplates(templatesData);
      }
    } catch {
      toast({ variant: "destructive", title: "Lỗi tải thông tin lịch tự động" });
    } finally {
      setLoading(false);
    }
  }, [groupId, isOpen]);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setEditing(null);
      setIsAdding(false);
      setRenaming(null);
      void loadData();
    }
  }, [isOpen, initialTab, loadData]);

  // Run one change, reload, and report the result.
  const change = async (request: () => Promise<unknown>, done: string, failed: string) => {
    setBusy(true);
    try {
      await request();
      toast({ title: done });
      setEditing(null);
      setIsAdding(false);
      setRenaming(null);
      await loadData();
    } catch {
      toast({ variant: "destructive", title: failed });
    } finally {
      setBusy(false);
    }
  };

  const saveGroupSchedule = (schedule: GroupSchedule) =>
    apiRequest("PUT", `/groups/${groupId}/settings/schedule`, schedule);
  const saveTemplate = (template: MatchTemplate) =>
    apiRequest("POST", `/groups/${groupId}/templates`, template);

  const templateName = (id: string | null) =>
    templates.find((t) => t.id === id)?.name;

  const rows = [
    ...(groupSchedule
      ? [{
          key: GROUP_SCHEDULE,
          title: "Lịch chung của nhóm",
          subtitle: templateName(groupSchedule.templateId)
            ? `Dùng mẫu "${templateName(groupSchedule.templateId)}"`
            : "Không dùng mẫu",
          schedule: groupSchedule as Schedule,
        }]
      : []),
    ...templates
      .filter((t) => t.schedule)
      .map((t) => ({
        key: t.id,
        title: t.name,
        subtitle: t.venueName || "",
        schedule: scheduleOf(t.schedule),
      })),
  ];

  // Enabled schedules that would create a match at the same day and time.
  const enabledSlots = rows
    .filter((row) => row.schedule.enabled)
    .map((row) => `${dayLabelOf(row.schedule.matchDayOfWeek)} lúc ${row.schedule.matchTime}`);
  const overlaps = [...new Set(enabledSlots.filter((slot, i) => enabledSlots.indexOf(slot) !== i))];

  const addable = templates.filter((t) => !t.schedule);
  const canAdd = !groupSchedule || addable.length > 0;

  const startAdd = () => {
    setEditing(!groupSchedule ? GROUP_SCHEDULE : addable[0].id);
    setIsAdding(true);
    setDraft(scheduleOf());
    // Without a template the match has no venue or cost, so start from the default one.
    setDraftTemplateId(templates.find((t) => t.isDefault)?.id ?? NO_TEMPLATE);
  };

  const startEdit = (key: string) => {
    const row = rows.find((r) => r.key === key);
    if (!row) return;
    setEditing(key);
    setIsAdding(false);
    setDraft(row.schedule);
    setDraftTemplateId((key === GROUP_SCHEDULE && groupSchedule?.templateId) || NO_TEMPLATE);
  };

  const handleSaveDraft = () => {
    const schedule = isAdding ? { ...draft, enabled: true } : draft;
    if (editing === GROUP_SCHEDULE) {
      const templateId = draftTemplateId === NO_TEMPLATE ? null : draftTemplateId;
      return change(
        () => saveGroupSchedule({ ...schedule, templateId }),
        "Đã lưu lịch",
        "Không thể lưu lịch",
      );
    }
    const template = templates.find((t) => t.id === editing);
    if (!template) return;
    return change(
      () => saveTemplate({ ...template, schedule }),
      `Đã lưu lịch cho mẫu "${template.name}"`,
      "Không thể lưu lịch",
    );
  };

  const handleToggle = (key: string, enabled: boolean) => {
    const done = enabled ? "Đã bật lịch" : "Đã tạm dừng lịch";
    if (key === GROUP_SCHEDULE && groupSchedule) {
      return change(() => saveGroupSchedule({ ...groupSchedule, enabled }), done, "Không thể đổi trạng thái lịch");
    }
    const template = templates.find((t) => t.id === key);
    if (!template) return;
    return change(
      () => saveTemplate({ ...template, schedule: { ...scheduleOf(template.schedule), enabled } }),
      done,
      "Không thể đổi trạng thái lịch",
    );
  };

  const handleRunNow = async () => {
    if (!runTarget) return;
    const { templateId } = runTarget;
    setRunTarget(null);
    await change(
      () => apiRequest("POST", `/groups/${groupId}/settings/schedule/run-now`, { templateId }),
      "Đã tạo trận và mở điểm danh",
      "Không thể tạo trận",
    );
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const { kind, key } = deleteTarget;
    setDeleteTarget(null);
    const template = templates.find((t) => t.id === key);
    if (kind === "template") {
      await change(
        () => apiRequest("DELETE", `/groups/${groupId}/templates/${key}`),
        "Đã xóa mẫu",
        "Không thể xóa mẫu",
      );
    } else if (key === GROUP_SCHEDULE) {
      await change(
        () => apiRequest("DELETE", `/groups/${groupId}/settings/schedule`),
        "Đã xóa lịch",
        "Không thể xóa lịch",
      );
    } else if (template) {
      await change(() => saveTemplate({ ...template, schedule: null }), "Đã xóa lịch", "Không thể xóa lịch");
    }
  };

  const deletedTemplate = deleteTarget?.kind === "template"
    ? templates.find((t) => t.id === deleteTarget.key)
    : undefined;

  const editor = editing !== null && (
    <div className="space-y-3 rounded-lg border bg-muted/40 p-3">
      {isAdding && (
        <div className="space-y-1.5">
          <Label htmlFor="schedule-source">Lịch cho</Label>
          <Select value={editing} onValueChange={setEditing}>
            <SelectTrigger id="schedule-source">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {!groupSchedule && <SelectItem value={GROUP_SCHEDULE}>Cả nhóm (lịch chung)</SelectItem>}
              {addable.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  Mẫu "{t.name}"
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {editing === GROUP_SCHEDULE && (
        <div className="space-y-1.5">
          <Label htmlFor="schedule-template">Điền theo mẫu</Label>
          <Select value={draftTemplateId} onValueChange={setDraftTemplateId}>
            <SelectTrigger id="schedule-template">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TEMPLATE}>Không dùng mẫu</SelectItem>
              {templates.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="schedule-day">Mở điểm danh</Label>
          <DaySelect id="schedule-day" value={draft.dayOfWeek} onChange={(dayOfWeek) => setDraft({ ...draft, dayOfWeek })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="schedule-hour">Lúc</Label>
          <Select value={String(draft.createHour)} onValueChange={(v) => setDraft({ ...draft, createHour: Number(v) })}>
            <SelectTrigger id="schedule-hour">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HOURS.map((h) => (
                <SelectItem key={h} value={String(h)}>
                  {hourLabelOf(h)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="schedule-match-day">{matchDayText}</Label>
          <DaySelect id="schedule-match-day" value={draft.matchDayOfWeek} onChange={(matchDayOfWeek) => setDraft({ ...draft, matchDayOfWeek })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="schedule-match-time">Giờ bắt đầu</Label>
          <Input
            id="schedule-match-time"
            type="time"
            value={draft.matchTime}
            onChange={(e) => setDraft({ ...draft, matchTime: e.target.value })}
          />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setEditing(null);
            setIsAdding(false);
          }}
        >
          Hủy
        </Button>
        <Button size="sm" onClick={handleSaveDraft} disabled={busy || !draft.matchTime}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Lưu lịch
        </Button>
      </div>
    </div>
  );

  return (
    <>
      <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className={`max-h-[90vh] max-w-2xl overflow-y-auto ${SHEET_ON_PHONE}`}>
          <DialogHeader>
            <DialogTitle>Mẫu và lịch tự động</DialogTitle>
            <DialogDescription>
              Lịch đang bật sẽ tự tạo trận hàng tuần và mở điểm danh.
            </DialogDescription>
          </DialogHeader>

          {loading ? (
            <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <p className="text-sm">Đang tải lịch và mẫu...</p>
            </div>
          ) : (
            <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "schedules" | "templates")}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="schedules">Lịch tự động ({rows.length})</TabsTrigger>
                <TabsTrigger value="templates">Mẫu ({templates.length})</TabsTrigger>
              </TabsList>

              <TabsContent value="schedules" className="space-y-3">
                {overlaps.map((slot) => (
                  <p key={slot} role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                    Nhiều lịch đang bật cùng tạo trận {slot}, mỗi tuần sẽ có trận trùng.
                  </p>
                ))}
                {rows.length === 0 && !isAdding && (
                  <p className="py-4 text-center text-sm text-muted-foreground">Chưa có lịch tự động.</p>
                )}
                {rows.map((row) =>
                  editing === row.key && !isAdding ? (
                    <div key={row.key} className="space-y-2">
                      <p className="text-sm font-medium">{row.title}</p>
                      {editor}
                    </div>
                  ) : (
                    <div key={row.key} className="flex items-center gap-3 rounded-lg border p-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{row.title}</p>
                        <p className="text-xs text-muted-foreground">
                          Mở điểm danh {dayLabelOf(row.schedule.dayOfWeek)} {hourLabelOf(row.schedule.createHour)},
                          trận {dayLabelOf(row.schedule.matchDayOfWeek)} {row.schedule.matchTime}
                        </p>
                        {row.subtitle && (
                          <p className="truncate text-xs text-muted-foreground">{row.subtitle}</p>
                        )}
                      </div>
                      <Switch
                        checked={row.schedule.enabled}
                        onCheckedChange={(enabled) => handleToggle(row.key, enabled)}
                        disabled={busy}
                        aria-label={`Bật lịch ${row.title}`}
                      />
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" aria-label={`Thao tác với lịch ${row.title}`}>
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => startEdit(row.key)}>Sửa giờ</DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() =>
                              setRunTarget({
                                templateId: row.key === GROUP_SCHEDULE ? null : row.key,
                                schedule: row.schedule,
                              })
                            }
                          >
                            Tạo trận ngay
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onSelect={() => setDeleteTarget({ kind: "schedule", key: row.key })}
                          >
                            Xóa lịch
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  ),
                )}
                {isAdding ? (
                  editor
                ) : (
                  canAdd && (
                    <Button variant="outline" size="sm" onClick={startAdd}>
                      <Plus className="mr-1.5 h-4 w-4" />
                      Thêm lịch
                    </Button>
                  )
                )}
              </TabsContent>

              <TabsContent value="templates" className="space-y-3">
                {templates.length === 0 && (
                  <p className="py-4 text-center text-sm text-muted-foreground">
                    Chưa có mẫu. Ở form tạo trận, bấm "Lưu mẫu" để tạo.
                  </p>
                )}
                {templates.map((template) => (
                  <div key={template.id} className="flex items-center gap-3 rounded-lg border p-3">
                    {renaming?.id === template.id ? (
                      <form
                        className="flex flex-1 flex-wrap items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const name = renaming.name.trim();
                          if (name) {
                            void change(() => saveTemplate({ ...template, name }), "Đã đổi tên mẫu", "Không thể đổi tên");
                          }
                        }}
                      >
                        <Input
                          autoFocus
                          aria-label="Tên mẫu"
                          className="h-9 min-w-0 flex-1"
                          value={renaming.name}
                          onChange={(e) => setRenaming({ id: template.id, name: e.target.value })}
                        />
                        <Button type="submit" size="sm" disabled={busy || !renaming.name.trim()}>
                          Lưu
                        </Button>
                        <Button type="button" variant="outline" size="sm" onClick={() => setRenaming(null)}>
                          Hủy
                        </Button>
                      </form>
                    ) : (
                      <>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{template.name}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {template.isDefault && <span className="font-medium text-primary">Mặc định. </span>}
                            {template.venueName || "Chưa đặt sân"}
                          </p>
                        </div>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={`Thao tác với mẫu ${template.name}`}>
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {!template.isDefault && (
                              <DropdownMenuItem
                                onSelect={() =>
                                  change(
                                    () => saveTemplate({ ...template, isDefault: true }),
                                    `"${template.name}" là mẫu mặc định`,
                                    "Không thể đặt mẫu mặc định",
                                  )
                                }
                              >
                                Dùng làm mặc định
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem onSelect={() => setRenaming({ id: template.id, name: template.name })}>
                              Đổi tên
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              className="text-destructive focus:text-destructive"
                              onSelect={() => setDeleteTarget({ kind: "template", key: template.id })}
                            >
                              Xóa mẫu
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </>
                    )}
                  </div>
                ))}
              </TabsContent>
            </Tabs>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={runTarget !== null} onOpenChange={(open) => !open && setRunTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Tạo trận ngay?</AlertDialogTitle>
            <AlertDialogDescription>
              {runTarget &&
                `Tạo một trận thật vào ${nextMatchDateLabel(runTarget.schedule.matchDayOfWeek, runTarget.schedule.matchTime)} và mở điểm danh. Lịch hàng tuần vẫn chạy như cũ, nên tuần này có thể có hai trận.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Hủy</AlertDialogCancel>
            <AlertDialogAction onClick={handleRunNow}>Tạo trận</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteTarget?.kind === "template" ? `Xóa mẫu "${deletedTemplate?.name}"?` : "Xóa lịch này?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.kind === "template" ? "Không khôi phục được." : "Trận đã tạo không bị ảnh hưởng."}
              {deletedTemplate?.schedule?.enabled && " Lịch tự động của mẫu này cũng dừng."}
              {deletedTemplate && groupSchedule?.templateId === deletedTemplate.id &&
                " Lịch chung đang dùng mẫu này, sau khi xóa sẽ tạo trận với thông tin trống."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Hủy</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Xóa
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
