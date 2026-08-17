"use client";

import React, { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import api from "@/utils/api";
import { User, Store, Lock, ArrowRight, CheckCircle2 } from "lucide-react";

export default function SignupPage() {
  const [formData, setFormData] = useState({
    owner_username: "",
    owner_password: "",
    owner_full_name: "",
    org_name: "",
    branch_name: "",
    branch_phone: "",
    plan_id: 1,
  });
  
  const [successData, setSuccessData] = useState<any>(null);
  const [error, setError] = useState("");

  const signupMutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      const res = await api.post("/api/v1/saas/signup", data);
      return res.data;
    },
    onSuccess: (data) => {
      setSuccessData(data);
      setError("");
    },
    onError: (err: any) => {
      setError(err.response?.data?.detail || "Đăng ký thất bại");
    }
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    signupMutation.mutate(formData);
  };

  if (successData) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
        <div className="sm:mx-auto sm:w-full sm:max-w-md">
          <div className="bg-slate-900 py-8 px-4 shadow-2xl sm:rounded-2xl border border-slate-800 sm:px-10 text-center">
            <CheckCircle2 className="w-16 h-16 text-emerald-500 mx-auto mb-4" />
            <h2 className="text-2xl font-bold text-slate-100 mb-2">Đăng ký thành công!</h2>
            <p className="text-slate-400 mb-6">Tài khoản SaaS của bạn đã được khởi tạo. Bạn có 14 ngày dùng thử miễn phí.</p>
            <div className="bg-slate-950 p-4 rounded-xl text-left border border-slate-800 mb-6 space-y-2">
              <p className="text-sm text-slate-300"><span className="text-slate-500 w-24 inline-block">Mã Cửa hàng:</span> <span className="font-bold text-indigo-400">ORG_{successData.organization_id}</span></p>
              <p className="text-sm text-slate-300"><span className="text-slate-500 w-24 inline-block">Tài khoản:</span> <span className="font-bold text-indigo-400">{successData.owner_username}</span></p>
            </div>
            <a href="/login" className="w-full flex justify-center py-3 px-4 border border-transparent rounded-xl shadow-sm text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 transition-colors">
              Đăng nhập ngay
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <h2 className="mt-6 text-center text-3xl font-extrabold text-slate-100">
          Đăng ký dùng thử Melio POS
        </h2>
        <p className="mt-2 text-center text-sm text-slate-400">
          Khởi tạo không gian làm việc mới trong 30 giây
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-slate-900 py-8 px-4 shadow-2xl sm:rounded-2xl border border-slate-800 sm:px-10">
          <form className="space-y-6" onSubmit={handleSubmit}>
            {error && (
              <div className="p-3 bg-rose-500/10 border border-rose-500/30 text-rose-400 text-sm rounded-lg">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-slate-300">Tên Cửa hàng / Thương hiệu</label>
              <div className="mt-1 relative">
                <Store className="absolute left-3 top-3 w-5 h-5 text-slate-500" />
                <input
                  type="text"
                  required
                  value={formData.org_name}
                  onChange={(e) => setFormData({...formData, org_name: e.target.value})}
                  className="appearance-none block w-full pl-10 px-3 py-2.5 border border-slate-800 rounded-xl bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  placeholder="Ví dụ: Cà phê Melio"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300">Tên Chi nhánh đầu tiên</label>
              <div className="mt-1">
                <input
                  type="text"
                  required
                  value={formData.branch_name}
                  onChange={(e) => setFormData({...formData, branch_name: e.target.value})}
                  className="appearance-none block w-full px-3 py-2.5 border border-slate-800 rounded-xl bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  placeholder="Ví dụ: Chi nhánh Quận 1"
                />
              </div>
            </div>

            <div className="border-t border-slate-800 pt-6">
              <label className="block text-sm font-medium text-slate-300">Họ tên Chủ quán</label>
              <div className="mt-1 relative">
                <User className="absolute left-3 top-3 w-5 h-5 text-slate-500" />
                <input
                  type="text"
                  required
                  value={formData.owner_full_name}
                  onChange={(e) => setFormData({...formData, owner_full_name: e.target.value})}
                  className="appearance-none block w-full pl-10 px-3 py-2.5 border border-slate-800 rounded-xl bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  placeholder="Nguyễn Văn A"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300">Tên đăng nhập (Username)</label>
              <div className="mt-1">
                <input
                  type="text"
                  required
                  value={formData.owner_username}
                  onChange={(e) => setFormData({...formData, owner_username: e.target.value})}
                  className="appearance-none block w-full px-3 py-2.5 border border-slate-800 rounded-xl bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  placeholder="owner_123"
                />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-300">Mật khẩu</label>
              <div className="mt-1 relative">
                <Lock className="absolute left-3 top-3 w-5 h-5 text-slate-500" />
                <input
                  type="password"
                  required
                  value={formData.owner_password}
                  onChange={(e) => setFormData({...formData, owner_password: e.target.value})}
                  className="appearance-none block w-full pl-10 px-3 py-2.5 border border-slate-800 rounded-xl bg-slate-950 text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm"
                  placeholder="••••••••"
                />
              </div>
            </div>

            <div>
              <button
                type="submit"
                disabled={signupMutation.isPending}
                className="w-full flex justify-center py-3 px-4 border border-transparent rounded-xl shadow-sm text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 transition-colors"
              >
                {signupMutation.isPending ? "Đang xử lý..." : "Khởi tạo hệ thống"}
                {!signupMutation.isPending && <ArrowRight className="ml-2 -mr-1 w-4 h-4" />}
              </button>
            </div>
          </form>
          
          <div className="mt-6 text-center">
            <a href="/login" className="text-sm font-medium text-indigo-400 hover:text-indigo-300">
              Đã có tài khoản? Đăng nhập
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
