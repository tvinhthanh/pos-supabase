"use client";

import React from "react";
import { ChevronRight, ClipboardList, PencilLine, ShoppingBag } from "lucide-react";

import { lineDisplayName } from "@/utils/productOptions";
import { orderCode, orderItemCount } from "@/components/pos/helpers";

interface HeldSummary {
  key: string;
  label: string;
  itemCount: number;
  amount: number;
}

interface Props {
  /** Đơn nháp trên server (status = draft): đã lưu bàn / báo bếp nhưng chưa thanh toán */
  orders: any[];
  tables: any[];
  /** Giỏ đang chọn dở trên máy này, chưa lưu lên server */
  held: HeldSummary[];
  onOpenTable: (table: any) => void;
  /** Đơn không gắn bàn: mở thẳng theo mã đơn */
  onOpenOrder: (order: any) => void;
  onOpenHeld: (key: string) => void;
}

const sinceLabel = (iso?: string) => {
  if (!iso) return "";
  const mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  if (!Number.isFinite(mins)) return "";
  return mins < 60 ? `${mins} phút` : `${Math.floor(mins / 60)} giờ ${mins % 60} phút`;
};

const kitchenState = (order: any) => {
  const items = order.items || [];
  const waiting = items.filter((i: any) => i.status === "pending").length;
  const cooking = items.filter((i: any) => i.status === "sent_to_kitchen").length;
  const served = items.filter((i: any) => i.status === "served").length;
  if (items.length && served === items.length) return { label: "Đã ra đủ món", tone: "emerald" };
  if (cooking) return { label: `Bếp đang làm ${cooking}`, tone: "amber" };
  if (waiting) return { label: "Chưa báo bếp", tone: "slate" };
  return { label: "Chưa có món", tone: "slate" };
};

const TONES: Record<string, string> = {
  emerald: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  amber: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  slate: "border-slate-700 bg-slate-900 text-slate-400",
};

/** Tab "Đang mở": mọi đơn chưa xong (chưa thanh toán) + giỏ đang làm dở trên máy này. */
export default function OpenOrdersTab({ orders, tables, held, onOpenTable, onOpenOrder, onOpenHeld }: Props) {
  const sorted = [...orders].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
  const total = sorted.reduce((sum, o) => sum + Number(o.final_amount ?? o.total_amount ?? 0), 0);

  return (
    <div className="flex-1 overflow-y-auto pr-1 pb-28 lg:pb-8 space-y-6">
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-200">
            <ClipboardList className="h-4 w-4 text-indigo-400" />
            Đơn chưa thanh toán ({sorted.length})
          </h3>
          {sorted.length > 0 && (
            <span className="text-xs font-semibold text-slate-500">
              Tổng đang chờ thu: <b className="text-emerald-600 dark:text-emerald-400">{total.toLocaleString("vi-VN")}đ</b>
            </span>
          )}
        </div>

        {sorted.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/40 px-4 py-10 text-center text-sm font-semibold text-slate-500">
            Không có đơn nào đang mở
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {sorted.map((order: any) => {
              const table = tables.find((t: any) => t.id === order.table_id);
              const state = kitchenState(order);
              const amount = Number(order.final_amount ?? order.total_amount ?? 0);
              const items = order.items || [];
              return (
                <button
                  type="button"
                  key={order.id}
                  onClick={() => (table ? onOpenTable(table) : onOpenOrder(order))}
                  title={`Mở ${table ? table.name : `đơn ${orderCode(order)}`} để thêm món / thanh toán`}
                  className="group flex flex-col rounded-2xl border border-slate-800 bg-slate-950/70 p-4 text-left transition-all hover:border-indigo-500"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <span className="block truncate text-base font-bold text-slate-100">
                        {table?.name || "Không gắn bàn"}
                      </span>
                      <span className="block text-[11px] font-semibold text-slate-500">
                        {orderCode(order)} · {sinceLabel(order.date)}
                        {order.customer_name ? ` · ${order.customer_name}` : ""}
                      </span>
                    </div>
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${TONES[state.tone]}`}>
                      {state.label}
                    </span>
                  </div>
                  <ul className="mt-3 space-y-1 text-xs text-slate-400">
                    {items.slice(0, 4).map((item: any) => (
                      <li key={item.id} className={`flex justify-between gap-2 ${item.status === "served" ? "text-slate-500 line-through" : ""}`}>
                        <span className="truncate">{lineDisplayName(item.product_name, item.options)}</span>
                        <span className="shrink-0 font-semibold">×{item.quantity}</span>
                      </li>
                    ))}
                    {items.length > 4 && <li className="text-[11px] text-slate-500">+ {items.length - 4} món khác</li>}
                  </ul>
                  <div className="mt-3 flex items-center justify-between border-t border-slate-800 pt-2.5">
                    <span className="text-xs font-semibold text-slate-500">{orderItemCount(order)} món</span>
                    <span className="flex items-center gap-1 text-sm font-bold text-emerald-600 dark:text-emerald-400">
                      {amount.toLocaleString("vi-VN")}đ
                      <ChevronRight className="h-4 w-4 text-slate-500 group-hover:text-indigo-400" />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {held.length > 0 && (
        <section>
          <h3 className="mb-1 flex items-center gap-1.5 text-sm font-bold text-slate-200">
            <PencilLine className="h-4 w-4 text-indigo-400" />
            Đang chọn dở trên máy này ({held.length})
          </h3>
          <p className="mb-3 text-[11px] font-semibold text-slate-500">Món chưa lưu bàn / chưa thanh toán — bếp chưa nhận.</p>
          <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
            {held.map((h) => (
              <button
                type="button"
                key={h.key}
                onClick={() => onOpenHeld(h.key)}
                className="flex items-center gap-3 rounded-2xl border border-dashed border-indigo-500/50 bg-indigo-500/5 p-4 text-left hover:border-indigo-500"
              >
                {h.key === "takeaway" && <ShoppingBag className="h-5 w-5 shrink-0 text-emerald-500" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-bold text-slate-100">{h.label}</span>
                  <span className="block text-[11px] font-semibold text-slate-500">{h.itemCount} món chưa lưu</span>
                </span>
                <span className="text-sm font-bold text-slate-300">{h.amount.toLocaleString("vi-VN")}đ</span>
                <ChevronRight className="h-4 w-4 text-slate-500" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
