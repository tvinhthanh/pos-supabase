import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Ảnh món: trình duyệt gửi file lên route này, server ký request và đẩy thẳng
// lên Cloudinary (API secret không bao giờ ra client), rồi lưu secure_url vào
// products.image_url bằng chính token của người dùng → RLS products_write vẫn
// quyết định ai được sửa món (manager trở lên, đúng chi nhánh).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const SUPABASE_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

// Nhận cả CLOUDINARY_URL (cloudinary://<api_key>:<api_secret>@<cloud_name>, dạng Cloudinary
// cấp sẵn trên dashboard) lẫn 3 biến rời; biến rời được ưu tiên nếu có.
function parseCloudinaryUrl(value: string | undefined) {
  const match = value?.trim().match(/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/);
  if (!match) return { apiKey: "", apiSecret: "", cloudName: "" };
  return { apiKey: decodeURIComponent(match[1]), apiSecret: decodeURIComponent(match[2]), cloudName: match[3] };
}
const fromUrl = parseCloudinaryUrl(process.env.CLOUDINARY_URL);
const CLOUD_NAME = process.env.CLOUDINARY_CLOUD_NAME || fromUrl.cloudName;
const API_KEY = process.env.CLOUDINARY_API_KEY || fromUrl.apiKey;
const API_SECRET = process.env.CLOUDINARY_API_SECRET || fromUrl.apiSecret;
const FOLDER = (process.env.CLOUDINARY_FOLDER || "pos/products").replace(/^\/+|\/+$/g, "");

// Vercel giới hạn body ~4.5MB cho serverless function → chặn ở 4MB cho chắc.
const MAX_BYTES = 4 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
// Cloudinary thu nhỏ ảnh ngay khi nhận: ảnh món không cần lớn hơn 1200px.
const INCOMING_TRANSFORMATION = "c_limit,w_1200,h_1200";

type RouteContext = { params: Promise<{ id: string }> };

const fail = (status: number, detail: string) => Response.json({ detail }, { status });

function sign(params: Record<string, string>) {
  const toSign = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return createHash("sha1").update(toSign + API_SECRET).digest("hex");
}

async function cloudinary(action: "upload" | "destroy", params: Record<string, string>, file?: File) {
  const signed = { ...params, timestamp: String(Math.floor(Date.now() / 1000)) };
  const form = new FormData();
  for (const [key, value] of Object.entries(signed)) form.append(key, value);
  form.append("api_key", API_KEY);
  form.append("signature", sign(signed));
  if (file) form.append("file", file);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/${action}`, {
    method: "POST",
    body: form,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message || `Cloudinary ${action} thất bại (${res.status}).`);
  }
  return body;
}

/**
 * Xác thực người gọi và kiểm tra quyền sửa món TRƯỚC khi đụng tới Cloudinary.
 * Dùng một update không đổi gì (image_url = giá trị cũ): RLS chặn thì 0 dòng
 * được trả về, nên không ai ngoài manager+ của chi nhánh đẩy được file lên.
 */
async function authorize(request: Request, productId: number) {
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    return { error: fail(500, "Thiếu cấu hình Supabase trên server.") };
  }
  if (!CLOUD_NAME || !API_KEY || !API_SECRET) {
    return { error: fail(500, "Chưa cấu hình Cloudinary (CLOUDINARY_URL hoặc CLOUDINARY_CLOUD_NAME / API_KEY / API_SECRET).") };
  }

  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return { error: fail(401, "Chưa đăng nhập.") };

  const db: SupabaseClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

  const { data: user, error: userError } = await db.auth.getUser(token);
  if (userError || !user?.user) return { error: fail(401, "Phiên đăng nhập đã hết hạn.") };

  const { data: product, error: readError } = await db
    .from("products")
    .select("id, organization_id, image_url")
    .eq("id", productId)
    .eq("is_active", true)
    .maybeSingle();
  if (readError) return { error: fail(400, readError.message) };
  if (!product) return { error: fail(404, "Không tìm thấy món.") };

  const { data: writable, error: probeError } = await db
    .from("products")
    .update({ image_url: product.image_url })
    .eq("id", productId)
    .select("id")
    .maybeSingle();
  if (probeError || !writable) return { error: fail(403, "Bạn không có quyền sửa ảnh món này.") };

  return { db, product: product as { id: number; organization_id: number; image_url: string | null } };
}

const parseId = async (context: RouteContext) => {
  const id = Number((await context.params).id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const publicIdOf = (product: { id: number; organization_id: number }) =>
  `${FOLDER}/${product.organization_id}/${product.id}`;

export async function POST(request: Request, context: RouteContext) {
  const productId = await parseId(context);
  if (!productId) return fail(400, "Mã món không hợp lệ.");

  const auth = await authorize(request, productId);
  if ("error" in auth) return auth.error;

  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    return fail(400, "Không đọc được file gửi lên.");
  }
  if (!(file instanceof File) || file.size === 0) return fail(400, "Chọn một ảnh để tải lên.");
  if (!ALLOWED_TYPES.has(file.type)) return fail(415, "Chỉ nhận ảnh JPG, PNG hoặc WEBP.");
  if (file.size > MAX_BYTES) return fail(413, "Ảnh quá lớn, tối đa 4MB.");

  let uploaded: { secure_url: string };
  try {
    // Mỗi món một public_id cố định → tải ảnh mới là ghi đè, không để rác trên Cloudinary.
    // secure_url có kèm version (v123...) nên CDN/trình duyệt không giữ ảnh cũ.
    uploaded = await cloudinary(
      "upload",
      {
        public_id: publicIdOf(auth.product),
        overwrite: "true",
        invalidate: "true",
        transformation: INCOMING_TRANSFORMATION,
      },
      file
    );
  } catch (err: any) {
    return fail(502, err?.message || "Tải ảnh lên Cloudinary thất bại.");
  }

  const { data, error } = await auth.db
    .from("products")
    .update({ image_url: uploaded.secure_url })
    .eq("id", productId)
    .select()
    .single();
  if (error) return fail(400, error.message);

  return Response.json(data);
}

export async function DELETE(request: Request, context: RouteContext) {
  const productId = await parseId(context);
  if (!productId) return fail(400, "Mã món không hợp lệ.");

  const auth = await authorize(request, productId);
  if ("error" in auth) return auth.error;

  const { data, error } = await auth.db
    .from("products")
    .update({ image_url: null })
    .eq("id", productId)
    .select()
    .single();
  if (error) return fail(400, error.message);

  // Gỡ ảnh khỏi DB là chính; xóa trên Cloudinary lỗi thì chỉ còn file mồ côi, không chặn người dùng.
  if (auth.product.image_url?.includes(`/${CLOUD_NAME}/`)) {
    await cloudinary("destroy", { public_id: publicIdOf(auth.product), invalidate: "true" }).catch(() => undefined);
  }

  return Response.json(data);
}
