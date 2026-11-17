import { supabase } from "@/utils/api";

// Gọi route server /api/products/:id/image — server đẩy thẳng file lên Cloudinary
// và lưu đường dẫn vào products.image_url. Client chỉ cần gửi kèm access token.

export const PRODUCT_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const PRODUCT_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

/** Kiểm tra nhanh ở client để báo lỗi ngay; server vẫn kiểm tra lại. */
export function validateProductImage(file: File): string | null {
  if (!PRODUCT_IMAGE_TYPES.includes(file.type)) return "Chỉ nhận ảnh JPG, PNG hoặc WEBP.";
  if (file.size > PRODUCT_IMAGE_MAX_BYTES) return "Ảnh quá lớn, tối đa 4MB.";
  return null;
}

async function callImageRoute(productId: number, init: RequestInit) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.");

  const res = await fetch(`/api/products/${productId}/image`, {
    ...init,
    headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.detail || "Cập nhật ảnh món thất bại.");
  return body;
}

export function uploadProductImage(productId: number, file: File) {
  const form = new FormData();
  form.append("file", file);
  return callImageRoute(productId, { method: "POST", body: form });
}

export function removeProductImage(productId: number) {
  return callImageRoute(productId, { method: "DELETE" });
}
