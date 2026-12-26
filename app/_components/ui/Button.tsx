'use client'
import React from 'react'

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'success' | 'danger'
}

// Fase 5: botones del sistema visual (clases sj-btn en globals.css).
export default function Button({ variant = 'primary', className = '', type = 'button', ...props }: Props) {
  const variants = {
    primary: 'sj-btn sj-btn-prim',
    secondary: 'sj-btn',
    ghost: 'sj-btn border-transparent bg-transparent',
    success: 'sj-btn sj-btn-ok',
    danger: 'sj-btn sj-btn-peligro',
  } as const
  return <button type={type} className={`${variants[variant]} ${className}`} {...props} />
}
