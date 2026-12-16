import React, { useState, useEffect, useCallback, Suspense, lazy, useContext } from 'react';
import { UserContext } from './contexts/UserContextInstance';
import PublicWebsite from './PublicWebsite';
import { LOGO_BASE64, LOGO14_BASE64 } from './utils/logoBase64';
const loginLogo = LOGO14_BASE64;
const dashboardLogo = LOGO_BASE64;
import { SyncToast } from './components/SyncToast';
import { OnlineStatusIndicator } from './components/OnlineStatusIndicator';
import { SyncStatusIndicator } from './components/SyncStatusIndicator';

function safeLazy<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T } | T>
) {
  return lazy(async () => {
    try {
      const module = await factory();
      return 'default' in module ? module : { default: module };
    } catch (error) {
      console.warn('⚡ [safeLazy] Módulo dinámico desactualizado. Auto-recuperando caché...', error);
      const reloadKey = 'chunk_reload_' + window.location.pathname;
      const count = parseInt(sessionStorage.getItem(reloadKey) || '0', 10);
      if (count < 2) {
        sessionStorage.setItem(reloadKey, String(count + 1));
        if ('caches' in window) {
          try {
            const names = await caches.keys();
            await Promise.all(names.map(name => caches.delete(name)));
          } catch {
            // Ignorar errores al vaciar cachés
          }
        }
        window.location.reload();
      }
      throw error;
    }
  });
}

const FinanceModule = safeLazy(() => import('./modules/FinanceModule').then(module => ({ default: module.FinanceModule })));
const QuotesModule = safeLazy(() => import('./modules/quotes/QuotesModule').then(module => ({ default: module.QuotesModule })));
const ProjectManagementModule = safeLazy(() => import('./modules/project_management/ProjectManagementModule'));
const JobSchedulingModule = safeLazy(() => import('./modules/job_scheduling/JobSchedulingModule').then(module => ({ default: module.JobSchedulingModule })));
const OperationalLogView = safeLazy(() => import('./modules/job_scheduling/OperationalLogView'));
const ExternalProductModule = safeLazy(() => import('./modules/external_products/ExternalProductModule').then(module => ({ default: module.ExternalProductModule })));
const WebAnalysisModule = safeLazy(() => import('./modules/web_analysis/WebAnalysisModule').then(module => ({ default: module.WebAnalysisModule })));
const HealthDashboard = safeLazy(() => import('./modules/admin/HealthDashboard'));
const VehiclesModule = safeLazy(() => import('./modules/vehicles/VehiclesModule'));
const AssignedToolsModule = safeLazy(() => import('./modules/inventario/assigned_tools/AssignedToolsModule').then(m => ({ default: m.AssignedToolsModule })));

import { User } from './utils/types';
import { can, isAdmin } from './utils/permissions';
import { MODULES_CONFIG } from './utils/permissionsConfig';
import { trackEvent } from './services/analyticsService';
import { AuthGuard } from './auth/AuthGuard';
import { NetworkStatusIndicator } from './components/NetworkStatusIndicator';
import { FiArrowLeft, FiFileText, FiHome, FiBox, FiGlobe, FiMenu, FiLogOut, FiEye, FiEyeOff, FiChevronDown, FiTruck, FiX } from "react-icons/fi";
import { GlobalSearch } from './components/GlobalSearch';
import { ActionButton, IconButton } from './design-system';
import { useNavigate, useLocation } from 'react-router-dom';
import { NotificationCenter } from "./modules/job_scheduling/components/NotificationCenter";
import { usePendingUploadsRecovery } from './modules/job_scheduling/hooks/usePendingUploadsRecovery';
import { auditService } from './services/auditService';
import { useModulePreloader } from './hooks/useModulePreloader';
import { useInitialSync } from './hooks/useInitialSync';
import { useOfflineQueueProcessor } from './hooks/useOfflineQueueProcessor';
import { localDB } from './core/offline/localDB';
import { OfflineStatusBar } from './core/offline/OfflineStatusBar';
import { localDocStore } from './core/offline/localDocStore';
import { syncEngine } from './core/offline/syncEngine';
import { offlineQueueEngine } from './core/offline/offlineQueueEngine';
import { requestNotificationPermission, onMessageListener, subscribeUserToPush } from './services/notificationService';

// ====== MODO SANDBOX (Solo para Phase 2 & 3) ======
if (typeof window !== 'undefined' && import.meta.env.DEV) {
  const sandboxNamespace = {
    offlineQueueEngine,
    localDocStore,
    syncEngine,
    cleanup: () => {
      console.log("Sandbox cleanup");
      delete (window as any).__SANDBOX_OFFLINE_TEST__;
    }
  };
  (window as any).__SANDBOX_OFFLINE_TEST__ = sandboxNamespace;
}
// ==================================================

const WelcomeDashboard = (_props: { currentUser?: unknown }) => (
  <div className="flex flex-col items-center justify-center min-h-full text-center p-6 md:p-8">
    <div className="w-24 h-24 md:w-32 md:h-32 bg-white rounded-full shadow-2xl flex items-center justify-center mb-6 md:mb-8 relative">
      <div className="absolute inset-0 rounded-full bg-blue-50 animate-ping opacity-20"></div>
      <img
        src={dashboardLogo}
        alt="Tentelcom"
        className="relative z-10 w-16 h-auto md:w-24 object-contain block opacity-100"
      />
    </div>
    <h1 className="text-2xl md:text-4xl lg:text-5xl font-black text-blue-950 uppercase tracking-tighter mb-4 leading-tight">
      PORTAL DE GESTIÓN CORPORATIVA
    </h1>
    <p className="text-sm md:text-lg text-slate-500 font-bold max-w-2xl mb-10 md:mb-12">
      Control y administración integral de operaciones, inventario y finanzas.
    </p>
  </div>
);

const MODULE_PATHS: Record<string, string> = {
  'home': '/',
  'cotizaciones': '/cotizaciones',
  'project_management': '/gestion-proyectos',
  'pre_analysis': '/evaluacion-proyectos',
  'job_scheduling': '/job-scheduling',
  'employees': '/colaboradores',
  'absences': '/ausencias',
  'payroll_corporate': '/planilla-corporativa',
  'stubs': '/colillas',
  'cashflow': '/movimientos',
  'project_analysis': '/analisis-proyectos',
  'billing': '/facturacion',
  'purchase_orders': '/ordenes-compra',
  'inventory_general': '/inventario-general',
  'inventory_movements': '/movimientos-stock',
  'material_reports': '/solicitudes-materiales',
  'material_report': '/reporte-materiales',
  'vehicle_warehouses': '/bodegas-vehiculares',
  'assigned_tools': '/herramientas-equipos-asignados',
  'external_products': '/productos-externos',
  'product_ingestion': '/ingestion-productos',
  'web_analysis': '/analisis-web',
  'health_dashboard': '/admin/health',
  'vehicles_logs': '/vehicles-logs',
  'vehicles_analysis': '/vehicles-analysis',
  'analisis_flota': '/analisis-flota',
  'analisis_costos': '/analisis-costos'
};

const PATH_TO_MODULE: Record<string, string> = Object.entries(MODULE_PATHS).reduce((acc, [mod, path]) => {
  acc[path] = mod === 'analisis_flota' ? 'vehicles_analysis' : mod;
  return acc;
}, {} as Record<string, string>);
PATH_TO_MODULE['/analisis-flota'] = 'vehicles_analysis';

const getModuleLabel = (modId: string): string => {
  const mapping: Record<string, string> = {
    'cotizaciones': 'Cotizaciones',
    'project_management': 'Gestión de Proyectos',
    'job_scheduling': 'Programación de Trabajos',
    'employees': 'Finanzas / RRHH',
    'absences': 'Finanzas / RRHH',
    'payroll_corporate': 'Finanzas / RRHH',
    'stubs': 'Finanzas / RRHH',
    'cashflow': 'Finanzas / RRHH',
    'project_analysis': 'Finanzas / RRHH',
    'billing': 'Finanzas / RRHH',
    'purchase_orders': 'Finanzas / RRHH',
    'vehicles_logs': 'Bitácora de Vehículos',
    'vehicles_analysis': 'Bitácora de Vehículos',
    'vehicles_analysis_detail': 'Bitácora de Vehículos',
    'analisis_costos': 'Bitácora de Vehículos',
    'inventory_general': 'Inventario',
    'inventory_movements': 'Inventario',
    'material_reports': 'Inventario',
    'material_report': 'Inventario',
    'vehicle_warehouses': 'Inventario',
    'assigned_tools': 'Inventario',
    'external_products': 'Productos Externos',
    'health_dashboard': 'Sistema'
  };
  return mapping[modId] || modId;
};

interface SidebarContentProps {
  currentUser: User | null | undefined;
  activeModule: {
    module: string;
    selectedId?: string;
    selectedKey?: string;
    jobId?: string;
    otCode?: string;
  };
  expandedMenus: string[];
  toggleMenu: (menuId: string) => void;
  setActiveModule: (moduleData: string | {
    module: string;
    selectedId?: string;
    selectedKey?: string;
    jobId?: string;
    otCode?: string;
    state?: any;
  }) => void;
  setMobileMenuOpen: (open: boolean) => void;
}

const SidebarContent = ({
  currentUser,
  activeModule,
  expandedMenus,
  toggleMenu,
  setActiveModule,
  setMobileMenuOpen
}: SidebarContentProps) => (
  <div className="px-6 space-y-3 py-6 custom-scrollbar text-left w-full h-full">

    {/* Cotizaciones Group */}
    {(can(currentUser, 'cotizaciones') || can(currentUser, 'gestion_proyectos') || can(currentUser, 'pre_analysis') || can(currentUser, 'trabajos')) && (
      <div>
        <ActionButton
          onClick={() => toggleMenu('cotizaciones')}
          className="w-full flex items-center justify-start px-0 py-2 -ml-4 rounded-xl text-slate-500 font-bold hover:bg-slate-50 hover:text-slate-700 transition-all border-none bg-transparent shadow-none min-h-0"
          variant="secondary"
          label={
            <div className="w-full flex items-center justify-start text-left">
              <div className="flex items-center gap-1">
                <FiFileText className="w-5" />
                <span className="text-xs uppercase tracking-wide whitespace-nowrap">Cotizaciones</span>
                <FiChevronDown className={`text-xs transition-transform ml-1 ${expandedMenus.includes('cotizaciones') ? 'rotate-180' : ''}`} />
              </div>
            </div>
          }
        />
        {expandedMenus.includes('cotizaciones') && (
          <div className="pl-0 mt-1 space-y-1">
            {[
              { id: 'cotizaciones', label: "Panel de cotizaciones", perm: 'cotizaciones' },
              { id: 'project_management', label: "Gestión de Proyectos", perm: 'gestion_proyectos' },
              { id: 'pre_analysis', label: MODULES_CONFIG.pre_analysis.label, perm: 'pre_analysis' },
            ]
              .filter(item => can(currentUser, item.perm))
              .map(item => (
                <ActionButton
                  key={item.id}
                  onClick={() => { setActiveModule(item.id); setMobileMenuOpen(false); }}
                  className={`w-full flex items-center justify-start text-left px-0 py-1.5 -ml-2 rounded-lg text-[11px] font-bold transition-all relative border-none bg-transparent shadow-none min-h-0 ${activeModule.module === item.id ? 'text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}
                  variant="secondary"
                  label={
                    <div className="flex items-center gap-2 min-w-0 md:whitespace-nowrap">
                      <div className="w-1.5 h-1.5 flex-shrink-0">
                        {activeModule.module === item.id && <span className="w-1.5 h-1.5 bg-blue-600 rounded-full block"></span>}
                      </div>
                      <span className="md:truncate text-left leading-tight py-1">{item.label}</span>
                    </div>
                  }
                />
              ))}
          </div>
        )}
      </div>
    )}

    {can(currentUser, 'trabajos') && (
      <div className="mt-2">
        <ActionButton
          onClick={() => { setActiveModule('job_scheduling'); setMobileMenuOpen(false); }}
          className={`w-full flex items-center justify-start px-0 py-2 -ml-4 rounded-xl font-bold transition-all border-none bg-transparent shadow-none min-h-0 ${activeModule.module === 'job_scheduling' ? 'text-blue-600 bg-slate-50' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'}`}
          variant="secondary"
          label={
            <div className="w-full flex items-center justify-start text-left">
              <div className="flex items-center gap-1">
                <FiFileText className="w-5" />
                <span className="text-xs uppercase tracking-wide whitespace-nowrap">{MODULES_CONFIG.trabajos.label}</span>
              </div>
            </div>
          }
        />
      </div>
    )}

    {can(currentUser, 'finanzas') && (
      <div>
        <ActionButton
          onClick={() => toggleMenu('finanzas')}
          className="w-full flex items-center justify-start px-0 py-2 -ml-4 rounded-xl text-slate-500 font-bold hover:bg-slate-50 hover:text-slate-700 transition-all border-none bg-transparent shadow-none min-h-0"
          variant="secondary"
          label={
            <div className="w-full flex items-center justify-start text-left">
              <div className="flex items-center gap-1">
                <FiHome className="w-5" />
                <span className="text-xs uppercase tracking-wide whitespace-nowrap">{MODULES_CONFIG.finanzas.label}</span>
                <FiChevronDown className={`text-xs transition-transform ml-1 ${expandedMenus.includes('finanzas') ? 'rotate-180' : ''}`} />
              </div>
            </div>
          }
        />
        {expandedMenus.includes('finanzas') && (
          <div className="pl-0 mt-1 space-y-1">
            {[
              { id: 'employees', label: MODULES_CONFIG.finanzas.submodules.empleados, perm: 'empleados' },
              { id: 'absences', label: MODULES_CONFIG.finanzas.submodules.ausencias, perm: 'ausencias' },
              { id: 'payroll_corporate', label: MODULES_CONFIG.finanzas.submodules.payroll, perm: 'payroll' },
              { id: 'stubs', label: MODULES_CONFIG.finanzas.submodules.comprobantes, perm: 'comprobantes' },
              { id: 'cashflow', label: MODULES_CONFIG.finanzas.submodules.movimientos, perm: 'movimientos' },
              { id: 'project_analysis', label: MODULES_CONFIG.finanzas.submodules.analisis, perm: 'analisis' },
              { id: 'billing', label: MODULES_CONFIG.finanzas.submodules.facturacion, perm: 'facturacion' },
              { id: 'purchase_orders', label: MODULES_CONFIG.finanzas.submodules.ordenes_compra, perm: 'ordenes_compra' },
            ]
              .filter(item => can(currentUser, `finanzas.${item.perm}`))
              .map(item => (
                <ActionButton
                  key={item.id}
                  onClick={() => { setActiveModule(item.id); setMobileMenuOpen(false); }}
                  className={`w-full flex items-center justify-start text-left px-0 py-1.5 -ml-2 rounded-lg text-[11px] font-bold transition-all relative border-none bg-transparent shadow-none min-h-0 ${activeModule.module === item.id ? 'text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}
                  variant="secondary"
                  label={
                    <div className="flex items-center gap-2 min-w-0 md:whitespace-nowrap">
                      <div className="w-1.5 h-1.5 flex-shrink-0">
                        {activeModule.module === item.id && <span className="w-1.5 h-1.5 bg-blue-600 rounded-full block"></span>}
                      </div>
                      <span className="md:truncate text-left leading-tight py-1">{item.label}</span>
                    </div>
                  }
                />
              ))}
          </div>
        )}
      </div>
    )}

    {/* Bitacora de Vehiculos Group */}
    {can(currentUser, 'bitacoraVehiculos') && (
      <div>
        <ActionButton
          onClick={() => toggleMenu('bitacoraVehiculos')}
          className="w-full flex items-center justify-start px-0 py-2 -ml-4 rounded-xl text-slate-500 font-bold hover:bg-slate-50 hover:text-slate-700 transition-all border-none bg-transparent shadow-none min-h-0"
          variant="secondary"
          label={
            <div className="w-full flex items-center justify-start text-left">
              <div className="flex items-center gap-1">
                <FiTruck className="w-5" />
                <span className="text-xs uppercase tracking-wide whitespace-nowrap">{MODULES_CONFIG.bitacoraVehiculos.label}</span>
                <FiChevronDown className={`text-xs transition-transform ml-1 ${expandedMenus.includes('bitacoraVehiculos') ? 'rotate-180' : ''}`} />
              </div>
            </div>
          }
        />
        {expandedMenus.includes('bitacoraVehiculos') && (
          <div className="pl-0 mt-1 space-y-1">
            {[
              { id: 'vehicles_logs', label: MODULES_CONFIG.bitacoraVehiculos.submodules.registros, perm: 'registros' },
              { id: 'vehicles_analysis', label: MODULES_CONFIG.bitacoraVehiculos.submodules.analisis, perm: 'analisis' },
            ]
              .filter(item => can(currentUser, `bitacoraVehiculos.${item.perm}`))
              .map(item => (
                <ActionButton
                  key={item.id}
                  onClick={() => { setActiveModule(item.id); setMobileMenuOpen(false); }}
                  className={`w-full flex items-center justify-start text-left px-0 py-1.5 -ml-2 rounded-lg text-[11px] font-bold transition-all relative border-none bg-transparent shadow-none min-h-0 ${activeModule.module === item.id ? 'text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}
                  variant="secondary"
                  label={
                    <div className="flex items-center gap-2 min-w-0 md:whitespace-nowrap">
                      <div className="w-1.5 h-1.5 flex-shrink-0">
                        {activeModule.module === item.id && <span className="w-1.5 h-1.5 bg-blue-600 rounded-full block"></span>}
                      </div>
                      <span className="md:truncate text-left leading-tight py-1">{item.label}</span>
                    </div>
                  }
                />
              ))}
          </div>
        )}
      </div>
    )}

    {can(currentUser, 'inventario') && (
      <div>
        <ActionButton
          onClick={() => toggleMenu('inventario')}
          className="w-full flex items-center justify-start px-0 py-2 -ml-4 rounded-xl text-slate-500 font-bold hover:bg-slate-50 hover:text-slate-700 transition-all border-none bg-transparent shadow-none min-h-0"
          variant="secondary"
          label={
            <div className="w-full flex items-center justify-start text-left">
              <div className="flex items-center gap-1">
                <FiBox className="w-5" />
                <span className="text-xs uppercase tracking-wide whitespace-nowrap">{MODULES_CONFIG.inventario.label}</span>
                <FiChevronDown className={`text-xs transition-transform ml-1 ${expandedMenus.includes('inventario') ? 'rotate-180' : ''}`} />
              </div>
            </div>
          }
        />
        {expandedMenus.includes('inventario') && (
          <div className="pl-0 mt-1 space-y-1">
            {[
              { id: 'inventory_general', label: 'Inventario General', perm: 'general' },
              { id: 'inventory_movements', label: 'Movimientos Stock', perm: 'movimientos' },
              { id: 'material_reports', label: 'Solicitudes', perm: 'solicitudes' },
              { id: 'material_report', label: 'Reporte de Materiales', perm: 'reportes' },
              { id: 'vehicle_warehouses', label: 'Bodegas Vehiculares', perm: 'bodegas_vehiculares' },
              { id: 'assigned_tools', label: 'Control de Asignaciones', perm: 'herramientas_asignadas' },
            ]
              .filter(item => can(currentUser, `inventario.${item.perm}`))
              .map(item => (
                <ActionButton
                  key={item.id}
                  onClick={() => { setActiveModule(item.id); setMobileMenuOpen(false); }}
                  className={`w-full flex items-center justify-start text-left px-0 py-1.5 -ml-2 rounded-lg text-[11px] font-bold transition-all relative border-none bg-transparent shadow-none min-h-0 ${activeModule.module === item.id ? 'text-blue-600' : 'text-slate-400 hover:text-slate-600'}`}
                  variant="secondary"
                  label={
                    <div className="flex items-center gap-2 min-w-0 md:whitespace-nowrap">
                      <div className="w-1.5 h-1.5 flex-shrink-0">
                        {activeModule.module === item.id && <span className="w-1.5 h-1.5 bg-blue-600 rounded-full block"></span>}
                      </div>
                      <span className="md:truncate text-left leading-tight py-1">{item.label}</span>
                    </div>
                  }
                />
              ))}
          </div>
        )}
      </div>
    )}

    {can(currentUser, 'external_products') && (
      <div className="mt-2">
        <ActionButton
          onClick={() => { setActiveModule('external_products'); setMobileMenuOpen(false); }}
          className={`w-full flex items-center justify-start px-0 py-2 -ml-4 rounded-xl font-bold transition-all border-none bg-transparent shadow-none min-h-0 ${activeModule.module === 'external_products' ? 'text-blue-600 bg-slate-50' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'}`}
          variant="secondary"
          label={
            <div className="w-full flex items-center justify-start text-left">
              <div className="flex items-center gap-1">
                <FiGlobe className="w-5" />
                <span className="text-xs uppercase tracking-wide whitespace-nowrap">Productos Externos</span>
              </div>
            </div>
          }
        />
      </div>
    )}

    {isAdmin(currentUser?.role) && (
      <div className="mt-2">
        <ActionButton
          onClick={() => { setActiveModule('health_dashboard'); setMobileMenuOpen(false); }}
          className={`w-full flex items-center justify-start px-0 py-2 -ml-4 rounded-xl font-bold transition-all border-none bg-transparent shadow-none min-h-0 ${activeModule.module === 'health_dashboard' ? 'text-blue-600 bg-slate-50' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'}`}
          variant="secondary"
          label={
            <div className="w-full flex items-center justify-start text-left">
              <div className="flex items-center gap-1">
                <FiHome className="w-5" />
                <span className="text-xs uppercase tracking-wide whitespace-nowrap">Sistema</span>
              </div>
            </div>
          }
        />
      </div>
    )}
  </div>
);

const getUserDisplayName = (user?: User | null) => {
  if (!user) return 'Usuario';
  if (user.name && user.name.trim()) return user.name.trim();
  if (user.email) return user.email.split('@')[0];
  return 'Usuario';
};

const getUserInitials = (user?: User | null) => {
  if (!user) return 'US';
  const name = user.name?.trim();
  if (name) {
    const parts = name.split(/\s+/);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return name.slice(0, 2).toUpperCase();
  }
  if (user.email) {
    const prefix = user.email.split('@')[0];
    return prefix.slice(0, 2).toUpperCase();
  }
  return 'US';
};

// ─────────────────────────────────────────────
// APP COMPONENT
// ─────────────────────────────────────────────
function App() {
 
  React.useEffect(() => {
    localDB.init();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(registrations => {
        registrations.forEach(reg => {
          if (reg.active?.scriptURL.includes('service-worker.js')) {
            reg.unregister();
          }
        });
      });
    }
  }, []);

  const context = useContext(UserContext);
  const navigate = useNavigate();
  const location = useLocation();

  const isAuthLoading = context?.isAuthLoading;
  const isAuthResolving = context?.isAuthResolving;
  const profileStatus = context?.profileStatus || 'unauthenticated';
  const profileError = context?.profileError || null;
  const retryProfileSync = context?.retryProfileSync;
  const isLoggedIn = context?.isLoggedIn;
  const login = context?.login;
  const loginError = context?.loginError;
  const setLoginError = context?.setLoginError;
  const currentUser = context?.currentUser;
  const logout = context?.logout;
  const authReady = context?.authReady || false;
  const isValidatedSession = authReady && profileStatus === 'validated_active' && !!isLoggedIn && !!currentUser && !!currentUser.active;

  // Hooks globales — solo se activan cuando auth y perfil están validados
  usePendingUploadsRecovery(isValidatedSession ? currentUser : null);
  useModulePreloader(isValidatedSession);
  useInitialSync({
    userId: isValidatedSession ? currentUser.id : null,
    userName: isValidatedSession ? (currentUser.name || null) : null,
    currentUser: isValidatedSession ? currentUser : null
  });
  useOfflineQueueProcessor(isValidatedSession);

  useEffect(() => {
    syncEngine.setAuthStatus(isValidatedSession, isValidatedSession ? currentUser : null);
    if (isValidatedSession) {
      import('firebase/auth').then(({ getAuth }) => {
        const u = getAuth().currentUser;
        if (u) {
          u.getIdToken().then(t => {
            fetch('/api/forensic-audit?token=' + t).then(r => r.json()).then(console.log).catch(console.error);
          });
        }
      });
    }
  }, [isValidatedSession, currentUser]);

  useEffect(() => {
    const userUid = currentUser?.uid;
    if (isLoggedIn && userUid) {
      let handle: number;
      if ('requestIdleCallback' in window) {
        handle = (window as any).requestIdleCallback(() => {
          if (typeof Notification === 'undefined') {
            subscribeUserToPush(userUid);
          } else if (Notification.permission === 'granted') {
            subscribeUserToPush(userUid);
          } else if (Notification.permission === 'default') {
            requestNotificationPermission();
          }
        }, { timeout: 5000 });
      } else {
        handle = window.setTimeout(() => {
          if (typeof Notification === 'undefined') {
            subscribeUserToPush(userUid);
          } else if (Notification.permission === 'granted') {
            subscribeUserToPush(userUid);
          } else {
            requestNotificationPermission();
          }
        }, 100);
      }
      const unsubscribe = onMessageListener((_payload) => {});
      return () => {
        if ('cancelIdleCallback' in window && handle) {
          (window as any).cancelIdleCallback(handle);
        } else if (handle) {
          clearTimeout(handle);
        }
        if (typeof unsubscribe === "function") unsubscribe();
      };
    }
  }, [isLoggedIn, currentUser?.uid]);

  useEffect(() => {
    if (!isLoggedIn || !currentUser) return;
    const params = new URLSearchParams(location.search);
    const notificationTrabajoId = params.get('trabajoId');
    const notificationComentarioId = params.get('comentarioId');
    const notificationParentCollection = params.get('parentCollection');
    const notificationParentId = params.get('parentId');
    const notificationTimelineId = params.get('timelineId');
    if (notificationTrabajoId) {
      navigate(`/bitacora/${notificationTrabajoId}`, {
        replace: true,
        state: {
          selectedId: notificationTrabajoId,
          parentId: notificationParentId || notificationTrabajoId,
          parentCollection: notificationParentCollection || 'trabajos',
          timelineId: notificationTimelineId || undefined,
          scrollToCommentId: notificationComentarioId
        }
      });
    }
  }, [isLoggedIn, currentUser, location.search, navigate]);

  // Fallback para notificaciones nativas cuando Android abre la app desde
  // segundo plano o completamente cerrada. notificationService guarda los
  // datos del toque antes de emitir el evento; aquí los consumimos después
  // de que autenticación y navegación estén listas.
  useEffect(() => {
    if (!isLoggedIn || !currentUser) return;

    const storageKey = 'tentelcom_pending_push_navigation';

    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;

      const pending = JSON.parse(raw) as {
        trabajoId?: string;
        comentarioId?: string;
        parentId?: string;
        parentCollection?: string;
        timelineId?: string;
        projectName?: string;
        projectNumber?: string;
        notificationId?: string;
      };

      const trabajoId = pending.trabajoId || pending.parentId || '';
      if (!trabajoId) {
        localStorage.removeItem(storageKey);
        return;
      }

      localStorage.removeItem(storageKey);

      navigate(`/bitacora/${trabajoId}`, {
        replace: true,
        state: {
          selectedId: trabajoId,
          parentId: pending.parentId || trabajoId,
          parentCollection: pending.parentCollection || 'trabajos',
          timelineId: pending.timelineId || undefined,
          scrollToCommentId: pending.comentarioId || undefined
        }
      });
    } catch (error) {
      console.error('[FCM] Error procesando navegación pendiente:', error);
      localStorage.removeItem(storageKey);
    }
  }, [isLoggedIn, currentUser, navigate]);

  useEffect(() => {
    const errorHandler = (msg: any, url: any, line: any, col: any, error: any) => {
      console.error("GLOBAL ERROR:", msg, "at", url, ":", line, col, error);
      return false;
    };
    const rejectionHandler = (event: PromiseRejectionEvent) => {
      console.error("🔥 [DIAGNOSTIC] UNHANDLED PROMISE REJECTION:", event.reason);
    };
    window.onerror = errorHandler;
    window.addEventListener('unhandledrejection', rejectionHandler);
    return () => {
      window.onerror = null;
      window.removeEventListener('unhandledrejection', rejectionHandler);
    };
  }, []);

  const [view, setView] = useState<'public' | 'login'>('public');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [showMobileUserMenu, setShowMobileUserMenu] = useState(false);
  const [activeModule, setActiveModuleState] = useState<{
    module: string;
    selectedId?: string;
    selectedKey?: string;
    jobId?: string;
    otCode?: string;
    state?: any;
  }>({ module: 'home' });
  const [openedModules, setOpenedModules] = useState<Set<string>>(new Set(['home']));
  const lastModuleRef = React.useRef<string | null>(null);
  const entryTimeRef = React.useRef<number>(Date.now());

  useEffect(() => {
    if (!currentUser?.uid || !isLoggedIn) {
      lastModuleRef.current = null;
      return;
    }

    const currentModule = activeModule.module;
    const currentLabel = getModuleLabel(currentModule);
    const lastLabel = lastModuleRef.current ? getModuleLabel(lastModuleRef.current) : null;

    if (currentLabel !== lastLabel) {
      // Calculate duration for previous module if it exists
      if (lastLabel && lastModuleRef.current !== 'home' && lastModuleRef.current !== null) {
        const durationSeconds = Math.floor((Date.now() - entryTimeRef.current) / 1000);
        auditService.logEvent({
          userId: currentUser.id,
          userName: currentUser.name,
          email: currentUser.email,
          role: currentUser.role,
          action: 'module_permanence',
          module: lastLabel,
          route: location.pathname,
          durationSeconds
        });
      }

      // Log new entry
      if (currentModule !== 'home') {
        auditService.logEvent({
          userId: currentUser.id,
          userName: currentUser.name,
          email: currentUser.email,
          role: currentUser.role,
          action: 'ingreso_modulo',
          module: currentLabel,
          route: location.pathname
        });
      }
      
      lastModuleRef.current = currentModule;
      entryTimeRef.current = Date.now();
    }
  }, [activeModule.module, currentUser?.uid, isLoggedIn, location.pathname]);

  useEffect(() => {
    const handleUnload = () => {
      if (currentUser && isLoggedIn) {
        const currentLabel = getModuleLabel(activeModule.module);
        
        // Log final permanence on close
        const durationSeconds = Math.floor((Date.now() - entryTimeRef.current) / 1000);
        if (activeModule.module !== 'home') {
          auditService.logEvent({
            userId: currentUser.id,
            userName: currentUser.name,
            email: currentUser.email,
            role: currentUser.role,
            action: 'module_permanence',
            module: currentLabel,
            route: location.pathname,
            durationSeconds
          });
        }

        // Audit system closed
        auditService.logEvent({
          userId: currentUser.id,
          userName: currentUser.name,
          email: currentUser.email,
          role: currentUser.role,
          action: 'session_closed',
          module: currentLabel,
          route: location.pathname
        });
      }
    };

    window.addEventListener('beforeunload', handleUnload);
    return () => window.removeEventListener('beforeunload', handleUnload);
  }, [currentUser, isLoggedIn, activeModule.module, location.pathname]);

  useEffect(() => {
    if (activeModule.module) {
      setOpenedModules(prev => {
        if (prev.has(activeModule.module)) return prev;
        const next = new Set(prev);
        next.add(activeModule.module);
        return next;
      });
    }
  }, [activeModule.module]);

  const isClearingSelectedIdRef = React.useRef(false);

  useEffect(() => {
    const path = location.pathname;
    let moduleFromPath = PATH_TO_MODULE[path];
    let routeSelectedId = location.state?.selectedId;

    if (path.startsWith('/analisis-flota/unidad/')) {
      const parts = path.split('/').filter(Boolean);
      try {
        routeSelectedId = parts.length > 2 ? decodeURIComponent(parts[2]) : undefined;
      } catch {
        routeSelectedId = parts.length > 2 ? parts[2] : undefined;
      }
      if (parts.length > 3 && parts[3] === 'costos') {
        moduleFromPath = 'analisis_costos';
      } else {
        moduleFromPath = 'vehicles_analysis_detail';
      }
    }

    if (path.startsWith('/bitacora/')) {
      moduleFromPath = 'operational_log';
      const parts = path.split('/').filter(Boolean);
      routeSelectedId = parts.length > 1 ? parts[1] : undefined;
    }

    if (isClearingSelectedIdRef.current) {
      if (!location.state?.selectedId && !path.startsWith('/analisis-flota/unidad/') && !path.startsWith('/bitacora/')) {
        isClearingSelectedIdRef.current = false;
      } else {
        routeSelectedId = undefined;
      }
    }

    trackEvent('page_visit', { path: path, module: moduleFromPath || 'unknown' });

    const stateKeysMatch = JSON.stringify(activeModule.state) === JSON.stringify(location.state);

    if (moduleFromPath && (
      activeModule.module !== moduleFromPath ||
      activeModule.selectedId !== routeSelectedId ||
      !stateKeysMatch
    )) {
      setActiveModuleState({
        module: moduleFromPath,
        selectedId: routeSelectedId,
        selectedKey: location.state?.selectedKey,
        jobId: location.state?.jobId,
        otCode: location.state?.otCode,
        state: location.state || undefined
      });
    }
  }, [location.pathname, location.state, activeModule.module, activeModule.selectedId, activeModule.state]);

  const setActiveModule = (moduleData: string | {
    module: string;
    selectedId?: string;
    selectedKey?: string;
    jobId?: string;
    otCode?: string;
    state?: any;
  }) => {
    isClearingSelectedIdRef.current = false;
    const moduleObj = typeof moduleData === 'string' ? { module: moduleData } : moduleData;
    let path = MODULE_PATHS[moduleObj.module] || `/${moduleObj.module.replace(/_/g, '-')}`;

    if (moduleObj.module === 'vehicles_analysis_detail' && moduleObj.selectedId) {
      path = `/analisis-flota/unidad/${moduleObj.selectedId}`;
    }
    if (moduleObj.module === 'analisis_costos' && moduleObj.selectedId) {
      path = `/analisis-flota/unidad/${moduleObj.selectedId}/costos`;
    }
    if (moduleObj.module === 'operational_log' && moduleObj.selectedId) {
      path = `/bitacora/${moduleObj.selectedId}`;
    }

    React.startTransition(() => {
      navigate(path, {
        state: {
          ...moduleObj.state,
          selectedId: moduleObj.selectedId,
          selectedKey: moduleObj.selectedKey,
          jobId: moduleObj.jobId,
          otCode: moduleObj.otCode
        }
      });
    });
  };

  const clearSelectedId = useCallback(() => {
    isClearingSelectedIdRef.current = true;
    setActiveModuleState(prev => ({
      ...prev,
      selectedId: undefined,
      selectedKey: undefined,
      jobId: undefined,
      otCode: undefined,
      state: undefined
    }));
    let targetPath = location.pathname;
    if (targetPath.startsWith('/analisis-flota/unidad/')) {
      targetPath = '/analisis-flota';
    } else if (targetPath.startsWith('/bitacora/')) {
      targetPath = '/bitacora';
    }
    navigate(targetPath, { replace: true, state: {} });
  }, [location.pathname, navigate]);

  const [expandedMenus, setExpandedMenus] = useState<string[]>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');

  useEffect(() => {
    if (isLoggedIn && currentUser && 'Notification' in window && Notification.permission === 'granted') {
      const shown = localStorage.getItem('telecom-battery-tip-shown');
      if (!shown) {
        const timer = setTimeout(() => {
          setSyncMessage("💡 Tip: Para notificaciones instantáneas en Android, ve a Ajustes → Apps → Chrome → Batería → Sin restricciones");
          localStorage.setItem('telecom-battery-tip-shown', 'true');
          setTimeout(() => setSyncMessage(''), 10000);
        }, 8000);
        return () => clearTimeout(timer);
      }
    }
  }, [isLoggedIn, currentUser]);

  useEffect(() => {
    if (!isLoggedIn) {
      setExpandedMenus([]);
    }
  }, [isLoggedIn]);

  if (!context) {
    return <div>Error: UserContext not found</div>;
  }

  const handleAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoggingIn(true);
    await trackEvent('login_attempt', { email: loginEmail });
    try {
      const result = await login!(loginEmail, loginPassword);
      if (result.success) {
        await trackEvent('login_success', { email: loginEmail });
        setActiveModule('home');
      } else {
        await trackEvent('login_failed', {
          email: loginEmail,
          error: result.error || 'Authentication or profile check failed',
          code: result.code || 'unknown'
        });
      }
    } catch (error) {
      await trackEvent('login_failed', { email: loginEmail, error: error instanceof Error ? error.message : 'Unknown' });
      console.error("Login failed", error);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    if (logout) {
      setLoginEmail('');
      setLoginPassword('');
      setLoginError?.(null);
      setActiveModule('home');
      await logout();
    }
  };

  const toggleMenu = (menuId: string) => {
    setExpandedMenus(prev =>
      prev.includes(menuId)
        ? prev.filter(id => id !== menuId)
        : [...prev, menuId]
    );
  };

  // ── FASE 1: Carga inicial del sistema ──
  if (isAuthLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mb-4"></div>
        <p className="text-slate-500 font-bold animate-pulse">Iniciando sistema...</p>
      </div>
    );
  }

  // ── FASE 2: Sesión de Firebase Auth autenticada — recuperando y validando perfil real ──
  if (isAuthResolving || profileStatus === 'resolving') {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mb-4"></div>
        <p className="text-slate-500 font-bold animate-pulse">Verificando sesión y perfil...</p>
      </div>
    );
  }

  // ── FASE 2.5: Error temporal de conexión recuperando perfil (mantiene Auth activo sin expulsión) ──
  if (profileStatus === 'transient_error') {
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
        <div className="bg-white w-full max-w-[380px] rounded-[32px] shadow-2xl overflow-hidden p-8 text-center space-y-5">
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4">
            <h2 className="text-sm font-black text-amber-900 uppercase tracking-tight mb-1">
              Verificación de perfil en espera
            </h2>
            <p className="text-xs text-amber-800 font-semibold leading-relaxed">
              {profileError || 'Tu sesión está autenticada, pero no se pudo conectar con el servidor para verificar tu perfil.'}
            </p>
          </div>
          <div className="space-y-2.5">
            <ActionButton
              type="button"
              label="Reintentar verificación"
              onClick={() => retryProfileSync?.()}
              fullWidth={true}
            />
            <ActionButton
              type="button"
              variant="secondary"
              label="Cerrar sesión"
              onClick={handleLogout}
              fullWidth={true}
            />
          </div>
        </div>
      </div>
    );
  }

  // ── FASE 3: Sin sesión validada — mostrar login o sitio público ──
  if (!isLoggedIn || profileStatus !== 'validated_active' || !authReady || !currentUser || !currentUser.active) {
    const hasRejectionMessage = !!loginError || profileStatus === 'disabled' || profileStatus === 'not_found';
    if (view === 'public' && !hasRejectionMessage) {
      return <PublicWebsite onEnterPortal={() => setView('login')} />;
    }
    return (
      <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
        <div className="bg-white w-full max-w-[360px] rounded-[32px] shadow-2xl overflow-hidden relative">
          <IconButton
            icon={<FiArrowLeft className="text-xs" />}
            onClick={() => {
              setLoginError?.(null);
              setView('public');
            }}
            className="absolute top-4 left-4 z-10"
          />
          <div className="bg-blue-900 pt-10 pb-8 px-6 text-center text-white flex flex-col items-center">
            <img src={loginLogo} alt="Logo Corporativo" className="h-10 w-auto mb-3" />
            <div>
              <h1 className="text-xl font-black tracking-tighter uppercase mb-1">Tentelcom</h1>
              <p className="text-[10px] text-blue-200 font-bold uppercase tracking-widest">Acceso Corporativo</p>
            </div>
          </div>
          <form onSubmit={handleAuth} className="p-8 space-y-5">
            <div>
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5 ml-1">Correo electrónico</label>
              <input
                type="text"
                autoComplete="username"
                value={loginEmail}
                onChange={e => {
                  setLoginEmail(e.target.value);
                  if (loginError) setLoginError?.(null);
                }}
                placeholder="Usuario o correo electrónico"
                className="w-full px-4 py-3.5 rounded-2xl bg-slate-50 border border-slate-200 outline-none focus:ring-4 focus:ring-blue-100 font-bold text-xs text-blue-950 placeholder:text-slate-400 transition-all disabled:bg-slate-100"
                required
                disabled={isLoggingIn}
              />
            </div>
            <div>
              <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5 ml-1">Contraseña</label>
              <div className="relative">
                <input
                  type={showLoginPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={loginPassword}
                  onChange={e => {
                    setLoginPassword(e.target.value);
                    if (loginError) setLoginError?.(null);
                  }}
                  placeholder="Contraseña"
                  className="w-full px-4 py-3.5 rounded-2xl bg-slate-50 border border-slate-200 outline-none focus:ring-4 focus:ring-blue-100 font-bold text-xs text-blue-950 placeholder:text-slate-400 transition-all disabled:bg-slate-100"
                  required
                  disabled={isLoggingIn}
                />
                <IconButton
                  icon={showLoginPassword ? <FiEyeOff className="text-sm" /> : <FiEye className="text-sm" />}
                  onClick={() => setShowLoginPassword(!showLoginPassword)}
                  className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-blue-600 transition-colors"
                />
              </div>
            </div>
            {loginError && (
              <div className="text-red-600 text-[10px] font-bold text-center bg-red-50 p-3 rounded-2xl border border-red-100 animate-pulse">
                {loginError}
              </div>
            )}
            <ActionButton
              type="submit"
              label={isLoggingIn ? 'Verificando...' : 'Iniciar sesión'}
              disabled={isLoggingIn}
              fullWidth={true}
              className="mt-2"
            />
          </form>
          <div className="text-center px-8 pb-8">
            <p className="text-[9px] text-slate-300 font-bold">© {new Date().getFullYear()} TENTELCOM DEL OESTE S.A.</p>
          </div>
        </div>
      </div>
    );
  }

  const checkAccess = (module: string): boolean => {
    if (module === 'home') return true;
    if (module === 'health_dashboard') return isAdmin(currentUser?.role);
    if (module === 'operational_log') {
      return !!currentUser?.canUseOperationalLog ||
        isAdmin(currentUser?.role) ||
        can(currentUser || null, 'bitacoraVehiculos.registros') ||
        can(currentUser || null, 'trabajos');
    }
    const permissionMapping: Record<string, string> = {
      'cotizaciones': 'cotizaciones',
      'project_management': 'gestion_proyectos',
      'pre_analysis': 'pre_analysis',
      'job_scheduling': 'trabajos',
      'web_analysis': 'web_analysis',
      'external_products': 'external_products',
      'vehicles_logs': 'bitacoraVehiculos.registros',
      'vehicles_analysis': 'bitacoraVehiculos.analisis',
      'vehicles_analysis_detail': 'bitacoraVehiculos.analisis',
      'analisis_costos': 'bitacoraVehiculos.analisis',
      'employees': 'finanzas.empleados',
      'absences': 'finanzas.ausencias',
      'payroll_corporate': 'finanzas.payroll',
      'stubs': 'finanzas.comprobantes',
      'cashflow': 'finanzas.movimientos',
      'project_analysis': 'finanzas.analisis',
      'billing': 'finanzas.facturacion',
      'purchase_orders': 'finanzas.ordenes_compra',
      'inventory_general': 'inventario.general',
      'inventory_movements': 'inventario.movimientos',
      'material_reports': 'inventario.solicitudes',
      'material_report': 'inventario.reportes',
      'vehicle_warehouses': 'inventario.bodegas_vehiculares',
      'assigned_tools': 'inventario.herramientas_asignadas'
    };
    const perm = permissionMapping[module];
    if (perm) return can(currentUser || null, perm);
    if (import.meta.env.DEV) console.warn('[checkAccess] Módulo no mapeado:', module);
    return false;
  };

  // ── FASE 4: Sesión activa — renderizar app completa ──
  return (
    <AuthGuard>
      <OfflineStatusBar />
      <SyncToast message={syncMessage} />
      <OnlineStatusIndicator />
      <NetworkStatusIndicator />
      <div className="flex h-screen bg-slate-50 font-sans text-slate-900 overflow-hidden">

        {mobileMenuOpen && (
          <div
            className="fixed inset-0 bg-blue-950/80 z-40 md:hidden"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}

        {/* Sidebar móvil */}
        <aside className={`fixed top-0 left-0 bottom-0 w-64 bg-white z-50 transform transition-transform duration-300 md:hidden ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'} flex flex-col`}>
          <div
            className="h-16 bg-blue-900 flex items-center justify-center cursor-pointer shadow-md z-30 flex-none"
            onClick={() => { setActiveModule('home'); setMobileMenuOpen(false); }}
          >
            <h1 className="text-2xl font-black text-white tracking-tighter uppercase">TENTELCOM</h1>
          </div>
          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            <SidebarContent
              currentUser={currentUser}
              activeModule={activeModule}
              expandedMenus={expandedMenus}
              toggleMenu={toggleMenu}
              setActiveModule={setActiveModule}
              setMobileMenuOpen={setMobileMenuOpen}
            />
          </div>
        </aside>

        {/* Sidebar desktop */}
        <aside className="w-64 bg-white border-r border-slate-200 flex-none hidden md:flex flex-col z-20 h-screen">
          <div
            className="h-16 bg-blue-900 flex items-center justify-center cursor-pointer shadow-md z-30 flex-none"
            onClick={() => setActiveModule('home')}
          >
            <h1 className="text-2xl font-black text-white tracking-tighter uppercase">TENTELCOM</h1>
          </div>
          <div className="flex-1 overflow-y-auto overflow-x-hidden">
            <SidebarContent
              currentUser={currentUser}
              activeModule={activeModule}
              expandedMenus={expandedMenus}
              toggleMenu={toggleMenu}
              setActiveModule={setActiveModule}
              setMobileMenuOpen={setMobileMenuOpen}
            />
          </div>
        </aside>

        {/* Contenido principal */}
        <div className="flex-1 flex flex-col min-w-0 h-full">
          <header className="bg-blue-900 text-white h-16 grid grid-cols-[auto_1fr_auto] items-center px-4 md:px-5 shadow-md z-30 flex-none sticky top-0">
            <div className="flex items-center min-w-[40px]">
              <div className="md:hidden">
                <IconButton
                  icon={<FiMenu />}
                  onClick={() => setMobileMenuOpen(true)}
                  className="text-white text-xl"
                />
              </div>
            </div>
            <div className="flex justify-start items-center pl-1 md:pl-5 px-1 min-w-0">
              <div className="hidden md:flex w-full max-w-[360px]">
                {currentUser && <GlobalSearch currentUser={currentUser} setActiveModule={setActiveModule} />}
              </div>

              {/* MÓVIL: Identificación de Usuario */}
              {currentUser && (() => {
                const photoUrl = (currentUser as any)?.photoURL || (currentUser as any)?.avatar || (currentUser as any)?.photo || null;
                const displayName = getUserDisplayName(currentUser);
                const initials = getUserInitials(currentUser);
                return (
                  <div className="flex md:hidden items-center min-w-0">
                    <button
                      onClick={() => setShowMobileUserMenu(!showMobileUserMenu)}
                      className="flex items-center gap-1.5 min-w-0 max-w-[170px] xs:max-w-[210px] sm:max-w-[280px] bg-blue-950/40 hover:bg-blue-800/80 active:bg-blue-800 px-2 py-1 rounded-xl border border-blue-700/50 cursor-pointer transition-all select-none text-left"
                      title={displayName}
                    >
                      {photoUrl ? (
                        <img
                          src={photoUrl}
                          alt={displayName}
                          className="w-7 h-7 rounded-full object-cover border border-blue-400/40 flex-shrink-0"
                        />
                      ) : (
                        <div className="w-7 h-7 rounded-full bg-blue-800 text-blue-100 font-extrabold flex items-center justify-center text-[10px] tracking-tight border border-blue-600/60 flex-shrink-0 shadow-xs uppercase">
                          {initials}
                        </div>
                      )}
                      <div className="flex flex-col min-w-0 leading-tight">
                        <span className="text-[11px] font-bold text-white truncate whitespace-nowrap">
                          {displayName}
                        </span>
                        {currentUser.role && (
                          <span className="text-[8px] font-semibold text-blue-200/90 uppercase tracking-wider truncate">
                            {currentUser.role}
                          </span>
                        )}
                      </div>
                    </button>
                  </div>
                );
              })()}
            </div>
            <div className="flex items-center gap-[6px] md:gap-[10px] justify-end min-w-0 md:min-w-[220px]">
              {currentUser && <SyncStatusIndicator />}
              {currentUser && <NotificationCenter setActiveModule={setActiveModule} />}
              <span className="hidden md:inline-block text-[11px] text-slate-300 font-bold whitespace-nowrap truncate text-right max-w-[100px] md:max-w-[200px]">
                {currentUser?.email?.split('@')[0]}
              </span>
              <IconButton
                icon={<FiLogOut className="text-xs md:text-sm" />}
                onClick={handleLogout}
                className="hidden md:flex w-8 h-8 rounded-lg bg-blue-800 items-center justify-center hover:bg-blue-700 transition-all text-blue-200 hover:text-white flex-shrink-0"
                title="Cerrar Sesión"
              />
            </div>
          </header>

          {/* Popover / Menú de perfil de usuario en versión móvil */}
          {showMobileUserMenu && currentUser && (() => {
            const photoUrl = (currentUser as any)?.photoURL || (currentUser as any)?.avatar || (currentUser as any)?.photo || null;
            const displayName = getUserDisplayName(currentUser);
            const initials = getUserInitials(currentUser);
            return (
              <>
                <div
                  className="fixed inset-0 z-40 bg-slate-950/40 backdrop-blur-xs md:hidden"
                  onClick={() => setShowMobileUserMenu(false)}
                />
                <div className="fixed top-16 left-3 right-3 z-50 md:hidden bg-white rounded-2xl p-4 shadow-2xl border border-slate-200/90 animate-in fade-in slide-in-from-top-2 duration-200">
                  <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                    <div className="flex items-center gap-3 min-w-0">
                      {photoUrl ? (
                        <img
                          src={photoUrl}
                          alt={displayName}
                          className="w-10 h-10 rounded-full object-cover border border-blue-200 flex-shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-blue-900 text-white font-extrabold flex items-center justify-center text-xs tracking-tight flex-shrink-0 shadow-xs uppercase">
                          {initials}
                        </div>
                      )}
                      <div className="flex flex-col min-w-0">
                        <span className="text-sm font-black text-slate-900 truncate">
                          {displayName}
                        </span>
                        <span className="text-xs text-slate-500 truncate font-medium">
                          {currentUser.email}
                        </span>
                        {currentUser.role && (
                          <span className="inline-block self-start mt-1 px-2 py-0.5 bg-blue-50 text-blue-700 text-[10px] font-extrabold uppercase rounded-md tracking-wider">
                            {currentUser.role}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      onClick={() => setShowMobileUserMenu(false)}
                      className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg bg-slate-100 hover:bg-slate-200 transition-colors"
                    >
                      <FiX className="text-lg" />
                    </button>
                  </div>

                  <div className="pt-3 flex justify-end gap-2">
                    <button
                      onClick={() => {
                        setShowMobileUserMenu(false);
                        handleLogout();
                      }}
                      className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-red-50 hover:bg-red-100 text-red-600 font-bold text-xs rounded-xl border border-red-200/80 transition-colors active:scale-98"
                    >
                      <FiLogOut className="text-sm" />
                      Cerrar Sesión
                    </button>
                  </div>
                </div>
              </>
            );
          })()}

          {/* ── MÓDULOS: solo se montan cuando authReady=true y perfil validado ── */}
          <main className="flex-1 overflow-y-auto relative bg-slate-50 px-2 py-6 md:px-5 custom-scrollbar">
            {!authReady || profileStatus !== 'validated_active' ? (
              <div className="flex h-full items-center justify-center">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600 mb-4"></div>
                <p className="text-slate-500 font-bold animate-pulse ml-3">Cargando módulos...</p>
              </div>
            ) : (
              <Suspense fallback={
                <div className="absolute inset-x-0 top-0 h-1 bg-blue-600/20 overflow-hidden z-50">
                  <div className="h-full bg-blue-600 animate-progress w-full"></div>
                </div>
              }>
                {activeModule.module === 'home' && (
                  <WelcomeDashboard currentUser={currentUser} />
                )}

                {activeModule.module === 'cotizaciones' && (
                  checkAccess('cotizaciones')
                    ? <QuotesModule currentUser={currentUser!} selectedId={activeModule.selectedId} selectedKey={activeModule.selectedKey} onClearSelectedId={clearSelectedId} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'project_management' && (
                  checkAccess('project_management')
                    ? <ProjectManagementModule currentUser={currentUser!} selectedId={activeModule.selectedId} onClearSelectedId={clearSelectedId} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'job_scheduling' && (
                  checkAccess('job_scheduling')
                    ? <JobSchedulingModule onSetActiveModule={setActiveModule} currentUser={currentUser} selectedId={activeModule.selectedId} selectedKey={activeModule.selectedKey} onClearSelectedId={clearSelectedId} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'external_products' && (
                  checkAccess('external_products')
                    ? <ExternalProductModule />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'web_analysis' && (
                  checkAccess('web_analysis')
                    ? <WebAnalysisModule currentUser={currentUser!} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'health_dashboard' && (
                  checkAccess('health_dashboard')
                    ? <HealthDashboard />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'vehicles_logs' && (
                  checkAccess('vehicles_logs')
                    ? <VehiclesModule currentUser={currentUser!} activeView="registros" selectedId={activeModule.selectedId} onSetActiveModule={setActiveModule} onClearSelectedId={clearSelectedId} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'vehicles_analysis' && (
                  checkAccess('vehicles_analysis')
                    ? <VehiclesModule currentUser={currentUser!} activeView="analisis" onSetActiveModule={setActiveModule} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'vehicles_analysis_detail' && (
                  checkAccess('vehicles_analysis_detail')
                    ? <VehiclesModule currentUser={currentUser!} activeView="analisis_detalle" selectedId={activeModule.selectedId} onSetActiveModule={setActiveModule} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'analisis_costos' && (
                  checkAccess('analisis_costos')
                    ? <VehiclesModule currentUser={currentUser!} activeView="analisis_costos" selectedId={activeModule.selectedId} onSetActiveModule={setActiveModule} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {activeModule.module === 'operational_log' && (
                  <div className="fixed inset-0 z-50 bg-white overflow-hidden">
                    {checkAccess('operational_log')
                      ? (
                        <OperationalLogView
                          trabajoId={activeModule.selectedId!}
                          parentId={activeModule.state?.parentId || activeModule.selectedId}
                          parentCollection={activeModule.state?.parentCollection || "trabajos"}
                          onBack={() => setActiveModule('job_scheduling')}
                          onSetActiveModule={setActiveModule} // Added for navigation
                          currentUser={currentUser}
                          navigationState={activeModule.state}
                        />
                      )
                      : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                    }
                  </div>
                )}

                {activeModule.module === 'assigned_tools' && (
                  checkAccess('assigned_tools')
                    ? <AssignedToolsModule currentUser={currentUser!} />
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

                {!['home', 'health_dashboard', 'operational_log', 'cotizaciones', 'project_management', 'job_scheduling', 'external_products', 'web_analysis', 'vehicles_logs', 'vehicles_analysis', 'vehicles_analysis_detail', 'analisis_costos', 'assigned_tools'].includes(activeModule.module) && (
                  checkAccess(activeModule.module)
                    ? (
                      <FinanceModule
                        currentUser={currentUser!}
                        activeView={activeModule.module}
                        selectedId={activeModule.selectedId}
                        selectedKey={activeModule.selectedKey}
                        jobId={activeModule.jobId}
                        otCode={activeModule.otCode}
                        onClearSelectedId={clearSelectedId}
                        onSetActiveModule={setActiveModule}
                      />
                    )
                    : <div className="flex h-full items-center justify-center"><p className="text-slate-400 font-bold">Acceso Restringido</p></div>
                )}

              </Suspense>
            )}
          </main>
        </div>
      </div>
    </AuthGuard>
  );
}

export default App;