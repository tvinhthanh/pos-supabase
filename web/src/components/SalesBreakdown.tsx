"use client";

import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, PieChart, UtensilsCrossed, Layers } from "lucide-react";

import api from "@/utils/api";

interface ProductRow { product_name: string; category: string; quantity: number; revenue: number; cost: number; orders: number }
interface CategoryRow { category: string; quantity: number; revenue: number }
interface OptionRow { group_name: string; option_name: string; quantity: number; extra_revenue: number }
interface ProductOptionRow extends OptionRow { product_name: string }
interface Breakdown {
  totals: { orders: number; quantity: number; revenue: number; cost: number };
  products: ProductRow[];
  categories: CategoryRow[];
  options: OptionRow[];
  product_options: ProductOptionRow[];
}

type Tab = "products" | "options" | "categories";

const money = (v: number) => `${Math.round(Number(v) || 0).toLocaleString("vi-VN")}đ`;
const num = (v: number) => Math.round(Number(v) || 0).toLocaleString("vi-VN");
const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : 0);

/** Gom danh sách tùy chọn theo tên nhóm, giữ thứ tự bán nhiều → ít trong nhóm. */
function groupOptions<T extends OptionRow>(rows: T[]) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.group_name) || [];
    list.push(row);
    map.set(row.group_name, list);
  }
  return Array.from(map, ([group, items]) => ({
    group,
    items: items.sort((a, b) => b.quantity - a.quantity),
    total: items.reduce((s, r) => s + Number(r.quantity), 0),
  }));
}

function Bar({ value, tone = "indigo" }: { value: number; tone?: "indigo" | "emerald" }) {
  return (
    <div className="h-1.5 w-full rounded-full bg-slate-800/70 overflow-hidden">
      <div
        className={`h-full rounded-full ${tone === "emerald" ? "bg-emerald-500" : "bg-indigo-500"}`}
        style={{ width: `${Math.max(2, Math.min(100, value))}%` }}
      />
    </div>
  );
}

function OptionGroupCard({ group, items, total }: { group: string; items: OptionRow[]; total: number }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4">
      <div className="flex items-baseline justify-between mb-3">
        <h4 className="text-sm font-bold text-slate-200">{group}</h4>
        <span className="text-[11px] text-slate-500">{num(total)} phần</span>
      </div>
      <ul className="space-y-2.5">
        {items.map((it) => (
          <li key={it.option_name}>
            <div className="flex items-baseline justify-between gap-3 text-xs">
              <span className="text-slate-300 truncate">{it.option_name}</span>
              <span className="shrink-0 text-slate-400">
                <b className="text-slate-200">{num(it.quantity)}</b>
                <span className="text-slate-500"> · {pct(it.quantity, total).toFixed(0)}%</span>
                {it.extra_revenue > 0 && <span className="ml-2 text-emerald-500">+{money(it.extra_revenue)}</span>}
              </span>
            </div>
            <div className="mt-1"><Bar value={pct(it.quantity, total)} tone="emerald" /></div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function SalesBreakdown({ startDate, endDate }: { startDate: string; endDate: string }) {
  const [tab, setTab] = useState<Tab>("products");
  const [expanded, setExpanded] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery<Breakdown>({
    queryKey: ["salesBreakdown", startDate, endDate],
    queryFn: async () => {
      const res = await api.get(`/api/v1/reports/sales-breakdown?start_date=${startDate}&end_date=${endDate}`);
      return res.data;
    },
  });

  const optionGroups = useMemo(() => groupOptions(data?.options || []), [data]);
  const optionsByProduct = useMemo(() => {
    const map = new Map<string, ReturnType<typeof groupOptions<ProductOptionRow>>>();
    const byProduct = new Map<string, ProductOptionRow[]>();
    for (const row of data?.product_options || []) {
      const list = byProduct.get(row.product_name) || [];
      list.push(row);
      byProduct.set(row.product_name, list);
    }
    byProduct.forEach((rows, name) => map.set(name, groupOptions(rows)));
    return map;
  }, [data]);

  const totals = data?.totals || { orders: 0, quantity: 0, revenue: 0, cost: 0 };
  const maxProductQty = Math.max(1, ...(data?.products || []).map((p) => Number(p.quantity)));

  // short: nhãn gọn cho điện thoại để 3 tab vừa một hàng
  const tabs: { key: Tab; label: string; short: string; icon: React.ElementType }[] = [
    { key: "products", label: "Theo món", short: "Món", icon: UtensilsCrossed },
    { key: "options", label: "Theo sốt / size", short: "Sốt/size", icon: Layers },
    { key: "categories", label: "Danh mục", short: "Danh mục", icon: PieChart },
  ];

  return (
    <section className="glass-panel p-6 rounded-2xl space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-400 uppercase tracking-wider">Thống kê bán hàng</h3>
          <p className="text-xs text-slate-500 mt-0.5">Món nào bán chạy, sốt và size nào được chọn nhiều trong kỳ đã chọn.</p>
        </div>
        <div role="tablist" className="flex w-full md:w-auto gap-1 p-1 bg-slate-900 border border-slate-800 rounded-xl self-start">
          {tabs.map(({ key, label, short, icon: Icon }) => (
            <button
              key={key}
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`flex flex-1 md:flex-none items-center justify-center gap-1.5 whitespace-nowrap px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === key ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span className="sm:hidden">{short}</span>
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {[
          ["Số đơn", num(totals.orders)],
          ["Số phần bán", num(totals.quantity)],
          ["Doanh thu món", money(totals.revenue)],
        ].map(([label, value]) => (
          <div key={label} className="p-3 bg-slate-900/40 border border-slate-850 rounded-xl">
            <span className="text-[10px] text-slate-500 font-semibold block uppercase">{label}</span>
            <span className="text-sm font-bold text-slate-100 block mt-1">{value}</span>
          </div>
        ))}
      </div>

      {isLoading && <p className="text-xs text-slate-500 py-6 text-center">Đang tải thống kê…</p>}
      {error && (
        <p className="text-xs text-rose-500 py-6 text-center">
          Không tải được thống kê: {(error as any)?.response?.data?.detail || (error as Error).message}
        </p>
      )}
      {data && totals.quantity === 0 && (
        <p className="text-xs text-slate-500 py-6 text-center">Chưa có món nào được bán trong khoảng ngày này.</p>
      )}

      {data && totals.quantity > 0 && tab === "products" && (
        <div className="overflow-x-auto -mx-2">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-[10px] uppercase text-slate-500 border-b border-slate-800">
                <th className="text-left font-semibold py-2 px-2 w-8">#</th>
                <th className="text-left font-semibold py-2 px-2">Món</th>
                <th className="text-right font-semibold py-2 px-2">SL</th>
                <th className="text-right font-semibold py-2 px-2">Doanh thu</th>
                <th className="text-left font-semibold py-2 px-2 w-1/4 hidden md:table-cell">Tỉ trọng doanh thu</th>
              </tr>
            </thead>
            <tbody>
              {data.products.map((p, i) => {
                const key = `${p.product_name}|${p.category}`;
                const groups = optionsByProduct.get(p.product_name);
                const open = expanded === key;
                return (
                  <React.Fragment key={key}>
                    <tr
                      className={`border-b border-slate-850 ${groups ? "cursor-pointer hover:bg-slate-850/50" : ""}`}
                      onClick={() => groups && setExpanded(open ? null : key)}
                    >
                      <td className="py-2.5 px-2 text-slate-500">{i + 1}</td>
                      <td className="py-2.5 px-2">
                        <div className="flex items-center gap-1.5">
                          {groups ? (
                            open ? <ChevronDown className="w-3.5 h-3.5 text-indigo-400 shrink-0" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          ) : <span className="w-3.5 shrink-0" />}
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-200 block truncate">{p.product_name}</span>
                            <span className="text-[10px] text-slate-500">{p.category}</span>
                          </div>
                        </div>
                        <div className="mt-1.5 md:hidden"><Bar value={(p.quantity / maxProductQty) * 100} /></div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-bold text-slate-200">{num(p.quantity)}</td>
                      <td className="py-2.5 px-2 text-right text-slate-300 whitespace-nowrap">{money(p.revenue)}</td>
                      <td className="py-2.5 px-2 hidden md:table-cell">
                        <div className="flex items-center gap-2">
                          <Bar value={pct(p.revenue, totals.revenue)} />
                          <span className="text-[10px] text-slate-500 w-9 text-right">{pct(p.revenue, totals.revenue).toFixed(1)}%</span>
                        </div>
                      </td>
                    </tr>
                    {open && groups && (
                      <tr className="border-b border-slate-850">
                        <td />
                        <td colSpan={4} className="py-3 px-2">
                          <div className="grid gap-3 sm:grid-cols-2">
                            {groups.map((g) => <OptionGroupCard key={g.group} {...g} />)}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          <p className="text-[10px] text-slate-500 mt-3 px-2">
            Bấm vào món có mũi tên để xem size / sốt khách chọn. Món cũ trước khi gộp vẫn hiện tên cũ như trên hóa đơn.
          </p>
        </div>
      )}

      {data && totals.quantity > 0 && tab === "options" && (
        optionGroups.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">Chưa có đơn nào chọn size / sốt trong khoảng ngày này.</p>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {optionGroups.map((g) => <OptionGroupCard key={g.group} {...g} />)}
          </div>
        )
      )}

      {data && totals.quantity > 0 && tab === "categories" && (
        <ul className="space-y-3">
          {data.categories.map((c) => (
            <li key={c.category}>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="font-semibold text-slate-200">{c.category}</span>
                <span className="text-slate-400">
                  {num(c.quantity)} phần · <b className="text-slate-200">{money(c.revenue)}</b>
                  <span className="text-slate-500"> · {pct(c.revenue, totals.revenue).toFixed(1)}%</span>
                </span>
              </div>
              <div className="mt-1"><Bar value={pct(c.revenue, totals.revenue)} /></div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
