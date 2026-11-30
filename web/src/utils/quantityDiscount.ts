/**
 * Giảm giá theo số lượng món — PHẢI khớp app.quantity_discount trong DB
 * (migration 20261130000100), vì DB kiểm tiền khách trả = tổng - giảm.
 *
 * Mỗi món: cứ đủ bulk_min_qty phần (gộp mọi tùy chọn, bỏ dòng tặng / đã hủy)
 * thì giảm bulk_discount đồng. VD "2 phần -5k": 3 phần -5k, 4 phần -10k.
 */

export interface BulkRule {
  bulk_min_qty?: number | null;
  bulk_discount?: number | null;
}

export interface QuantityDiscountLine {
  productId: number;
  name: string;
  quantity: number;
  bundles: number;
  amount: number;
}

const CANCELLED = new Set(["kitchen_cancelled", "refunded"]);

export const hasBulkRule = (p: BulkRule | null | undefined) =>
  Number(p?.bulk_min_qty || 0) >= 2 && Number(p?.bulk_discount || 0) > 0;

export const bulkRuleLabel = (p: BulkRule) =>
  `Mua ${p.bulk_min_qty} giảm ${Number(p.bulk_discount).toLocaleString("vi-VN")}đ`;

export function quantityDiscounts(
  lines: { id: number; name: string; quantity: number; comp?: string; status?: string }[],
  productsById: Map<number, BulkRule & { name?: string }>,
): QuantityDiscountLine[] {
  const counts = new Map<number, { name: string; quantity: number }>();
  for (const line of lines) {
    if (line.comp || (line.status && CANCELLED.has(line.status))) continue;
    const row = counts.get(line.id) || { name: line.name, quantity: 0 };
    row.quantity += line.quantity;
    counts.set(line.id, row);
  }
  const result: QuantityDiscountLine[] = [];
  counts.forEach((row, productId) => {
    const product = productsById.get(productId);
    if (!product || !hasBulkRule(product)) return;
    const bundles = Math.floor(row.quantity / Number(product.bulk_min_qty));
    if (bundles <= 0) return;
    result.push({
      productId,
      name: product.name || row.name,
      quantity: row.quantity,
      bundles,
      amount: bundles * Number(product.bulk_discount),
    });
  });
  return result;
}
