import { useState, useEffect, useCallback } from "react";
import api from "./api";
import {
  getPendingOrders,
  removeSyncedOrders,
  updateOfflineOrdersStatus,
  OfflineOrder,
} from "./offlineStore";

export function useOfflineSync() {
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [pendingOrders, setPendingOrders] = useState<OfflineOrder[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [lastSyncTime, setLastSyncTime] = useState<Date | null>(null);

  // Cập nhật lại danh sách đơn chờ đồng bộ từ LocalStorage
  const refreshPendingCount = useCallback(() => {
    const orders = getPendingOrders();
    setPendingOrders(orders);
  }, []);

  // Hàm thực thi đồng bộ các đơn offline lên Backend DB
  const syncPendingOrders = useCallback(async () => {
    if (isSyncing || typeof window === "undefined") return;

    const ordersToSync = getPendingOrders().filter(
      (o) => o.status === "pending_sync" || o.status === "failed"
    );

    if (ordersToSync.length === 0) {
      refreshPendingCount();
      return;
    }

    setIsSyncing(true);
    const targetLocalIds = ordersToSync.map((o) => o.local_id);
    updateOfflineOrdersStatus(targetLocalIds, "syncing");

    try {
      const response = await api.post("/api/v1/pos/orders/sync-batch", {
        orders: ordersToSync,
      });

      if (response.data && response.data.synced_local_ids) {
        const syncedIds: string[] = response.data.synced_local_ids;
        removeSyncedOrders(syncedIds);
        setLastSyncTime(new Date());
      }
    } catch (err: any) {
      console.error("Lỗi khi đồng bộ đơn hàng offline lên Server:", err);
      updateOfflineOrdersStatus(
        targetLocalIds,
        "failed",
        err?.response?.data?.detail || "Không thể kết nối máy chủ backend"
      );
    } finally {
      setIsSyncing(false);
      refreshPendingCount();
    }
  }, [isSyncing, refreshPendingCount]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    setIsOnline(navigator.onLine);
    refreshPendingCount();

    const handleOnline = () => {
      setIsOnline(true);
      // Tự động đẩy sync khi có lại mạng
      syncPendingOrders();
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    // Chu kỳ tự động kiểm tra và sync mỗi 15 giây nếu có kết nối mạng
    const intervalId = setInterval(() => {
      if (navigator.onLine) {
        syncPendingOrders();
      }
    }, 15000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(intervalId);
    };
  }, [refreshPendingCount, syncPendingOrders]);

  return {
    isOnline,
    pendingOrders,
    pendingCount: pendingOrders.length,
    isSyncing,
    lastSyncTime,
    syncPendingOrders,
    refreshPendingCount,
  };
}
