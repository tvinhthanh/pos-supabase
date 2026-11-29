const MOJIBAKE_PATTERN = /Ã|Ä|Æ|Â|áº|á»|€|�/;

export function normalizeVietnameseText(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (!MOJIBAKE_PATTERN.test(text)) return text;

  try {
    const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    return MOJIBAKE_PATTERN.test(decoded) ? text : decoded;
  } catch {
    return text;
  }
}

/**
 * Chuẩn hóa để tìm kiếm: bỏ dấu tiếng Việt (kể cả đ → d), chữ thường, gộp khoảng trắng.
 * "Gà Viên Sốt Hàn" → "ga vien sot han"
 */
export function foldText(value: unknown): string {
  return normalizeVietnameseText(value)
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Tìm kiểu full-text: gõ có dấu hay không dấu đều được, mọi từ trong câu tìm
 * phải xuất hiện (không cần đúng thứ tự). "sot han ga" khớp "Gà viên (Sốt Hàn)".
 */
export function matchesSearch(query: string, ...fields: unknown[]): boolean {
  const tokens = foldText(query).split(" ").filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = fields.map(foldText).join(" ");
  return tokens.every((token) => haystack.includes(token));
}

export function normalizeVietnameseFields<T extends Record<string, any>>(
  row: T,
  fields: Array<keyof T>
): T {
  return fields.reduce((next, field) => {
    const value = next[field];
    return {
      ...next,
      [field]: typeof value === "string" ? normalizeVietnameseText(value) : value,
    };
  }, row);
}
