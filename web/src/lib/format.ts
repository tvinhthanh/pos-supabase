export function money(value: number | null | undefined): string {
  return `${Number(value ?? 0).toLocaleString('vi-VN')}đ`
}

export function dateTime(value: string | null | undefined): string {
  if (!value) return '-'
  return new Date(value).toLocaleString('vi-VN')
}

