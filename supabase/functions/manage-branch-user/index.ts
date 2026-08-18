// Tạo / cập nhật tài khoản nhân viên cho một chi nhánh.
//
// Vì sao phải là Edge Function: tạo user và đổi mật khẩu bắt buộc dùng Admin API
// (service_role key). Key này KHÔNG được để trong web container — xem
// docs/06-production-go-live-checklist.md. Frontend gọi qua
// supabase.functions.invoke('manage-branch-user', ...) kèm access token của owner.
//
// Quyền: chỉ `owner` / `superadmin` của đúng tổ chức chứa chi nhánh đích.
// Hạn mức: chặn khi số user đang hoạt động của tổ chức vượt plan.max_users
// (docs/01 §11.3).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
const internalEmailDomain = Deno.env.get('INTERNAL_EMAIL_DOMAIN') ?? 'pos.local'

if (!supabaseUrl || !serviceRoleKey || !anonKey) {
  throw new Error('Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY or SUPABASE_ANON_KEY')
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
})

const MIN_PASSWORD_LENGTH = 10
const ASSIGNABLE_ROLES = new Set(['staff', 'manager', 'owner'])

type CreatePayload = {
  action: 'create'
  branch_id: number
  username: string
  password: string
  full_name?: string | null
  role?: string
  hourly_rate?: number
}

type UpdatePayload = {
  action: 'update'
  user_id: string
  password?: string
  full_name?: string | null
  role?: string
  hourly_rate?: number
  is_active?: boolean
}

type Payload = CreatePayload | UpdatePayload

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

function fail(detail: string, status = 400): Response {
  return json({ detail }, status)
}

// Định danh người gọi từ access token, rồi đọc profile thật trong DB.
// Không tin role trong JWT vì token có thể được cấp trước khi đổi quyền.
async function resolveActor(request: Request) {
  const authHeader = request.headers.get('Authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '')
  if (!token) return { error: fail('Thiếu access token.', 401) }

  const { data: userData, error: userError } = await admin.auth.getUser(token)
  if (userError || !userData?.user) return { error: fail('Phiên đăng nhập không hợp lệ.', 401) }

  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('id, role, organization_id, branch_id, is_active')
    .eq('id', userData.user.id)
    .single()

  if (profileError || !profile) return { error: fail('Không tìm thấy hồ sơ người dùng.', 403) }
  if (!profile.is_active) return { error: fail('Tài khoản đã bị khóa.', 403) }
  if (profile.role !== 'owner' && profile.role !== 'superadmin') {
    return { error: fail('Chỉ chủ quán mới được quản lý tài khoản nhân viên.', 403) }
  }

  return { profile }
}

// user_assignments dùng UNIQUE dạng index biểu thức
// (user_id, organization_id, coalesce(branch_id, -1)) nên PostgREST không upsert
// theo onConflict được — phải tự kiểm tra rồi insert/update.
async function assignBranchRole(
  userId: string,
  organizationId: number,
  branchId: number,
  role: string,
): Promise<string | null> {
  const { data: existing, error: selectError } = await admin
    .from('user_assignments')
    .select('id')
    .eq('user_id', userId)
    .eq('organization_id', organizationId)
    .eq('branch_id', branchId)
    .maybeSingle()

  if (selectError) return selectError.message

  if (existing) {
    const { error } = await admin
      .from('user_assignments')
      .update({ role })
      .eq('id', existing.id)
    return error?.message ?? null
  }

  const { error } = await admin
    .from('user_assignments')
    .insert({ user_id: userId, organization_id: organizationId, branch_id: branchId, role })
  return error?.message ?? null
}

async function assertUserQuota(organizationId: number): Promise<string | null> {
  const { data: org, error: orgError } = await admin
    .from('organizations')
    .select('id, plan_id, subscription_plans(max_users)')
    .eq('id', organizationId)
    .single()

  if (orgError || !org) return 'Không đọc được thông tin tổ chức.'

  const maxUsers = (org as { subscription_plans?: { max_users?: number } }).subscription_plans?.max_users
  if (!maxUsers) return null // gói không giới hạn

  const { count, error: countError } = await admin
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('is_active', true)

  if (countError) return 'Không đếm được số tài khoản đang hoạt động.'
  if ((count ?? 0) >= maxUsers) {
    return `Gói dịch vụ chỉ cho phép ${maxUsers} tài khoản đang hoạt động. Hãy khóa bớt tài khoản cũ hoặc nâng gói.`
  }
  return null
}

async function handleCreate(actor: { role: string; organization_id: number }, payload: CreatePayload) {
  const username = (payload.username ?? '').trim().toLowerCase()
  const password = payload.password ?? ''
  const role = payload.role ?? 'staff'

  if (!username) return fail('Tên đăng nhập là bắt buộc.')
  if (!/^[a-z0-9._-]+$/.test(username)) {
    return fail('Tên đăng nhập chỉ gồm chữ thường, số và các ký tự . _ -')
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return fail(`Mật khẩu phải có ít nhất ${MIN_PASSWORD_LENGTH} ký tự.`)
  }
  if (!ASSIGNABLE_ROLES.has(role)) return fail('Vai trò không hợp lệ.')
  if (!payload.branch_id) return fail('Thiếu chi nhánh.')

  const { data: branch, error: branchError } = await admin
    .from('branches')
    .select('id, organization_id')
    .eq('id', payload.branch_id)
    .single()

  if (branchError || !branch) return fail('Chi nhánh không tồn tại.')
  if (actor.role !== 'superadmin' && branch.organization_id !== actor.organization_id) {
    return fail('Chi nhánh không thuộc tổ chức của bạn.', 403)
  }

  const quotaError = await assertUserQuota(branch.organization_id)
  if (quotaError) return fail(quotaError, 409)

  const email = username.includes('@') ? username : `${username}@${internalEmailDomain}`

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      username,
      full_name: payload.full_name ?? null,
      role,
      organization_id: branch.organization_id,
      branch_id: branch.id,
    },
  })

  if (createError || !created?.user) {
    return fail(createError?.message ?? 'Không tạo được tài khoản.', 400)
  }

  // Trigger app.handle_new_auth_user() đã tạo profile từ user_metadata; cập nhật
  // thêm các trường không nằm trong metadata và bảo đảm giá trị đúng.
  const { error: profileError } = await admin
    .from('profiles')
    .update({
      username,
      full_name: payload.full_name ?? null,
      role,
      hourly_rate: payload.hourly_rate ?? 20000,
      organization_id: branch.organization_id,
      branch_id: branch.id,
      is_active: true,
      updated_at: new Date().toISOString(),
    })
    .eq('id', created.user.id)

  if (profileError) {
    // Không để lại auth user mồ côi nếu profile hỏng.
    await admin.auth.admin.deleteUser(created.user.id)
    return fail(`Tạo hồ sơ thất bại: ${profileError.message}`, 400)
  }

  const assignmentError = await assignBranchRole(
    created.user.id, branch.organization_id, branch.id, role)

  if (assignmentError) {
    await admin.auth.admin.deleteUser(created.user.id)
    return fail(`Phân quyền chi nhánh thất bại: ${assignmentError}`, 400)
  }

  return json({ user_id: created.user.id, username, email, role })
}

async function handleUpdate(actor: { role: string; organization_id: number }, payload: UpdatePayload) {
  if (!payload.user_id) return fail('Thiếu user_id.')

  const { data: target, error: targetError } = await admin
    .from('profiles')
    .select('id, role, organization_id, branch_id')
    .eq('id', payload.user_id)
    .single()

  if (targetError || !target) return fail('Tài khoản không tồn tại.', 404)
  if (actor.role !== 'superadmin' && target.organization_id !== actor.organization_id) {
    return fail('Tài khoản không thuộc tổ chức của bạn.', 403)
  }
  if (target.role === 'superadmin' && actor.role !== 'superadmin') {
    return fail('Không được sửa tài khoản superadmin.', 403)
  }

  if (payload.password !== undefined && payload.password !== '') {
    if (payload.password.length < MIN_PASSWORD_LENGTH) {
      return fail(`Mật khẩu phải có ít nhất ${MIN_PASSWORD_LENGTH} ký tự.`)
    }
    const { error } = await admin.auth.admin.updateUserById(target.id, {
      password: payload.password,
    })
    if (error) return fail(`Đổi mật khẩu thất bại: ${error.message}`, 400)
  }

  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (payload.full_name !== undefined) updates.full_name = payload.full_name
  if (payload.hourly_rate !== undefined) updates.hourly_rate = payload.hourly_rate
  if (payload.is_active !== undefined) updates.is_active = payload.is_active
  if (payload.role !== undefined) {
    if (!ASSIGNABLE_ROLES.has(payload.role)) return fail('Vai trò không hợp lệ.')
    updates.role = payload.role
  }

  const { error: updateError } = await admin
    .from('profiles')
    .update(updates)
    .eq('id', target.id)

  if (updateError) return fail(`Cập nhật hồ sơ thất bại: ${updateError.message}`, 400)

  if (payload.role !== undefined && target.branch_id) {
    const assignmentError = await assignBranchRole(
      target.id, target.organization_id, target.branch_id, payload.role)
    if (assignmentError) {
      return fail(`Cập nhật phân quyền chi nhánh thất bại: ${assignmentError}`, 400)
    }
  }

  return json({ user_id: target.id, updated: true })
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') {
    return fail('Method Not Allowed', 405)
  }

  const actorResult = await resolveActor(request)
  if ('error' in actorResult) return actorResult.error
  const actor = actorResult.profile as { role: string; organization_id: number }

  let payload: Payload
  try {
    payload = await request.json()
  } catch {
    return fail('Body không phải JSON hợp lệ.')
  }

  switch (payload.action) {
    case 'create':
      return await handleCreate(actor, payload)
    case 'update':
      return await handleUpdate(actor, payload)
    default:
      return fail('action phải là "create" hoặc "update".')
  }
})
