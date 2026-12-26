// Fase 5 — Íconos SVG de un solo juego (lucide-react, ya incluido en el
// proyecto). Reemplaza la fuente de íconos de 457 KB: solo se descargan los
// íconos que se usan. Acepta los nombres que usaba la fuente ("ti-cash").
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, Banknote, Barcode, BarChart3, Boxes, Brain, Calculator, Check, ChevronDown,
  ChevronLeft, ChevronRight, ChevronUp, CircleUserRound, ClipboardList, CloudOff, CloudUpload, Cpu, CreditCard, FileDown,
  FileInput, FileText, History, Home, Keyboard, Layers, ListChecks, LogOut, Megaphone, Menu, MessageCircle, Minus, Package,
  PanelLeftClose, PanelLeftOpen, Pause, PieChart, Plus, Printer, Receipt, RefreshCw, RotateCcw, Scale, ScanBarcode, Search,
  Settings, ShieldCheck, ShoppingCart, SlidersHorizontal, Sparkles, Store, Tag, Trash2, TrendingDown, TrendingUp, Trophy, Undo2,
  User, Users, Wallet, Wifi, X, type LucideIcon,
} from "lucide-react";

const MAP: Record<string, LucideIcon> = {
  "alert-triangle": AlertTriangle, "arrow-down-right": ArrowDownRight, "arrow-up-right": ArrowUpRight, banknote: Banknote,
  barcode: Barcode, "scan-barcode": ScanBarcode, "chart-bar": BarChart3, boxes: Boxes, brain: Brain, calculator: Calculator,
  check: Check, "chevron-down": ChevronDown, "chevron-left": ChevronLeft, "chevron-right": ChevronRight, "chevron-up": ChevronUp,
  user: CircleUserRound, "list-check": ListChecks, clipboard: ClipboardList, "cloud-off": CloudOff, "cloud-up": CloudUpload,
  cpu: Cpu, "credit-card": CreditCard, "file-type-pdf": FileDown, "file-import": FileInput, file: FileText, history: History,
  home: Home, keyboard: Keyboard, stack: Layers, "stack-2": Layers, logout: LogOut, speakerphone: Megaphone, menu: Menu,
  "message-circle": MessageCircle, minus: Minus, package: Package, "sidebar-close": PanelLeftClose, "sidebar-open": PanelLeftOpen,
  pause: Pause, "chart-pie": PieChart, plus: Plus, printer: Printer, receipt: Receipt, refresh: RefreshCw, undo: Undo2,
  rotate: RotateCcw, scale: Scale, search: Search, settings: Settings, shield: ShieldCheck, "shopping-cart": ShoppingCart,
  adjustments: SlidersHorizontal, sparkles: Sparkles, "rosette-discount": Sparkles, "building-store": Store, tag: Tag,
  trash: Trash2, "trending-down": TrendingDown, "trending-up": TrendingUp, trophy: Trophy, users: Users, cash: Wallet,
  wifi: Wifi, x: X,
};

export type IconName = keyof typeof MAP | `ti-${string}`;

export default function Icon({ name, size = 18, className, strokeWidth = 2, label }: {
  name: IconName | string;
  size?: number;
  className?: string;
  strokeWidth?: number;
  /** Texto para lectores de pantalla; sin él el ícono es decorativo. */
  label?: string;
}) {
  const key = name.startsWith("ti-") ? name.slice(3) : name;
  const C = MAP[key] ?? Package;
  return label
    ? <C size={size} strokeWidth={strokeWidth} className={className} role="img" aria-label={label} />
    : <C size={size} strokeWidth={strokeWidth} className={className} aria-hidden="true" focusable="false" />;
}
