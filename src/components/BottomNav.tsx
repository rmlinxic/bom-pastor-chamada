import {
  Home,
  ClipboardCheck,
  Users,
  BarChart3,
  ShieldCheck,
  Church,
  Building2,
  CalendarDays,
  FileCheck2,
} from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { cn } from "@/lib/utils";
import { useAuth } from "@/contexts/AuthContext";
import { useFixedBottomHeight } from "@/hooks/useFixedBottomHeight";

const CATECHIST_TABS = [
  { path: "/", icon: Home, label: "Início" },
  { path: "/chamada", icon: ClipboardCheck, label: "Chamada" },
  { path: "/missas", icon: Church, label: "Missas" },
  { path: "/alunos", icon: Users, label: "Catequizandos" },
  { path: "/calendario", icon: CalendarDays, label: "Calendário" },
  { path: "/relatorios", icon: BarChart3, label: "Relatórios" },
];

// Catequista que também é coordenador: todas as abas de catequista + aba da paróquia
const CATECHIST_COORD_TABS = [
  { path: "/", icon: Home, label: "Início" },
  { path: "/chamada", icon: ClipboardCheck, label: "Chamada" },
  { path: "/missas", icon: Church, label: "Missas" },
  { path: "/alunos", icon: Users, label: "Catequizandos" },
  { path: "/calendario", icon: CalendarDays, label: "Calendário" },
  { path: "/coordenador", icon: Building2, label: "Paróquia" },
  { path: "/relatorios", icon: BarChart3, label: "Relatórios" },
];

const ADMIN_TABS = [
  { path: "/", icon: Home, label: "Início" },
  { path: "/chamada", icon: ClipboardCheck, label: "Chamada" },
  { path: "/alunos", icon: Users, label: "Catequizandos" },
  { path: "/calendario", icon: CalendarDays, label: "Calendário" },
  { path: "/relatorios", icon: BarChart3, label: "Relatórios" },
  { path: "/admin", icon: ShieldCheck, label: "Admin" },
];

const COORDINATOR_TABS = [
  { path: "/", icon: Home, label: "Início" },
  { path: "/coordenador", icon: Building2, label: "Paróquia" },
  { path: "/calendario", icon: CalendarDays, label: "Calendário" },
  { path: "/relatorios", icon: BarChart3, label: "Relatórios" },
];

export default function BottomNav() {
  const navRef = useFixedBottomHeight<HTMLElement>("--app-bottom-nav-height");
  const location = useLocation();
  const navigate = useNavigate();
  const { user, isAdmin, isCoordinator, isCatequista } = useAuth();

  let tabs;
  if (isAdmin) {
    tabs = ADMIN_TABS;
  } else if (isCatequista && isCoordinator) {
    tabs = CATECHIST_COORD_TABS;
  } else if (isCoordinator) {
    tabs = COORDINATOR_TABS;
  } else {
    tabs = CATECHIST_TABS;
  }

  if (isAdmin || isCoordinator) {
    tabs = [...tabs, { path: "/coordenador/rematriculas", icon: FileCheck2, label: "Rematrículas" }];
  }

  if (isCatequista && user?.monitorar_missas === false) {
    tabs = tabs.filter((tab) => tab.path !== "/missas");
  }

  // Escalonamento dinâmico: quanto mais abas, menor o ícone e o texto
  const tabCount = tabs.length;
  const iconSize =
    tabCount >= 7
      ? "h-4 w-4"
      : tabCount >= 6
      ? "h-5 w-5"
      : "h-6 w-6";
  const labelSize =
    tabCount >= 7
      ? "text-[9px] leading-tight"
      : tabCount >= 6
      ? "text-[10px] leading-tight"
      : "text-xs";
  const buttonPadding =
    tabCount >= 7
      ? "py-2 px-0.5"
      : tabCount >= 6
      ? "py-2 px-1"
      : "py-3 px-1";

  return (
    <nav ref={navRef} aria-label="Navegação principal" className="safe-bottom fixed bottom-0 left-0 right-0 z-50 border-t border-border/80 bg-card/95 shadow-[0_-12px_32px_-24px_hsl(var(--foreground)/0.35)] backdrop-blur-xl">
      <div
        className="mx-auto grid w-full max-w-6xl items-center px-1"
        style={{ gridTemplateColumns: `repeat(${tabCount}, minmax(0, 1fr))` }}
      >
        {tabs.map((tab) => {
          const active = location.pathname === tab.path;
          const isAdminTab = tab.path === "/admin";
          const isCoordTab = tab.path === "/coordenador";
          return (
            <button
              key={tab.path}
              aria-current={active ? "page" : undefined}
              onClick={() => navigate(tab.path)}
              className={cn(
                "interactive-lift relative min-w-0 flex flex-col items-center gap-0.5 rounded-xl",
                buttonPadding,
                labelSize,
                active
                  ? isAdminTab
                    ? "text-warning font-semibold"
                    : isCoordTab
                    ? "text-secondary-foreground font-semibold"
                    : "bg-secondary text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <tab.icon
                className={cn(
                  iconSize,
                  "shrink-0",
                  active && isAdminTab && "text-warning",
                  active && isCoordTab && "text-secondary-foreground",
                  active && !isAdminTab && !isCoordTab && "text-primary"
                )}
              />
              <span className="w-full truncate text-center">{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
