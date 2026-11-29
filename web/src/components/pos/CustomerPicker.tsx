"use client";

import React, { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, User, UserPlus, X } from "lucide-react";

import api from "@/utils/api";

export interface PosCustomer {
  id: number;
  name: string;
  phone: string | null;
  points: number;
  /** Hạng thành viên: Đồng / Bạc / Vàng — tự lên hạng theo tổng chi tiêu */
  tier?: string | null;
  total_spent?: number;
}

const TIER_STYLES: Record<string, string> = {
  "Vàng": "border-amber-400/60 bg-amber-400/15 text-amber-700 dark:text-amber-300",
  "Bạc": "border-slate-400/60 bg-slate-400/15 text-slate-600 dark:text-slate-200",
  "Đồng": "border-orange-700/40 bg-orange-700/10 text-orange-700 dark:text-orange-300",
};

export function TierBadge({ tier }: { tier?: string | null }) {
  if (!tier) return null;
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[9px] font-bold ${TIER_STYLES[tier] || TIER_STYLES["Đồng"]}`}>
      {tier}
    </span>
  );
}

interface Props {
  customer: PosCustomer | null;
  /** Chữ đang gõ trong ô tìm (giữ cùng giỏ tạm) */
  query: string;
  onQueryChange: (q: string) => void;
  onChange: (customer: PosCustomer | null) => void;
}

const looksLikePhone = (q: string) => /^[+\d][\d\s.-]{5,}$/.test(q.trim());

const errorText = (err: any) => {
  const msg = err?.response?.data?.detail || err?.message || "";
  if (/duplicate|unique|23505/i.test(msg)) return "SĐT này đã có khách khác — tìm theo SĐT để chọn.";
  return msg || "Không tạo được khách hàng.";
};

/**
 * Chọn khách cho đơn: gõ SĐT hoặc tên (một phần cũng được) để lọc;
 * không có thì tạo khách mới ngay — chỉ cần tên, SĐT tùy chọn.
 */
export default function CustomerPicker({ customer, query, onQueryChange, onChange }: Props) {
  const [debounced, setDebounced] = useState(query);
  const [focused, setFocused] = useState(false);
  const [creating, setCreating] = useState<{ name: string; phone: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const { data: results = [], isFetching } = useQuery({
    queryKey: ["customerFind", debounced],
    queryFn: async () => {
      const res = await api.get(`/api/v1/pos/customers/find?q=${encodeURIComponent(debounced)}`);
      return res.data as PosCustomer[];
    },
    enabled: !customer && debounced.length >= 1,
    staleTime: 10_000,
  });

  const startCreate = () => {
    const q = query.trim();
    setError("");
    setCreating(looksLikePhone(q) ? { name: "", phone: q.replace(/[\s.-]/g, "") } : { name: q, phone: "" });
  };

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!creating || !creating.name.trim()) return;
    setSaving(true);
    setError("");
    try {
      const res = await api.post("/api/v1/pos/customers", { name: creating.name, phone: creating.phone });
      onChange(res.data);
      onQueryChange(res.data.phone || res.data.name);
      setCreating(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  if (customer) {
    return (
      <div className="flex items-center justify-between p-2.5 bg-indigo-500/5 border border-indigo-500/25 rounded-xl">
        <div className="min-w-0">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-indigo-400">
            <span className="truncate">{customer.name}</span>
            <TierBadge tier={customer.tier} />
          </span>
          <span className="text-[10px] text-slate-500 block font-semibold">
            {customer.phone || "Chưa có SĐT"} · {customer.points} điểm
            {customer.total_spent ? ` · đã mua ${Number(customer.total_spent).toLocaleString("vi-VN")}đ` : ""}
          </span>
          {(customer.tier === "Vàng" || customer.tier === "Bạc") && (
            <span className="mt-0.5 block text-[10px] font-semibold text-pink-600 dark:text-pink-300">
              Khách ruột — có thể bấm biểu tượng quà trên món để tặng
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => { onChange(null); onQueryChange(""); }}
          className="text-[10px] text-slate-400 hover:text-rose-400 font-semibold shrink-0"
        >
          Gỡ bỏ
        </button>
      </div>
    );
  }

  if (creating) {
    return (
      <form onSubmit={submitCreate} className="space-y-2 rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-bold text-slate-200">
            <UserPlus className="h-3.5 w-3.5 text-indigo-400" /> Khách mới
          </span>
          <button type="button" onClick={() => setCreating(null)} aria-label="Hủy tạo khách" className="text-slate-500 hover:text-slate-200">
            <X className="h-4 w-4" />
          </button>
        </div>
        <input
          autoFocus
          required
          maxLength={80}
          value={creating.name}
          onChange={(e) => setCreating({ ...creating, name: e.target.value })}
          placeholder="Tên khách (bắt buộc)"
          className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
        />
        <input
          type="tel"
          inputMode="tel"
          maxLength={20}
          value={creating.phone}
          onChange={(e) => setCreating({ ...creating, phone: e.target.value })}
          placeholder="SĐT (không bắt buộc)"
          className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
        />
        {error && <p className="text-[11px] text-rose-400">{error}</p>}
        <button
          type="submit"
          disabled={saving || !creating.name.trim()}
          className="w-full flex items-center justify-center gap-1.5 rounded-xl bg-indigo-600 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Tạo và chọn khách này
        </button>
      </form>
    );
  }

  const showList = focused && query.trim().length > 0;

  return (
    <div className="relative">
      <User className="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-500" />
      <input
        type="text"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onFocus={() => setFocused(true)}
        // Trễ một nhịp để kịp nhận click vào danh sách
        onBlur={() => setTimeout(() => setFocused(false), 150)}
        placeholder="Khách hàng: SĐT hoặc tên"
        aria-label="Tìm khách hàng theo SĐT hoặc tên"
        className="w-full pl-8 pr-8 py-2 bg-slate-950 border border-slate-850 rounded-xl text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
      />
      {isFetching && <Loader2 className="absolute right-3 top-2.5 h-3.5 w-3.5 animate-spin text-slate-500" />}

      {showList && (
        <div className="absolute bottom-full left-0 right-0 z-20 mb-1 max-h-64 overflow-y-auto rounded-xl border border-slate-800 bg-slate-900 shadow-2xl">
          {results.map((c) => (
            <button
              type="button"
              key={c.id}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { onChange(c); onQueryChange(c.phone || c.name); setFocused(false); }}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-slate-800"
            >
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 font-semibold text-slate-200">
                  <span className="truncate">{c.name}</span>
                  <TierBadge tier={c.tier} />
                </span>
                <span className="block text-[10px] text-slate-500">{c.phone || "Chưa có SĐT"}</span>
              </span>
              <span className="shrink-0 text-[10px] font-semibold text-slate-500">{c.points} điểm</span>
            </button>
          ))}
          {!isFetching && debounced === query.trim() && results.length === 0 && (
            <div className="px-3 py-2 text-[11px] text-slate-500">Không có khách nào khớp</div>
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={startCreate}
            className="flex w-full items-center gap-1.5 border-t border-slate-800 px-3 py-2 text-left text-xs font-semibold text-indigo-400 hover:bg-slate-800"
          >
            <UserPlus className="h-3.5 w-3.5" /> Tạo khách mới &ldquo;{query.trim()}&rdquo;
          </button>
        </div>
      )}
    </div>
  );
}
