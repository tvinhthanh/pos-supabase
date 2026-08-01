export type Role = 'owner' | 'manager' | 'staff' | 'superadmin'
export type PaymentMethod = 'cash' | 'bank_transfer' | 'momo' | 'zalopay' | 'vnpay' | 'card' | 'debt'

export type Profile = {
  id: string
  username: string
  full_name: string | null
  role: Role
  organization_id: number | null
  branch_id: number | null
}

export type Branch = {
  id: number
  organization_id: number
  name: string
}

export type Product = {
  id: number
  organization_id: number
  branch_id: number
  name: string
  price: number
  category: string
  image_url: string | null
  is_active: boolean
}

export type Ingredient = {
  id: number
  organization_id: number
  branch_id: number
  name: string
  unit: string
  stock: number
  cost_price: number
  min_stock: number
  is_active: boolean
}

export type ProductRecipe = {
  id: number
  product_id: number
  ingredient_id: number
  quantity: number
}

export type Shift = {
  id: number
  branch_id: number
  opened_at: string
  closed_at: string | null
  opening_balance: number
  closing_balance: number | null
  expected_balance: number | null
  total_sales: number
  total_orders: number
  status: 'open' | 'closed'
}

export type SalesOrder = {
  id: number
  date: string
  customer_name: string
  total_amount: number
  discount_amount: number
  final_amount: number
  status: string
}

export type SalesOrderItem = {
  id: number
  order_id: number
  product_id: number | null
  quantity: number
  product_name_snapshot: string
  unit_price_snapshot: number
  status: string
}

export type ExpenseCategory = {
  id: number
  code: string
  name: string
  sub_categories: string[]
}

export type Supplier = {
  id: number
  organization_id: number
  branch_id: number
  name: string
  phone: string | null
  address: string | null
  total_debt: number
  is_active: boolean
}

export type ApprovalRequest = {
  id: number
  organization_id: number
  branch_id: number
  entity_type: string
  entity_id: number | null
  status: string
  note: string | null
  details: Record<string, unknown>
  created_at: string
}

export type InventoryAdjustment = {
  id: number
  organization_id: number
  branch_id: number
  ingredient_id: number
  quantity_delta: number
  type: 'LOSS' | 'DAMAGED' | 'EXPIRED' | 'FOUND'
  reason: string
  status: 'PENDING' | 'APPROVED' | 'REJECTED'
  created_at: string
}

export type CartLine = {
  product: Product
  quantity: number
}
