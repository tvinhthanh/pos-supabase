import { normalizeLoginEmail, supabase } from './supabase'
import type {
  ApprovalRequest,
  CartLine,
  ExpenseCategory,
  Ingredient,
  InventoryAdjustment,
  PaymentMethod,
  Product,
  ProductRecipe,
  Profile,
  SalesOrder,
  SalesOrderItem,
  Shift,
  Supplier,
} from './types'

export async function signIn(usernameOrEmail: string, password: string) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: normalizeLoginEmail(usernameOrEmail),
    password,
  })
  if (error) throw error
  return data
}

export async function signOut() {
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

export async function getProfile(): Promise<Profile | null> {
  const { data: auth } = await supabase.auth.getUser()
  if (!auth.user) return null

  const { data, error } = await supabase
    .from('profiles')
    .select('id, username, full_name, role, organization_id, branch_id')
    .eq('id', auth.user.id)
    .single()

  if (error) throw error
  return data as Profile
}

export async function getActiveBranch(profile: Profile): Promise<number> {
  if (profile.branch_id) return profile.branch_id

  const { data, error } = await supabase
    .from('branches')
    .select('id')
    .eq('organization_id', profile.organization_id)
    .limit(1)
    .single()

  if (error) throw error
  return data.id as number
}

export async function listProducts(branchId: number): Promise<Product[]> {
  const { data, error } = await supabase
    .from('products')
    .select('*')
    .eq('branch_id', branchId)
    .eq('is_active', true)
    .order('category')
    .order('name')

  if (error) throw error
  return data as Product[]
}

export async function createProduct(input: {
  branchId: number
  organizationId: number
  name: string
  price: number
  category: string
}) {
  const { data, error } = await supabase
    .from('products')
    .insert({
      organization_id: input.organizationId,
      branch_id: input.branchId,
      name: input.name,
      price: input.price,
      category: input.category,
    })
    .select()
    .single()

  if (error) throw error
  return data as Product
}

export async function listIngredients(branchId: number): Promise<Ingredient[]> {
  const { data, error } = await supabase
    .from('ingredients')
    .select('*')
    .eq('branch_id', branchId)
    .eq('is_active', true)
    .order('name')

  if (error) throw error
  return data as Ingredient[]
}

export async function createIngredient(input: {
  branchId: number
  organizationId: number
  name: string
  unit: string
  minStock: number
}) {
  const { data, error } = await supabase
    .from('ingredients')
    .insert({
      organization_id: input.organizationId,
      branch_id: input.branchId,
      name: input.name,
      unit: input.unit,
      min_stock: input.minStock,
    })
    .select()
    .single()

  if (error) throw error
  return data as Ingredient
}

export async function listRecipes(productIds: number[]): Promise<ProductRecipe[]> {
  if (productIds.length === 0) return []
  const { data, error } = await supabase
    .from('product_recipes')
    .select('*')
    .in('product_id', productIds)

  if (error) throw error
  return data as ProductRecipe[]
}

export async function createRecipeLine(input: {
  productId: number
  ingredientId: number
  quantity: number
}) {
  const { data, error } = await supabase
    .from('product_recipes')
    .insert({
      product_id: input.productId,
      ingredient_id: input.ingredientId,
      quantity: input.quantity,
    })
    .select()
    .single()

  if (error) throw error
  return data as ProductRecipe
}

export async function getCurrentShift(branchId: number): Promise<Shift | null> {
  const { data, error } = await supabase
    .from('shifts')
    .select('*')
    .eq('branch_id', branchId)
    .eq('status', 'open')
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) throw error
  return data as Shift | null
}

export async function openShift(branchId: number, openingBalance: number, notes?: string) {
  const { data, error } = await supabase.rpc('open_shift', {
    p_branch_id: branchId,
    p_opening_balance: openingBalance,
    p_notes: notes || null,
  })
  if (error) throw error
  return data
}

export async function closeShift(branchId: number, closingBalance: number, notes?: string) {
  const { data, error } = await supabase.rpc('close_shift', {
    p_branch_id: branchId,
    p_closing_balance: closingBalance,
    p_notes: notes || null,
  })
  if (error) throw error
  return data
}

export async function createSalesOrder(branchId: number, cart: CartLine[], method: PaymentMethod) {
  const total = cart.reduce((sum, line) => sum + line.product.price * line.quantity, 0)
  const { data, error } = await supabase.rpc('create_sales_order', {
    p_branch_id: branchId,
    p_payload: {
      items: cart.map((line) => ({
        product_id: line.product.id,
        quantity: line.quantity,
      })),
      payments: [{ method, amount: total, transaction_ref: null }],
      customer_id: null,
      voucher_code: null,
      points_to_redeem: 0,
      table_id: null,
      status: 'completed',
      offline_ref: crypto.randomUUID(),
    },
  })

  if (error) throw error
  return data
}

export async function importInventory(input: {
  branchId: number
  ingredientId: number
  quantity: number
  unitPrice: number
  paidAmount: number
  paymentMethod: PaymentMethod
}) {
  const { data, error } = await supabase.rpc('create_inventory_import', {
    p_branch_id: input.branchId,
    p_payload: {
      supplier_id: null,
      paid_amount: input.paidAmount,
      payment_method: input.paymentMethod,
      items: [{
        ingredient_id: input.ingredientId,
        quantity: input.quantity,
        unit_price: input.unitPrice,
      }],
    },
  })
  if (error) throw error
  return data
}

export async function listExpenseCategories(branchId: number): Promise<ExpenseCategory[]> {
  const { data, error } = await supabase
    .from('expense_categories')
    .select('*')
    .eq('branch_id', branchId)
    .order('name')

  if (error) throw error
  return data as ExpenseCategory[]
}

export async function createExpense(input: {
  branchId: number
  categoryId: number
  subCategory: string
  amount: number
  paymentMethod: PaymentMethod
  description?: string
}) {
  const { data, error } = await supabase.rpc('create_expense', {
    p_branch_id: input.branchId,
    p_payload: {
      category_id: input.categoryId,
      sub_category: input.subCategory,
      amount: input.amount,
      payment_method: input.paymentMethod,
      description: input.description || null,
    },
  })
  if (error) throw error
  return data
}

export async function listOrders(branchId: number): Promise<SalesOrder[]> {
  const { data, error } = await supabase
    .from('sales_orders')
    .select('id, date, customer_name, total_amount, discount_amount, final_amount, status')
    .eq('branch_id', branchId)
    .order('date', { ascending: false })
    .limit(20)

  if (error) throw error
  return data as SalesOrder[]
}

export async function listOrderItems(orderId: number): Promise<SalesOrderItem[]> {
  const { data, error } = await supabase
    .from('sales_order_items')
    .select('*')
    .eq('order_id', orderId)
    .order('id')

  if (error) throw error
  return data as SalesOrderItem[]
}

export async function refundOrder(input: {
  branchId: number
  orderId: number
  paymentId?: number | null
  amount: number
  reason?: string
}) {
  const { data, error } = await supabase.rpc('refund_order', {
    p_branch_id: input.branchId,
    p_payload: {
      order_id: input.orderId,
      payment_id: input.paymentId ?? null,
      amount: input.amount,
      reason: input.reason || null,
    },
  })

  if (error) throw error
  return data
}

export async function cancelOrderItem(input: {
  branchId: number
  orderItemId: number
  reason?: string
}) {
  const { data, error } = await supabase.rpc('cancel_order_item', {
    p_branch_id: input.branchId,
    p_order_item_id: input.orderItemId,
    p_reason: input.reason || null,
  })

  if (error) throw error
  return data
}

export async function listSuppliers(branchId: number): Promise<Supplier[]> {
  const { data, error } = await supabase
    .from('suppliers')
    .select('*')
    .eq('branch_id', branchId)
    .eq('is_active', true)
    .order('name')

  if (error) throw error
  return data as Supplier[]
}

export async function createSupplier(input: {
  branchId: number
  organizationId: number
  name: string
  phone?: string
  address?: string
}) {
  const { data, error } = await supabase
    .from('suppliers')
    .insert({
      organization_id: input.organizationId,
      branch_id: input.branchId,
      name: input.name,
      phone: input.phone || null,
      address: input.address || null,
    })
    .select()
    .single()

  if (error) throw error
  return data as Supplier
}

export async function paySupplierDebt(input: {
  branchId: number
  supplierId: number
  amount: number
  paymentMethod: PaymentMethod
  description?: string
}) {
  const { data, error } = await supabase.rpc('pay_supplier_debt', {
    p_branch_id: input.branchId,
    p_payload: {
      supplier_id: input.supplierId,
      amount: input.amount,
      payment_method: input.paymentMethod,
      description: input.description || null,
    },
  })

  if (error) throw error
  return data
}

export async function requestPriceChange(input: {
  branchId: number
  productId: number
  newPrice: number
  reason?: string
}) {
  const { data, error } = await supabase.rpc('request_price_change', {
    p_branch_id: input.branchId,
    p_payload: {
      product_id: input.productId,
      new_price: input.newPrice,
      reason: input.reason || null,
    },
  })

  if (error) throw error
  return data
}

export async function listPriceChangeRequests(branchId: number): Promise<ApprovalRequest[]> {
  const { data, error } = await supabase
    .from('approval_requests')
    .select('*')
    .eq('branch_id', branchId)
    .eq('entity_type', 'price_change')
    .order('created_at', { ascending: false })

  if (error) throw error
  return data as ApprovalRequest[]
}

export async function approvePriceChange(input: {
  requestId: number
  approved: boolean
  note?: string
}) {
  const { data, error } = await supabase.rpc('approve_price_change', {
    p_request_id: input.requestId,
    p_approved: input.approved,
    p_note: input.note || null,
  })

  if (error) throw error
  return data
}

export async function listInventoryAdjustments(branchId: number): Promise<InventoryAdjustment[]> {
  const { data, error } = await supabase
    .from('inventory_adjustments')
    .select('*')
    .eq('branch_id', branchId)
    .order('created_at', { ascending: false })

  if (error) throw error
  return data as InventoryAdjustment[]
}

export async function createInventoryAdjustment(input: {
  branchId: number
  organizationId: number
  ingredientId: number
  quantityDelta: number
  type: InventoryAdjustment['type']
  reason: string
}) {
  const { data: userData, error: userError } = await supabase.auth.getUser()
  if (userError) throw userError
  if (!userData.user) throw new Error('Missing authenticated user')

  const { data, error } = await supabase
    .from('inventory_adjustments')
    .insert({
      organization_id: input.organizationId,
      branch_id: input.branchId,
      ingredient_id: input.ingredientId,
      quantity_delta: input.quantityDelta,
      type: input.type,
      reason: input.reason,
      status: 'PENDING',
      created_by_id: userData.user.id,
    })
    .select()
    .single()

  if (error) throw error
  return data as InventoryAdjustment
}

export async function approveInventoryAdjustment(input: {
  adjustmentId: number
  approved: boolean
  note?: string
}) {
  const { data, error } = await supabase.rpc('approve_inventory_adjustment', {
    p_adjustment_id: input.adjustmentId,
    p_approved: input.approved,
    p_note: input.note || null,
  })

  if (error) throw error
  return data
}

export async function getCashBalance(branchId: number): Promise<number> {
  const { data, error } = await supabase
    .from('cashbook')
    .select('balance')
    .eq('branch_id', branchId)
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (error) throw error
  return Number(data?.balance ?? 0)
}
