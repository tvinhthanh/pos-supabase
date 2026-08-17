"use client";

import React, { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { Delete, Lock } from "lucide-react";

const ADMIN_PIN = process.env.NEXT_PUBLIC_ADMIN_PIN;

export default function PinLock({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [pin, setPin] = useState("");
  const [isLocked, setIsLocked] = useState(false);
  const [error, setError] = useState(false);

  const isAuthPage = pathname?.includes("/login") || pathname?.includes("/register");
  const isPOSPage = pathname === "/pos";
  const needsLock = Boolean(ADMIN_PIN) && !isAuthPage && !isPOSPage;

  useEffect(() => {
    if (!needsLock) {
      setIsLocked(false);
      return;
    }

    const unlocked = sessionStorage.getItem("admin_unlocked") === "true";
    setIsLocked(!unlocked);
  }, [needsLock]);

  useEffect(() => {
    if (pin.length !== 4) return;

    if (ADMIN_PIN && pin === ADMIN_PIN) {
      sessionStorage.setItem("admin_unlocked", "true");
      setIsLocked(false);
      setPin("");
      setError(false);
      return;
    }

    setError(true);
    setPin("");
    navigator.vibrate?.(200);
  }, [pin]);

  if (!isLocked) {
    return <>{children}</>;
  }

  const handleKeyPress = (num: string) => {
    if (pin.length < 4) {
      setError(false);
      setPin((prev) => prev + num);
    }
  };

  return (
    <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-slate-950 p-4">
      <div className="z-10 flex w-full max-w-sm flex-col items-center space-y-8">
        <div className="flex flex-col items-center space-y-3">
          <div
            className={`flex h-16 w-16 items-center justify-center rounded-2xl border transition-all ${
              error ? "border-rose-500/30 bg-rose-500/10 text-rose-500" : "border-indigo-600/25 bg-indigo-600/10 text-indigo-400"
            }`}
          >
            <Lock className="h-7 w-7" />
          </div>
          <h1 className="text-lg font-bold tracking-tight text-slate-100">Khu vực quản lý cửa hàng</h1>
          <p className="max-w-[280px] text-center text-xs text-slate-500">Nhập mã PIN quản trị để mở khóa màn hình quản lý.</p>
        </div>

        <div className="flex items-center justify-center space-x-4 py-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className={`h-3.5 w-3.5 rounded-full border transition-all duration-150 ${
                i < pin.length ? "scale-110 border-indigo-400 bg-indigo-500 shadow-md shadow-indigo-500/50" : "border-slate-800 bg-slate-900"
              }`}
            />
          ))}
        </div>

        {error && <p className="text-xs font-semibold text-rose-400">Mã PIN không chính xác.</p>}

        <div className="grid w-full max-w-[270px] grid-cols-3 gap-4">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((num) => (
            <button
              key={num}
              onClick={() => handleKeyPress(num)}
              className="flex h-16 w-16 items-center justify-center rounded-full border border-slate-800/40 bg-slate-900/60 text-xl font-bold text-slate-200 transition-all hover:bg-slate-850 active:scale-90"
            >
              {num}
            </button>
          ))}

          <button
            onClick={() => setPin("")}
            className="flex h-16 w-16 items-center justify-center rounded-full text-xs font-semibold text-slate-500 transition-all hover:text-slate-300 active:scale-95"
          >
            Xóa
          </button>

          <button
            onClick={() => handleKeyPress("0")}
            className="flex h-16 w-16 items-center justify-center rounded-full border border-slate-800/40 bg-slate-900/60 text-xl font-bold text-slate-200 transition-all hover:bg-slate-850 active:scale-90"
          >
            0
          </button>

          <button
            onClick={() => setPin((prev) => prev.slice(0, -1))}
            className="flex h-16 w-16 items-center justify-center rounded-full text-slate-500 transition-all hover:text-slate-300 active:scale-90"
          >
            <Delete className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
