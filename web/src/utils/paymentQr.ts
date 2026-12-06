/**
 * Mã QR thanh toán tĩnh (MoMo / VietQR) của quán.
 *
 * Chủ quán tải ẢNH mã lên → đọc NỘI DUNG mã ngay trên trình duyệt → chỉ lưu chuỗi
 * nội dung vào branches.momo_qr_payload. Màn thanh toán vẽ lại mã từ chuỗi đó nên
 * luôn sắc nét, kể cả khi ảnh gốc là ảnh chụp mờ / lóa.
 */
import jsQR from "jsqr";
import QRCode from "qrcode";

/** CRC16-CCITT (0xFFFF) theo chuẩn EMV QR — 4 ký tự cuối của mã là checksum. */
function emvCrc16(text: string): string {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** Mã thanh toán chuẩn EMV/VietQR (MoMo, ngân hàng, ZaloPay...) và checksum đúng. */
export function isPaymentQrPayload(payload: string): boolean {
  if (!/^000201.*6304[0-9A-Fa-f]{4}$/.test(payload) || payload.length > 512) return false;
  return payload.slice(-4).toUpperCase() === emvCrc16(payload.slice(0, -4));
}

async function loadImage(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Đọc nội dung mã QR trong ảnh. Thử vài kích thước vì ảnh chụp điện thoại rất to
 * (jsQR chậm và dễ trượt) còn ảnh chụp màn hình thì nhỏ.
 */
export async function readPaymentQrFromImage(file: File): Promise<string> {
  const img = await loadImage(file);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Trình duyệt không hỗ trợ đọc ảnh.");

  for (const maxSide of [1200, 800, 1600, 2400]) {
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const found = jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
    if (found?.data) {
      if (!isPaymentQrPayload(found.data)) {
        throw new Error("Đây không phải mã QR thanh toán (MoMo/VietQR). Hãy chọn đúng ảnh mã nhận tiền của quán.");
      }
      return found.data;
    }
  }
  throw new Error("Không tìm thấy mã QR trong ảnh. Chụp thẳng, rõ nét, lấy trọn mã rồi thử lại.");
}

type Tlv = { id: string; value: string };

/** Tách chuỗi EMV thành các trường ID(2) + độ dài(2) + giá trị. Sai cấu trúc → null. */
function parseTlv(text: string): Tlv[] | null {
  const out: Tlv[] = [];
  let i = 0;
  while (i < text.length) {
    if (i + 4 > text.length) return null;
    const id = text.slice(i, i + 2);
    const len = Number(text.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(id) || !Number.isInteger(len) || i + 4 + len > text.length) return null;
    out.push({ id, value: text.slice(i + 4, i + 4 + len) });
    i += 4 + len;
  }
  return out;
}

const tlv = (id: string, value: string) => id + String(value.length).padStart(2, "0") + value;

/**
 * Mã có phải VietQR (NAPAS 247, AID A000000727) không. Loại này app ngân hàng và MoMo
 * đều đọc số tiền điền sẵn; mã ví riêng thì chưa chắc nên giữ nguyên mã gốc.
 */
export function supportsAmount(payload: string): boolean {
  if (!isPaymentQrPayload(payload)) return false;
  const fields = parseTlv(payload) || [];
  return fields.some((f) => {
    const n = Number(f.id);
    if (n < 26 || n > 51) return false;
    return (parseTlv(f.value) || []).some((s) => s.id === "00" && s.value.toUpperCase() === "A000000727");
  });
}

/** Nội dung chuyển khoản: bỏ dấu, chỉ giữ chữ số / chữ / khoảng trắng / gạch, tối đa 25 ký tự. */
function qrNote(note: string): string {
  return note
    .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
    .replace(/[^A-Za-z0-9 -]/g, "").trim().slice(0, 25);
}

/**
 * Mã QR có SẴN số tiền (và nội dung) cho một đơn: đổi mã tĩnh (01=11) thành mã động
 * (01=12), thêm trường 54 = số tiền, 62/08 = nội dung, rồi tính lại checksum.
 * Không hỗ trợ (không phải VietQR, số tiền sai) → trả về mã gốc.
 */
export function withAmount(payload: string, amount: number, note = ""): string {
  if (!supportsAmount(payload) || !Number.isFinite(amount) || amount <= 0) return payload;
  const amountText = String(Math.round(amount));
  if (amountText.length > 13) return payload;

  const fields = (parseTlv(payload) || []).filter((f) => f.id !== "54" && f.id !== "63");
  const set = (id: string, value: string) => {
    const at = fields.findIndex((f) => f.id === id);
    if (at >= 0) fields[at] = { id, value };
    else fields.push({ id, value });
  };
  set("01", "12");
  set("54", amountText);

  const cleanNote = qrNote(note);
  if (cleanNote) {
    const extra = (parseTlv(fields.find((f) => f.id === "62")?.value || "") || []).filter((s) => s.id !== "08");
    extra.push({ id: "08", value: cleanNote });
    extra.sort((a, b) => a.id.localeCompare(b.id));
    set("62", extra.map((s) => tlv(s.id, s.value)).join(""));
  }

  fields.sort((a, b) => a.id.localeCompare(b.id));
  const body = fields.map((f) => tlv(f.id, f.value)).join("") + "6304";
  return body + emvCrc16(body);
}

/** Ảnh PNG (data URL) của mã QR để hiển thị. */
export function paymentQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, { errorCorrectionLevel: "M", margin: 2, width: 512 });
}
