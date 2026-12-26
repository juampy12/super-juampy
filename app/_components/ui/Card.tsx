import React from 'react'

// Fase 5: panel del sistema visual (borde fino, sin sombra).
export default function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`sj-panel ${className}`}>{children}</div>
}
