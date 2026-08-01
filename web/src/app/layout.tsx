import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'CMS POS Supabase',
  description: 'Single restaurant POS powered by Supabase RPC',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  )
}

