"use client";

import { useEffect } from "react";
import { supabase } from "@/utils/api";

// Gói Free của Supabase pause project sau 7 ngày không hoạt động.
// Mỗi 24 giờ gọi RPC keepalive_ping() để ghi một dòng vào DB
// (migration 20261116000100_keepalive_ping.sql — server tự giới hạn 23 giờ / lần).
const STORAGE_KEY = "melio_keepalive_at";
const PING_INTERVAL_MS = 24 * 60 * 60 * 1000;
// Tab để mở lâu: kiểm lại mỗi giờ xem đã đến hạn chưa
const CHECK_INTERVAL_MS = 60 * 60 * 1000;

function lastPingAt(): number {
  try {
    return Number(localStorage.getItem(STORAGE_KEY)) || 0;
  } catch {
    return 0;
  }
}

async function pingIfDue() {
  if (Date.now() - lastPingAt() < PING_INTERVAL_MS) return;
  try {
    const { error } = await supabase.rpc("keepalive_ping");
    if (error) return; // lần kiểm sau thử lại
    try {
      localStorage.setItem(STORAGE_KEY, String(Date.now()));
    } catch {
      // localStorage bị chặn: vẫn an toàn vì server tự giới hạn
    }
  } catch {
    // Thiếu env / mất mạng: bỏ qua, lần kiểm sau thử lại
  }
}

export function useKeepAlive() {
  useEffect(() => {
    void pingIfDue();
    const timer = window.setInterval(() => void pingIfDue(), CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void pingIfDue();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}
