export const INTERNAL_EMAIL_DOMAIN = "acct.bunpay.local";

export const normalizeUsername = (value: string) => value.trim().toLowerCase();

export const isValidUsername = (value: string) =>
  /^[a-z0-9._-]{3,30}$/.test(normalizeUsername(value));

export const toLoginEmail = (identifier: string): string => {
  const trimmed = identifier.trim();
  if (!trimmed) return "";
  if (trimmed.includes("@")) return trimmed;
  return `${normalizeUsername(trimmed)}@${INTERNAL_EMAIL_DOMAIN}`;
};

export const suggestUsername = (name = ""): string => {
  const base = String(name)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9._-]+/g, "")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 24);
  return base.length >= 3 ? base : `${base || "mem"}123`;
};

export const formatVnd = (amount: number): string =>
  `${Math.round(Number(amount) || 0).toLocaleString("vi-VN")} đ`;

export const isStaffRole = (role?: string | null): boolean =>
  role === "owner" || role === "user";

export const accountErrorMessage = (code: string): string => {
  const map: Record<string, string> = {
    INVALID_USERNAME: "Tên đăng nhập chỉ gồm chữ thường, số, dấu chấm, gạch ngang/dưới (3–30 ký tự).",
    USERNAME_EXISTS: "Tên đăng nhập đã có người dùng. Hãy chọn tên khác.",
    INVALID_PASSWORD: "Mật khẩu phải từ 8 đến 128 ký tự.",
    INVALID_NAME: "Tên hiển thị không hợp lệ (1–60 ký tự).",
    MEMBER_ALREADY_LINKED: "Thành viên này đã được liên kết tài khoản.",
    ACCOUNT_ALREADY_LINKED_IN_GROUP: "Tài khoản này đã gắn với một thành viên khác trong cùng nhóm.",
    MEMBER_NOT_LINKED: "Thành viên này chưa có tài khoản.",
    ACCOUNT_NOT_FOUND: "Không tìm thấy tài khoản.",
    CANNOT_RESET_STAFF_PASSWORD: "Chỉ chủ nền tảng (Owner) mới đặt lại được mật khẩu của tài khoản quản trị.",
    INVITE_NOT_FOUND: "Link mời không tồn tại hoặc không hợp lệ.",
    INVITE_USED: "Link mời này đã được sử dụng.",
    INVITE_EXPIRED: "Link mời này đã hết hạn.",
    INVITE_REVOKED: "Link mời này đã bị thu hồi.",
    PASSWORD_CHANGE_REQUIRED: "Bạn cần đổi mật khẩu lần đầu trước khi tiếp tục.",
    LOGIN_REQUIRED: "Vui lòng đăng nhập để thực hiện thao tác này.",
    PLATFORM_ACCESS_DENIED: "Tài khoản không có quyền truy cập.",
    INVALID_ACCOUNT_NUMBER: "Số tài khoản ngân hàng không hợp lệ.",
  };
  return map[code] || code || "Đã có lỗi xảy ra. Vui lòng thử lại.";
};
