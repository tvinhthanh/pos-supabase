/** Hàm dùng chung giữa trang POS và các tab con của nó. */

export const PAYMENT_METHODS = [
  { value: "cash", label: "Tiền mặt" },
  { value: "bank_transfer", label: "Chuyển khoản" },
  { value: "momo", label: "Momo" },
  { value: "zalopay", label: "ZaloPay" },
];

export const paymentLabel = (value: string) =>
  PAYMENT_METHODS.find((method) => method.value === value)?.label || value;

/**
 * Ngày bán hàng bắt đầu lúc 6h sáng (giờ máy): quán bán từ trưa tới 2h đêm hôm sau
 * vẫn tính là MỘT ngày. Không theo ca vì ca có thể treo qua nhiều ngày.
 */
export const BUSINESS_DAY_START_HOUR = 6;

/** Khoảng [from, to) của ngày bán hàng chứa thời điểm `at`. */
export const businessDayRange = (at: Date = new Date()) => {
  const from = new Date(at);
  from.setHours(BUSINESS_DAY_START_HOUR, 0, 0, 0);
  if (at < from) from.setDate(from.getDate() - 1);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  return { from, to };
};

export const isInBusinessDay = (iso: string, at: Date = new Date()) => {
  const { from, to } = businessDayRange(at);
  const t = new Date(iso);
  return t >= from && t < to;
};

/** Mã đơn để hiển thị: DDMMYY-STT theo ngày (DB cấp); đơn cũ chưa có mã thì về #id. */
export const orderCode = (order: { order_code?: string | null; id?: number | string | null } | null | undefined) =>
  order?.order_code || (order?.id != null ? `#${order.id}` : "");

export const orderItemCount =(order: any) =>
  (order?.items || []).reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0);

export const pendingKitchenItemCount = (order: any) =>
  (order?.items || [])
    .filter((item: any) => item.status !== "served")
    .reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0);
