'use client'

import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Boxes, ChefHat, CreditCard, LogOut, PackagePlus, RefreshCw, Settings2, Store, Wallet } from 'lucide-react'
import {
  approveInventoryAdjustment,
  approvePriceChange,
  cancelOrderItem,
  closeShift,
  createExpense,
  createIngredient,
  createInventoryAdjustment,
  createProduct,
  createRecipeLine,
  createSalesOrder,
  createSupplier,
  getActiveBranch,
  getCashBalance,
  getCurrentShift,
  getProfile,
  importInventory,
  listExpenseCategories,
  listIngredients,
  listInventoryAdjustments,
  listOrderItems,
  listOrders,
  listPriceChangeRequests,
  listProducts,
  listRecipes,
  listSuppliers,
  openShift,
  paySupplierDebt,
  refundOrder,
  requestPriceChange,
  signIn,
  signOut,
} from '@/lib/pos-api'
import { dateTime, money } from '@/lib/format'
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
} from '@/lib/types'

type Tab = 'pos' | 'inventory' | 'shift' | 'expenses' | 'operations' | 'reports'

const paymentMethods: PaymentMethod[] = ['cash', 'bank_transfer', 'momo', 'card']
const tabs = [
  { key: 'pos', label: 'POS', icon: ChefHat },
  { key: 'inventory', label: 'Kho', icon: Boxes },
  { key: 'shift', label: 'Ca', icon: Wallet },
  { key: 'expenses', label: 'Chi phí', icon: CreditCard },
  { key: 'operations', label: 'Vận hành', icon: Settings2 },
  { key: 'reports', label: 'Báo cáo', icon: PackagePlus },
] satisfies Array<{ key: Tab; label: string; icon: typeof ChefHat }>

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

export default function HomePage() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [branchId, setBranchId] = useState<number | null>(null)
  const [tab, setTab] = useState<Tab>('pos')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [products, setProducts] = useState<Product[]>([])
  const [ingredients, setIngredients] = useState<Ingredient[]>([])
  const [recipes, setRecipes] = useState<ProductRecipe[]>([])
  const [shift, setShift] = useState<Shift | null>(null)
  const [orders, setOrders] = useState<SalesOrder[]>([])
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [priceRequests, setPriceRequests] = useState<ApprovalRequest[]>([])
  const [adjustments, setAdjustments] = useState<InventoryAdjustment[]>([])
  const [expenseCategories, setExpenseCategories] = useState<ExpenseCategory[]>([])
  const [cashBalance, setCashBalance] = useState(0)
  const [cart, setCart] = useState<CartLine[]>([])
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash')

  async function bootstrap() {
    setError('')
    setLoading(true)
    try {
      const nextProfile = await getProfile()
      setProfile(nextProfile)
      if (!nextProfile) return

      const nextBranchId = await getActiveBranch(nextProfile)
      setBranchId(nextBranchId)
      await refreshData(nextBranchId)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  async function refreshData(activeBranchId = branchId) {
    if (!activeBranchId) return

    const [
      nextProducts,
      nextIngredients,
      nextShift,
      nextOrders,
      nextExpenseCategories,
      nextCashBalance,
      nextSuppliers,
      nextPriceRequests,
      nextAdjustments,
    ] = await Promise.all([
      listProducts(activeBranchId),
      listIngredients(activeBranchId),
      getCurrentShift(activeBranchId),
      listOrders(activeBranchId),
      listExpenseCategories(activeBranchId),
      getCashBalance(activeBranchId),
      listSuppliers(activeBranchId),
      listPriceChangeRequests(activeBranchId),
      listInventoryAdjustments(activeBranchId),
    ])

    const nextRecipes = await listRecipes(nextProducts.map((product) => product.id))

    setProducts(nextProducts)
    setIngredients(nextIngredients)
    setShift(nextShift)
    setOrders(nextOrders)
    setExpenseCategories(nextExpenseCategories)
    setCashBalance(nextCashBalance)
    setRecipes(nextRecipes)
    setSuppliers(nextSuppliers)
    setPriceRequests(nextPriceRequests)
    setAdjustments(nextAdjustments)
  }

  useEffect(() => {
    bootstrap()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const cartTotal = useMemo(
    () => cart.reduce((sum, line) => sum + line.product.price * line.quantity, 0),
    [cart],
  )

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
      await refreshData()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-950">
        <div className="h-10 w-10 animate-spin rounded-full border-b-2 border-indigo-500" />
      </main>
    )
  }

  if (!profile) {
    return <LoginScreen onLogin={bootstrap} />
  }

  return (
    <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,#1e1b4b,transparent_35%),#020617]">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-3 py-4 sm:px-5 lg:px-8">
        <header className="panel flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-600">
              <Store className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white sm:text-xl">CMS POS Supabase</h1>
              <p className="text-xs text-slate-400">
                {profile.full_name || profile.username} · branch #{branchId} · {profile.role}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button className="btn-secondary" onClick={() => run(async () => refreshData())} disabled={busy}>
              <RefreshCw className="mr-2 inline h-4 w-4" />
              Đồng bộ
            </button>
            <button
              className="btn-danger"
              onClick={() => run(async () => {
                await signOut()
                setProfile(null)
                setBranchId(null)
              })}
              disabled={busy}
            >
              <LogOut className="mr-2 inline h-4 w-4" />
              Thoát
            </button>
          </div>
        </header>

        {error && (
          <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-200">
            <AlertTriangle className="mr-2 inline h-4 w-4" />
            {error}
          </div>
        )}

        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Metric title="Ca hiện tại" value={shift ? `#${shift.id} đang mở` : 'Chưa mở'} tone={shift ? 'emerald' : 'amber'} />
          <Metric title="Doanh số ca" value={money(shift?.total_sales)} tone="indigo" />
          <Metric title="Số dư quỹ" value={money(cashBalance)} tone="sky" />
          <Metric title="Đơn gần đây" value={`${orders.length}`} tone="slate" />
        </section>

        <nav className="grid grid-cols-5 gap-2 overflow-x-auto rounded-2xl border border-slate-800 bg-slate-950/75 p-1">
          {tabs.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              className={`rounded-xl px-2 py-2 text-xs font-semibold transition sm:text-sm ${
                tab === key ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:bg-slate-900 hover:text-white'
              }`}
              onClick={() => setTab(key)}
            >
              <Icon className="mx-auto mb-1 h-4 w-4 sm:mr-2 sm:inline" />
              {label}
            </button>
          ))}
        </nav>

        {tab === 'pos' && (
          <PosPanel
            products={products}
            cart={cart}
            setCart={setCart}
            total={cartTotal}
            shift={shift}
            paymentMethod={paymentMethod}
            setPaymentMethod={setPaymentMethod}
            busy={busy}
            onCheckout={() => run(async () => {
              if (!branchId) throw new Error('Missing branch')
              if (!shift) throw new Error('Cần mở ca trước khi bán hàng')
              if (cart.length === 0) throw new Error('Giỏ hàng trống')
              await createSalesOrder(branchId, cart, paymentMethod)
              setCart([])
            })}
          />
        )}

        {tab === 'inventory' && profile.organization_id && branchId && (
          <InventoryPanel
            organizationId={profile.organization_id}
            branchId={branchId}
            products={products}
            ingredients={ingredients}
            recipes={recipes}
            busy={busy}
            onCreateIngredient={(input) => run(async () => { await createIngredient(input) })}
            onCreateProduct={(input) => run(async () => { await createProduct(input) })}
            onCreateRecipe={(input) => run(async () => { await createRecipeLine(input) })}
            onImport={(input) => run(async () => { await importInventory(input) })}
          />
        )}

        {tab === 'shift' && branchId && (
          <ShiftPanel
            shift={shift}
            branchId={branchId}
            busy={busy}
            onOpen={(openingBalance, notes) => run(async () => { await openShift(branchId, openingBalance, notes) })}
            onClose={(closingBalance, notes) => run(async () => { await closeShift(branchId, closingBalance, notes) })}
          />
        )}

        {tab === 'expenses' && branchId && (
          <ExpensePanel
            branchId={branchId}
            categories={expenseCategories}
            busy={busy}
            onCreate={(input) => run(async () => { await createExpense(input) })}
          />
        )}

        {tab === 'operations' && profile.organization_id && branchId && (
          <OperationsPanel
            organizationId={profile.organization_id}
            branchId={branchId}
            products={products}
            ingredients={ingredients}
            orders={orders}
            suppliers={suppliers}
            priceRequests={priceRequests}
            adjustments={adjustments}
            busy={busy}
            onCreateSupplier={(input) => run(async () => { await createSupplier(input) })}
            onPayDebt={(input) => run(async () => { await paySupplierDebt(input) })}
            onRequestPrice={(input) => run(async () => { await requestPriceChange(input) })}
            onApprovePrice={(input) => run(async () => { await approvePriceChange(input) })}
            onRefund={(input) => run(async () => { await refundOrder(input) })}
            onCreateAdjustment={(input) => run(async () => { await createInventoryAdjustment(input) })}
            onApproveAdjustment={(input) => run(async () => { await approveInventoryAdjustment(input) })}
            onCancelOrderItem={(input) => run(async () => { await cancelOrderItem(input) })}
          />
        )}

        {tab === 'reports' && (
          <ReportsPanel orders={orders} ingredients={ingredients} />
        )}
      </div>
    </main>
  )
}

function LoginScreen({ onLogin }: { onLogin: () => Promise<void> }) {
  const [username, setUsername] = useState('owner')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
      <form
        className="panel w-full max-w-md space-y-4 p-6"
        onSubmit={async (event) => {
          event.preventDefault()
          setBusy(true)
          setError('')
          try {
            await signIn(username, password)
            await onLogin()
          } catch (err) {
            setError(errorMessage(err))
          } finally {
            setBusy(false)
          }
        }}
      >
        <div>
          <h1 className="text-2xl font-bold text-white">Đăng nhập POS</h1>
          <p className="mt-1 text-sm text-slate-400">Dùng Supabase Auth. Username sẽ tự map thành email nội bộ.</p>
        </div>
        {error && <p className="rounded-xl bg-rose-500/10 p-3 text-sm text-rose-300">{error}</p>}
        <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="owner hoặc email" />
        <input className="input" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Mật khẩu" type="password" />
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Đang đăng nhập...' : 'Đăng nhập'}</button>
      </form>
    </main>
  )
}

function Metric({ title, value, tone }: { title: string; value: string; tone: 'emerald' | 'amber' | 'indigo' | 'sky' | 'slate' }) {
  const color = {
    emerald: 'text-emerald-300',
    amber: 'text-amber-300',
    indigo: 'text-indigo-300',
    sky: 'text-sky-300',
    slate: 'text-slate-200',
  }[tone]

  return (
    <div className="panel p-4">
      <p className="text-xs text-slate-500">{title}</p>
      <p className={`mt-1 truncate text-lg font-bold ${color}`}>{value}</p>
    </div>
  )
}

function PosPanel(props: {
  products: Product[]
  cart: CartLine[]
  setCart: (cart: CartLine[]) => void
  total: number
  shift: Shift | null
  paymentMethod: PaymentMethod
  setPaymentMethod: (method: PaymentMethod) => void
  busy: boolean
  onCheckout: () => void
}) {
  function add(product: Product) {
    const existing = props.cart.find((line) => line.product.id === product.id)
    if (existing) {
      props.setCart(props.cart.map((line) => line.product.id === product.id ? { ...line, quantity: line.quantity + 1 } : line))
      return
    }
    props.setCart([...props.cart, { product, quantity: 1 }])
  }

  return (
    <section className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <div className="panel p-4">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-bold text-white">Bán hàng</h2>
          {!props.shift && <span className="rounded-full bg-amber-500/10 px-3 py-1 text-xs text-amber-300">Chưa mở ca</span>}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {props.products.map((product) => (
            <button key={product.id} className="rounded-2xl border border-slate-800 bg-slate-950 p-3 text-left transition hover:border-indigo-500" onClick={() => add(product)}>
              <div className="mb-3 flex aspect-square items-center justify-center rounded-xl bg-slate-900 text-slate-500">
                <ChefHat className="h-8 w-8" />
              </div>
              <p className="line-clamp-2 min-h-10 text-sm font-semibold text-slate-100">{product.name}</p>
              <p className="mt-1 text-sm font-bold text-indigo-300">{money(product.price)}</p>
              <p className="text-xs text-slate-500">{product.category}</p>
            </button>
          ))}
        </div>
      </div>

      <aside className="panel flex flex-col p-4 lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)]">
        <h2 className="mb-4 font-bold text-white">Giỏ hàng</h2>
        <div className="min-h-40 flex-1 space-y-2 overflow-y-auto">
          {props.cart.length === 0 && <p className="text-sm text-slate-500">Chưa chọn món.</p>}
          {props.cart.map((line) => (
            <div key={line.product.id} className="rounded-xl border border-slate-800 bg-slate-950 p-3">
              <div className="flex justify-between gap-3">
                <p className="text-sm font-semibold">{line.product.name}</p>
                <button className="text-xs text-rose-300" onClick={() => props.setCart(props.cart.filter((item) => item.product.id !== line.product.id))}>Xóa</button>
              </div>
              <div className="mt-2 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <button className="btn-secondary px-3 py-1" onClick={() => props.setCart(props.cart.map((item) => item.product.id === line.product.id ? { ...item, quantity: Math.max(1, item.quantity - 1) } : item))}>-</button>
                  <span className="w-8 text-center text-sm">{line.quantity}</span>
                  <button className="btn-secondary px-3 py-1" onClick={() => props.setCart(props.cart.map((item) => item.product.id === line.product.id ? { ...item, quantity: item.quantity + 1 } : item))}>+</button>
                </div>
                <span className="font-bold text-indigo-300">{money(line.product.price * line.quantity)}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-4 border-t border-slate-800 pt-4">
          <select className="input mb-3" value={props.paymentMethod} onChange={(e) => props.setPaymentMethod(e.target.value as PaymentMethod)}>
            {paymentMethods.map((method) => <option key={method} value={method}>{method}</option>)}
          </select>
          <div className="mb-3 flex items-center justify-between text-lg font-bold">
            <span>Tổng</span>
            <span className="text-emerald-300">{money(props.total)}</span>
          </div>
          <button className="btn-primary w-full" disabled={props.busy || !props.shift || props.cart.length === 0} onClick={props.onCheckout}>
            Thanh toán qua RPC
          </button>
        </div>
      </aside>
    </section>
  )
}

function InventoryPanel(props: {
  organizationId: number
  branchId: number
  products: Product[]
  ingredients: Ingredient[]
  recipes: ProductRecipe[]
  busy: boolean
  onCreateIngredient: (input: Parameters<typeof createIngredient>[0]) => void
  onCreateProduct: (input: Parameters<typeof createProduct>[0]) => void
  onCreateRecipe: (input: Parameters<typeof createRecipeLine>[0]) => void
  onImport: (input: Parameters<typeof importInventory>[0]) => void
}) {
  const [ingredientName, setIngredientName] = useState('')
  const [unit, setUnit] = useState('g')
  const [productName, setProductName] = useState('')
  const [price, setPrice] = useState(25000)
  const [category, setCategory] = useState('Đồ uống')
  const [selectedIngredient, setSelectedIngredient] = useState<number | ''>('')
  const [importQty, setImportQty] = useState(1)
  const [unitPrice, setUnitPrice] = useState(10000)
  const [recipeProduct, setRecipeProduct] = useState<number | ''>('')
  const [recipeIngredient, setRecipeIngredient] = useState<number | ''>('')
  const [recipeQty, setRecipeQty] = useState(1)

  return (
    <section className="grid gap-4 xl:grid-cols-3">
      <div className="panel space-y-3 p-4">
        <h2 className="font-bold text-white">Tạo danh mục</h2>
        <input className="input" placeholder="Tên nguyên liệu" value={ingredientName} onChange={(e) => setIngredientName(e.target.value)} />
        <input className="input" placeholder="Đơn vị" value={unit} onChange={(e) => setUnit(e.target.value)} />
        <button className="btn-secondary w-full" disabled={props.busy || !ingredientName} onClick={() => {
          props.onCreateIngredient({ organizationId: props.organizationId, branchId: props.branchId, name: ingredientName, unit, minStock: 0 })
          setIngredientName('')
        }}>Thêm nguyên liệu</button>

        <div className="h-px bg-slate-800" />
        <input className="input" placeholder="Tên món" value={productName} onChange={(e) => setProductName(e.target.value)} />
        <input className="input" type="number" value={price} onChange={(e) => setPrice(Number(e.target.value))} />
        <input className="input" placeholder="Nhóm" value={category} onChange={(e) => setCategory(e.target.value)} />
        <button className="btn-primary w-full" disabled={props.busy || !productName} onClick={() => {
          props.onCreateProduct({ organizationId: props.organizationId, branchId: props.branchId, name: productName, price, category })
          setProductName('')
        }}>Thêm món</button>
      </div>

      <div className="panel space-y-3 p-4">
        <h2 className="font-bold text-white">Nhập kho / định lượng</h2>
        <select className="input" value={selectedIngredient} onChange={(e) => setSelectedIngredient(Number(e.target.value))}>
          <option value="">Chọn nguyên liệu nhập kho</option>
          {props.ingredients.map((ingredient) => <option key={ingredient.id} value={ingredient.id}>{ingredient.name}</option>)}
        </select>
        <input className="input" type="number" value={importQty} onChange={(e) => setImportQty(Number(e.target.value))} placeholder="Số lượng" />
        <input className="input" type="number" value={unitPrice} onChange={(e) => setUnitPrice(Number(e.target.value))} placeholder="Đơn giá" />
        <button className="btn-primary w-full" disabled={props.busy || !selectedIngredient} onClick={() => props.onImport({
          branchId: props.branchId,
          ingredientId: Number(selectedIngredient),
          quantity: importQty,
          unitPrice,
          paidAmount: importQty * unitPrice,
          paymentMethod: 'cash',
        })}>Nhập kho qua RPC</button>

        <div className="h-px bg-slate-800" />
        <select className="input" value={recipeProduct} onChange={(e) => setRecipeProduct(Number(e.target.value))}>
          <option value="">Món</option>
          {props.products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
        </select>
        <select className="input" value={recipeIngredient} onChange={(e) => setRecipeIngredient(Number(e.target.value))}>
          <option value="">Nguyên liệu</option>
          {props.ingredients.map((ingredient) => <option key={ingredient.id} value={ingredient.id}>{ingredient.name}</option>)}
        </select>
        <input className="input" type="number" value={recipeQty} onChange={(e) => setRecipeQty(Number(e.target.value))} />
        <button className="btn-secondary w-full" disabled={props.busy || !recipeProduct || !recipeIngredient} onClick={() => props.onCreateRecipe({
          productId: Number(recipeProduct),
          ingredientId: Number(recipeIngredient),
          quantity: recipeQty,
        })}>Thêm định lượng</button>
      </div>

      <div className="panel p-4">
        <h2 className="mb-3 font-bold text-white">Tồn kho</h2>
        <div className="space-y-2">
          {props.ingredients.map((ingredient) => (
            <div key={ingredient.id} className="flex items-center justify-between rounded-xl bg-slate-950 p-3 text-sm">
              <span>{ingredient.name}</span>
              <span className={ingredient.stock <= ingredient.min_stock ? 'font-bold text-amber-300' : 'text-slate-300'}>
                {ingredient.stock} {ingredient.unit}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

function ShiftPanel(props: {
  shift: Shift | null
  branchId: number
  busy: boolean
  onOpen: (openingBalance: number, notes?: string) => void
  onClose: (closingBalance: number, notes?: string) => void
}) {
  const [opening, setOpening] = useState(0)
  const [closing, setClosing] = useState(0)
  const [notes, setNotes] = useState('')

  return (
    <section className="panel max-w-2xl space-y-4 p-4">
      <h2 className="font-bold text-white">Ca làm việc</h2>
      {props.shift ? (
        <>
          <div className="rounded-xl bg-slate-950 p-4 text-sm">
            <p>Ca #{props.shift.id} mở lúc {dateTime(props.shift.opened_at)}</p>
            <p>Đầu ca: {money(props.shift.opening_balance)}</p>
            <p>Doanh số: {money(props.shift.total_sales)} · {props.shift.total_orders} đơn</p>
          </div>
          <input className="input" type="number" value={closing} onChange={(e) => setClosing(Number(e.target.value))} placeholder="Tiền két cuối ca" />
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ghi chú" />
          <button className="btn-danger w-full" disabled={props.busy} onClick={() => props.onClose(closing, notes)}>Đóng ca qua RPC</button>
        </>
      ) : (
        <>
          <input className="input" type="number" value={opening} onChange={(e) => setOpening(Number(e.target.value))} placeholder="Tiền két đầu ca" />
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ghi chú" />
          <button className="btn-primary w-full" disabled={props.busy} onClick={() => props.onOpen(opening, notes)}>Mở ca qua RPC</button>
        </>
      )}
    </section>
  )
}

function ExpensePanel(props: {
  branchId: number
  categories: ExpenseCategory[]
  busy: boolean
  onCreate: (input: Parameters<typeof createExpense>[0]) => void
}) {
  const [categoryId, setCategoryId] = useState<number | ''>('')
  const [amount, setAmount] = useState(0)
  const [description, setDescription] = useState('')

  return (
    <section className="panel max-w-2xl space-y-3 p-4">
      <h2 className="font-bold text-white">Chi phí</h2>
      <select className="input" value={categoryId} onChange={(e) => setCategoryId(Number(e.target.value))}>
        <option value="">Chọn nhóm chi phí</option>
        {props.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
      </select>
      <input className="input" type="number" value={amount} onChange={(e) => setAmount(Number(e.target.value))} placeholder="Số tiền" />
      <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Mô tả" />
      <button className="btn-primary w-full" disabled={props.busy || !categoryId || amount <= 0} onClick={() => props.onCreate({
        branchId: props.branchId,
        categoryId: Number(categoryId),
        subCategory: 'Khác',
        amount,
        paymentMethod: 'cash',
        description,
      })}>Ghi chi phí qua RPC</button>
    </section>
  )
}

function OperationsPanel(props: {
  organizationId: number
  branchId: number
  products: Product[]
  ingredients: Ingredient[]
  orders: SalesOrder[]
  suppliers: Supplier[]
  priceRequests: ApprovalRequest[]
  adjustments: InventoryAdjustment[]
  busy: boolean
  onCreateSupplier: (input: Parameters<typeof createSupplier>[0]) => void
  onPayDebt: (input: Parameters<typeof paySupplierDebt>[0]) => void
  onRequestPrice: (input: Parameters<typeof requestPriceChange>[0]) => void
  onApprovePrice: (input: Parameters<typeof approvePriceChange>[0]) => void
  onRefund: (input: Parameters<typeof refundOrder>[0]) => void
  onCreateAdjustment: (input: Parameters<typeof createInventoryAdjustment>[0]) => void
  onApproveAdjustment: (input: Parameters<typeof approveInventoryAdjustment>[0]) => void
  onCancelOrderItem: (input: Parameters<typeof cancelOrderItem>[0]) => void
}) {
  const [supplierName, setSupplierName] = useState('')
  const [supplierId, setSupplierId] = useState<number | ''>('')
  const [debtAmount, setDebtAmount] = useState(0)

  const [priceProductId, setPriceProductId] = useState<number | ''>('')
  const [newPrice, setNewPrice] = useState(0)
  const [priceReason, setPriceReason] = useState('')

  const [refundOrderId, setRefundOrderId] = useState<number | ''>('')
  const [refundAmount, setRefundAmount] = useState(0)
  const [refundReason, setRefundReason] = useState('')

  const [adjustIngredientId, setAdjustIngredientId] = useState<number | ''>('')
  const [adjustQty, setAdjustQty] = useState(0)
  const [adjustType, setAdjustType] = useState<InventoryAdjustment['type']>('LOSS')
  const [adjustReason, setAdjustReason] = useState('')

  const [itemOrderId, setItemOrderId] = useState<number | ''>('')
  const [orderItems, setOrderItems] = useState<SalesOrderItem[]>([])
  const [orderItemId, setOrderItemId] = useState<number | ''>('')
  const [cancelReason, setCancelReason] = useState('')
  const [itemLoading, setItemLoading] = useState(false)
  const [itemError, setItemError] = useState('')

  async function loadItems(orderId: number) {
    setItemLoading(true)
    setItemError('')
    try {
      setOrderItems(await listOrderItems(orderId))
    } catch (err) {
      setItemError(errorMessage(err))
    } finally {
      setItemLoading(false)
    }
  }

  const pendingPriceRequests = props.priceRequests.filter((request) => request.status === 'pending')
  const pendingAdjustments = props.adjustments.filter((adjustment) => adjustment.status === 'PENDING')

  return (
    <section className="grid gap-4 xl:grid-cols-2">
      <div className="panel space-y-4 p-4">
        <h2 className="font-bold text-white">Nhà cung cấp / công nợ</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <input className="input" value={supplierName} onChange={(e) => setSupplierName(e.target.value)} placeholder="Tên NCC mới" />
          <button className="btn-secondary" disabled={props.busy || !supplierName} onClick={() => {
            props.onCreateSupplier({
              organizationId: props.organizationId,
              branchId: props.branchId,
              name: supplierName,
            })
            setSupplierName('')
          }}>Thêm NCC</button>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_140px_120px]">
          <select className="input" value={supplierId} onChange={(e) => setSupplierId(Number(e.target.value))}>
            <option value="">Chọn NCC trả nợ</option>
            {props.suppliers.map((supplier) => (
              <option key={supplier.id} value={supplier.id}>{supplier.name} · nợ {money(supplier.total_debt)}</option>
            ))}
          </select>
          <input className="input" type="number" value={debtAmount} onChange={(e) => setDebtAmount(Number(e.target.value))} placeholder="Số tiền" />
          <button className="btn-primary" disabled={props.busy || !supplierId || debtAmount <= 0} onClick={() => props.onPayDebt({
            branchId: props.branchId,
            supplierId: Number(supplierId),
            amount: debtAmount,
            paymentMethod: 'cash',
            description: 'Trả công nợ NCC',
          })}>Trả nợ</button>
        </div>
      </div>

      <div className="panel space-y-4 p-4">
        <h2 className="font-bold text-white">Đổi giá có duyệt</h2>
        <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
          <select className="input" value={priceProductId} onChange={(e) => setPriceProductId(Number(e.target.value))}>
            <option value="">Chọn món</option>
            {props.products.map((product) => (
              <option key={product.id} value={product.id}>{product.name} · {money(product.price)}</option>
            ))}
          </select>
          <input className="input" type="number" value={newPrice} onChange={(e) => setNewPrice(Number(e.target.value))} placeholder="Giá mới" />
        </div>
        <input className="input" value={priceReason} onChange={(e) => setPriceReason(e.target.value)} placeholder="Lý do đổi giá" />
        <button className="btn-primary w-full" disabled={props.busy || !priceProductId || newPrice < 0} onClick={() => props.onRequestPrice({
          branchId: props.branchId,
          productId: Number(priceProductId),
          newPrice,
          reason: priceReason,
        })}>Tạo yêu cầu đổi giá</button>

        <div className="space-y-2">
          {pendingPriceRequests.map((request) => (
            <div key={request.id} className="rounded-xl bg-slate-950 p-3 text-sm">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span>
                  #{request.id} · {String(request.details.product_name ?? 'Sản phẩm')} · {money(Number(request.details.old_price ?? 0))} → {money(Number(request.details.new_price ?? 0))}
                </span>
                <div className="flex gap-2">
                  <button className="btn-secondary px-3 py-1.5" disabled={props.busy} onClick={() => props.onApprovePrice({ requestId: request.id, approved: false })}>Từ chối</button>
                  <button className="btn-primary px-3 py-1.5" disabled={props.busy} onClick={() => props.onApprovePrice({ requestId: request.id, approved: true })}>Duyệt</button>
                </div>
              </div>
            </div>
          ))}
          {pendingPriceRequests.length === 0 && <p className="text-sm text-slate-500">Không có yêu cầu đổi giá đang chờ.</p>}
        </div>
      </div>

      <div className="panel space-y-4 p-4">
        <h2 className="font-bold text-white">Hoàn tiền</h2>
        <div className="grid gap-3 sm:grid-cols-[1fr_140px]">
          <select className="input" value={refundOrderId} onChange={(e) => setRefundOrderId(Number(e.target.value))}>
            <option value="">Chọn đơn</option>
            {props.orders.map((order) => (
              <option key={order.id} value={order.id}>#{order.id} · {money(order.final_amount)} · {order.status}</option>
            ))}
          </select>
          <input className="input" type="number" value={refundAmount} onChange={(e) => setRefundAmount(Number(e.target.value))} placeholder="Số tiền" />
        </div>
        <input className="input" value={refundReason} onChange={(e) => setRefundReason(e.target.value)} placeholder="Lý do hoàn tiền" />
        <button className="btn-danger w-full" disabled={props.busy || !refundOrderId || refundAmount <= 0} onClick={() => props.onRefund({
          branchId: props.branchId,
          orderId: Number(refundOrderId),
          amount: refundAmount,
          reason: refundReason,
        })}>Hoàn tiền qua RPC</button>
      </div>

      <div className="panel space-y-4 p-4">
        <h2 className="font-bold text-white">Điều chỉnh kho</h2>
        <div className="grid gap-3 sm:grid-cols-[1fr_120px_130px]">
          <select className="input" value={adjustIngredientId} onChange={(e) => setAdjustIngredientId(Number(e.target.value))}>
            <option value="">Chọn nguyên liệu</option>
            {props.ingredients.map((ingredient) => (
              <option key={ingredient.id} value={ingredient.id}>{ingredient.name} · tồn {ingredient.stock} {ingredient.unit}</option>
            ))}
          </select>
          <input className="input" type="number" value={adjustQty} onChange={(e) => setAdjustQty(Number(e.target.value))} placeholder="+/-" />
          <select className="input" value={adjustType} onChange={(e) => setAdjustType(e.target.value as InventoryAdjustment['type'])}>
            <option value="LOSS">LOSS</option>
            <option value="DAMAGED">DAMAGED</option>
            <option value="EXPIRED">EXPIRED</option>
            <option value="FOUND">FOUND</option>
          </select>
        </div>
        <input className="input" value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} placeholder="Lý do điều chỉnh" />
        <button className="btn-secondary w-full" disabled={props.busy || !adjustIngredientId || adjustQty === 0 || !adjustReason} onClick={() => props.onCreateAdjustment({
          organizationId: props.organizationId,
          branchId: props.branchId,
          ingredientId: Number(adjustIngredientId),
          quantityDelta: adjustQty,
          type: adjustType,
          reason: adjustReason,
        })}>Tạo phiếu điều chỉnh</button>

        <div className="space-y-2">
          {pendingAdjustments.map((adjustment) => (
            <div key={adjustment.id} className="rounded-xl bg-slate-950 p-3 text-sm">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <span>#{adjustment.id} · {adjustment.type} · delta {adjustment.quantity_delta} · {adjustment.reason}</span>
                <div className="flex gap-2">
                  <button className="btn-secondary px-3 py-1.5" disabled={props.busy} onClick={() => props.onApproveAdjustment({ adjustmentId: adjustment.id, approved: false })}>Từ chối</button>
                  <button className="btn-primary px-3 py-1.5" disabled={props.busy} onClick={() => props.onApproveAdjustment({ adjustmentId: adjustment.id, approved: true })}>Duyệt</button>
                </div>
              </div>
            </div>
          ))}
          {pendingAdjustments.length === 0 && <p className="text-sm text-slate-500">Không có phiếu điều chỉnh đang chờ.</p>}
        </div>
      </div>

      <div className="panel space-y-4 p-4 xl:col-span-2">
        <h2 className="font-bold text-white">Hủy món trong đơn nháp</h2>
        {itemError && <p className="rounded-xl bg-rose-500/10 p-3 text-sm text-rose-300">{itemError}</p>}
        <div className="grid gap-3 sm:grid-cols-[1fr_120px]">
          <select className="input" value={itemOrderId} onChange={(e) => {
            const nextOrderId = Number(e.target.value)
            setItemOrderId(nextOrderId)
            setOrderItemId('')
            if (nextOrderId) void loadItems(nextOrderId)
          }}>
            <option value="">Chọn đơn nháp</option>
            {props.orders.filter((order) => order.status === 'draft').map((order) => (
              <option key={order.id} value={order.id}>#{order.id} · {money(order.final_amount)}</option>
            ))}
          </select>
          <button className="btn-secondary" disabled={itemLoading || !itemOrderId} onClick={() => itemOrderId && loadItems(Number(itemOrderId))}>
            Tải món
          </button>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_1fr_120px]">
          <select className="input" value={orderItemId} onChange={(e) => setOrderItemId(Number(e.target.value))}>
            <option value="">Chọn dòng món</option>
            {orderItems.map((item) => (
              <option key={item.id} value={item.id}>#{item.id} · {item.product_name_snapshot} x{item.quantity} · {item.status}</option>
            ))}
          </select>
          <input className="input" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="Lý do hủy" />
          <button className="btn-danger" disabled={props.busy || !orderItemId} onClick={() => props.onCancelOrderItem({
            branchId: props.branchId,
            orderItemId: Number(orderItemId),
            reason: cancelReason,
          })}>Hủy món</button>
        </div>
        <p className="text-xs text-slate-500">Chỉ áp dụng với đơn draft. Đơn completed phải dùng hoàn tiền.</p>
      </div>
    </section>
  )
}

function ReportsPanel({ orders, ingredients }: { orders: SalesOrder[]; ingredients: Ingredient[] }) {
  const revenue = orders.reduce((sum, order) => sum + order.final_amount, 0)
  const lowStock = ingredients.filter((ingredient) => ingredient.stock <= ingredient.min_stock)

  return (
    <section className="grid gap-4 lg:grid-cols-2">
      <div className="panel p-4">
        <h2 className="mb-3 font-bold text-white">Đơn gần đây</h2>
        <div className="space-y-2">
          {orders.map((order) => (
            <div key={order.id} className="flex items-center justify-between rounded-xl bg-slate-950 p-3 text-sm">
              <div>
                <p className="font-semibold">#{order.id} · {order.customer_name}</p>
                <p className="text-xs text-slate-500">{dateTime(order.date)} · {order.status}</p>
              </div>
              <span className="font-bold text-emerald-300">{money(order.final_amount)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="panel p-4">
        <h2 className="mb-3 font-bold text-white">Tổng quan</h2>
        <div className="grid grid-cols-2 gap-3">
          <Metric title="Doanh thu 20 đơn" value={money(revenue)} tone="emerald" />
          <Metric title="Cảnh báo tồn" value={`${lowStock.length}`} tone={lowStock.length ? 'amber' : 'slate'} />
        </div>
      </div>
    </section>
  )
}
