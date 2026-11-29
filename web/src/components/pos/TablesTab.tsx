"use client";

import React, { useState } from "react";
import { ShoppingBag, Users } from "lucide-react";

import { orderItemCount } from "@/components/pos/helpers";

interface Props {
  tables: any[];
  areas: any[];
  loading?: boolean;
  selectedTableId: number | null;
  /** table_id → đơn nháp đang mở của bàn đó */
  openOrdersByTable: Map<number, any>;
  /** Bàn đang giữ giỏ tạm (đã chọn món nhưng chưa lưu) */
  heldTableIds?: Set<number>;
  onSelectTable: (table: any) => void;
  onSelectTakeaway: () => void;
}

type Filter = "all" | "free" | "busy";

const minutesSince = (iso?: string) => {
  if (!iso) return null;
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  return Number.isFinite(diff) && diff >= 0 ? diff : null;
};

/**
 * Bước 1 khi gọi món: chọn "Mang về" hoặc một bàn.
 * Bàn chia theo khu vực, bàn đang có khách nổi bật kèm số món · tiền · thời gian ngồi.
 */
export default function TablesTab({
  tables, areas, loading, selectedTableId, openOrdersByTable, heldTableIds, onSelectTable, onSelectTakeaway,
}: Props) {
  const [filter, setFilter] = useState<Filter>("all");

  const busyCount = tables.filter((t: any) => openOrdersByTable.has(t.id)).length;
  const freeCount = tables.length - busyCount;

  const visible = tables.filter((t: any) => {
    const busy = openOrdersByTable.has(t.id);
    return filter === "all" || (filter === "busy" ? busy : !busy);
  });

  // Nhóm theo khu vực, giữ thứ tự khu vực; bàn không thuộc khu nào để cuối
  const groups: { key: string; name: string; tables: any[] }[] = [];
  for (const area of areas) {
    const list = visible.filter((t: any) => t.area_id === area.id);
    if (list.length) groups.push({ key: `a${area.id}`, name: area.name, tables: list });
  }
  const orphan = visible.filter((t: any) => !areas.some((a: any) => a.id === t.area_id));
  if (orphan.length) groups.push({ key: "none", name: areas.length ? "Khác" : "", tables: orphan });
  const showAreaHeaders = groups.length > 1 || (groups[0]?.name && areas.length > 1);

  const filters: { value: Filter; label: string }[] = [
    { value: "all", label: `Tất cả (${tables.length})` },
    { value: "free", label: `Trống (${freeCount})` },
    { value: "busy", label: `Có khách (${busyCount})` },
  ];

  return (
    <div className="flex-1 overflow-y-auto pr-1 pb-28 lg:pb-8 space-y-6">
      <button
        type="button"
        onClick={onSelectTakeaway}
        className="w-full flex items-center gap-4 rounded-2xl border-2 border-emerald-500/40 bg-emerald-500/10 px-5 py-5 text-left transition-all hover:border-emerald-500 hover:bg-emerald-500/15 focus:outline-none focus:ring-2 focus:ring-emerald-500"
      >
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
          <ShoppingBag className="h-6 w-6" />
        </span>
        <span className="min-w-0">
          <span className="block text-lg font-bold text-slate-100">Mang về</span>
          <span className="block text-xs font-semibold text-slate-500">Khách lấy đi, thanh toán ngay</span>
        </span>
      </button>

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-200">
            <Users className="h-4 w-4 text-indigo-400" />
            Ăn tại bàn
          </h3>
          {tables.length > 0 && (
            <div className="flex gap-1 rounded-xl border border-slate-800 bg-slate-900 p-0.5">
              {filters.map((f) => (
                <button
                  type="button"
                  key={f.value}
                  onClick={() => setFilter(f.value)}
                  className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-all ${
                    filter === f.value ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {loading ? (
          <div className="flex min-h-40 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900/40">
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-indigo-500" />
          </div>
        ) : tables.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/40 px-4 py-10 text-center text-sm font-semibold text-slate-500">
            Chưa có bàn nào được cấu hình
          </div>
        ) : visible.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-slate-900/40 px-4 py-10 text-center text-sm font-semibold text-slate-500">
            {filter === "free" ? "Hết bàn trống" : "Chưa có bàn nào có khách"}
          </div>
        ) : (
          <div className="space-y-5">
            {groups.map((group) => (
              <div key={group.key}>
                {showAreaHeaders && group.name && (
                  <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">{group.name}</h4>
                )}
                <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-6">
                  {group.tables.map((table: any) => {
                    const order = openOrdersByTable.get(table.id);
                    const busy = Boolean(order);
                    const held = heldTableIds?.has(table.id);
                    const mins = busy ? minutesSince(order.date) : null;
                    const amount = Number(order?.final_amount ?? order?.total_amount ?? 0);
                    return (
                      <button
                        type="button"
                        key={table.id}
                        onClick={() => onSelectTable(table)}
                        className={`relative flex min-h-24 flex-col items-center justify-center rounded-2xl border-2 p-2.5 text-center transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                          selectedTableId === table.id
                            ? "border-indigo-500 bg-indigo-500/10"
                            : busy
                              ? "border-amber-500/60 bg-amber-500/10 hover:border-amber-500"
                              : "border-slate-800 bg-slate-900/70 hover:border-indigo-500/60"
                        }`}
                      >
                        {held && (
                          <span className="absolute left-1.5 top-1.5 h-2 w-2 rounded-full bg-indigo-400" title="Có món chưa lưu" />
                        )}
                        <span className="text-base font-bold text-slate-100">{table.name}</span>
                        {busy ? (
                          <>
                            <span className="mt-1 text-[11px] font-bold text-amber-500 dark:text-amber-300">
                              {orderItemCount(order)} món · {amount.toLocaleString("vi-VN")}đ
                            </span>
                            {mins !== null && (
                              <span className="text-[10px] font-semibold text-slate-500">
                                {mins < 60 ? `${mins} phút` : `${Math.floor(mins / 60)}g${String(mins % 60).padStart(2, "0")}`}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="mt-1 text-[11px] font-semibold text-slate-500">Trống</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
