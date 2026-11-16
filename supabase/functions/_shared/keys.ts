// Key có toàn quyền cho Edge Function.
//
// Supabase retire legacy key (service_role JWT) đầu 2027. Project có secret key
// mới (sb_secret_...) thì runtime cấp biến SUPABASE_SECRET_KEYS dạng JSON
// { "<tên key>": "sb_secret_..." }. Ưu tiên key tên "default", sau đó key bất kỳ;
// không có thì lùi về SUPABASE_SERVICE_ROLE_KEY (local CLI cũ, project chưa đổi).
export function getSecretKey(): string | undefined {
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (raw) {
    try {
      const keys = JSON.parse(raw) as Record<string, unknown>
      const key = keys.default ?? Object.values(keys)[0]
      if (typeof key === 'string' && key) return key
    } catch {
      // JSON hỏng: lùi về legacy key bên dưới
    }
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined
}
