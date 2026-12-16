# Admin Members Page UX Refactor (v1)

## Goal
Simplify and modernize `/g/:groupId/admin/members` (`Members.tsx`) so adding, searching, filtering, and managing members is fast and readable on both mobile and desktop, without altering any Firestore or API logic.

## Changes
1. **Header & Add Member Dialog**:
   - Move "Thêm thành viên mới" into a primary `+ Thêm thành viên` button in the header that opens a focused Dialog.
   - Keep `Đồng bộ ELO` right beside it in the header actions.
2. **Unified Toolbar & Sticky Bulk Bar**:
   - Combine search input, `Hiện inactive` switch, member count, and `Chọn tất cả` into one compact toolbar.
   - Make the bulk action bar sticky (`sticky top-2 z-20`) when members are selected.
3. **Responsive Member Row**:
   - Clean 2-line mobile / horizontal desktop layout: Checkbox + Avatar + Name/Nickname + compact status badges on left/top; right-aligned `Tổng đã trả` (`tabular-nums`) + Edit button + `...` (`MoreHorizontal`) menu for `Miễn chia tiền`, `Tôi là thành viên này` / `Hủy liên kết`, and `Xoá`.
4. **Modal Scrolling**:
   - Add `max-h-[85vh] overflow-y-auto` to `MemberDetails` and Edit modals.
5. **Verification, Commit & Deploy**:
   - Run `npx tsc --noEmit`, `npm run build`, commit all changes, and run `firebase deploy --only hosting`.
