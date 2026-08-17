import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { normalizeVietnameseText } from "@/utils/text";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";
const INTERNAL_EMAIL_DOMAIN = process.env.NEXT_PUBLIC_INTERNAL_EMAIL_DOMAIN || "pos.local";
const LOGIN_EMAIL_ALIASES: Record<string, string> = {
  owner: process.env.NEXT_PUBLIC_OWNER_EMAIL || "owner@pos.local",
  staff: process.env.NEXT_PUBLIC_STAFF_EMAIL || "staff@pos.local",
};

export const API_URL = SUPABASE_URL;

let supabaseClient: SupabaseClient | null = null;

function getSupabase(): SupabaseClient {
  if (!SUPABASE_URL) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL. Set it in Vercel Environment Variables and redeploy.");
  }

  if (!SUPABASE_ANON_KEY) {
    throw new Error("Missing NEXT_PUBLIC_SUPABASE_ANON_KEY. Set it in Vercel Environment Variables and redeploy.");
  }

  supabaseClient ??= createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });

  return supabaseClient;
}

export const supabase = new Proxy({} as SupabaseClient, {
  get(_target, property, receiver) {
    const client = getSupabase();
    const value = Reflect.get(client, property, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

type ApiResponse<T = any> = { data: T };
type ApiConfig = {
  params?: Record<string, string | number | boolean | null | undefined>;
  responseType?: string;
};

function asResponse<T>(data: T): ApiResponse<T> {
  return { data };
}

function normalizeEmail(usernameOrEmail: string): string {
  const value = usernameOrEmail.trim().toLowerCase();
  if (LOGIN_EMAIL_ALIASES[value]) return LOGIN_EMAIL_ALIASES[value];
  return value.includes("@") ? value : `${value}@${INTERNAL_EMAIL_DOMAIN}`;
}

function cleanPath(input: string, config?: ApiConfig): { path: string; query: URLSearchParams } {
  const url = new URL(input, "http://local");
  Object.entries(config?.params || {}).forEach(([key, value]) => {
    if (value !== null && value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  });
  return { path: url.pathname, query: url.searchParams };
}

function toApiError(error: any): never {
  const message = error?.message || error?.details || "Supabase request failed";
  const wrapped: any = new Error(message);
  wrapped.response = { data: { detail: message }, status: error?.code === "42501" ? 403 : 400 };
  throw wrapped;
}

function unsupportedFeature(feature: string): never {
  const error: any = new Error(`${feature} is not implemented in the Supabase adapter.`);
  error.response = { data: { detail: error.message }, status: 501 };
  throw error;
}

async function requireProfile() {
  const { data: userData, error: userError } = await getSupabase().auth.getUser();
  if (userError) toApiError(userError);
  if (!userData.user) {
    const error: any = new Error("Not authenticated");
    error.response = { status: 401, data: { detail: "Not authenticated" } };
    throw error;
  }

  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", userData.user.id)
    .single();

  if (error) toApiError(error);
  return data;
}

async function activeContext() {
  const profile = await requireProfile();
  const branchId = profile.branch_id;
  const organizationId = profile.organization_id;
  if (!branchId || !organizationId) throw new Error("Profile missing organization_id/branch_id");
  return { profile, branchId, organizationId };
}

async function getCashBalance(branchId: number) {
  const { data, error } = await supabase
    .from("cashbook")
    .select("balance")
    .eq("branch_id", branchId)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) toApiError(error);
  return { balance: Number(data?.balance || 0) };
}

async function getFinancialReport(branchId: number) {
  const { data: orders, error: ordersError } = await supabase
    .from("sales_orders")
    .select("final_amount,status,date")
    .eq("branch_id", branchId);
  if (ordersError) toApiError(ordersError);

  const { data: expenses, error: expensesError } = await supabase
    .from("expenses")
    .select("amount,date")
    .eq("branch_id", branchId);
  if (expensesError) toApiError(expensesError);

  const revenue = (orders || [])
    .filter((order: any) => ["completed", "partially_refunded"].includes(order.status))
    .reduce((sum: number, order: any) => sum + Number(order.final_amount || 0), 0);
  const totalExpenses = (expenses || []).reduce((sum: number, expense: any) => sum + Number(expense.amount || 0), 0);
  const cogs = 0;
  const grossProfit = revenue - cogs;

  return {
    revenue,
    cogs,
    gross_profit: grossProfit,
    orders_count: orders?.length || 0,
    estimated_tax: Math.round(revenue * 0.015),
    total_revenue: revenue,
    total_expenses: totalExpenses,
    net_profit: grossProfit - totalExpenses,
    total_orders: orders?.length || 0,
    average_order_value: orders?.length ? Math.round(revenue / orders.length) : 0,
  };
}

async function get(pathWithQuery: string, config?: ApiConfig): Promise<ApiResponse> {
  const { path, query } = cleanPath(pathWithQuery, config);

  if (path === "/api/v1/auth/me") {
    return asResponse(await requireProfile());
  }

  const { branchId, organizationId } = await activeContext();

  if (path === "/api/v1/pos/products") {
    const { data, error } = await getSupabase().from("products").select("*").eq("branch_id", branchId).eq("is_active", true).order("name");
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/inventory/ingredients") {
    const { data, error } = await getSupabase().from("ingredients").select("*").eq("branch_id", branchId).eq("is_active", true).order("name");
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/suppliers") {
    const { data, error } = await getSupabase().from("suppliers").select("*").eq("branch_id", branchId).eq("is_active", true).order("name");
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/pos/orders") {
    const limit = Number(query.get("limit") || 50);
    const { data, error } = await supabase
      .from("sales_orders")
      .select("*, sales_order_items(*, products(name, price))")
      .eq("branch_id", branchId)
      .order("date", { ascending: false })
      .limit(limit);
    if (error) toApiError(error);
    return asResponse((data || []).map((order: any) => ({
      ...order,
      customer_name: normalizeVietnameseText(order.customer_name),
      payment_method: normalizeVietnameseText(order.payment_method),
      items: (order.sales_order_items || []).map((item: any) => ({
        ...item,
        product_name: normalizeVietnameseText(item.products?.name || item.product_name_snapshot || item.name || "Sản phẩm"),
        price: Number(item.unit_price_snapshot ?? item.products?.price ?? 0),
        quantity: Number(item.quantity || 0),
      })),
    })));
  }

  const openTableOrderMatch = path.match(/^\/api\/v1\/pos\/tables\/(\d+)\/open-order$/);
  if (openTableOrderMatch) {
    const tableId = Number(openTableOrderMatch[1]);
    const { data, error } = await supabase
      .from("sales_orders")
      .select("*, customers(id,name,phone,points), vouchers(code,value,discount_type,min_order_value), sales_order_items(*, products(name, price))")
      .eq("branch_id", branchId)
      .eq("table_id", tableId)
      .eq("status", "draft")
      .order("date", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) toApiError(error);
    if (!data) return asResponse(null);
    return asResponse({
      ...data,
      customer_name: normalizeVietnameseText(data.customer_name),
      customer: data.customers ? {
        ...data.customers,
        name: normalizeVietnameseText(data.customers.name),
      } : null,
      voucher: data.vouchers || null,
      items: (data.sales_order_items || []).map((item: any) => ({
        ...item,
        product_name: normalizeVietnameseText(item.products?.name || item.product_name_snapshot || "Sản phẩm"),
        price: Number(item.unit_price_snapshot ?? item.products?.price ?? 0),
        quantity: Number(item.quantity || 0),
      })),
    });
  }

  if (path === "/api/v1/tables/areas") {
    const { data, error } = await getSupabase().from("areas").select("*").eq("branch_id", branchId).order("name");
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/tables/tables") {
    const { data, error } = await getSupabase().from("tables").select("*").eq("branch_id", branchId).eq("is_active", true);
    if (error) toApiError(error);
    return asResponse((data || []).sort((a: any, b: any) =>
      a.name.localeCompare(b.name, "vi", { numeric: true, sensitivity: "base" })
    ));
  }

  if (path === "/api/v1/pos/customers") {
    const { data, error } = await getSupabase().from("customers").select("*").eq("branch_id", branchId).order("created_at", { ascending: false });
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/pos/customers/search") {
    const phone = query.get("phone") || "";
    const { data, error } = await getSupabase().from("customers").select("*").eq("branch_id", branchId).eq("phone", phone).maybeSingle();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path.startsWith("/api/v1/pos/vouchers/")) {
    const code = decodeURIComponent(path.split("/").pop() || "");
    const { data, error } = await getSupabase().from("vouchers").select("*").eq("branch_id", branchId).ilike("code", code).eq("is_active", true).maybeSingle();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/cashbook") {
    const { data, error } = await getSupabase().from("cashbook").select("*").eq("branch_id", branchId).order("date", { ascending: false }).limit(100);
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/cashbook/balance") {
    return asResponse(await getCashBalance(branchId));
  }

  if (path === "/api/v1/expenses") {
    const { data, error } = await getSupabase().from("expenses").select("*").eq("branch_id", branchId).order("date", { ascending: false });
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/expenses/categories") {
    const { data, error } = await getSupabase().from("expense_categories").select("*").eq("branch_id", branchId).order("name");
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/shifts") {
    const { data, error } = await getSupabase().from("shifts").select("*").eq("branch_id", branchId).order("id", { ascending: false });
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/shifts/current") {
    const { data, error } = await getSupabase().from("shifts").select("*").eq("branch_id", branchId).eq("status", "open").order("id", { ascending: false }).limit(1).maybeSingle();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path.startsWith("/api/v1/shifts/") && path.endsWith("/reconciliation")) {
    return asResponse({ expected_balance: 0, actual_balance: 0, difference: 0 });
  }

  if (path === "/api/v1/reports/financial") {
    return asResponse(await getFinancialReport(branchId));
  }

  if (path === "/api/v1/adjustments") {
    const { data, error } = await getSupabase().from("inventory_adjustments").select("*").eq("branch_id", branchId).order("created_at", { ascending: false });
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/marketing/campaigns") {
    const { data, error } = await getSupabase().from("marketing_campaigns").select("*").eq("branch_id", branchId).order("created_at", { ascending: false });
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/auth/users") {
    const { data, error } = await getSupabase().rpc("list_branch_users", { p_branch_id: branchId });
    if (error) toApiError(error);
    return asResponse((data || []).map((user: any) => ({
      ...user,
      username: normalizeVietnameseText(user.username),
      full_name: normalizeVietnameseText(user.full_name),
    })));
  }

  if (path === "/api/v1/auth/users/payroll") {
    return asResponse([]);
  }

  if (path === "/api/v1/auth/super/organizations" || path === "/api/v1/auth/super/stores") {
    const { data, error } = await getSupabase().from("organizations").select("*").order("created_at", { ascending: false });
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path.startsWith("/api/v1/auth/super/audit-logs")) {
    const { data, error } = await getSupabase().from("audit_logs").select("*").order("created_at", { ascending: false }).limit(100);
    if (error) toApiError(error);
    return asResponse(data || []);
  }

  if (path === "/api/v1/auth/super/stats" || path === "/api/v1/reports/saas-metrics") {
    const [{ count: organizations }, { count: branches }, { count: activeSubscriptions }] = await Promise.all([
      getSupabase().from("organizations").select("id", { count: "exact", head: true }),
      getSupabase().from("branches").select("id", { count: "exact", head: true }),
      getSupabase().from("subscriptions").select("id", { count: "exact", head: true }).eq("status", "active"),
    ]);
    return asResponse({
      organizations: organizations || 0,
      branches: branches || 0,
      revenue: 0,
      active_subscriptions: activeSubscriptions || 0,
    });
  }

  if (path === "/api/v1/reports/excel") {
    unsupportedFeature("Excel export");
  }

  if (path.startsWith("/api/v1/ai/tasks/")) {
    unsupportedFeature("AI task polling");
  }

  unsupportedFeature(`GET ${pathWithQuery}`);
}

async function post(path: string, payload?: any, _config?: ApiConfig): Promise<ApiResponse> {
  if (path === "/api/v1/auth/login") {
    const username = payload instanceof URLSearchParams ? payload.get("username") : payload?.username;
    const password = payload instanceof URLSearchParams ? payload.get("password") : payload?.password;
    const { data, error } = await getSupabase().auth.signInWithPassword({ email: normalizeEmail(username || ""), password: password || "" });
    if (error) toApiError(error);
    if (typeof window !== "undefined") localStorage.setItem("melio_token", data.session?.access_token || "");
    return asResponse({ access_token: data.session?.access_token, user: data.user });
  }

  const { branchId, organizationId, profile } = await activeContext();

  if (path === "/api/v1/shifts/open") {
    const { data, error } = await getSupabase().rpc("open_shift", {
      p_branch_id: branchId,
      p_opening_balance: payload?.opening_balance || 0,
      p_notes: payload?.notes || null,
    });
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/shifts/close") {
    const { data, error } = await getSupabase().rpc("close_shift", {
      p_branch_id: branchId,
      p_closing_balance: payload?.closing_balance || 0,
      p_notes: payload?.notes || null,
    });
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/pos/orders") {
    const status = payload?.status || "completed";
    const total = Number(payload?.total_amount ?? payload?.final_amount ?? 0);
    const items = (payload?.items || []).map((item: any) => ({
      product_id: item.product_id,
      quantity: item.quantity,
    }));
    const method = payload?.payment_method || payload?.payments?.[0]?.method || "cash";
    const payments = status === "draft"
      ? []
      : (payload?.payments?.length ? payload.payments : [{ method, amount: total, transaction_ref: null }]);
    const { data, error } = await getSupabase().rpc("create_sales_order", {
      p_branch_id: branchId,
      p_payload: {
        items,
        payments,
        customer_id: payload?.customer_id || null,
        voucher_code: payload?.voucher_code || null,
        points_to_redeem: payload?.points_to_redeem || 0,
        table_id: payload?.table_id || null,
        status,
        offline_ref: payload?.offline_ref || crypto.randomUUID(),
      },
    });
    if (error) toApiError(error);
    if (payload?.send_to_kitchen && data?.order_id) {
      const { error: kitchenError } = await supabase
        .from("sales_order_items")
        .update({ status: "sent_to_kitchen" })
        .eq("order_id", data.order_id);
      if (kitchenError) toApiError(kitchenError);
    }
    return asResponse({
      ...data,
      id: data?.order_id,
      date: new Date().toISOString(),
      customer_name: normalizeVietnameseText(payload?.customer_name || "Khách vãng lai"),
      payment_method: method,
      items: payload?.items || [],
    });
  }

  const completeDraftMatch = path.match(/^\/api\/v1\/pos\/orders\/(\d+)\/complete$/);
  if (completeDraftMatch) {
    const orderId = Number(completeDraftMatch[1]);
    const { data, error } = await getSupabase().rpc("complete_draft_order", {
      p_branch_id: branchId,
      p_order_id: orderId,
      p_payload: {
        items: (payload?.items || []).map((item: any) => ({
          product_id: item.product_id,
          quantity: item.quantity,
        })),
        payments: payload?.payments || [],
        customer_id: payload?.customer_id || null,
        voucher_code: payload?.voucher_code || null,
        points_to_redeem: payload?.points_to_redeem || 0,
        status: payload?.status || "completed",
        send_to_kitchen: Boolean(payload?.send_to_kitchen),
      },
    });
    if (error) toApiError(error);
    return asResponse({
      ...data,
      id: data?.order_id,
      date: new Date().toISOString(),
      customer_name: normalizeVietnameseText(payload?.customer_name || "Khách vãng lai"),
      payment_method: payload?.payment_method || payload?.payments?.[0]?.method || "cash",
      items: payload?.receipt_items || payload?.items || [],
    });
  }

  if (path === "/api/v1/pos/orders/sync-batch") {
    const results = [];
    for (const order of payload?.orders || []) {
      results.push((await post("/api/v1/pos/orders", order)).data);
    }
    return asResponse({ synced: results.length, results });
  }

  if (path === "/api/v1/inventory/ingredients") {
    const { data, error } = await getSupabase().from("ingredients").insert({
      organization_id: organizationId,
      branch_id: branchId,
      name: payload?.name,
      unit: payload?.unit,
      min_stock: payload?.min_stock || 0,
      cost_price: payload?.cost_price || 0,
    }).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/inventory/imports") {
    const { data, error } = await getSupabase().rpc("create_inventory_import", {
      p_branch_id: branchId,
      p_payload: {
        supplier_id: payload?.supplier_id || null,
        paid_amount: payload?.paid_amount ?? payload?.total_amount ?? 0,
        payment_method: payload?.payment_method || "cash",
        items: payload?.items || [],
      },
    });
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/expenses") {
    const { data, error } = await getSupabase().rpc("create_expense", {
      p_branch_id: branchId,
      p_payload: {
        category_id: payload?.category_id,
        sub_category: payload?.sub_category || "Khác",
        amount: payload?.amount,
        payment_method: payload?.payment_method || "cash",
        description: payload?.description || null,
      },
    });
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/cashbook") {
    return post("/api/v1/expenses", {
      category_id: payload?.category_id || (await get("/api/v1/expenses/categories")).data?.[0]?.id,
      sub_category: payload?.category || "manual",
      amount: payload?.amount,
      payment_method: payload?.payment_method || "cash",
      description: payload?.description,
    });
  }

  if (path === "/api/v1/suppliers") {
    const { data, error } = await getSupabase().from("suppliers").insert({
      organization_id: organizationId,
      branch_id: branchId,
      name: payload?.name,
      phone: payload?.phone || null,
      address: payload?.address || null,
    }).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path.match(/^\/api\/v1\/suppliers\/\d+\/pay-debt$/)) {
    const supplierId = Number(path.split("/")[4]);
    const { data, error } = await getSupabase().rpc("pay_supplier_debt", {
      p_branch_id: branchId,
      p_payload: {
        supplier_id: supplierId,
        amount: payload?.amount,
        payment_method: payload?.payment_method || "cash",
        description: payload?.description || null,
      },
    });
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/pos/customers") {
    const { data, error } = await getSupabase().from("customers").insert({
      organization_id: organizationId,
      branch_id: branchId,
      name: payload?.name,
      phone: payload?.phone,
    }).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/tables/areas") {
    const { data, error } = await getSupabase().from("areas").insert({ organization_id: organizationId, branch_id: branchId, name: payload?.name }).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/tables/tables") {
    const { data, error } = await getSupabase().from("tables").insert({ organization_id: organizationId, branch_id: branchId, area_id: payload?.area_id, name: payload?.name }).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/adjustments") {
    const { data, error } = await getSupabase().from("inventory_adjustments").insert({
      organization_id: organizationId,
      branch_id: branchId,
      ingredient_id: payload?.ingredient_id,
      quantity_delta: payload?.quantity_delta,
      type: payload?.type || "LOSS",
      reason: payload?.reason,
      status: "PENDING",
      created_by_id: profile.id,
    }).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path.match(/^\/api\/v1\/adjustments\/\d+\/approve$/)) {
    const adjustmentId = Number(path.split("/")[4]);
    const { data, error } = await getSupabase().rpc("approve_inventory_adjustment", {
      p_adjustment_id: adjustmentId,
      p_approved: true,
      p_note: payload?.note || null,
    });
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/marketing/campaigns") {
    const { data, error } = await getSupabase().from("marketing_campaigns").insert({
      organization_id: organizationId,
      branch_id: branchId,
      ...payload,
    }).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  if (path === "/api/v1/marketing/customers/recalculate-tiers") unsupportedFeature("Customer tier recalculation");
  if (path === "/api/v1/ai/forecast") unsupportedFeature("AI revenue forecast");
  if (path === "/api/v1/ai/ocr") unsupportedFeature("AI invoice OCR");
  if (path === "/api/v1/auth/register") unsupportedFeature("User registration");
  if (path.match(/^\/api\/v1\/auth\/users\/[^/]+\/pay-salary$/)) unsupportedFeature("Payroll payment");
  if (path === "/api/v1/saas/signup") unsupportedFeature("SaaS self signup");
  if (path === "/api/v1/auth/super/stores") unsupportedFeature("Superadmin store creation");

  unsupportedFeature(`POST ${path}`);
}

async function patch(path: string, payload?: any, _config?: ApiConfig): Promise<ApiResponse> {
  const { branchId } = await activeContext();

  const itemStatusMatch = path.match(/^\/api\/v1\/pos\/order-items\/(\d+)\/status$/);
  if (itemStatusMatch) {
    const itemId = Number(itemStatusMatch[1]);
    const status = payload?.status;
    if (!["pending", "sent_to_kitchen", "served", "kitchen_cancelled", "refunded"].includes(status)) {
      throw { response: { data: { detail: "Invalid order item status" }, status: 400 } };
    }
    const { data, error } = await supabase
      .from("sales_order_items")
      .update({ status })
      .eq("id", itemId)
      .select("*, sales_orders!inner(branch_id)")
      .eq("sales_orders.branch_id", branchId)
      .single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  const productMatch = path.match(/^\/api\/v1\/pos\/products\/(\d+)$/);
  if (productMatch) {
    const productId = Number(productMatch[1]);
    if (payload?.price !== undefined) {
      const { data, error } = await getSupabase().rpc("request_price_change", {
        p_branch_id: branchId,
        p_payload: { product_id: productId, new_price: payload.price, reason: payload.reason || "Update price" },
      });
      if (error) toApiError(error);
      return asResponse(data);
    }
    const { data, error } = await getSupabase().from("products").update(payload).eq("id", productId).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  const cancelMatch = path.match(/^\/api\/v1\/pos\/orders\/(\d+)\/cancel$/);
  if (cancelMatch) {
    const orderId = Number(cancelMatch[1]);
    const { data: order } = await getSupabase().from("sales_orders").select("final_amount").eq("id", orderId).single();
    const { data, error } = await getSupabase().rpc("refund_order", {
      p_branch_id: branchId,
      p_payload: { order_id: orderId, payment_id: null, amount: order?.final_amount || 0, reason: payload?.reason || "Cancel order" },
    });
    if (error) toApiError(error);
    return asResponse(data);
  }

  const userMatch = path.match(/^\/api\/v1\/auth\/users\/(.+)$/);
  if (userMatch) {
    const { data, error } = await getSupabase().from("profiles").update(payload).eq("id", userMatch[1]).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }

  unsupportedFeature(`PATCH ${path}`);
}

async function del(path: string, _config?: ApiConfig): Promise<ApiResponse> {
  const userMatch = path.match(/^\/api\/v1\/auth\/users\/(.+)$/);
  if (userMatch) {
    const { data, error } = await getSupabase().from("profiles").update({ is_active: false }).eq("id", userMatch[1]).select().single();
    if (error) toApiError(error);
    return asResponse(data);
  }
  unsupportedFeature(`DELETE ${path}`);
}

const api = { get, post, patch, delete: del };

export default api;
