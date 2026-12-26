import { formatARS } from '@/lib/format'

// Fase 5: importe con formato argentino. `big` usa la tipografía de precios.
export default function Money({ value, decimals = 2, big = false, className = '' }: {
  value: unknown
  decimals?: 0 | 2
  big?: boolean
  className?: string
}) {
  return <span className={`${big ? 'precio' : 'num'} ${className}`}>{formatARS(value, { decimals })}</span>
}
