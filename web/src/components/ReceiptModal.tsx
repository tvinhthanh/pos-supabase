"use client";

import React, { useRef } from "react";
import { Check, Printer, X } from "lucide-react";
import useVietnameseText from "@/hooks/useVietnameseText";
import { normalizeVietnameseText } from "@/utils/text";

interface ReceiptItem {
  product_name: string;
  quantity: number;
  price: number;
}

interface ReceiptData {
  id: number;
  date: string;
  customer_name?: string;
  total_amount: number;
  discount_amount: number;
  final_amount: number;
  payment_method: string;
  items: ReceiptItem[];
}

interface ReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  order: ReceiptData | null;
}

const STORE_INFO = {
  name: "OK, BÉE!",
  tagline: "GÀ RÁN - ĂN VẶT HÓC MÔN",
  address: "Hóc Môn, TP. Hồ Chí Minh",
  phone: "0987.654.321",
};

export default function ReceiptModal({ isOpen, onClose, order }: ReceiptModalProps) {
  const printAreaRef = useRef<HTMLDivElement>(null);
  const customerName = useVietnameseText(order?.customer_name || "Khách vãng lai");
  const paymentMethod = useVietnameseText(order?.payment_method || "");

  if (!isOpen || !order) return null;

  const handlePrint = () => {
    // We use a custom print helper
    const printContent = printAreaRef.current?.innerHTML;
    const originalContent = document.body.innerHTML;

    if (printContent) {
      const iframe = document.createElement("iframe");
      iframe.setAttribute("style", "position:absolute;width:0px;height:0px;left:-500px;top:-500px;");
      document.body.appendChild(iframe);
      
      const doc = iframe.contentWindow?.document;
      if (doc) {
        doc.open();
        doc.write(`
          <html>
            <head>
              <title>Hóa Đơn #${order.id}</title>
              <style>
                @page {
                  size: 80mm auto;
                  margin: 0;
                }
                body {
                  font-family: 'Courier New', Courier, monospace;
                  font-size: 12px;
                  color: #000;
                  background: #fff;
                  margin: 10px;
                  width: 72mm;
                }
                .text-center { text-align: center; }
                .text-right { text-align: right; }
                .bold { font-weight: bold; }
                .title { font-size: 16px; font-weight: bold; margin-bottom: 5px; }
                .divider { border-top: 1px dashed #000; margin: 8px 0; }
                table { width: 100%; border-collapse: collapse; }
                th, td { text-align: left; padding: 4px 0; font-size: 11px; }
                .summary { margin-top: 8px; font-size: 11px; }
                .summary-row { display: flex; justify-content: space-between; padding: 2px 0; }
                .footer { font-size: 10px; margin-top: 15px; }
              </style>
            </head>
            <body>
              ${printContent}
              <script>
                window.onload = function() {
                  window.print();
                  setTimeout(function() {
                    window.frameElement.remove();
                  }, 100);
                }
              </script>
            </body>
          </html>
        `);
        doc.close();
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden shadow-2xl flex flex-col h-[90vh]">
        
        {/* Header */}
        <div className="flex justify-between items-center px-6 py-4 border-b border-slate-800 bg-slate-950/40 shrink-0">
          <span className="font-bold text-slate-200 flex items-center space-x-2">
            <Printer className="w-5 h-5 text-indigo-400" />
            <span>Xem trước hóa đơn</span>
          </span>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-200 transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Receipt Scroll Body */}
        <div className="flex-1 overflow-y-auto p-6 bg-slate-950/20 flex justify-center">
          {/* Thermal receipt look-alike wrapper */}
          <div 
            ref={printAreaRef}
            className="w-full max-w-[300px] bg-white text-black p-6 rounded shadow-lg font-mono text-xs leading-relaxed"
          >
            {/* Store Information */}
            <div className="text-center">
              <h2 className="text-sm font-bold uppercase tracking-wide">{STORE_INFO.name}</h2>
              <p className="text-[10px] font-bold text-gray-700">{STORE_INFO.tagline}</p>
              <p className="text-[10px] text-gray-600 mt-1">{STORE_INFO.address}</p>
              <p className="text-[10px] text-gray-600">Hotline: {STORE_INFO.phone}</p>
              <div className="border-t border-dashed border-gray-400 my-3"></div>
            </div>

            {/* Bill Details */}
            <div className="space-y-1 text-[10px]">
              <div><span className="font-bold">MÃ ĐƠN:</span> #{order.id}</div>
              <div><span className="font-bold">NGÀY BÁN:</span> {new Date(order.date).toLocaleString("vi-VN")}</div>
              <div><span className="font-bold">KHÁCH HÀNG:</span> {customerName}</div>
              <div><span className="font-bold">PHƯƠNG THỨC:</span> {paymentMethod}</div>
            </div>

            {/* Items Table */}
            <div className="border-t border-dashed border-gray-400 my-3"></div>
            <table className="w-full text-left border-collapse text-[10px]">
              <thead>
                <tr className="border-b border-dashed border-gray-300 font-bold">
                  <th className="pb-1 w-1/2">Tên món</th>
                  <th className="pb-1 text-center w-1/6">SL</th>
                  <th className="pb-1 text-right w-1/3">Thành tiền</th>
                </tr>
              </thead>
              <tbody>
                {order.items.map((item, idx) => (
                  <tr key={idx} className="border-b border-gray-100">
                    <td className="py-1.5 align-top break-words">{normalizeVietnameseText(item.product_name)}</td>
                    <td className="py-1.5 text-center align-top">{item.quantity}</td>
                    <td className="py-1.5 text-right align-top">{(item.price * item.quantity).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Summary */}
            <div className="border-t border-dashed border-gray-400 my-3"></div>
            <div className="space-y-1.5 text-[10px]">
              <div className="flex justify-between">
                <span>Cộng tiền hàng:</span>
                <span>{order.total_amount.toLocaleString()}đ</span>
              </div>
              {order.discount_amount > 0 && (
                <div className="flex justify-between text-gray-700">
                  <span>Giảm giá/Voucher:</span>
                  <span>-{order.discount_amount.toLocaleString()}đ</span>
                </div>
              )}
              <div className="flex justify-between font-bold text-xs pt-1.5 border-t border-dashed border-gray-350">
                <span>TỔNG CỘNG:</span>
                <span>{order.final_amount.toLocaleString()}đ</span>
              </div>
            </div>

            {/* Footer */}
            <div className="border-t border-dashed border-gray-400 my-4"></div>
            <div className="text-center space-y-2">
              <p className="text-[10px] font-bold italic">Cảm ơn quý khách. Hẹn gặp lại!</p>
              <div className="flex justify-center">
                {/* Mock tiny QR for receipt verification */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img 
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=60x60&data=https://melio.vn/receipt/${order.id}`} 
                  alt="Receipt QR" 
                  className="w-16 h-16 opacity-85"
                />
              </div>
              <p className="text-[8px] text-gray-500">Mã QR hóa đơn điện tử</p>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="p-4 bg-slate-900 border-t border-slate-800 grid grid-cols-3 gap-3 shrink-0">
          <button 
            onClick={onClose}
            className="py-2.5 bg-slate-800 hover:bg-slate-750 text-slate-300 font-semibold rounded-xl transition-all text-xs"
          >
            Đóng
          </button>
          <button
            onClick={onClose}
            className="py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl transition-all shadow-md shadow-emerald-600/10 text-xs flex items-center justify-center space-x-1.5"
          >
            <Check className="w-4.5 h-4.5" />
            <span>OK</span>
          </button>
          <button 
            onClick={handlePrint}
            className="py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold rounded-xl transition-all shadow-md shadow-indigo-600/10 text-xs flex items-center justify-center space-x-1.5"
          >
            <Printer className="w-4.5 h-4.5" />
            <span>In bill</span>
          </button>
        </div>

      </div>
    </div>
  );
}
