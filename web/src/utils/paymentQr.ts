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

/** Ảnh PNG (data URL) của mã QR để hiển thị. */
export function paymentQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, { errorCorrectionLevel: "M", margin: 2, width: 512 });
}
