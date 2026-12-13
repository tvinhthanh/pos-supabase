"use client";

import React, { useEffect, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import api, { supabase } from "@/utils/api";
import { 
  Search, ShoppingCart, Plus, Minus, Trash2, 
  Ticket, UserPlus, Receipt, CreditCard, Check, AlertCircle,
  Unlock, Printer, Undo2, Clock, BookOpen, User, Tag,
  Wifi, WifiOff, RefreshCw, LogOut, ChefHat, Send, Gift, X, ShoppingBag, ArrowLeftRight, ClipboardList, Banknote
} from "lucide-react";

import ShiftGuard from "@/components/ShiftGuard";
import ShiftModal from "@/components/ShiftModal";
import ReceiptModal from "@/components/ReceiptModal";
import ProductOptionsModal, { type OptionPickerProduct } from "@/components/ProductOptionsModal";
import OfflineRejectedOrders from "@/components/OfflineRejectedOrders";
import { useOfflineSync } from "@/utils/useOfflineSync";
import { saveOfflineOrder, cacheCatalog, getCachedCatalog } from "@/utils/offlineStore";
import {
  lineDisplayName,
  minUnitPrice,
  optionIdsOf as sortedOptionIds,
  optionSummary,
  unitPriceOf,
  type SelectedOption,
} from "@/utils/productOptions";
import { toast } from "@/components/Toaster";
import { matchesSearch } from "@/utils/text";
import { bulkRuleLabel, hasBulkRule, quantityDiscounts } from "@/utils/quantityDiscount";
import { getBranchProfile, getProductSalesCounts, restoreOrder, vietQrUrl } from "@/utils/rpc";
import { paymentQrDataUrl, supportsAmount, withAmount } from "@/utils/paymentQr";
import { PAYMENT_METHODS, isInBusinessDay, orderCode, orderItemCount, paymentLabel, pendingKitchenItemCount } from "@/components/pos/helpers";
import OrderHistoryTab from "@/components/pos/OrderHistoryTab";
import KitchenTab from "@/components/pos/KitchenTab";
import TablesTab from "@/components/pos/TablesTab";
import OpenOrdersTab from "@/components/pos/OpenOrdersTab";
import CustomerPicker, { type PosCustomer } from "@/components/pos/CustomerPicker";

interface CartItem {
  lineId: string;
  id: number;
  name: string;
  /** Đơn giá đã gồm tùy chọn (chỉ để hiển thị — DB tự tính lại khi lưu đơn) */
  price: number;
  quantity: number;
  options: SelectedOption[];
  status?: string;
  orderItemId?: number;
  /** Lý do tặng — có giá trị nghĩa là dòng này tặng khách (0đ, vẫn ghi lại) */
  comp?: string;
}

/** Tiền khách phải trả cho 1 phần của dòng (món tặng = 0đ). */
const linePrice = (item: CartItem) => (item.comp ? 0 : item.price);

const COMP_REASONS = ["Khách quen", "Đền bù chờ lâu", "Khuyến mãi", "Chủ quán mời"];

const optionIdsOf = (item: CartItem) => sortedOptionIds(item.options);

const sameOptions = (a: SelectedOption[], b: SelectedOption[]) =>
  sortedOptionIds(a).join(",") === sortedOptionIds(b).join(",");

/** Dòng món gửi lên server — giá do DB tính, chỉ cần món + số lượng + tùy chọn. */
const toOrderLine = (item: CartItem) => ({
  product_id: item.id,
  quantity: item.quantity,
  option_ids: optionIdsOf(item),
  ...(item.comp ? { comp: true, comp_reason: item.comp } : {}),
});

const toReceiptItem = (item: CartItem) => ({
  product_id: item.id,
  product_name: lineDisplayName(item.name, item.options),
  quantity: item.quantity,
  price: linePrice(item),
  comp: Boolean(item.comp),
  comp_value: item.comp ? item.price : 0,
});

/** Giỏ đang chọn dở của một bàn / đơn mang về — chỉ gồm món CHƯA lưu lên server. */
interface HeldDraft {
  lines: CartItem[];
  customer: any;
  voucher: any;
  voucherCode: string;
  phoneSearch: string;
}

/** Đơn không gắn bàn (đơn nháp cũ "Lưu nháp" không chọn bàn) mở thẳng theo mã đơn. */
type OrderTarget = { kind: "takeaway" } | { kind: "table"; table: any } | { kind: "order"; orderId: number };

/** Giỏ tạm của mọi bàn — dùng chung giữa các tab trên máy (localStorage). */
const DRAFTS_STORAGE_KEY = "melio_pos_drafts_v2";
/** Bàn mà TAB NÀY đang gọi món — riêng từng tab (sessionStorage), giữ khi chuyển màn / tải lại. */
const TAB_STATE_KEY = "melio_pos_tab_v1";
/** Báo cho tab khác trên máy: đơn trên server vừa đổi, tải lại ngay. */
const ORDERS_CHANNEL = "melio_pos_orders";

interface TabState {
  target: OrderTarget | null;
  paymentMethod: string;
}

const EMPTY_DRAFT: HeldDraft = { lines: [], customer: null, voucher: null, voucherCode: "", phoneSearch: "" };

const targetKeyOf = (target: OrderTarget | null) =>
  !target ? null
    : target.kind === "takeaway" ? "takeaway"
    : target.kind === "order" ? `order:${target.orderId}`
    : `table:${target.table.id}`;

/** Món đã lưu trên server → dòng giỏ (khóa, không sửa được). */
const toExistingLines = (order: any): CartItem[] =>
  (order?.items || []).map((item: any) => ({
    lineId: `existing-${item.id}`,
    id: item.product_id,
    name: item.product_name,
    price: item.is_comp ? Number(item.comp_value || 0) : item.price,
    quantity: item.quantity,
    options: item.options || [],
    status: item.status,
    orderItemId: item.id,
    comp: item.is_comp ? item.comp_reason || "Tặng" : undefined,
  }));

const isEmptyDraft = (d: HeldDraft) => d.lines.length === 0 && !d.customer && !d.voucher;

const readDrafts = (): Record<string, HeldDraft> => {
  try {
    const raw = localStorage.getItem(DRAFTS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<string, HeldDraft>) : {};
  } catch {
    return {};
  }
};

/**
 * Ghi giỏ của MỘT bàn (đọc–sửa–ghi đúng key đó, không đè bàn khác).
 * Không ghi nếu nội dung không đổi → tránh vòng lặp sự kiện storage giữa các tab.
 * Trả về true nếu có ghi.
 */
const writeDraft = (key: string, draft: HeldDraft | null): boolean => {
  try {
    const all = readDrafts();
    const empty = !draft || isEmptyDraft(draft);
    if (empty && !(key in all)) return false;
    if (!empty && JSON.stringify(all[key]) === JSON.stringify(draft)) return false;
    if (empty) delete all[key];
    else all[key] = draft;
    localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false; // localStorage bị chặn: vẫn bán được, chỉ không giữ giỏ khi rời trang
  }
};

const readTabState = (): TabState | null => {
  try {
    const raw = sessionStorage.getItem(TAB_STATE_KEY);
    return raw ? (JSON.parse(raw) as TabState) : null;
  } catch {
    return null;
  }
};

const writeTabState = (state: TabState) => {
  try {
    sessionStorage.setItem(TAB_STATE_KEY, JSON.stringify(state));
  } catch {
    // bỏ qua
  }
};

const notifyOtherTabs = () => {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(ORDERS_CHANNEL);
  channel.postMessage("changed");
  channel.close();
};

function POSContent() {
  const queryClient = useQueryClient();
  const {
    isOnline, pendingCount, isSyncing, syncPendingOrders,
    rejectedOrders, retryOfflineOrder, discardOrder,
  } = useOfflineSync();
  const [activeTab, setActiveTab] = useState<"menu" | "open" | "orders" | "kitchen">("menu");
  const [selectedTable, setSelectedTable] = useState<any>(null);
  // Bước 1 của gọi món: chọn bàn hoặc mang về. Chưa chọn → hiện màn chọn.
  const [isTakeaway, setIsTakeaway] = useState(false);
  const [openOrderId, setOpenOrderId] = useState<number | null>(null);
  // Giỏ đang làm dở của các bàn khác (đổi bàn qua lại không mất món)
  const [allDrafts, setAllDrafts] = useState<Record<string, HeldDraft>>({});
  const draftsRestored = useRef(false);
  const loadingTableId = useRef<number | null>(null);
  const [activeOrder, setActiveOrder] = useState<any>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("Tất cả");
  const [cart, setCart] = useState<CartItem[]>([]);
  const [phoneSearch, setPhoneSearch] = useState("");
  const [customer, setCustomer] = useState<PosCustomer | null>(null);
  const [voucherCode, setVoucherCode] = useState("");
  const [voucher, setVoucher] = useState<{ code: string; value: number; discount_type: string; min_order_value: number } | null>(null);
  const [paymentMethod, setPaymentMethod] = useState("cash");
  // Tài khoản nhận chuyển khoản của quán → mã VietQR thật
  const { data: branchProfile } = useQuery({ queryKey: ["branchProfile"], queryFn: getBranchProfile });
  
  const [checkoutError, setCheckoutError] = useState("");
  const [checkoutSuccess, setCheckoutSuccess] = useState("");
  const [showFloatingCart, setShowFloatingCart] = useState(true);
  
  // Modals state
  const [isShiftModalOpen, setIsShiftModalOpen] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [selectedOrderForReceipt, setSelectedOrderForReceipt] = useState<any>(null);
  const [optionProduct, setOptionProduct] = useState<OptionPickerProduct | null>(null);
  // Dòng giỏ hàng đang chọn lý do tặng
  // qty: số phần tặng (≤ max = số phần của dòng) — tặng 1 trong 3 phần thì tách dòng
  // Tiền mặt: bấm Thanh toán → hỏi tiền khách đưa, tính tiền thối, in lên hóa đơn
  const [cashTenderOpen, setCashTenderOpen] = useState(false);
  const cashGivenRef = useRef<number | null>(null);
  const [compLine, setCompLine] = useState<{ lineId: string; name: string; reason: string; qty: number; max: number } | null>(null);

  const { data: currentUser } = useQuery({
    queryKey: ["currentUser"],
    queryFn: async () => {
      const res = await api.get("/api/v1/auth/me");
      return res.data as { role: string; full_name?: string };
    },
    retry: false,
  });

  const isStaff = currentUser?.role === "staff";

  useEffect(() => {
    const cartEl = document.getElementById("pos-cart");
    if (!cartEl) return;

    const observer = new IntersectionObserver(
      ([entry]) => setShowFloatingCart(!entry.isIntersecting),
      { threshold: 0.15 }
    );

    observer.observe(cartEl);
    return () => observer.disconnect();
  }, [selectedTable, isTakeaway]);

  // Số phần bán 30 ngày gần nhất của từng món → xếp món bán chạy lên đầu.
  // Lỗi (mất mạng) thì giữ thứ tự cũ, không chặn bán hàng.
  const { data: salesCounts = {} } = useQuery({
    queryKey: ["productSalesCounts"],
    queryFn: () => getProductSalesCounts(30),
    staleTime: 5 * 60_000,
    retry: false,
  });

  // 1. Fetch products kèm Offline Cache Fallback
  const { data: products } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      try {
        const res = await api.get("/api/v1/pos/products");
        cacheCatalog({ products: res.data });
        return res.data;
      } catch (err) {
        const cached = getCachedCatalog();
        if (cached && cached.products) {
          return cached.products;
        }
        throw err;
      }
    }
  });

  // 2. Fetch recent orders
  const { data: orders } = useQuery({
    queryKey: ["orders"],
    queryFn: async () => {
      const res = await api.get("/api/v1/pos/orders?limit=100");
      return res.data;
    },
    refetchOnWindowFocus: true,
  });

  // Mọi đơn đang mở (chưa thanh toán), không giới hạn theo 100 đơn gần nhất —
  // bàn ngồi lâu trong ngày đông khách vẫn hiện đủ. Tự làm mới để thấy thay đổi từ máy khác.
  const { data: openOrders = [], isSuccess: openOrdersLoaded } = useQuery({
    queryKey: ["orders", "open"],
    queryFn: async () => {
      const res = await api.get("/api/v1/pos/orders?status=draft&limit=500");
      return res.data as any[];
    },
    refetchInterval: 8_000,
    refetchOnWindowFocus: true,
  });

  // Fetch areas & tables
  const { data: areas = [] } = useQuery({
    queryKey: ["areas"],
    queryFn: async () => {
      const res = await api.get("/api/v1/tables/areas");
      return res.data;
    }
  });

  const { data: tables = [], isLoading: tablesLoading } = useQuery({
    queryKey: ["tables"],
    queryFn: async () => {
      const res = await api.get("/api/v1/tables/tables");
      return res.data;
    }
  });

  // 4. Mutation tìm kiếm voucher bằng mã
  const searchVoucherMutation = useMutation({
    mutationFn: async (code: string) => {
      const res = await api.get(`/api/v1/pos/vouchers/${code}`);
      return res.data;
    },
    onSuccess: (data) => {
      setVoucher(data);
      setCheckoutError("");
    },
    onError: () => {
      setVoucher(null);
      setCheckoutError("Mã voucher không hợp lệ hoặc đã hết hạn/lượt!");
    }
  });

  // 5. Mutation Tạo đơn hàng POS
  const createOrderMutation = useMutation({
    mutationFn: async (payload: any) => {
      const endpoint = payload?.complete_order_id
        ? `/api/v1/pos/orders/${payload.complete_order_id}/complete`
        : "/api/v1/pos/orders";
      const res = await api.post(endpoint, payload);
      return res.data;
    },
    onSuccess: (data) => {
      // Tiền thối tính theo số tiền server chốt (final_amount), không theo số trên giỏ
      const cashGiven = data.status === "completed" ? cashGivenRef.current : null;
      const cashChange = cashGiven != null ? Math.max(0, cashGiven - Number(data.final_amount || 0)) : null;
      cashGivenRef.current = null;
      // Giỏ của bàn này đã lên server → bỏ giỏ tạm, báo các tab khác tải lại
      if (currentKey) writeDraft(currentKey, null);
      setAllDrafts(readDrafts());
      notifyOtherTabs();
      setCart([]);
      setCustomer(null);
      setVoucher(null);
      setVoucherCode("");
      setPhoneSearch("");
      setSelectedTable(null);
      setIsTakeaway(false);
      setOpenOrderId(null);
      setActiveOrder(null);
      setCheckoutSuccess(
        data.merged_into_order
          ? `Bàn vừa có đơn từ máy khác — đã gộp món vào đơn ${data.order_code || `#${data.merged_into_order}`}.`
          : data.status === "draft" ? "Đã lưu bàn / báo bếp."
          : cashChange != null && cashChange > 0 ? `Đơn hàng thanh toán thành công. Thối khách ${cashChange.toLocaleString("vi-VN")}đ.`
          : "Đơn hàng thanh toán thành công."
      );
      setCheckoutError("");
      
      // Auto open print receipt modal (only if completed)
      if (data.status === "completed") {
        setSelectedOrderForReceipt({
        id: data.id,
        ...(cashChange != null ? { cash_received: cashGiven!, change_amount: cashChange } : {}),
        order_code: data.order_code,
        date: data.date,
        customer_name: data.customer_name,
        total_amount: data.total_amount,
        discount_amount: data.discount_amount,
        final_amount: data.final_amount,
        payment_method: paymentLabel(data.payment_method || ""),
        items: data.items.map((item: any) => ({
          product_name: item.product_name,
          quantity: item.quantity,
          price: item.price,
          comp: Boolean(item.comp),
          comp_value: Number(item.comp_value || 0),
        }))
      });
      setIsReceiptModalOpen(true);
      }
      
      // Invalidate các cache liên quan để reload data
      queryClient.invalidateQueries({ queryKey: ["ingredients"] });
      queryClient.invalidateQueries({ queryKey: ["financialReport"] });
      queryClient.invalidateQueries({ queryKey: ["cashbookBalance"] });
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["currentShift"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardSales"] });
      queryClient.invalidateQueries({ queryKey: ["todayPayments"] });
      
      setTimeout(() => setCheckoutSuccess(""), 5000);
    },
    onError: (err: any) => {
      cashGivenRef.current = null;
      setCheckoutError(err.response?.data?.detail || "Thanh toán thất bại!");
      // Có thể máy khác vừa thêm món / thanh toán / hủy đơn bàn này → tải lại cho đúng
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      if (selectedTable) resyncTableOrder();
    }
  });

  // 6. Mutation Hủy đơn hàng (Chỉ dành cho Owner)
  const cancelOrderMutation = useMutation({
    mutationFn: async ({ orderId, reason }: { orderId: number; reason: string }) => {
      const res = await api.patch(`/api/v1/pos/orders/${orderId}/cancel`, { reason });
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["ingredients"] });
      queryClient.invalidateQueries({ queryKey: ["financialReport"] });
      queryClient.invalidateQueries({ queryKey: ["cashbookBalance"] });
      queryClient.invalidateQueries({ queryKey: ["currentShift"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardSales"] });
      queryClient.invalidateQueries({ queryKey: ["todayPayments"] });
      notifyOtherTabs();
      toast.success("Hủy đơn hàng thành công!");
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Hủy đơn thất bại. Yêu cầu quyền Chủ cửa hàng!");
    }
  });

  // 6b. Khôi phục đơn đã hủy (chủ quán / quản lý) — trả tiền về két, cộng lại doanh số ca
  const restoreOrderMutation = useMutation({
    mutationFn: ({ orderId, reason }: { orderId: number; reason: string }) => restoreOrder(orderId, reason),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["financialReport"] });
      queryClient.invalidateQueries({ queryKey: ["cashbookBalance"] });
      queryClient.invalidateQueries({ queryKey: ["currentShift"] });
      queryClient.invalidateQueries({ queryKey: ["dashboardSales"] });
      queryClient.invalidateQueries({ queryKey: ["todayPayments"] });
      notifyOtherTabs();
      toast.success(`Đã khôi phục đơn (${Number(data?.restored_amount || 0).toLocaleString("vi-VN")}đ)`);
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Khôi phục đơn thất bại.");
    }
  });

  const updateOrderItemStatusMutation = useMutation({
    mutationFn: async ({ itemId, status }: { itemId: number; status: string }) => {
      const res = await api.patch(`/api/v1/pos/order-items/${itemId}/status`, { status });
      return res.data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      notifyOtherTabs();
    },
    onError: (err: any) => {
      setCheckoutError(err.response?.data?.detail || "Cập nhật trạng thái món thất bại.");
    }
  });

  // Thêm một dòng vào giỏ; gộp với dòng chưa lưu cùng món + cùng tùy chọn
  const addLine = (product: any, options: SelectedOption[], quantity: number) => {
    const unitPrice = unitPriceOf(product.price, options);
    setCart(prevCart => {
      const existingUnsaved = prevCart.find(item =>
        item.id === product.id && !item.orderItemId && !item.comp && sameOptions(item.options, options)
      );
      if (existingUnsaved) {
        return prevCart.map(item =>
          item.lineId === existingUnsaved.lineId ? { ...item, quantity: item.quantity + quantity } : item
        );
      }
      return [...prevCart, {
        lineId: `new-${product.id}-${Date.now()}`,
        id: product.id,
        name: product.name,
        price: unitPrice,
        quantity,
        options,
      }];
    });
  };

  // Món có nhóm tùy chọn → mở bảng chọn Size/Sốt...; món thường → thêm thẳng
  const addToCart = (product: any) => {
    if (product.option_groups?.length) {
      setOptionProduct(product);
      return;
    }
    addLine(product, [], 1);
  };

  const updateQuantity = (lineId: string, delta: number) => {
    setCart(prevCart =>
      prevCart.map(item => {
        if (item.lineId === lineId) {
          if (item.orderItemId) return item;
          const newQty = item.quantity + delta;
          return newQty > 0 ? { ...item, quantity: newQty } : item;
        }
        return item;
      })
    );
  };

  const removeFromCart = (lineId: string) => {
    setCart(prevCart => prevCart.filter(item => item.lineId !== lineId));
  };

  // Tặng / bỏ tặng một dòng (chỉ dòng chưa lưu; dòng đã lưu là hóa đơn bất biến)
  const setLineComp = (lineId: string, reason: string | undefined) => {
    setCart(prevCart => prevCart.map(item => (item.lineId === lineId ? { ...item, comp: reason } : item)));
  };

  /** Tặng qty phần của một dòng: tặng hết → đánh dấu cả dòng; tặng một phần → tách thành dòng tặng riêng. */
  const compLineQuantity = (lineId: string, qty: number, reason: string) => {
    setCart(prevCart => {
      const line = prevCart.find(item => item.lineId === lineId);
      if (!line || line.orderItemId) return prevCart;
      if (qty >= line.quantity) {
        return prevCart.map(item => (item.lineId === lineId ? { ...item, comp: reason } : item));
      }
      const index = prevCart.indexOf(line);
      const next = [...prevCart];
      next.splice(index, 1,
        { ...line, quantity: line.quantity - qty },
        { ...line, lineId: `comp-${line.id}-${Date.now()}`, quantity: qty, comp: reason },
      );
      return next;
    });
  };

  // Tính toán số tiền trong giỏ hàng
  const subtotal = cart.reduce((sum, item) => sum + linePrice(item) * item.quantity, 0);
  const cartItemCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  
  const getVoucherDiscount = () => {
    if (!voucher) return 0;
    if (subtotal < voucher.min_order_value) return 0;
    if (voucher.discount_type === "amount") {
      return Math.min(voucher.value, subtotal);
    } else {
      return Math.floor(subtotal * (voucher.value / 100));
    }
  };

  // Giảm theo số lượng món (DB tính lại y hệt lúc thanh toán)
  const productsById = new Map<number, any>((products || []).map((p: any) => [p.id, p]));
  const qtyDiscountLines = quantityDiscounts(cart, productsById);
  const qtyDiscount = qtyDiscountLines.reduce((sum, row) => sum + row.amount, 0);
  const voucherDiscount = getVoucherDiscount();
  const discount = Math.min(subtotal, voucherDiscount + qtyDiscount);
  const total = Math.max(0, subtotal - discount);

  // Xử lý tạo đơn hàng (Hỗ trợ Online & Offline)
  const handleCheckout = (isDraft: boolean = false, sendToKitchen: boolean = false) => {
    if (cart.length === 0) return;
    setCheckoutError("");
    if (sendToKitchen && !selectedTable && !activeOrder) {
      setCheckoutError("Vui lòng chọn bàn trước khi báo bếp.");
      return;
    }
    if (sendToKitchen && !isOnline) {
      setCheckoutError("Thiết bị đang offline, không thể báo bếp ngay. Vui lòng kết nối mạng.");
      return;
    }
    
    // Nếu thiết bị mất mạng (Offline), lưu đơn vào LocalStorage Queue
    if (!isOnline) {
      // Hàng đợi offline chỉ chứa đơn bán đứt. Đơn bàn đang mở / lưu nháp cần
      // server (món đã lưu nằm trong DB) — tạo đơn offline sẽ nhân đôi món.
      if (isDraft || activeOrder) {
        setCheckoutError(
          activeOrder
            ? "Bàn này đang có đơn mở trên hệ thống — cần có mạng để thêm món hoặc thanh toán."
            : "Đang offline: chỉ thanh toán ngay được, không lưu nháp/báo bếp."
        );
        return;
      }
      const offlineOrder = saveOfflineOrder({
        customer_id: customer?.id ?? null,
        customer_phone: customer?.phone ?? undefined,
        customer_name: customer?.name,
        voucher_code: voucher?.code ?? null,
        table_id: selectedTable?.id || undefined,
        payment_method: paymentMethod,
        total_amount: subtotal,
        discount_amount: discount,
        items: cart.map(item => ({
          ...toOrderLine(item),
          product_name: lineDisplayName(item.name, item.options),
          unit_price: item.price,
        }))
      });

      if (currentKey) writeDraft(currentKey, null);
      setAllDrafts(readDrafts());
      setCart([]);
      setCustomer(null);
      setVoucher(null);
      setVoucherCode("");
      setPhoneSearch("");
      setSelectedTable(null);
      setIsTakeaway(false);
      setOpenOrderId(null);
      setCheckoutSuccess("Đã lưu đơn offline, chờ đồng bộ.");

      // Hiển thị hóa đơn cho đơn offline
      setSelectedOrderForReceipt({
        id: offlineOrder.local_id,
        date: offlineOrder.created_at,
        customer_name: customer?.name || "Khách lẻ (Offline)",
        total_amount: subtotal,
        discount_amount: discount,
        final_amount: total,
        payment_method: paymentLabel(paymentMethod),
        ...(paymentMethod === "cash" && cashGivenRef.current != null
          ? { cash_received: cashGivenRef.current, change_amount: Math.max(0, cashGivenRef.current - total) }
          : {}),
        items: cart.map(toReceiptItem)
      });
      cashGivenRef.current = null;
      setIsReceiptModalOpen(true);
      setTimeout(() => setCheckoutSuccess(""), 5000);
      return;
    }
    
    if (activeOrder) {
      const newItems = cart.filter(item => !item.orderItemId);
      if (isDraft && newItems.length === 0) {
        setCheckoutError("Chưa có món mới để cập nhật cho đơn bàn này.");
        return;
      }

      createOrderMutation.mutate({
        complete_order_id: activeOrder.id,
        customer_id: customer?.id || null,
        customer_name: customer?.name || activeOrder.customer_name,
        voucher_code: voucher?.code || null,
        points_to_redeem: 0,
        status: isDraft ? "draft" : "completed",
        send_to_kitchen: sendToKitchen,
        payments: isDraft ? [] : [{ method: paymentMethod, amount: total }],
        payment_method: paymentMethod,
        total_amount: subtotal,
        discount_amount: discount,
        final_amount: total,
        items: newItems.map(toOrderLine),
        receipt_items: cart.map(toReceiptItem),
      });
      return;
    }

    const payload = {
      customer_id: customer?.id || null,
      voucher_code: voucher?.code || null,
      items: cart.map(toOrderLine),
      receipt_items: cart.map(toReceiptItem),
      payments: isDraft ? [] : [{ method: paymentMethod, amount: total }],
      payment_method: paymentMethod,
      total_amount: subtotal,
      final_amount: total,
      table_id: selectedTable?.id || null,
      status: isDraft ? "draft" : "completed",
      send_to_kitchen: sendToKitchen,
      points_to_redeem: 0
    };
    
    createOrderMutation.mutate(payload);
  };

  const handleVoucherSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!voucherCode.trim()) return;
    searchVoucherMutation.mutate(voucherCode);
  };

  const handleCancelOrder = (orderId: number) => {
    const code = orderCode(visibleOrderHistory.find((o: any) => o.id === orderId) || { id: orderId });
    const reason = prompt(`Hủy đơn ${code}? Tiền sẽ được hoàn và trừ khỏi doanh số.
Nhập lý do hủy (bắt buộc):`);
    if (reason === null) return; // Bấm Hủy trên hộp thoại
    if (!reason.trim()) {
      toast.error("Phải nhập lý do mới hủy được đơn.");
      return;
    }
    cancelOrderMutation.mutate({ orderId, reason: reason.trim() });
  };

  const handleRestoreOrder = (orderId: number) => {
    const code = orderCode(visibleOrderHistory.find((o: any) => o.id === orderId) || { id: orderId });
    const reason = prompt(`Khôi phục đơn ${code} về "Hoàn tất"? Tiền sẽ được tính lại vào két và doanh số.
Nhập lý do:`);
    if (reason === null) return;
    if (!reason.trim()) {
      toast.error("Cần nhập lý do khôi phục đơn.");
      return;
    }
    restoreOrderMutation.mutate({ orderId, reason: reason.trim() });
  };

  const handleViewReceipt = (order: any) => {
    setSelectedOrderForReceipt({
      id: order.id,
      order_code: order.order_code,
      date: order.date,
      customer_name: order.customer_name,
      total_amount: order.total_amount,
      discount_amount: order.discount_amount,
      final_amount: order.final_amount,
      payment_method: order.payment_method,
      items: order.items.map((item: any) => ({
        product_name: lineDisplayName(item.product_name, item.options),
        quantity: item.quantity,
        price: item.price,
        comp: Boolean(item.is_comp),
        comp_value: Number(item.comp_value || 0),
      }))
    });
    setIsReceiptModalOpen(true);
  };

  // Món đã lưu của bàn lấy từ server, đặt trước các món chưa lưu đang có trong giỏ
  const loadOpenOrderForTable = async (table: any, held?: HeldDraft) => {
    loadingTableId.current = table.id;
    try {
      const res = await api.get(`/api/v1/pos/tables/${table.id}/open-order`);
      if (loadingTableId.current !== table.id) return; // đã đổi sang bàn khác
      const order = res.data;
      setActiveOrder(order);
      if (!held?.customer && order?.customer) {
        setCustomer(order.customer);
        setPhoneSearch(order.customer.phone || "");
      }
      if (!held?.voucher && order?.voucher) {
        setVoucher(order.voucher);
        setVoucherCode(order.voucher.code || "");
      }
      const existing = toExistingLines(order);
      setCart(prev => [...existing, ...prev.filter(item => !item.orderItemId)]);
    } catch (err: any) {
      if (loadingTableId.current !== table.id) return;
      setActiveOrder(null);
      setCheckoutError(err.response?.data?.detail || "Không tải được đơn đang mở của bàn.");
    }
  };

  const currentTarget: OrderTarget | null = selectedTable
    ? { kind: "table", table: selectedTable }
    : openOrderId ? { kind: "order", orderId: openOrderId }
    : isTakeaway ? { kind: "takeaway" } : null;
  const targetLabel = selectedTable ? selectedTable.name : openOrderId ? `Đơn ${orderCode(openOrders.find((o: any) => o.id === openOrderId) || { id: openOrderId })}` : isTakeaway ? "Mang về" : "";
  const currentKey = targetKeyOf(currentTarget);

  // Khách / voucher lấy từ đơn trên server thì không giữ tạm — server cấp lại khi mở bàn,
  // tránh dính thông tin của đơn đã hủy / đã thanh toán.
  const fromOrderCustomer = Boolean(customer && activeOrder?.customer && customer.id === activeOrder.customer.id);
  const fromOrderVoucher = Boolean(voucher && activeOrder?.voucher && voucher.code === activeOrder.voucher.code);
  const currentDraft = (): HeldDraft => ({
    lines: cart.filter(item => !item.orderItemId),
    customer: fromOrderCustomer ? null : customer,
    voucher: fromOrderVoucher ? null : voucher,
    voucherCode: fromOrderVoucher ? "" : voucherCode,
    phoneSearch: fromOrderCustomer ? "" : phoneSearch,
  });

  /** Bỏ món/khách của đơn cũ (đã hủy, đã thanh toán ở máy khác) rồi tải lại đơn đang mở của bàn. */
  const resyncTableOrder = () => {
    if (!selectedTable) return;
    if (fromOrderCustomer) { setCustomer(null); setPhoneSearch(""); }
    if (fromOrderVoucher) { setVoucher(null); setVoucherCode(""); }
    setActiveOrder(null);
    setCart(prev => prev.filter(item => !item.orderItemId));
    loadOpenOrderForTable(selectedTable, currentDraft());
  };

  // Đơn của bàn đang mở khác với server (máy/tab khác vừa gọi thêm, báo bếp, ra món,
  // thanh toán hoặc hủy) → tải lại món đã lưu, giữ nguyên món chưa lưu của máy này.
  const orderSignature = (order: any) =>
    order ? `${order.id}:${(order.items || []).map((i: any) => `${i.id}.${i.status}`).join(",")}` : "none";
  useEffect(() => {
    // Đơn không gắn bàn: lấy thẳng từ danh sách đơn đang mở
    if (openOrderId) {
      if (!openOrdersLoaded) return;
      const serverOrder = openOrders.find((order: any) => order.id === openOrderId);
      if (!serverOrder) {
        // Đã thanh toán / hủy ở nơi khác: món chưa lưu (nếu có) chuyển sang đơn mang về
        writeDraft(`order:${openOrderId}`, null);
        const unsaved = cart.filter(item => !item.orderItemId);
        if (fromOrderCustomer) { setCustomer(null); setPhoneSearch(""); }
        if (fromOrderVoucher) { setVoucher(null); setVoucherCode(""); }
        setActiveOrder(null);
        setCart(unsaved);
        setOpenOrderId(null);
        setIsTakeaway(unsaved.length > 0);
        toast.error(`Đơn ${orderCode(activeOrder || { id: openOrderId })} đã được thanh toán hoặc hủy.`);
        return;
      }
      if (orderSignature(serverOrder) === orderSignature(activeOrder)) return;
      setActiveOrder(serverOrder);
      if (!customer && serverOrder.customer) { setCustomer(serverOrder.customer); setPhoneSearch(serverOrder.customer.phone || ""); }
      setCart(prev => [...toExistingLines(serverOrder), ...prev.filter(item => !item.orderItemId)]);
      return;
    }
    if (!selectedTable || loadingTableId.current !== selectedTable.id) return;
    const serverOrder = openOrders.find((order: any) => Number(order.table_id) === selectedTable.id);
    if (orderSignature(serverOrder) !== orderSignature(activeOrder)) resyncTableOrder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openOrders, openOrdersLoaded, openOrderId]);

  /**
   * Rời bàn mà còn món chưa lưu → tự "Lưu bàn" (không báo bếp) để máy khác thấy.
   * Lấy giỏ từ storage (giỏ tạm của từng bàn); bỏ qua bàn đang mở (exceptKey) và
   * mang về (bán đứt). Lỗi / mất mạng: giữ nguyên trên máy này, lần sau thử lại.
   */
  const autoSaving = useRef<Set<string>>(new Set());
  const autoSaveHeldTables = (exceptKey: string | null) => {
    if (!isOnline) return;
    const drafts = readDrafts();
    Object.entries(drafts).forEach(([key, draft]) => {
      if (!key.startsWith("table:") || key === exceptKey || autoSaving.current.has(key)) return;
      if (!draft.lines?.length) return;
      const tableId = Number(key.slice(6));
      // Lúc mới mở POS danh sách bàn có thể chưa tải → lấy tên khi có kết quả
      const tableName = () =>
        (queryClient.getQueryData<any[]>(["tables"]) || tables).find((t: any) => t.id === tableId)?.name || `Bàn ${tableId}`;
      const savedIds = new Set(draft.lines.map(line => line.lineId));
      const itemCount = draft.lines.reduce((sum, line) => sum + line.quantity, 0);
      autoSaving.current.add(key);
      api.post("/api/v1/pos/orders", {
        items: draft.lines.map(toOrderLine),
        table_id: tableId,
        status: "draft",
        send_to_kitchen: false,
        payments: [],
        customer_id: draft.customer?.id || null,
        voucher_code: draft.voucher?.code || null,
        points_to_redeem: 0,
      })
        .then(() => {
          // Món đã lên server: bỏ khỏi giỏ tạm (giữ món vừa thêm sau lúc gửi, nếu có)
          const latest = readDrafts()[key];
          const remaining = (latest?.lines || []).filter(line => !savedIds.has(line.lineId));
          writeDraft(key, remaining.length ? { ...EMPTY_DRAFT, lines: remaining } : null);
          setAllDrafts(readDrafts());
          setCart(prev => prev.filter(line => !savedIds.has(line.lineId)));
          notifyOtherTabs();
          queryClient.invalidateQueries({ queryKey: ["orders"] });
          toast.success(`Đã tự lưu ${tableName()} (${itemCount} món) — máy khác đã thấy.`);
        })
        .catch((err: any) => {
          toast.error(`Chưa lưu được ${tableName()}:${err?.response?.data?.detail || "lỗi kết nối"}. Món vẫn giữ trên máy này.`);
        })
        .finally(() => autoSaving.current.delete(key));
    });
  };
  // Bản mới nhất cho effect mount/unmount (tránh closure cũ)
  const autoSaveRef = useRef(autoSaveHeldTables);
  const currentKeyRef = useRef(currentKey);
  useEffect(() => {
    autoSaveRef.current = autoSaveHeldTables;
    currentKeyRef.current = currentKey;
  });

  /** Gắn đơn vào một bàn / mang về; giỏ đang làm dở được giữ lại cho bàn cũ. */
  const selectTarget = (target: OrderTarget | null) => {
    const nextKey = targetKeyOf(target);
    if (nextKey && nextKey === currentKey) {
      setActiveTab("menu");
      return;
    }
    // Đọc thẳng từ storage: tab khác có thể vừa sửa giỏ của bàn này
    if (currentKey) writeDraft(currentKey, currentDraft());
    autoSaveHeldTables(nextKey);
    const nextHeld = nextKey ? readDrafts()[nextKey] : undefined;
    setAllDrafts(readDrafts());

    loadingTableId.current = null;
    setActiveOrder(null);
    setCheckoutError("");
    setCart(nextHeld?.lines || []);
    setCustomer(nextHeld?.customer || null);
    setVoucher(nextHeld?.voucher || null);
    setVoucherCode(nextHeld?.voucherCode || "");
    setPhoneSearch(nextHeld?.phoneSearch || "");
    setIsTakeaway(target?.kind === "takeaway");
    setSelectedTable(target?.kind === "table" ? target.table : null);
    setOpenOrderId(target?.kind === "order" ? target.orderId : null);
    setActiveTab("menu");
    if (target?.kind === "table") loadOpenOrderForTable(target.table, nextHeld);
  };

  const handleTableSelect = (table: any) => selectTarget({ kind: "table", table });

  // Mở lại trang (hoặc quay về từ màn khác) → khôi phục bàn tab này đang chọn và giỏ đang làm dở
  useEffect(() => {
    if (draftsRestored.current) return;
    draftsRestored.current = true;
    const drafts = readDrafts();
    setAllDrafts(drafts);
    const tabState = readTabState();
    if (!tabState) return;
    if (tabState.paymentMethod) setPaymentMethod(tabState.paymentMethod);
    const key = targetKeyOf(tabState.target);
    if (!tabState.target || !key) return;
    const held = drafts[key];
    setCart(held?.lines || []);
    setCustomer(held?.customer || null);
    setVoucher(held?.voucher || null);
    setVoucherCode(held?.voucherCode || "");
    setPhoneSearch(held?.phoneSearch || "");
    if (tabState.target.kind === "takeaway") {
      setIsTakeaway(true);
    } else if (tabState.target.kind === "order") {
      setOpenOrderId(tabState.target.orderId);
    } else {
      setSelectedTable(tabState.target.table);
      loadOpenOrderForTable(tabState.target.table, held);
    }
  }, []);

  // Lưu liên tục giỏ của bàn đang chọn: chuyển màn / tải lại trang không mất đơn đang gọi.
  // Chỉ ghi đúng key của bàn này → nhiều tab cùng mở không ghi đè giỏ của nhau.
  useEffect(() => {
    if (!draftsRestored.current) return;
    if (currentKey && writeDraft(currentKey, currentDraft())) setAllDrafts(readDrafts());
    writeTabState({
      target: selectedTable
        ? { kind: "table", table: { id: selectedTable.id, name: selectedTable.name, area_id: selectedTable.area_id } }
        : currentTarget,
      paymentMethod,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, customer, voucher, voucherCode, phoneSearch, paymentMethod, selectedTable, isTakeaway, openOrderId]);

  // Mở POS / có mạng lại → lưu các bàn còn giỏ tạm trên máy này (trừ bàn tab này đang mở)
  useEffect(() => {
    if (!isOnline) return;
    const restoredKey = targetKeyOf(readTabState()?.target ?? null);
    autoSaveRef.current(currentKeyRef.current ?? restoredKey);
  }, [isOnline]);

  // Rời màn POS (sang trang khác) → bàn đang mở cũng được lưu. Giỏ đã được ghi
  // vào storage liên tục ở effect trên nên chỉ cần gửi lên.
  // (Chờ 1 nhịp: StrictMode ở dev gỡ rồi gắn lại ngay — không phải rời màn thật.)
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setTimeout(() => { if (!mountedRef.current) autoSaveRef.current(null); }, 0);
    };
  }, []);

  // Tab khác trên máy này sửa giỏ → cập nhật danh sách; nếu là đúng bàn đang mở thì
  // lấy giỏ mới nhất (hai tab cùng một bàn thấy cùng một giỏ, không ai ghi mất của ai).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== DRAFTS_STORAGE_KEY) return;
      const drafts = readDrafts();
      setAllDrafts(drafts);
      if (!currentKey) return;
      // Chỉ nhận khi tab kia sửa ĐÚNG bàn này (so giá trị cũ / mới của key đó)
      const entry = (raw: string | null) => {
        try { return JSON.stringify((raw ? JSON.parse(raw) : {})[currentKey] ?? null); } catch { return "null"; }
      };
      if (entry(e.oldValue) === entry(e.newValue)) return;
      const theirs = drafts[currentKey] ?? EMPTY_DRAFT;
      if (JSON.stringify(theirs) === JSON.stringify(currentDraft())) return;
      setCart(prev => [...prev.filter(item => item.orderItemId), ...theirs.lines]);
      if (!fromOrderCustomer) { setCustomer(theirs.customer || null); setPhoneSearch(theirs.phoneSearch || ""); }
      if (!fromOrderVoucher) { setVoucher(theirs.voucher || null); setVoucherCode(theirs.voucherCode || ""); }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  });

  // Đơn trên server đổi (tab / máy khác báo bếp, thanh toán, hủy) → tab khác cùng máy tải lại ngay
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(ORDERS_CHANNEL);
    channel.onmessage = () => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      if (selectedTable) resyncTableOrder();
    };
    return () => channel.close();
  });

  const handleLogout = async () => {
    await supabase.auth.signOut();
    localStorage.removeItem("melio_token");
    window.location.reload();
  };

  // Lọc sản phẩm
  const categories: string[] = ["Tất cả", ...Array.from(new Set<string>(products?.map((p: any) => p.category as string) || []))];
  const filteredProducts = products?.filter((p: any) => {
    // Không dấu cũng ra: "ga vien" → "Gà viên"; khớp cả danh mục và tên size/sốt
    const matchesSearchTerm = matchesSearch(
      searchTerm,
      p.name,
      p.category,
      ...(p.option_groups || []).flatMap((g: any) => (g.option_items || []).map((i: any) => i.name)),
    );
    const matchesCategory = selectedCategory === "Tất cả" || p.category === selectedCategory;
    return matchesSearchTerm && matchesCategory;
  // Bán chạy nhất lên đầu; bằng nhau thì giữ thứ tự gốc (sort ổn định)
  }).sort((a: any, b: any) => (salesCounts[b.id] || 0) - (salesCounts[a.id] || 0));
  const kitchenOrders = openOrders.filter((order: any) =>
    order.items?.some((item: any) => item.status !== "served")
  );
  // "Hôm nay" = ngày bán hàng (từ 6h sáng tới 6h sáng hôm sau), không cắt lúc 0h
  const todayOrderHistory = (orders || []).filter((order: any) => isInBusinessDay(order.date));
  const visibleOrderHistory = isStaff ? todayOrderHistory : (orders || []);
  const todayCompletedOrderCount = todayOrderHistory.filter((order: any) => order.status === "completed").length;
  const kitchenItemCount = kitchenOrders.reduce((sum: number, order: any) => sum + pendingKitchenItemCount(order), 0);
  const openOrdersByTable = new Map<number, any>(
    openOrders
      .filter((order: any) => order.table_id)
      .map((order: any): [number, any] => [Number(order.table_id), order])
  );
  // Giỏ tạm của các bàn khác (không tính bàn đang mở ở tab này)
  const heldDrafts = Object.fromEntries(
    Object.entries(allDrafts).filter(([key, draft]) => key !== currentKey && !isEmptyDraft(draft))
  );
  const heldTableIds = new Set<number>(
    Object.keys(heldDrafts).filter(k => k.startsWith("table:")).map(k => Number(k.slice(6)))
  );
  const heldSummaries = Object.entries(heldDrafts).map(([key, draft]) => {
    const table = key.startsWith("table:") ? tables.find((t: any) => t.id === Number(key.slice(6))) : null;
    return {
      key,
      label: key === "takeaway" ? "Mang về" : key.startsWith("order:") ? `Đơn ${orderCode(openOrders.find((o: any) => o.id === Number(key.slice(6))) || { id: key.slice(6) })}` : table?.name || "Bàn đã xóa",
      itemCount: draft.lines.reduce((sum, item) => sum + item.quantity, 0),
      amount: draft.lines.reduce((sum, item) => sum + linePrice(item) * item.quantity, 0),
    };
  });
  const openHeld = (key: string) => {
    if (key === "takeaway") return selectTarget({ kind: "takeaway" });
    if (key.startsWith("order:")) return selectTarget({ kind: "order", orderId: Number(key.slice(6)) });
    const table = tables.find((t: any) => t.id === Number(key.slice(6)));
    if (table) selectTarget({ kind: "table", table });
    else {
      writeDraft(key, null);
      setAllDrafts(readDrafts());
    }
  };
  const unsavedCount = cart.filter(item => !item.orderItemId).reduce((sum, item) => sum + item.quantity, 0);
  const targetAreaName = selectedTable && areas.length > 1
    ? areas.find((area: any) => area.id === selectedTable.area_id)?.name
    : null;

  return (
    <div className={`flex flex-col lg:flex-row gap-6 w-full ${isStaff ? "min-h-screen p-4 md:p-6 lg:h-screen" : "lg:h-[calc(100vh-8rem)]"}`}>
      
      {/* Left Area: Product Menu or Orders History */}
      <div className="flex-1 flex flex-col lg:h-full overflow-hidden">
        
        {/* Header and navigation tabs */}
        <div className="flex flex-col gap-3 mb-6 shrink-0">
          {/* Hàng 1: tiêu đề + công cụ (tự xuống dòng khi hẹp). Hàng 2: tab, luôn đủ chiều ngang */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <div className="min-w-0">
              <h1 className="text-xl md:text-2xl font-bold text-slate-100 tracking-tight">Cửa hàng POS</h1>
              <p className="text-slate-500 text-xs mt-0.5">Quản lý bán hàng &amp; Chốt ca làm việc</p>
            </div>
            <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2 w-full sm:w-auto">
              {/* Badge Trạng thái Kết nối Mạng Online / Offline */}
              <div className="flex items-center space-x-2">
                {isOnline ? (
                  <div className="flex items-center space-x-1.5 px-3 py-1.5 bg-emerald-50 border border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800/60 dark:text-emerald-400 rounded-xl text-xs font-semibold">
                    <Wifi className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 animate-pulse" />
                    <span>ONLINE</span>
                  </div>
                ) : (
                  <div className="flex items-center space-x-1.5 px-3 py-1.5 bg-amber-50 border border-amber-300 text-amber-800 dark:bg-amber-950/50 dark:border-amber-800/80 dark:text-amber-300 rounded-xl text-xs font-semibold">
                    <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>OFFLINE {pendingCount > 0 && `(${pendingCount} chờ sync)`}</span>
                  </div>
                )}

                {pendingCount > 0 && isOnline && (
                  <button
                    onClick={() => syncPendingOrders()}
                    disabled={isSyncing}
                    className="flex items-center space-x-1 px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-semibold transition-all shadow"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`} />
                    <span>{isSyncing ? "Đang sync..." : `Sync (${pendingCount})`}</span>
                  </button>
                )}

                <OfflineRejectedOrders orders={rejectedOrders} onRetry={retryOfflineOrder} onDiscard={discardOrder} />
              </div>

              <button
                onClick={() => setIsShiftModalOpen(true)}
                className="px-4 py-2 bg-slate-900 hover:bg-slate-850 text-slate-200 border border-slate-800 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all shadow-sm shrink-0"
              >
                <Unlock className="w-3.5 h-3.5 text-emerald-400" />
                <span>Chốt/Khai ca</span>
              </button>

              {isStaff && (
                <button
                  onClick={handleLogout}
                  className="px-3.5 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs font-semibold text-slate-300 hover:text-white flex items-center gap-1.5 shrink-0"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Đăng xuất</span>
                </button>
              )}

              {activeTab === "menu" && currentTarget && (
                <div className="relative w-full sm:w-56 xl:w-64">
                  <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-slate-500">
                    <Search className="w-4 h-4" />
                  </span>
                  <input 
                    type="text" 
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Tìm món ăn, trà sữa..." 
                    className="w-full pl-10 pr-4 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              )}
            </div>
          </div>
          <div className="flex w-fit max-w-full self-start space-x-1 overflow-x-auto p-0.5 bg-slate-900 border border-slate-800 rounded-xl no-scrollbar">
            <button
              onClick={() => setActiveTab("menu")}
              className={`shrink-0 px-3 py-2 rounded-lg text-xs font-semibold flex items-center space-x-1 transition-all ${
                activeTab === "menu"
                  ? "bg-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Gọi món</span>
            </button>
            <button
              onClick={() => setActiveTab("open")}
              className={`shrink-0 px-3 py-2 rounded-lg text-xs font-semibold flex items-center space-x-1 transition-all ${
                activeTab === "open"
                  ? "bg-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <ClipboardList className="w-3.5 h-3.5" />
              <span>Đang mở</span>
              {openOrders.length + heldSummaries.length > 0 && (
                <span className="ml-1 rounded-full bg-indigo-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {openOrders.length + heldSummaries.length}
                </span>
              )}
            </button>
            <button
              onClick={() => setActiveTab("orders")}
              className={`shrink-0 px-3 py-2 rounded-lg text-xs font-semibold flex items-center space-x-1 transition-all ${
                activeTab === "orders"
                  ? "bg-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Đơn hàng gần đây</span>
            </button>
            <button
              onClick={() => setActiveTab("kitchen")}
              className={`shrink-0 px-3 py-2 rounded-lg text-xs font-semibold flex items-center space-x-1 transition-all ${
                activeTab === "kitchen"
                  ? "bg-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <ChefHat className="w-3.5 h-3.5" />
              <span>Bếp</span>
              {kitchenItemCount > 0 && (
                <span className="ml-1 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
                  {kitchenItemCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Tab 1: Gọi món — bước 1 chọn bàn / mang về, bước 2 chọn món */}
        {activeTab === "menu" && !currentTarget ? (
          <TablesTab
            tables={tables}
            areas={areas}
            loading={tablesLoading}
            selectedTableId={null}
            openOrdersByTable={openOrdersByTable}
            heldTableIds={heldTableIds}
            onSelectTable={handleTableSelect}
            onSelectTakeaway={() => selectTarget({ kind: "takeaway" })}
          />
        ) : activeTab === "menu" ? (
          <>
            {/* Đơn đang gọi cho ai — đổi được bất cứ lúc nào, món chưa lưu được giữ lại */}
            <div className={`mb-4 flex items-center gap-3 rounded-2xl border px-4 py-3 shrink-0 ${
              isTakeaway ? "border-emerald-500/40 bg-emerald-500/10" : "border-indigo-500/40 bg-indigo-500/10"
            }`}>
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-white ${isTakeaway ? "bg-emerald-600" : "bg-indigo-600"}`}>
                {isTakeaway ? <ShoppingBag className="h-5 w-5" /> : <Ticket className="h-5 w-5" />}
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-base font-bold text-slate-100">
                  {targetLabel}
                  {targetAreaName && <span className="ml-1.5 text-xs font-semibold text-slate-500">· {targetAreaName}</span>}
                </span>
                <span className="block text-[11px] font-semibold text-slate-500">
                  {activeOrder
                    ? `Đang có đơn ${orderCode(activeOrder)} · thêm món rồi bấm Báo bếp`
                    : isTakeaway ? "Chọn món rồi thanh toán" : "Bàn mới · chọn món rồi Báo bếp hoặc Thanh toán"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => selectTarget(null)}
                className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-indigo-500"
              >
                <ArrowLeftRight className="h-3.5 w-3.5" />
                <span>Đổi bàn</span>
              </button>
            </div>
            {/* Category tabs */}
            <div className="flex space-x-2 mb-6 overflow-x-auto shrink-0 pb-1">
              {categories.map(cat => (
                <button
                  key={cat}
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all ${
                    selectedCategory === cat
                      ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/20"
                      : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* Product Cards Grid */}
            {/* auto-rows-max: hàng cao đúng bằng thẻ. Không có nó, lưới bị giới hạn
                chiều cao sẽ nén các hàng (thẻ overflow-hidden có min-height 0) → thẻ đè nhau */}
            <div className="flex-1 overflow-y-auto pr-1 grid auto-rows-max content-start grid-cols-2 md:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3 md:gap-4 pb-28 lg:pb-8">
              {filteredProducts?.map((product: any) => (
                <div 
                  key={product.id}
                  onClick={() => addToCart(product)}
                  className="glass-card rounded-2xl overflow-hidden cursor-pointer group flex flex-col h-fit"
                >
                  <div className="relative aspect-video w-full overflow-hidden bg-slate-900">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img 
                      src={product.image_url || "https://images.unsplash.com/photo-1541658016709-82535e94bc69?w=300"} 
                      alt={product.name} 
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                    />
                    <div className="absolute top-2 right-2 bg-slate-900/90 backdrop-blur px-2.5 py-1 rounded-lg text-[10px] text-indigo-700 dark:text-indigo-300 font-bold border border-slate-800/60 shadow-sm">
                      {product.category}
                    </div>
                  </div>
                  <div className="p-3 md:p-4 flex flex-col">
                    <span className="text-sm font-bold text-slate-200 block truncate group-hover:text-indigo-400 transition-colors">
                      {product.name}
                    </span>
                    {product.option_groups?.length > 0 && (
                      <span className="mt-1 block truncate text-[11px] font-semibold text-slate-500">
                        {product.option_groups.map((group: any) => group.name).join(" · ")}
                      </span>
                    )}
                    {hasBulkRule(product) && (
                      <span className="mt-1 inline-flex rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
                        {bulkRuleLabel(product)}
                      </span>
                    )}
                    <div className="flex justify-between items-center gap-2 mt-3">
                      <span className="min-w-0 truncate text-sm font-bold text-emerald-600 dark:text-emerald-400">
                        {product.option_groups?.length > 0 && <span className="mr-1 text-[10px] font-semibold text-slate-500">từ</span>}
                        {minUnitPrice(product).toLocaleString("vi-VN")}đ
                      </span>
                      <div className="w-8 h-8 rounded-lg bg-indigo-600/10 text-indigo-400 flex items-center justify-center hover:bg-indigo-600 hover:text-white transition-all shrink-0">
                        <Plus className="w-4 h-4" />
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : activeTab === "open" ? (
          <OpenOrdersTab
            orders={openOrders}
            tables={tables}
            held={heldSummaries}
            onOpenTable={handleTableSelect}
            onOpenOrder={(order) => selectTarget({ kind: "order", orderId: order.id })}
            onOpenHeld={openHeld}
          />
        ) : activeTab === "orders" ? (
          <OrderHistoryTab
            orders={visibleOrderHistory}
            isStaff={isStaff}
            onViewReceipt={handleViewReceipt}
            onCancelOrder={handleCancelOrder}
            onRestoreOrder={handleRestoreOrder}
          />
        ) : (
          <KitchenTab
            orders={kitchenOrders}
            tables={tables}
            serving={updateOrderItemStatusMutation.isPending}
            onServe={(itemId) => updateOrderItemStatusMutation.mutate({ itemId, status: "served" })}
          />
        )}
      </div>

      {/* Right Area: Cart Checkout Drawer — chỉ hiện khi đã chọn bàn / mang về */}
      {currentTarget && (
      <div id="pos-cart" className="w-full lg:w-[320px] xl:w-[360px] 2xl:w-[380px] glass-panel border border-slate-900 rounded-2xl lg:h-full flex flex-col shrink-0 overflow-hidden scroll-mt-4">

        {/* Header info */}
        <div className="px-6 py-6 border-b border-slate-800 flex items-center space-x-2 text-slate-100 shrink-0 bg-slate-950/20">
          <ShoppingCart className="w-5 h-5 text-indigo-400" />
          <span className="font-bold text-lg truncate">{targetLabel}</span>
          <span className="text-xs bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 px-2 py-0.5 rounded-lg font-bold ml-auto">
            {cartItemCount} món
          </span>
        </div>

        {/* Cart Items list */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {checkoutSuccess && (
            <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs rounded-xl flex items-start space-x-2">
              <Check className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{checkoutSuccess}</span>
            </div>
          )}
          {checkoutError && (
            <div className="p-4 bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs rounded-xl flex items-start space-x-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{checkoutError}</span>
            </div>
          )}

          {cart.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-full text-slate-650 py-12">
              <ShoppingCart className="w-12 h-12 mb-3 stroke-[1.5] text-slate-600" />
              <span className="text-xs font-semibold text-slate-500">Giỏ hàng đang trống</span>
            </div>
          ) : (
            cart.map(item => (
              <div key={item.lineId} className="flex justify-between items-center p-3 bg-slate-900/40 border border-slate-800/80 rounded-xl">
                <div className="flex-1 min-w-0 pr-2">
                  <span className="text-sm font-semibold text-slate-200 block truncate">{item.name}</span>
                  {item.options.length > 0 && (
                    <span className="mt-0.5 block text-[11px] font-semibold leading-snug text-slate-400">
                      {optionSummary(item.options)}
                    </span>
                  )}
                  {item.comp ? (
                    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="inline-flex items-center gap-1 rounded-full bg-pink-50 px-2 py-0.5 text-[10px] font-bold text-pink-700 dark:bg-pink-500/10 dark:text-pink-300">
                        <Gift className="h-3 w-3" /> Tặng
                      </span>
                      <span className="text-slate-500 line-through">{(item.price * item.quantity).toLocaleString("vi-VN")}đ</span>
                      <span className="text-[10px] text-slate-500 truncate">· {item.comp}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400 font-bold block mt-1">{(item.price * item.quantity).toLocaleString("vi-VN")}đ</span>
                  )}
                  {item.status && (
                    <span className={`mt-2 inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      item.status === "served"
                        ? "bg-emerald-500/10 text-emerald-300 border border-emerald-500/30"
                        : "bg-amber-500/10 text-amber-300 border border-amber-500/30"
                    }`}>
                      {item.status === "served" ? "Bếp xong" : "Đang làm"}
                    </span>
                  )}
                </div>
                <div className="flex items-center space-x-2 shrink-0">
                  <button
                    onClick={() =>
                      item.comp
                        ? setLineComp(item.lineId, undefined)
                        : setCompLine({ lineId: item.lineId, name: item.name, reason: "", qty: item.quantity, max: item.quantity })
                    }
                    disabled={Boolean(item.orderItemId)}
                    title={item.comp ? "Bỏ tặng" : "Tặng món này cho khách"}
                    aria-label={item.comp ? `Bỏ tặng ${item.name}` : `Tặng ${item.name}`}
                    className={`p-1 rounded transition-colors disabled:opacity-40 ${
                      item.comp ? "text-pink-600 dark:text-pink-300" : "text-slate-500 hover:text-pink-600"
                    }`}
                  >
                    <Gift className="w-4 h-4" />
                  </button>
                  <button 
                    onClick={() => updateQuantity(item.lineId, -1)}
                    disabled={Boolean(item.orderItemId)}
                    className="w-6.5 h-6.5 bg-slate-850 text-slate-400 hover:text-white rounded flex items-center justify-center hover:bg-slate-800 transition-colors"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="text-xs font-bold text-slate-200 w-6 text-center">{item.quantity}</span>
                  <button 
                    onClick={() => updateQuantity(item.lineId, 1)}
                    disabled={Boolean(item.orderItemId)}
                    className="w-6.5 h-6.5 bg-slate-850 text-slate-400 hover:text-white rounded flex items-center justify-center hover:bg-slate-800 transition-colors"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button 
                    onClick={() => !item.orderItemId && removeFromCart(item.lineId)}
                    disabled={Boolean(item.orderItemId)}
                    className="text-slate-600 hover:text-rose-400 p-1 transition-colors"
                  >
                    <Trash2 className="w-4.5 h-4.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Cart Utilities: Customer & Voucher inputs */}
        {cart.length > 0 && (
          <div className="px-6 py-4 border-t border-slate-800/60 bg-slate-900/10 space-y-3 shrink-0">
            {/* Khách hàng: lọc theo SĐT / tên, không có thì tạo mới */}
            <CustomerPicker
              customer={customer}
              query={phoneSearch}
              onQueryChange={setPhoneSearch}
              onChange={(c) => { setCustomer(c); setCheckoutError(""); }}
            />

            {/* Voucher input */}
            <form onSubmit={handleVoucherSearchSubmit} className="flex items-center space-x-2">
              <div className="relative flex-1">
                <Tag className="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-500" />
                <input 
                  type="text" 
                  value={voucherCode}
                  onChange={(e) => setVoucherCode(e.target.value.toUpperCase())}
                  placeholder="Nhập mã giảm giá Voucher" 
                  className="w-full pl-8 pr-3 py-2 bg-slate-950 border border-slate-850 rounded-xl text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                />
              </div>
              <button 
                type="submit"
                className="bg-slate-850 hover:bg-slate-800 text-slate-300 hover:text-white px-3.5 py-2 rounded-xl text-xs border border-slate-850 transition-all font-semibold shrink-0"
              >
                Áp mã
              </button>
            </form>

            {voucher && (
              <div className="flex items-center justify-between p-2.5 bg-emerald-500/5 border border-emerald-500/25 rounded-xl">
                <div className="flex items-center space-x-1.5">
                  <Ticket className="w-4.5 h-4.5 text-emerald-400" />
                  <div>
                    <span className="text-xs font-semibold text-emerald-400 block">{voucher.code}</span>
                    <span className="text-[10px] text-slate-500">
                      Khấu trừ: {voucher.discount_type === "amount" ? `${voucher.value.toLocaleString()}đ` : `${voucher.value}%`}
                    </span>
                  </div>
                </div>
                <button 
                  onClick={() => setVoucher(null)}
                  className="text-[10px] text-slate-400 hover:text-rose-400 font-semibold"
                >
                  Gỡ
                </button>
              </div>
            )}
          </div>
        )}

        {/* Billing details & Payment */}
        <div className="px-4 py-4 xl:px-6 xl:py-6 border-t border-slate-800 space-y-4 shrink-0 bg-slate-950 lg:max-h-[62%] lg:overflow-y-auto">
          <div className="space-y-1.5 text-xs text-slate-400">
            <div className="flex justify-between">
              <span>Tạm tính</span>
              <span className="font-semibold text-slate-200">{subtotal.toLocaleString("vi-VN")}đ</span>
            </div>
            {qtyDiscountLines.map(row => (
              <div key={row.productId} className="flex justify-between gap-2 text-rose-400">
                <span className="min-w-0 truncate">Giảm SL: {row.name} ×{row.quantity}</span>
                <span className="shrink-0">-{row.amount.toLocaleString("vi-VN")}đ</span>
              </div>
            ))}
            {voucherDiscount > 0 && (
              <div className="flex justify-between text-rose-400">
                <span>Giảm giá voucher</span>
                <span>-{voucherDiscount.toLocaleString("vi-VN")}đ</span>
              </div>
            )}
            <div className="flex justify-between text-sm font-bold text-slate-100 pt-2 border-t border-slate-900">
              <span>Khách thanh toán</span>
              <span className="text-lg text-emerald-400 font-bold">{total.toLocaleString("vi-VN")}đ</span>
            </div>
          </div>

          {/* Payment selector */}
          {cart.length > 0 && (
            <div className="grid grid-cols-2 gap-2 text-xs">
              {PAYMENT_METHODS.map(method => (
                <button
                  key={method.value}
                  onClick={() => setPaymentMethod(method.value)}
                  className={`py-2 rounded-lg border font-semibold flex items-center justify-center space-x-1 transition-all ${
                    paymentMethod === method.value
                      ? "bg-indigo-600/90 text-white border-indigo-600 shadow"
                      : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
                  }`}
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>{method.label}</span>
                </button>
              ))}
            </div>
          )}

          {/* VietQR thật (chuẩn NAPAS): số tiền điền sẵn, app ngân hàng nào cũng quét được */}
          {paymentMethod === "bank_transfer" && cart.length > 0 && (() => {
            const qrUrl = branchProfile ? vietQrUrl(branchProfile, total, "Thanh toan don hang") : null;
            return (
              <div className="p-3.5 bg-slate-900 border border-slate-850 rounded-2xl flex flex-col items-center space-y-2">
                {qrUrl ? (
                  <>
                    <div className="w-40 h-40 xl:w-44 xl:h-44 bg-white p-1.5 rounded-xl flex items-center justify-center border border-slate-250 overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={qrUrl} alt={`Mã VietQR chuyển khoản ${total.toLocaleString("vi-VN")}đ`} className="w-full h-full object-contain" />
                    </div>
                    <span className="text-[10px] text-slate-500 font-semibold uppercase tracking-wider block">
                      Quét QR chuyển khoản · {total.toLocaleString("vi-VN")}đ
                    </span>
                  </>
                ) : (
                  <p className="text-xs text-center text-slate-400">
                    Chưa cài tài khoản nhận chuyển khoản. Chủ quán vào <b>Thông tin quán</b> để thêm ngân hàng và số tài khoản.
                  </p>
                )}
              </div>
            );
          })()}

          {/* MoMo: mã QR của quán. Mã VietQR thì điền sẵn số tiền + nội dung; mã khác giữ
              nguyên, hiện số tiền to để khách tự nhập đúng. */}
          {paymentMethod === "momo" && cart.length > 0 && (
            <MomoQrPanel
              total={total}
              payload={branchProfile?.momo_qr_payload || ""}
              note={activeOrder?.order_code ? `Don ${activeOrder.order_code}` : "Thanh toan don hang"}
            />
          )}

          {/* Nút luôn nhìn thấy, kể cả khi phần trên (QR) phải cuộn.
              Mang về: bán đứt, chỉ thanh toán. Tại bàn: lưu / báo bếp / thanh toán. */}
          <div className={`grid ${isTakeaway ? "grid-cols-1" : "grid-cols-3"} gap-2 sticky bottom-0 -mx-1 px-1 pt-2 bg-slate-950`}>
            {!isTakeaway && (
              <>
                <button
                  disabled={unsavedCount === 0 || createOrderMutation.isPending}
                  onClick={() => handleCheckout(true)}
                  className="bg-slate-800 hover:bg-slate-700 disabled:bg-slate-850 disabled:text-slate-500 disabled:border disabled:border-slate-800 text-slate-100 font-bold py-3.5 rounded-xl transition-all text-xs flex justify-center items-center"
                >
                  Lưu bàn
                </button>
                <button
                  disabled={unsavedCount === 0 || createOrderMutation.isPending}
                  onClick={() => handleCheckout(true, true)}
                  className="bg-amber-600 hover:bg-amber-500 disabled:bg-slate-850 disabled:text-slate-500 disabled:border disabled:border-slate-800 disabled:shadow-none text-white font-bold py-3.5 rounded-xl transition-all text-xs flex justify-center items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Báo bếp</span>
                </button>
              </>
            )}
            <button
              disabled={cart.length === 0 || createOrderMutation.isPending}
              onClick={() => (paymentMethod === "cash" ? setCashTenderOpen(true) : handleCheckout(false))}
              className="bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-850 disabled:text-slate-500 disabled:border disabled:border-slate-800 disabled:shadow-none text-white font-bold py-3.5 rounded-xl shadow-lg shadow-emerald-600/10 hover:shadow-emerald-500/20 transition-all text-xs flex justify-center items-center"
            >
              {createOrderMutation.isPending ? (
                <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white"></div>
              ) : (
                "Thanh toán"
              )}
            </button>
          </div>
        </div>
      </div>
      )}

      {currentTarget && cartItemCount > 0 && showFloatingCart && (
        <button
          onClick={() => document.getElementById("pos-cart")?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="fixed bottom-[calc(env(safe-area-inset-bottom)+1rem)] left-1/2 z-50 flex w-[min(21rem,calc(100vw-2rem))] -translate-x-1/2 items-center justify-between rounded-full border border-indigo-300/30 bg-indigo-600 px-4 py-2.5 text-white shadow-2xl shadow-indigo-950/50 lg:hidden"
        >
          <span className="flex items-center gap-2 text-xs font-bold">
            <ShoppingCart className="h-4 w-4" />
            <span>{cartItemCount} món</span>
          </span>
          <span className="text-sm font-extrabold">{total.toLocaleString("vi-VN")}đ</span>
        </button>
      )}

      <button
        onClick={() => {
          setActiveTab("orders");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
        className={`fixed right-4 z-50 flex h-12 w-12 items-center justify-center rounded-full border shadow-2xl lg:hidden ${
          cartItemCount > 0 && showFloatingCart
            ? "bottom-[calc(env(safe-area-inset-bottom)+4.75rem)]"
            : "bottom-[calc(env(safe-area-inset-bottom)+1rem)]"
        } border-slate-700 bg-slate-900 text-slate-200 shadow-slate-950/40`}
        title={isStaff ? "Xem đơn hôm nay" : "Xem lịch sử đơn"}
      >
        <Clock className="h-5 w-5" />
        {todayCompletedOrderCount > 0 && (
          <span className="absolute -right-1 -top-1 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
            {todayCompletedOrderCount}
          </span>
        )}
      </button>

      {/* Modals wrappers */}
      <ShiftModal isOpen={isShiftModalOpen} onClose={() => setIsShiftModalOpen(false)} />

      {optionProduct && (
        <ProductOptionsModal
          key={optionProduct.id}
          product={optionProduct}
          onClose={() => setOptionProduct(null)}
          onConfirm={({ options, quantity }) => {
            addLine(optionProduct, options, quantity);
            setOptionProduct(null);
          }}
        />
      )}
      
      {compLine && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 backdrop-blur-sm sm:items-center sm:p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const reason = compLine.reason.trim();
              if (!reason) return;
              compLineQuantity(compLine.lineId, compLine.qty, reason);
              setCompLine(null);
            }}
            className="w-full max-w-sm space-y-4 rounded-t-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl sm:rounded-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 text-lg font-bold text-slate-100">
                  <Gift className="h-5 w-5 text-pink-500" /> Tặng món
                </h3>
                <p className="text-xs text-slate-500">
                  {compLine.name} · khách không phải trả, nhưng vẫn ghi lại người tặng và lý do để kiểm tra.
                </p>
              </div>
              <button type="button" onClick={() => setCompLine(null)} className="text-slate-500 hover:text-slate-200" aria-label="Đóng">
                <X className="h-5 w-5" />
              </button>
            </div>
            {compLine.max > 1 && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2">
                <span className="text-xs font-semibold text-slate-300">Tặng mấy phần?</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCompLine({ ...compLine, qty: Math.max(1, compLine.qty - 1) })}
                    aria-label="Bớt 1 phần tặng"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-slate-200"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-12 text-center text-sm font-bold text-slate-100">{compLine.qty}/{compLine.max}</span>
                  <button
                    type="button"
                    onClick={() => setCompLine({ ...compLine, qty: Math.min(compLine.max, compLine.qty + 1) })}
                    aria-label="Thêm 1 phần tặng"
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-slate-200"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              {[
                // Khách hạng cao: gợi ý lý do theo hạng để báo cáo biết quà tri ân khách ruột
                ...(customer?.tier && customer.tier !== "Đồng" ? [`Tri ân khách hạng ${customer.tier}`] : []),
                ...COMP_REASONS,
              ].map((r) => (
                <button
                  type="button"
                  key={r}
                  onClick={() => setCompLine({ ...compLine, reason: r })}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                    compLine.reason === r
                      ? "border-pink-500 bg-pink-50 text-pink-700 dark:bg-pink-500/10 dark:text-pink-300"
                      : "border-slate-800 text-slate-300 hover:border-pink-400"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
            <div>
              <label htmlFor="comp-reason" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Lý do (bắt buộc)
              </label>
              <input
                id="comp-reason"
                type="text"
                maxLength={120}
                autoFocus
                value={compLine.reason}
                onChange={(e) => setCompLine({ ...compLine, reason: e.target.value })}
                placeholder="VD: Khách quen, tặng trà tắc"
                className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 focus:border-pink-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={!compLine.reason.trim()}
              className="w-full rounded-xl bg-pink-600 py-2.5 text-sm font-semibold text-white hover:bg-pink-500 disabled:opacity-50"
            >
              {compLine.max > 1 ? `Tặng ${compLine.qty} phần` : "Tặng món này"}
            </button>
          </form>
        </div>
      )}

      {cashTenderOpen && (
        <CashTenderModal
          total={total}
          onClose={() => setCashTenderOpen(false)}
          onConfirm={(given) => {
            cashGivenRef.current = given;
            setCashTenderOpen(false);
            handleCheckout(false);
          }}
        />
      )}

      <ReceiptModal 
        isOpen={isReceiptModalOpen} 
        onClose={() => {
          setIsReceiptModalOpen(false);
          setSelectedOrderForReceipt(null);
        }} 
        order={selectedOrderForReceipt} 
      />

    </div>
  );
}

export default function POS() {
  return (
    <ShiftGuard>
      <POSContent />
    </ShiftGuard>
  );
}

// Mã QR MoMo của quán: mã chủ quán tải lên ở Thông tin quán (lưu dạng nội dung, vẽ lại cho nét).
// Chưa tải mã thì dùng ảnh dự phòng web/public/momo-qr.png.
function MomoQrPanel({ total, payload, note }: { total: number; payload: string; note: string }) {
  const [missing, setMissing] = useState(false);
  const [generated, setGenerated] = useState<string | null>(null);
  const prefilled = Boolean(payload) && supportsAmount(payload) && total > 0;
  const qrPayload = prefilled ? withAmount(payload, total, note) : payload;
  useEffect(() => {
    let alive = true;
    setGenerated(null);
    if (qrPayload) paymentQrDataUrl(qrPayload).then((url) => { if (alive) setGenerated(url); }).catch(() => {});
    return () => { alive = false; };
  }, [qrPayload]);
  const src = payload ? generated : "/momo-qr.png";
  return (
    <div className="p-3.5 bg-slate-900 border border-pink-500/30 rounded-2xl flex flex-col items-center space-y-2">
      {!payload && missing ? (
        <p className="text-xs text-center text-slate-400">
          Chưa có mã QR MoMo. Chủ quán vào <b>Thông tin quán</b> để tải ảnh mã lên.
        </p>
      ) : (
        <>
          <div className="w-44 h-44 xl:w-52 xl:h-52 bg-white p-1.5 rounded-xl flex items-center justify-center border border-slate-250 overflow-hidden">
            {src && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={src}
                alt="Mã QR MoMo của quán"
                className="w-full h-full object-contain"
                onError={() => setMissing(true)}
              />
            )}
          </div>
          <span className="text-[10px] text-pink-400 font-semibold uppercase tracking-wider block">
            Quét bằng MoMo hoặc app ngân hàng
          </span>
          <span className="text-lg font-bold text-slate-100">{total.toLocaleString("vi-VN")}đ</span>
          <span className="text-[10px] text-slate-500 text-center">
            {prefilled ? "Số tiền đã điền sẵn trong mã — khách chỉ cần xác nhận" : "Khách nhập đúng số tiền này khi chuyển"}
          </span>
        </>
      )}
    </div>
  );
}

// Các mệnh giá khách hay đưa, lớn hơn hoặc bằng tổng tiền: số tròn chục nghìn gần nhất + các tờ chẵn.
function cashSuggestions(total: number): number[] {
  if (total <= 0) return [];
  const out = new Set<number>([total]);
  for (const step of [10000, 50000, 100000, 200000, 500000]) out.add(Math.ceil(total / step) * step);
  return [...out].sort((a, b) => a - b).slice(0, 5);
}

// Bấm Thanh toán bằng tiền mặt: nhập tiền khách đưa, thấy ngay tiền thối. Để trống = khách đưa vừa đủ.
function CashTenderModal({ total, onClose, onConfirm }: { total: number; onClose: () => void; onConfirm: (given: number) => void }) {
  const [digits, setDigits] = useState("");
  const given = digits ? Number(digits) : 0;
  const effective = digits ? given : total;
  const short = digits !== "" && given < total;
  const change = Math.max(0, effective - total);
  const money = (n: number) => `${n.toLocaleString("vi-VN")}đ`;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 backdrop-blur-sm sm:items-center sm:p-4">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!short) onConfirm(effective);
        }}
        className="w-full max-w-sm space-y-4 rounded-t-2xl border border-slate-800 bg-slate-900 p-5 shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-lg font-bold text-slate-100">
              <Banknote className="h-5 w-5 text-emerald-500" /> Thanh toán tiền mặt
            </h3>
            <p className="text-xs text-slate-500">Cần thu <b className="text-slate-200">{money(total)}</b></p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-500 hover:text-slate-200" aria-label="Đóng">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div>
          <label htmlFor="cash-given" className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Tiền khách đưa
          </label>
          <input
            id="cash-given"
            type="text"
            inputMode="numeric"
            autoFocus
            autoComplete="off"
            value={digits ? Number(digits).toLocaleString("vi-VN") : ""}
            onChange={(e) => setDigits(e.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, 10))}
            placeholder={`${total.toLocaleString("vi-VN")} (vừa đủ)`}
            className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-3 text-right text-2xl font-bold text-slate-100 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-3 gap-2">
          {cashSuggestions(total).map((v) => (
            <button
              type="button"
              key={v}
              onClick={() => setDigits(String(v))}
              className={`rounded-lg border px-2 py-2 text-xs font-semibold ${
                effective === v
                  ? "border-emerald-500 bg-emerald-500/10 text-emerald-300"
                  : "border-slate-800 text-slate-300 hover:border-emerald-400"
              }`}
            >
              {v === total ? "Vừa đủ" : money(v)}
            </button>
          ))}
        </div>

        <div className={`flex items-center justify-between rounded-xl border px-4 py-3 ${short ? "border-rose-500/40 bg-rose-500/10" : "border-emerald-500/30 bg-emerald-500/10"}`}>
          <span className={`text-sm font-semibold ${short ? "text-rose-300" : "text-emerald-300"}`}>{short ? "Còn thiếu" : "Tiền thối"}</span>
          <span className={`text-2xl font-bold ${short ? "text-rose-300" : "text-emerald-300"}`}>{money(short ? total - given : change)}</span>
        </div>

        <button
          type="submit"
          disabled={short}
          className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {change > 0 ? `Xác nhận · thối ${money(change)}` : "Xác nhận thanh toán"}
        </button>
      </form>
    </div>
  );
}
