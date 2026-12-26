'use client';

// Fase 5 — Navegación.
//   Supervisor (pantalla ≥ 768 px): barra lateral expandible / contraíble y
//     una barra superior fina con la pantalla actual, la conexión y el asistente.
//   Cajero (≥ 768 px): barra superior roja con Venta / Caja / Cierre, asistente y Salir.
//   Celular (< 768 px): barra roja con menú desplegable (como antes).
// Las rutas y los permisos son los mismos de antes: esto solo cambia la forma.

import Icon from "@/app/_components/ui/Icon";
import { useEffect, useState, useRef, useLayoutEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { getPosEmployee, logoutPos } from '@/lib/posSession';
import { useIsMobile } from '@/lib/useIsMobile';
import { useStores } from '@/app/_components/useStores';

type NavItem = { href: string; label: string; icon: string };
type NavSection = { label: string | null; items: NavItem[] };

export const SUPERVISOR_NAV: NavSection[] = [
  { label: null, items: [
    { href: '/inicio', label: 'Inicio', icon: 'home' },
    { href: '/ventas', label: 'Punto de venta', icon: 'shopping-cart' },
  ] },
  { label: 'Productos', items: [
    { href: '/products', label: 'Precios', icon: 'tag' },
    { href: '/catalogo', label: 'Catálogo', icon: 'stack' },
    { href: '/carga-rapida', label: 'Carga rápida', icon: 'scan-barcode' },
    { href: '/ofertas', label: 'Ofertas', icon: 'rosette-discount' },
    { href: '/importar-precios', label: 'Importar precios', icon: 'file-import' },
    { href: '/etiquetas', label: 'Etiquetas', icon: 'printer' },
  ] },
  { label: 'Stock', items: [
    { href: '/stock', label: 'Inventario', icon: 'package' },
    { href: '/stock-bajo', label: 'Stock bajo', icon: 'alert-triangle' },
  ] },
  { label: 'Caja', items: [
    { href: '/caja/turnos', label: 'Turnos de caja', icon: 'cash' },
    { href: '/cierres/historial', label: 'Historial de cierres', icon: 'calculator' },
    { href: '/inteligencia/diferencias', label: 'Diferencias de caja', icon: 'scale' },
  ] },
  { label: 'Reportes', items: [
    { href: '/reports', label: 'Resumen de ventas', icon: 'chart-bar' },
    { href: '/reports/top-products', label: 'Más vendidos', icon: 'trophy' },
    { href: '/ventas/historial', label: 'Historial de ventas', icon: 'receipt' },
    { href: '/reports/auditoria', label: 'Auditoría', icon: 'shield' },
    { href: '/analytics', label: 'Analítica de clientes', icon: 'users' },
  ] },
  { label: 'Inteligencia', items: [
    { href: '/inteligencia/control', label: 'Panel IA', icon: 'cpu' },
    { href: '/inteligencia/margen', label: 'Margen', icon: 'trending-up' },
    { href: '/inteligencia/asistente', label: 'Asistente', icon: 'message-circle' },
  ] },
  { label: 'Gestión', items: [
    { href: '/empleados', label: 'Empleados', icon: 'users' },
    { href: '/marketing', label: 'Marketing', icon: 'speakerphone' },
  ] },
];

const CASHIER_LINKS: NavItem[] = [
  { href: '/ventas', label: 'Venta', icon: 'shopping-cart' },
  { href: '/caja', label: 'Caja', icon: 'cash' },
  { href: '/cierres', label: 'Cierre del día', icon: 'calculator' },
];

const ALL_ITEMS = SUPERVISOR_NAV.flatMap((s) => s.items);
const COLLAPSE_KEY = 'sj_nav_mini';

/** El ítem que mejor coincide con la ruta (el más largo). */
function activeHref(pathname: string, items: NavItem[]): string | null {
  let best: string | null = null;
  for (const it of items) {
    if (pathname === it.href || pathname.startsWith(it.href + '/')) {
      if (!best || it.href.length > best.length) best = it.href;
    }
  }
  return best;
}

function toggleAssistant() {
  window.dispatchEvent(new Event('sj:ai-toggle'));
}

/** Botón del asistente para la barra superior. Abre el mismo chat de siempre. */
function AssistantButton({ dark }: { dark?: boolean }) {
  const [alert, setAlert] = useState(false);
  useEffect(() => {
    const on = (e: Event) => setAlert(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener('sj:ai-alert', on);
    return () => window.removeEventListener('sj:ai-alert', on);
  }, []);
  return (
    <button type="button" onClick={toggleAssistant}
      className={`sj-top-btn hidden sm:inline-flex ${dark ? 'is-dark' : ''}`}
      aria-label={alert ? 'Asistente: tiene un aviso nuevo' : 'Abrir el asistente'} title="Asistente">
      <Icon name="message-circle" size={17} />
      <span className="sj-top-btn-t">Asistente</span>
      {alert && <span className="sj-top-dot" aria-hidden="true" />}
    </button>
  );
}

function ConnectionChip({ online }: { online: boolean }) {
  return online
    ? <span className="sj-chip sj-chip-ok"><span className="sj-dot" />En línea</span>
    : <span className="sj-chip sj-chip-offline"><Icon name="cloud-off" size={14} />Sin conexión</span>;
}

export default function HeaderNav() {
  const pathname = usePathname() ?? '';
  const [emp, setEmp] = useState<ReturnType<typeof getPosEmployee>>(null);
  const [ready, setReady] = useState(false);
  const [mini, setMini] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const navRef = useRef<HTMLDivElement>(null);
  const isMobile = useIsMobile();
  const { stores } = useStores();

  useEffect(() => {
    const update = () => setIsOnline(navigator.onLine);
    update();
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  useEffect(() => {
    setEmp(getPosEmployee());
    // Contraída por defecto en pantallas chicas (1024); la elección del usuario se recuerda.
    let saved: string | null = null;
    try { saved = localStorage.getItem(COLLAPSE_KEY); } catch { /* sin almacenamiento local */ }
    setMini(saved === null ? window.innerWidth < 1280 : saved === '1');
    setReady(true);
  }, []);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (navRef.current && !navRef.current.contains(e.target as Node)) setMobileMenuOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  useEffect(() => { setMobileMenuOpen(false); }, [pathname]);

  const isLogin = pathname === '/pos-login';
  const isSupervisor = emp?.role === 'supervisor';
  const layout: 'none' | 'side' | 'top' = !ready || isLogin || !emp ? (isLogin ? 'none' : 'top') : isSupervisor ? 'side' : 'top';

  // El marco de la página (márgenes y alto de la barra) se lee de estos atributos.
  useLayoutEffect(() => {
    const el = document.documentElement;
    el.dataset.nav = layout;
    el.dataset.side = mini ? 'mini' : 'open';
  }, [layout, mini]);

  // Con el menú contraído, que la pantalla actual quede a la vista.
  useEffect(() => {
    document.querySelector('.sj-side-link.on')?.scrollIntoView({ block: 'nearest' });
  }, [pathname, mini, layout]);

  if (!ready || isLogin) return null;

  const empName = emp?.name ?? '';
  const storeShort = emp?.store_id ? stores.find((s) => s.id === emp.store_id)?.short ?? '' : '';

  function setMiniSaved(v: boolean) {
    setMini(v);
    try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch { /* sin almacenamiento local */ }
  }

  const supActive = activeHref(pathname, ALL_ITEMS);
  const supCurrent = ALL_ITEMS.find((i) => i.href === supActive);
  const supSection = SUPERVISOR_NAV.find((s) => s.items.some((i) => i.href === supActive))?.label;
  const cashActive = activeHref(pathname, CASHIER_LINKS);

  // En el celular, el supervisor no vende: el POS no aparece en su menú (como antes).
  const mobileSections: NavSection[] = isSupervisor
    ? SUPERVISOR_NAV.map((s) => (s.label === null && isMobile
        ? { ...s, items: s.items.filter((i) => i.href !== '/ventas') }
        : s))
    : [{ label: null, items: CASHIER_LINKS }];

  const offlineBanner = !isOnline && pathname !== '/ventas' && (
    <div role="status" aria-live="polite" className="sj-offline-banner">
      <Icon name="cloud-off" size={15} />
      Sin conexión: los cambios se envían al volver la conexión
    </div>
  );

  return (
    <div ref={navRef}>
      {/* ───────── Supervisor: barra lateral (≥ 768 px) ───────── */}
      {isSupervisor && (
        <aside className="sj-side hidden md:flex" aria-label="Menú principal">
          <div className="sj-side-top">
            <Link href="/inicio" aria-label="Super Juampy, ir al inicio">
              <img src="/logo-header.png" alt="Super Juampy" width={57} height={38} />
            </Link>
          </div>
          <nav className="sj-side-nav" aria-label="Secciones">
            {SUPERVISOR_NAV.map((sec, si) => (
              <div key={sec.label ?? si} role="group" aria-label={sec.label ?? 'Principal'}>
                {sec.label && <div className="sj-side-grp">{sec.label}</div>}
                {sec.items.map((it) => {
                  const on = it.href === supActive;
                  return (
                    <Link key={it.href} href={it.href} prefetch={false} className={`sj-side-link ${on ? 'on' : ''}`}
                      aria-current={on ? 'page' : undefined} title={mini ? it.label : undefined}
                      aria-label={mini ? it.label : undefined}>
                      <Icon name={it.icon} size={18} />
                      <span className="sj-side-t">{it.label}</span>
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>
          <div className="sj-side-user">
            <Icon name="user" size={20} />
            <div className="sj-side-who"><b title={empName}>{empName}</b><small>Supervisor</small></div>
            <button type="button" className="sj-side-salir" onClick={() => void logoutPos()} aria-label="Salir" title="Salir">
              <Icon name="logout" size={16} />
            </button>
          </div>
          <button type="button" className="sj-side-toggle" onClick={() => setMiniSaved(!mini)}
            aria-expanded={!mini} aria-label={mini ? 'Expandir el menú' : 'Contraer el menú'}
            title={mini ? 'Expandir el menú' : 'Contraer el menú'}>
            <Icon name={mini ? 'sidebar-open' : 'sidebar-close'} size={17} />
            <span className="sj-side-t">Contraer menú</span>
          </button>
        </aside>
      )}

      {/* ───────── Supervisor: barra superior fina (≥ 768 px) ───────── */}
      {isSupervisor && (
        <header className="sj-suptop hidden md:flex">
          <div className="sj-suptop-where">
            {supSection && <span className="text-[#5B6470]">{supSection}</span>}
            {supSection && <Icon name="chevron-right" size={14} className="text-[#68707C]" />}
            <b>{supCurrent?.label ?? ''}</b>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <ConnectionChip online={isOnline} />
            <AssistantButton />
          </div>
        </header>
      )}

      {/* ───────── Cajero: barra superior (≥ 768 px) ───────── */}
      {!isSupervisor && (
        <header className="sj-cajtop hidden md:flex">
          <img src="/logo-header.png" alt="Super Juampy" width={51} height={34} className="sj-cajtop-logo" />
          <nav className="sj-tabs" aria-label="Secciones">
            {CASHIER_LINKS.map((l) => {
              const on = l.href === cashActive;
              return (
                <Link key={l.href} href={l.href} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
                  <Icon name={l.icon} size={16} />{l.label}
                </Link>
              );
            })}
          </nav>
          <div className="ml-auto flex min-w-0 items-center gap-2">
            {(empName || storeShort) && (
              <span className="sj-cajtop-who" title={[empName, storeShort].filter(Boolean).join(', ')}>
                <Icon name="user" size={16} />
                <span className="truncate">{empName}</span>
                {storeShort && <span className="sj-cajtop-store">{storeShort}</span>}
              </span>
            )}
            <AssistantButton dark />
            {emp && <button type="button" onClick={() => void logoutPos()} className="sj-top-btn is-dark is-salir">Salir</button>}
          </div>
        </header>
      )}

      {/* ───────── Celular (< 768 px) ───────── */}
      <header className="sj-mobtop md:hidden">
        <img src="/logo-header.png" alt="Super Juampy" width={48} height={32} />
        <span className="sj-mobtop-t truncate">{isSupervisor ? (supCurrent?.label ?? '') : (CASHIER_LINKS.find((l) => l.href === cashActive)?.label ?? '')}</span>
        <button type="button" className="sj-top-btn is-dark ml-auto" onClick={() => setMobileMenuOpen((v) => !v)}
          aria-label={mobileMenuOpen ? 'Cerrar menú' : 'Abrir menú'} aria-expanded={mobileMenuOpen}>
          <Icon name={mobileMenuOpen ? 'x' : 'menu'} size={22} />
        </button>
      </header>
      {mobileMenuOpen && (
        <div className="sj-mobmenu md:hidden">
          {mobileSections.map((sec, si) => (
            <div key={sec.label ?? si}>
              {sec.label && <div className="sj-side-grp">{sec.label}</div>}
              {sec.items.map((it) => {
                const on = it.href === (isSupervisor ? supActive : cashActive);
                return (
                  <Link key={it.href} href={it.href} prefetch={false} onClick={() => setMobileMenuOpen(false)}
                    className={`sj-side-link ${on ? 'on' : ''}`} aria-current={on ? 'page' : undefined}>
                    <Icon name={it.icon} size={18} /><span className="sj-side-t">{it.label}</span>
                  </Link>
                );
              })}
            </div>
          ))}
          {emp && (
            <div className="sj-mobmenu-user">
              <span className="truncate"><b>{empName}</b>{storeShort ? `, ${storeShort}` : ''}</span>
              <button type="button" onClick={() => void logoutPos()} className="sj-btn">Salir</button>
            </div>
          )}
        </div>
      )}

      {offlineBanner}
    </div>
  );
}
