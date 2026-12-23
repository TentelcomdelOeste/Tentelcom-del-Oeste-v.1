import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { User } from "../../utils/types";
import {
  ActionButton,
  SearchInput,
  useConfirm,
  DataTable,
  TableColumn,
  Select,
} from "../../design-system";
import { startOfWeek, endOfWeek, format } from "date-fns";
import { ActionButtons } from "../../components/ui/ActionButtons";
import { ModulePage } from "../../components/ui/ModulePage";
import { ModuleToolbar } from "../../components/ui/ModuleToolbar";
import { FiRefreshCcw, FiInfo, FiArrowRight } from "react-icons/fi";
import {
  VehicleLog,
  extraerUnidad,
  extraerPlaca,
  evaluateVehicleInspectionAlerts,
  getUnitCode,
} from "../../types/vehicle.types";
import { normalizeDateToCanonical, reconcileUnlinkedMaintenanceExpenses } from "./controlVehicularService";
import { db } from "../../firebase";
import { useAuth } from "../../hooks/useAuth";
import {
  collection,
  query,
  onSnapshot,
  getDocs,
  where,
  limit,
  orderBy,
} from "firebase/firestore";
import { isAdmin, hasPermission } from "../../utils/permissions";
import { VehicleLogModal } from "./VehicleLogModal";
import SharedTimeline from "../core/SharedTimeline/SharedTimelineView";
import { useLocalCollection } from "../../hooks/useLocalCollection";
import { VehicleExpense } from "../../types/vehicle.types";
import { globalSearchEngine, vehicleLogSearchPlugin } from '../../core/search';


import { generateVehicleLogPDF, exportVehicleLogsListPDF, exportVehicleLogsListExcel } from "../../utils/export/vehicleLogPdf";
import { VehicleLogCard } from "./components/VehicleLogCard";
import { InspectionAlertsModal } from "./components/InspectionAlertsModal";
import { localDocStore } from "../../core/offline/localDocStore";
import { deleteVersionedDocOffline } from "../../core/versionControl";
import { ControlVehicularModule } from "./components/ControlVehicularModule";
import {
  getVehiclesCatalog,
  subscribeVehicleDocuments,
  subscribeVehicleMaintenances,
  calculateControlAlerts
} from "./controlVehicularService";
import { VehicleDocument, VehicleMaintenance, Vehicle } from "../../types/vehicle.types";

const SECTION_OPTIONS = [
  { value: "registros", label: "REGISTROS DE BITÁCORA" },
  { value: "control_vehicular", label: "CONTROL VEHICULAR" }
];

const MONTH_NAMES = [
  { value: "1", label: "Enero" },
  { value: "2", label: "Febrero" },
  { value: "3", label: "Marzo" },
  { value: "4", label: "Abril" },
  { value: "5", label: "Mayo" },
  { value: "6", label: "Junio" },
  { value: "7", label: "Julio" },
  { value: "8", label: "Agosto" },
  { value: "9", label: "Septiembre" },
  { value: "10", label: "Octubre" },
  { value: "11", label: "Noviembre" },
  { value: "12", label: "Diciembre" },
];

interface VehicleLogsProps {
  currentUser: User;
  onSetActiveModule?: (module: any) => void;
  selectedId?: string; // Added for external navigation
  onClearSelectedId?: () => void;
}

type PopoverController = {
  stateRef: React.MutableRefObject<{ activeId: string | null; hoveredId: string | null }>;
  listenersRef: React.MutableRefObject<Set<() => void>>;
  notify: () => void;
};

interface GastosCellProps {
  total: number;
  breakdown: any[];
  isOpen: boolean;
  onToggle: () => void;
  onHover: (hover: boolean) => void;
  onAnalysisClick: () => void;
}

const GastosCell = React.memo(function GastosCell({
  total,
  breakdown,
  isOpen,
  onToggle,
  onHover,
  onAnalysisClick
}: GastosCellProps) {
  const triggerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const hoverTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    placement: 'top' | 'bottom';
    isVisible: boolean;
  }>({
    top: 0,
    left: 0,
    placement: 'bottom',
    isVisible: false
  });

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const triggerRect = triggerRef.current.getBoundingClientRect();

    if (triggerRect.width === 0 && triggerRect.height === 0) {
      setCoords(prev => ({ ...prev, isVisible: false }));
      return;
    }

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    if (
      triggerRect.bottom < 0 ||
      triggerRect.top > viewportHeight ||
      triggerRect.right < 0 ||
      triggerRect.left > viewportWidth
    ) {
      setCoords(prev => ({ ...prev, isVisible: false }));
      return;
    }

    const popoverEl = popoverRef.current;
    const popoverWidth = popoverEl ? popoverEl.offsetWidth : 256;
    const popoverHeight = popoverEl ? popoverEl.offsetHeight : 160;

    const offsetGap = 6;
    const padding = 12;

    const spaceBelow = viewportHeight - triggerRect.bottom;
    const spaceAbove = triggerRect.top;

    let placement: 'top' | 'bottom' = 'bottom';
    let top = 0;

    if (spaceBelow >= popoverHeight + offsetGap || spaceBelow >= spaceAbove) {
      placement = 'bottom';
      top = triggerRect.bottom + offsetGap;
      if (top + popoverHeight > viewportHeight - padding) {
        top = Math.max(padding, viewportHeight - popoverHeight - padding);
      }
    } else {
      placement = 'top';
      top = triggerRect.top - popoverHeight - offsetGap;
      if (top < padding) {
        top = padding;
      }
    }

    let left = triggerRect.left + (triggerRect.width / 2) - (popoverWidth / 2);

    if (left + popoverWidth > viewportWidth - padding) {
      left = viewportWidth - popoverWidth - padding;
    }

    if (left < padding) {
      left = padding;
    }

    setCoords({
      top,
      left,
      placement,
      isVisible: true
    });
  }, []);

  const handleMouseEnter = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
    onHover(true);
  };

  const handleMouseLeave = () => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
    }
    hoverTimeoutRef.current = setTimeout(() => {
      onHover(false);
    }, 150);
  };

  useEffect(() => {
    return () => {
      if (hoverTimeoutRef.current) {
        clearTimeout(hoverTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      setCoords(prev => ({ ...prev, isVisible: false }));
      return;
    }

    updatePosition();

    const rafId = requestAnimationFrame(() => {
      updatePosition();
    });

    const handleScrollOrResize = () => {
      updatePosition();
    };

    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [isOpen, updatePosition, breakdown]);

  return (
    <div className="inline-flex items-center">
      <button
        onClick={onAnalysisClick}
        className="text-xs font-black text-emerald-600 hover:text-emerald-700 transition-colors cursor-pointer"
        title="Ver análisis de costos"
      >
        ₡{total.toLocaleString()}
      </button>
      <div
        ref={triggerRef}
        className="inline-flex items-center"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        title="Ver desglose de gastos"
      >
        <FiInfo className={`w-4 h-4 ml-1.5 cursor-pointer transition-colors ${isOpen ? 'text-emerald-600' : 'text-slate-400 hover:text-emerald-600'}`} />
      </div>
      {isOpen && coords.isVisible && typeof document !== 'undefined' && createPortal(
        <div
          ref={popoverRef}
          style={{
            position: 'fixed',
            top: `${coords.top}px`,
            left: `${coords.left}px`,
            zIndex: 9999,
          }}
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          onClick={(e) => e.stopPropagation()}
          className="w-64 bg-white border border-slate-200/90 shadow-2xl text-[11px] p-3 rounded-xl pointer-events-auto transition-opacity duration-150 animate-in fade-in zoom-in-95 text-left"
        >
          <div className="font-black text-slate-800 mb-1 border-b border-slate-100 pb-1.5 uppercase tracking-wider flex items-center justify-between text-[10px]">
            <span className="flex items-center gap-1.5 text-slate-800">
              <FiInfo className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
              Detalle de Gastos
            </span>
            <span className="text-[9px] font-bold text-slate-400 bg-slate-100 px-1.5 py-0.5 rounded">
              {breakdown.length} {breakdown.length === 1 ? 'ítem' : 'ítems'}
            </span>
          </div>
          <div className="max-h-52 overflow-y-auto space-y-1.5 py-1 pr-0.5 custom-scrollbar">
            {breakdown.map((item, i) => (
              <div key={i} className="flex justify-between items-start py-0.5 text-slate-700 text-[11px] gap-2">
                <div className="flex flex-col min-w-0 flex-1 leading-tight">
                  <span className="truncate font-semibold text-slate-800" title={item.label}>
                    {item.label}
                  </span>
                  {item.sublabel && (
                    <span className="text-[9px] font-medium text-slate-400 uppercase tracking-tight truncate" title={item.sublabel}>
                      {item.sublabel}
                    </span>
                  )}
                </div>
                <span className="font-mono font-bold text-slate-900 whitespace-nowrap pt-0.5">
                  ₡{item.monto.toLocaleString()}
                </span>
              </div>
            ))}
          </div>
          <div className="border-t border-slate-200 mt-1.5 pt-1.5 flex justify-between items-center font-black text-slate-900">
            <span className="text-slate-500 uppercase text-[10px]">TOTAL:</span>
            <span className="font-mono text-emerald-600 font-bold">₡{total.toLocaleString()}</span>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
});
GastosCell.displayName = "GastosCell";

interface GastosCellWrapperProps {
  logId: string;
  total: number;
  breakdown: any[];
  controller: PopoverController;
  onAnalysisClick: () => void;
}

const GastosCellWrapper = React.memo(function GastosCellWrapper({
  logId,
  total,
  breakdown,
  controller,
  onAnalysisClick
}: GastosCellWrapperProps) {
  const [isOpen, setIsOpen] = useState(
    () => controller.stateRef.current.activeId === logId || controller.stateRef.current.hoveredId === logId
  );

  useEffect(() => {
    const syncOpen = () => {
      const nextOpen =
        controller.stateRef.current.activeId === logId || controller.stateRef.current.hoveredId === logId;
      setIsOpen((prev) => (prev === nextOpen ? prev : nextOpen));
    };
    controller.listenersRef.current.add(syncOpen);
    syncOpen();
    return () => {
      controller.listenersRef.current.delete(syncOpen);
    };
  }, [logId, controller]);

  const handleToggle = useCallback(() => {
    controller.stateRef.current = {
      ...controller.stateRef.current,
      activeId: controller.stateRef.current.activeId === logId ? null : logId
    };
    controller.notify();
  }, [controller, logId]);

  const handleHover = useCallback((hover: boolean) => {
    const nextHovered = hover ? logId : null;
    if (controller.stateRef.current.hoveredId !== nextHovered) {
      controller.stateRef.current = { ...controller.stateRef.current, hoveredId: nextHovered };
      controller.notify();
    }
  }, [controller, logId]);

  return (
    <GastosCell
      total={total}
      breakdown={breakdown}
      isOpen={isOpen}
      onToggle={handleToggle}
      onHover={handleHover}
      onAnalysisClick={onAnalysisClick}
    />
  );
});
GastosCellWrapper.displayName = "GastosCellWrapper";

// Component Entry Point
export const VehicleLogs: React.FC<VehicleLogsProps> = ({ currentUser, onSetActiveModule, selectedId, onClearSelectedId }) => {
  const { authReady } = useAuth();
  const localDocuments = useLocalCollection("bitacora_vehiculos");
  const [activeSection, setActiveSection] = useState<"registros" | "control_vehicular">("registros");
  const [controlDocs, setControlDocs] = useState<VehicleDocument[]>([]);
  const [controlMaints, setControlMaints] = useState<VehicleMaintenance[]>([]);
  const [catalogVehicles, setCatalogVehicles] = useState<Vehicle[]>([]);
  const [isLoading, setIsLoading] = useState(() => localDocuments.length === 0);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterYear, setFilterYear] = useState<number>(() => new Date().getFullYear());
  const [filterMonth, setFilterMonth] = useState<string>(() => String(new Date().getMonth() + 1));
  const [sortField, setSortField] = useState<string>('fecha');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [selectedLog, setSelectedLog] = useState<VehicleLog | null>(null);
  const [inspectionAlertLog, setInspectionAlertLog] = useState<VehicleLog | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const [employeeMap, setEmployeeMap] = useState<Record<string, string>>({});
  const [expenses, setExpenses] = useState<VehicleExpense[]>([]);
  const [vehicleMapById, setVehicleMapById] = useState<Record<string, string>>(
    {},
  );
  const [vehicleMapByName, setVehicleMapByName] = useState<
    Record<string, string>
  >({});
  const [employeesList, setEmployeesList] = useState<
    { id: string; name: string }[]
  >([]);
  const confirm = useConfirm();

  useEffect(() => {
    if (!authReady || !currentUser) return;
    getVehiclesCatalog().then((vList) => setCatalogVehicles(vList));
    const unsubDocs = subscribeVehicleDocuments((docs) => setControlDocs(docs));
    const unsubMaints = subscribeVehicleMaintenances((maint) => setControlMaints(maint));
    return () => {
      unsubDocs();
      unsubMaints();
    };
  }, [authReady, currentUser]);

  const controlAlerts = useMemo(() => {
    const latestKmMap: Record<string, number> = {};
    localDocuments.forEach((entry: any) => {
      const log = entry?.data || entry;
      if (!log || log.isDeleted) return;
      const maxKm = Math.max(
        Number(log.kmLlegada) || 0,
        Number(log.kmSalida) || 0,
        Number(log.kmActual) || 0
      );
      if (maxKm > 0) {
        if (log.unidadId) latestKmMap[log.unidadId] = Math.max(latestKmMap[log.unidadId] || 0, maxKm);
        if (log.unidad) latestKmMap[log.unidad] = Math.max(latestKmMap[log.unidad] || 0, maxKm);
        if (log.unidadName) latestKmMap[log.unidadName] = Math.max(latestKmMap[log.unidadName] || 0, maxKm);
        const unitCode = extraerUnidad(log.unidad || log.unidadName || log.unidadId);
        if (unitCode) latestKmMap[unitCode] = Math.max(latestKmMap[unitCode] || 0, maxKm);
      }
    });
    return calculateControlAlerts(catalogVehicles, controlDocs, controlMaints, latestKmMap);
  }, [catalogVehicles, controlDocs, controlMaints, localDocuments]);

  useEffect(() => {
    if (!authReady || !currentUser) return;
    // Load employee names & vehicles for resolution
    const loadMetadata = async () => {
      try {
        // Employees
        const snapEmp = await getDocs(collection(db, "employees"));
        const mapEmp: Record<string, string> = {};
        const listEmp: { id: string; name: string }[] = [];

        snapEmp.docs.forEach((d) => {
          const data = d.data();
          const name = data.name || data.username || "Sin nombre";
          mapEmp[d.id] = name;
          if (data.status !== "archivado" && !data.isArchived) {
            listEmp.push({ id: d.id, name });
          }
        });
        setEmployeeMap(mapEmp);
        setEmployeesList(listEmp.sort((a, b) => (a.name || '').localeCompare(b.name || '')));

        // Vehicles
        const snapVeh = await getDocs(collection(db, "vehicles"));
        const mapById: Record<string, string> = {};
        const mapByName: Record<string, string> = {};
        snapVeh.docs.forEach((d) => {
          const data = d.data();
          mapById[d.id] = data.placa || "";
          if (data.name) mapByName[data.name] = data.placa || "";
        });
        setVehicleMapById(mapById);
        setVehicleMapByName(mapByName);
      } catch (err) {
        console.error("Error loading metadata:", err);
      }
    };
    loadMetadata();
  }, [authReady, currentUser]);

  const logs = useMemo(() => {
    const logMap = new Map<string, VehicleLog>();
    
    // 1. Local documents (cached + dirty)
    const localDocs = localDocuments
      .map(d => ({ ...d.data, id: d.docId }) as VehicleLog);
    
    localDocs.forEach(l => logMap.set(l.id, l));

    const rawLogs = Array.from(logMap.values());
    
    return rawLogs
      .filter(l => {
        // ALWAYS show incomplete logs regardless of filters to avoid "Ghost" active logs
        const isIncomplete = !l.horaLlegada || !l.kmLlegada;
        if (isIncomplete) return true;

        // Offline filtering consistency
        const logDate = l.fecha || "";
        if (!logDate && filterYear !== 0) return false;

        if (filterYear !== 0) {
          if (!logDate.startsWith(String(filterYear))) return false;
          
          if (filterMonth !== "all" && !filterMonth.startsWith("week:")) {
            const m = filterMonth.padStart(2, "0");
            if (logDate.substring(5, 7) !== m) return false;
          }
          if (filterMonth.startsWith("week:")) {
            const parts = filterMonth.split(":");
            const start = parts[1];
            const end = parts[2];
            if (logDate < start || logDate > end) return false;
          }
        }
        
        return true;
      })
      .sort((a, b) => {
        // Sort by fecha DESC, then by createdAt DESC
        const dateA = a.fecha || "";
        const dateB = b.fecha || "";
        if (dateA !== dateB) return dateB.localeCompare(dateA);
        
        const createdA = a.createdAt || "";
        const createdB = b.createdAt || "";
        return createdB.localeCompare(createdA);
      });
  }, [localDocuments, filterYear, filterMonth]);

  const autoOpenedIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!logs.length) return;
    
    // Auto-open log if selectedId is provided
    if (selectedId) {
      if (autoOpenedIdRef.current !== selectedId) {
        const logToOpen = logs.find(l => l.id === selectedId);
        if (logToOpen) {
          autoOpenedIdRef.current = selectedId;
          setSelectedLog(logToOpen);
          setIsModalOpen(true);
        }
      }
    }
  }, [logs, selectedId, setSelectedLog, setIsModalOpen]);

  const lastServerFetchAtRef = useRef<number>(0);
  const isFetchingFreshRef = useRef<boolean>(false);
  const incompleteDocIdsRef = useRef<Set<string>>(new Set());

  // Carga rápida e inmediata directamente desde el servidor al ingresar o reenfocar el módulo
  const fetchFreshServerLogs = useCallback(async (force: boolean = false) => {
    if (!authReady || !currentUser) return;
    const now = Date.now();
    if (!force && now - lastServerFetchAtRef.current < 30000) return;
    if (isFetchingFreshRef.current) return;

    isFetchingFreshRef.current = true;
    try {
      const { getDocsFromServer } = await import('firebase/firestore');
      const qFresh = query(
        collection(db, "bitacora_vehiculos"),
        orderBy("fecha", "desc"),
        limit(500)
      );

      const timeoutPromise = new Promise<any>((_, reject) =>
        setTimeout(() => reject(new Error("TIMEOUT_SERVER_FETCH")), 4000)
      );

      const freshSnap = await Promise.race([
        getDocsFromServer(qFresh),
        timeoutPromise
      ]);

      if (freshSnap && !freshSnap.empty) {
        lastServerFetchAtRef.current = Date.now();
        const freshLogs = freshSnap.docs
          .map((doc: any) => ({ ...doc.data(), id: doc.id }) as VehicleLog)
          .filter((log: VehicleLog) => !log.isDeleted);

        await localDocStore.saveLocalDocsBatch("bitacora_vehiculos", freshLogs);

        const serverDocIds = new Set<string>(freshSnap.docs.map((d: any) => d.id));
        incompleteDocIdsRef.current.forEach(id => serverDocIds.add(id));
        await localDocStore.reconcileServerCollection("bitacora_vehiculos", serverDocIds);

        freshLogs.forEach((log: VehicleLog) => {
          globalSearchEngine.upsertDocument(vehicleLogSearchPlugin.mapToSearchableItem(log));
        });

        setIsLoading(false);
      }
    } catch (err) {
      console.log("[VehicleLogs] Fast server pull bypassed or offline:", err);
    } finally {
      isFetchingFreshRef.current = false;
    }
  }, [authReady, currentUser]);

  useEffect(() => {
    if (localDocuments.length > 0) {
      setIsLoading(false);
    }
  }, [localDocuments]);

  useEffect(() => {
    if (!authReady || !currentUser) return;
    
    // Limpiar posibles lápidas/tombstones residuales para asegurar recuperación íntegra
    localDocStore.clearCollectionTombstones("bitacora_vehiculos").catch(console.error);

    // Auto-reconciliar gastos de mantenimiento sin vincular
    reconcileUnlinkedMaintenanceExpenses().catch(console.error);

    // Solo mostramos loader si no hay datos locales para evitar parpadeo (SWR pattern)
    if (localDocuments.length === 0) {
      setIsLoading(true);
    }

    // 1. FORZAR BÚSQUEDA DIRECTA Y RÁPIDA DESDE EL SERVIDOR AL INGRESAR O REENFOCAR
    fetchFreshServerLogs(true);

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        fetchFreshServerLogs(false);
      }
    };

    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);

    // 2. MANTENER SUSCRIPCIÓN EN TIEMPO REAL
    const q = query(
      collection(db, "bitacora_vehiculos"),
      orderBy("fecha", "desc"),
      limit(500)
    );

    const unsubscribe = onSnapshot(
      q,
      async (snapshot) => {
        // Detectar cambios incrementales (especialmente eliminaciones físicas)
        try {
          for (const change of snapshot.docChanges()) {
            if (change.type === "removed") {
              await localDocStore.removeLocalDoc("bitacora_vehiculos", change.doc.id);
              globalSearchEngine.removeDocument(`vehicleLog_${change.doc.id}`);
            } else {
              const data = change.doc.data();
              const log = { ...data, id: change.doc.id } as VehicleLog;
              if (!log.isDeleted) {
                globalSearchEngine.upsertDocument(vehicleLogSearchPlugin.mapToSearchableItem(log));
              } else {
                globalSearchEngine.removeDocument(`vehicleLog_${change.doc.id}`);
              }
            }
          }
        } catch(searchErr) {
          console.warn("[GlobalSearchEngine] Error en vehicles:", searchErr);
        }

        const remoteData = snapshot.docs
          .map((doc) => ({ ...doc.data(), id: doc.id }) as VehicleLog)
          .filter(log => !log.isDeleted);
        setIsLoading(false);
        
        // Caching optimizado por lote para persistencia Offline-First
        await localDocStore.saveLocalDocsBatch("bitacora_vehiculos", remoteData);

        // Reconciliar colección local con la versión autoritativa completa del servidor
        if (!snapshot.metadata.fromCache) {
          const serverDocIds = new Set(snapshot.docs.map(d => d.id));
          incompleteDocIdsRef.current.forEach(id => serverDocIds.add(id));
          await localDocStore.reconcileServerCollection("bitacora_vehiculos", serverDocIds);
        }
      },
      (err) => {
        console.error("Error fetching vehicle logs:", err);
        setIsLoading(false);
      },
    );

    // ADICIÓN: Listener específico para bitácoras incompletas (activas)
    // Nota: cuando una bitácora se completa sale de esta consulta (change.type === "removed"),
    // pero NO debe eliminarse de localDocStore porque sigue existiendo en la colección principal.
    const qIncomplete = query(
      collection(db, "bitacora_vehiculos"),
      where("kmLlegada", "==", null),
      limit(20)
    );
    const unsubscribeIncomplete = onSnapshot(qIncomplete, async (snap) => {
      incompleteDocIdsRef.current = new Set(snap.docs.map(d => d.id));
      const activeData = snap.docs
        .map(d => ({ ...d.data(), id: d.id }) as VehicleLog)
        .filter(log => !log.isDeleted);
      if (activeData.length > 0) {
        await localDocStore.saveLocalDocsBatch("bitacora_vehiculos", activeData);
      }
    });

    // Fetch expenses for the logs
    const qExpenses = query(
      collection(db, "vehicle_expenses"),
      orderBy("fecha", "desc"),
      limit(500)
    );
    const unsubscribeExpenses = onSnapshot(qExpenses, (snap) => {
      const expensesData = snap.docs
        .map(doc => ({ ...doc.data(), id: doc.id }) as VehicleExpense)
        .filter(e => !e.isDeleted);
      setExpenses(expensesData);
    });

    return () => {
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
      unsubscribe();
      unsubscribeIncomplete();
      unsubscribeExpenses();
    };
  }, [authReady, currentUser, fetchFreshServerLogs]);

  // ELIMINACIÓN DE REPAIR HOOKS LEGADOS
  // La integridad ahora la garantiza SyncEngine y VersionControl



  const availableYears = useMemo(() => {
    try {
      const currentYear = new Date().getFullYear();
      const years = [currentYear];

      // Populate with some years back as default for bitácora
      for (let i = 1; i <= 2; i++) {
        years.push(currentYear - i);
      }

      localDocuments.forEach((doc: any) => {
        const log = doc.data || doc;
        const dateStr = log.fecha || log.createdAt || "";
        if (!dateStr) return;

        let y = 0;
        if (typeof dateStr === "string" && dateStr.includes("T")) {
          const d = new Date(dateStr);
          if (!isNaN(d.getTime())) y = d.getFullYear();
        } else if (typeof dateStr === "string" && dateStr.includes("-")) {
          y = parseInt(dateStr.split("-")[0]);
        }

        if (y && !isNaN(y) && !years.includes(y)) {
          years.push(y);
        }
      });

      return Array.from(new Set(years))
        .filter((y) => !isNaN(y))
        .sort((a, b) => b - a);
    } catch (err) {
      console.error("Error computing availableYears:", err);
      return [new Date().getFullYear()];
    }
  }, [localDocuments]);

  const yearOptions = useMemo(
    () => [
      { label: "Todos los años", value: 0 },
      ...availableYears.map((y) => ({ label: String(y), value: y })),
    ],
    [availableYears],
  );

  const weekOptions = useMemo(() => {
    try {
      const options: { label: string; value: string }[] = [
        { label: "Todos los meses", value: "all" },
      ];

      if (!filterYear || filterYear === 0 || isNaN(Number(filterYear))) {
        return options;
      }

      const now = new Date();
      if (!isNaN(now.getTime())) {
        const startOfCurWeek = startOfWeek(now, { weekStartsOn: 1 });
        const endOfCurWeek = endOfWeek(now, { weekStartsOn: 1 });

        if (
          !isNaN(startOfCurWeek.getTime()) &&
          !isNaN(endOfCurWeek.getTime())
        ) {
          options.push({
            label: `⭐ SEMANA ACTUAL (${format(startOfCurWeek, "dd/MM")} - ${format(endOfCurWeek, "dd/MM")})`,
            value: `week:${format(startOfCurWeek, "yyyy-MM-dd")}:${format(endOfCurWeek, "yyyy-MM-dd")}`,
          });
        }
      }

      MONTH_NAMES.forEach((m) => {
        options.push({ label: `📅 ${m.label.toUpperCase()}`, value: m.value });
      });

      return options;
    } catch (err) {
      console.error("🔥 [VehicleLogs] Error computing weekOptions:", err);
      return [{ label: "Todos los meses", value: "all" }];
    }
  }, [filterYear]);

  const getConductorName = useCallback(
    (log: VehicleLog) => {
      // If it's an email or missing or ID, try to get from map
      if (
        !log.conductorName ||
        log.conductorName.includes("@") ||
        log.conductorName === log.conductorId
      ) {
        return (
          employeeMap[log.conductorId] || log.conductorName || "Sin nombre"
        );
      }
      return log.conductorName;
    },
    [employeeMap],
  );

  const filteredLogs = useMemo(() => {
    const processed = logs.map((l) => {
      const unidad = l.unidad || extraerUnidad(l.unidadId) || l.unidadName;
      const placa =
        l.placa ||
        extraerPlaca(l.unidadId) ||
        vehicleMapById[l.unidadId] ||
        vehicleMapByName[l.unidadName] ||
        "";
      return {
        ...l,
        _resolvedName: getConductorName(l),
        _resolvedUnidad: unidad,
        _resolvedPlaca: placa,
      };
    });

    if (!searchTerm) return processed;
    const lower = searchTerm.toLowerCase();
    return processed.filter(
      (log) =>
        (log._resolvedUnidad &&
          log._resolvedUnidad.toLowerCase().includes(lower)) ||
        (log._resolvedName &&
          log._resolvedName.toLowerCase().includes(lower)) ||
        (log._resolvedPlaca &&
          log._resolvedPlaca.toLowerCase().includes(lower)) ||
        (log.unidadName && log.unidadName.toLowerCase().includes(lower)) ||
        (log.unidadId && log.unidadId.toLowerCase().includes(lower)) ||
        (log.destino && log.destino.toLowerCase().includes(lower)),
    );
  }, [logs, searchTerm, getConductorName, vehicleMapById, vehicleMapByName]);

  function getFuelFromLog(l: any) {
    if (Array.isArray(l.recargas) && l.recargas.length > 0) {
      return l.recargas.reduce((sum: number, recarga: any) => sum + (Number(recarga?.monto) || 0), 0);
    }
    return Number(l.monto) || 0;
  }

  const getLogTotalExpenses = useCallback((log: VehicleLog) => {
    const logExpenses = expenses.filter(e => {
      if (e.bitacoraId === log.id) return true;
      if (e.sourceType === 'control_vehicular_mantenimiento' && !e.bitacoraId) {
        const lUCode = getUnitCode(log._resolvedUnidad, log.unidad, log.unidadId || log.unidadName) || extraerUnidad(log.unidadId);
        const eUCode = getUnitCode(e.unidad, e.vehiculoId);
        const lDate = normalizeDateToCanonical(log.fecha);
        const eDate = normalizeDateToCanonical(e.fecha);
        return !!(lUCode && eUCode && lUCode === eUCode && lDate && eDate && lDate === eDate);
      }
      return false;
    });
    const fuelAmount = getFuelFromLog(log);
    const existingTotal = logExpenses.reduce((sum, e) => sum + (e.monto || 0), 0);
    return existingTotal + fuelAmount;
  }, [expenses]);

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortField(field);
      if (['gastos', 'fecha', 'kilometraje'].includes(field)) {
        setSortDirection('desc');
      } else {
        setSortDirection('asc');
      }
    }
  };

  const renderHeader = (label: string, field: string) => {
    const isActive = sortField === field;
    return (
      <button
        type="button"
        onClick={() => handleSort(field)}
        className="flex items-center gap-1.5 w-full text-left uppercase font-black tracking-widest text-[10px] text-slate-500 hover:text-slate-800 transition-colors cursor-pointer group select-none"
      >
        <span className="truncate">{label}</span>
        <span className={`transition-opacity ${isActive ? 'opacity-100 text-blue-600 font-bold' : 'opacity-30 group-hover:opacity-70'}`}>
          {isActive ? (sortDirection === 'asc' ? '▲' : '▼') : '↕'}
        </span>
      </button>
    );
  };

  const sortedLogs = useMemo(() => {
    const list = [...filteredLogs];
    return list.sort((a, b) => {
      if (sortField === 'fecha') {
        const dateA = a.fecha || a.createdAt || '';
        const dateB = b.fecha || b.createdAt || '';
        const cmp = dateB.localeCompare(dateA);
        return sortDirection === 'desc' ? cmp : -cmp;
      }

      if (sortField === 'kilometraje') {
        const kmA = Number(a.totalKm || 0);
        const kmB = Number(b.totalKm || 0);
        const cmp = kmB - kmA;
        return sortDirection === 'desc' ? cmp : -cmp;
      }

      if (sortField === 'gastos') {
        const costA = getLogTotalExpenses(a);
        const costB = getLogTotalExpenses(b);
        const cmp = costB - costA;
        return sortDirection === 'desc' ? cmp : -cmp;
      }

      if (sortField === 'unidad') {
        const valA = (a._resolvedPlaca || a.unidadName || '').toLowerCase();
        const valB = (b._resolvedPlaca || b.unidadName || '').toLowerCase();
        const cmp = valA.localeCompare(valB);
        return sortDirection === 'asc' ? cmp : -cmp;
      }

      if (sortField === 'conductor') {
        const valA = (a._resolvedName || '').toLowerCase();
        const valB = (b._resolvedName || '').toLowerCase();
        const cmp = valA.localeCompare(valB);
        return sortDirection === 'asc' ? cmp : -cmp;
      }

      if (sortField === 'ruta') {
        const valA = (a.destino || '').toLowerCase();
        const valB = (b.destino || '').toLowerCase();
        const cmp = valA.localeCompare(valB);
        return sortDirection === 'asc' ? cmp : -cmp;
      }

      const dateA = a.fecha || "";
      const dateB = b.fecha || "";
      if (dateA !== dateB) return dateB.localeCompare(dateA);
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
  }, [filteredLogs, sortField, sortDirection, expenses, getLogTotalExpenses]);

  const getRowClassName = useCallback((log: VehicleLog) => {
    const isIncomplete = !log.horaLlegada || !log.kmLlegada;
    if (isIncomplete) {
      return "border-l-[5px] border-l-[#FFA500] bg-orange-50/20 animate-pulso-naranja ring-1 ring-inset ring-orange-500/20";
    }
    return "";
  }, []);

  const handleDelete = useCallback(
    async (log: VehicleLog) => {
      const _isAdmin = isAdmin(currentUser.role);
      const isCreator =
        log.createdBy === currentUser.id ||
        (log.firma && log.firma.usuarioId === currentUser.id);

      if (!_isAdmin && !isCreator) {
        await confirm({
          title: "Acceso Denegado",
          description:
            "No tienes permisos para eliminar este registro. Solo el creador o un administrador pueden eliminarlo.",
          confirmLabel: "ACEPTAR",
          variant: "warning",
        });
        return;
      }

      const confirmed = await confirm({
        title: "Eliminar Registro",
        description:
          "¿Estás seguro de que deseas eliminar este registro de bitácora?",
        confirmLabel: "CONFIRMAR",
        variant: "danger",
      });

      if (confirmed) {
        setIsLoading(true);
        try {
          // Migración: Hard Delete mediante deleteVersionedDocOffline
          await deleteVersionedDocOffline('bitacora_vehiculos', log.id);

        } catch (err) {
          console.error("Error deleting log:", err);
          await confirm({
            title: "Error",
            description: "No se pudo eliminar el registro de la cola offline.",
            confirmLabel: "ACEPTAR",
            variant: "danger",
          });
        } finally {
          setIsLoading(false);
        }
      }
    },
    [confirm, currentUser],
  );






  const popoverStateRef = useRef<{ activeId: string | null; hoveredId: string | null }>({
    activeId: null,
    hoveredId: null
  });
  const popoverListenersRef = useRef<Set<() => void>>(new Set());

  const notifyPopoverListeners = useCallback(() => {
    popoverListenersRef.current.forEach((listener) => listener());
  }, []);

  const popoverController = useMemo<PopoverController>(() => ({
    stateRef: popoverStateRef,
    listenersRef: popoverListenersRef,
    notify: notifyPopoverListeners
  }), [notifyPopoverListeners]);

  useEffect(() => {
    const handleClickOutside = () => {
      if (popoverStateRef.current.activeId !== null || popoverStateRef.current.hoveredId !== null) {
        popoverStateRef.current = { activeId: null, hoveredId: null };
        notifyPopoverListeners();
      }
    };
    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, [notifyPopoverListeners]);

  const columns = useMemo<TableColumn<VehicleLog>[]>(() => {
    return [
      {
        header: renderHeader("UNIDAD / PLACA", "unidad"),
        width: "15%",
        className: "!px-2",
        headerClassName: "!px-2",
        render: (l: any) => {
          const placa = l._resolvedPlaca || "SIN PLACA";
          const unidad = l._resolvedUnidad || l.unidadName || "---";
          const isIncomplete = !l.horaLlegada || !l.kmLlegada;
          const alertInfo = evaluateVehicleInspectionAlerts(l.revisionUnidad, l);
          const hasInspectionAlert = l.hasInspectionAlert !== undefined ? l.hasInspectionAlert : alertInfo.hasInspectionAlert;
          const alertsCount = (l.inspectionAlerts && l.inspectionAlerts.length > 0) ? l.inspectionAlerts.length : alertInfo.inspectionAlerts.length;

          return (
            <div className="flex flex-col items-start leading-tight">
              <span className="font-bold text-sm text-slate-900 truncate w-full" title={placa}>
                {placa}
              </span>
              <div className="flex items-center gap-1.5 mt-0.5 max-w-full">
                <span className="text-[11px] text-slate-500 font-medium truncate" title={unidad}>
                  {unidad}
                </span>
                {hasInspectionAlert && (
                  <button 
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setInspectionAlertLog(l);
                    }}
                    className={`cursor-pointer inline-flex items-center gap-1 text-[10px] font-black px-1.5 py-0.5 rounded-md uppercase leading-none shadow-2xs whitespace-nowrap transition-all shrink-0 touch-manipulation ${
                      isIncomplete
                        ? 'bg-amber-100/95 text-amber-950 border border-amber-300 hover:bg-amber-200'
                        : 'bg-white text-amber-900 border border-amber-300 hover:bg-amber-50 animate-soft-amber-pulse ring-1 ring-amber-400/30'
                    }`}
                    title={`Ver observaciones de revisión vehicular (${alertsCount})`}
                  >
                    <span className="text-[11px] leading-none">⚠️</span> 
                    <span className="leading-none">{alertsCount > 1 ? `Obs (${alertsCount})` : 'Obs'}</span>
                  </button>
                )}
              </div>
            </div>
          );
        },
      },
      {
        header: renderHeader("Conductor", "conductor"),
        width: "20%",
        render: (l: any) => (
          <div className="truncate w-full font-bold text-slate-800" title={l._resolvedName}>
            {l._resolvedName}
          </div>
        ),
      },
      {
        header: renderHeader("Fecha", "fecha"),
        width: "10%",
        render: (l: any) => {
          const isIncomplete = !l.horaLlegada || !l.kmLlegada;
          const dateStr = l.fecha || l.createdAt || "";
          if (!dateStr) return "---";

          let displayDate = "";
          if (dateStr.includes("T")) {
            displayDate = new Date(dateStr).toLocaleDateString();
          } else {
            const [year, month, day] = dateStr.split("-").map(Number);
            displayDate = new Date(year, month - 1, day).toLocaleDateString();
          }

          return (
            <div className="flex flex-col items-start gap-1 w-full overflow-hidden">
              <span className="truncate w-full font-bold text-slate-700">{displayDate}</span>
              {isIncomplete && (
                <span className="text-[9px] font-black bg-orange-500 text-white px-1.5 py-0.5 rounded uppercase leading-none shadow-sm whitespace-nowrap">
                  Incompleto
                </span>
              )}
            </div>
          );
        },
      },
      {
        header: renderHeader("Ruta / Actividad", "ruta"),
        width: "20%",
        render: (l: any) => (
          <div
            className="truncate w-full text-slate-600 italic text-xs whitespace-nowrap overflow-hidden"
            title={l.destino || "Sin Actividad"}
          >
            {l.destino || "Sin Actividad"}
          </div>
        ),
      },
      {
        header: renderHeader("Kilometraje", "kilometraje"),
        width: "10%",
        align: "center",
        className: "!px-2",
        headerClassName: "!px-2",
        render: (l: any) => (
          <div className="flex items-center justify-center gap-2 w-full font-mono text-sm">
            <span className="font-bold text-blue-900 whitespace-nowrap">
              {l.totalKm || 0} km
            </span>
          </div>
        ),
      },
      {
        header: renderHeader("Gastos", "gastos"),
        width: "10%",
        align: "center",
        render: (l: any) => {
          const logExpenses = expenses.filter(e => {
            if (e.bitacoraId === l.id) return true;
            if (e.sourceType === 'control_vehicular_mantenimiento' && !e.bitacoraId) {
              const lUCode = getUnitCode(l._resolvedUnidad, l.unidad, l.unidadId || l.unidadName) || extraerUnidad(l.unidadId);
              const eUCode = getUnitCode(e.unidad, e.vehiculoId);
              const lDate = normalizeDateToCanonical(l.fecha);
              const eDate = normalizeDateToCanonical(e.fecha);
              return !!(lUCode && eUCode && lUCode === eUCode && lDate && eDate && lDate === eDate);
            }
            return false;
          });

          const fuelAmount = getFuelFromLog(l);
          const existingTotal = logExpenses.reduce((sum, e) => sum + (e.monto || 0), 0);
          const total = existingTotal + fuelAmount;
          const breakdown = [
            ...logExpenses.map(e => {
              const desc = (e.descripcion || (e as any).description || '').trim();
              const cat = (e.categoria || (e as any).category || '').trim();
              const title = desc || cat || 'Gasto';
              const subtitle = (desc && cat && desc.toLowerCase() !== cat.toLowerCase()) ? cat : undefined;

              return {
                label: title,
                sublabel: subtitle,
                monto: Number(e.monto) || 0
              };
            }),
            ...(fuelAmount > 0 ? [{ label: 'Combustible', sublabel: undefined, monto: fuelAmount }] : [])
          ];
          
          if (breakdown.length === 0) return <span className="text-slate-300 text-[10px] font-bold uppercase">---</span>;
          
          return (
            <GastosCellWrapper
              logId={l.id}
              total={total}
              breakdown={breakdown}
              controller={popoverController}
              onAnalysisClick={() => {
                const unidad = l.unidad || extraerUnidad(l.unidadId);
                onSetActiveModule?.({ module: 'analisis_costos', selectedId: unidad });
              }}
            />
          );
        }
      },
      {
        header: "Acciones",
        width: "15%",
        align: "center",
        className: "!px-2",
        headerClassName: "!px-2",
        render: (l: any) => (
          <div className="flex justify-center items-center w-full">
            <ActionButtons
              onPdf={() => generateVehicleLogPDF(l)}
              onEdit={() => {
                setSelectedLog(l);
                setIsModalOpen(true);
              }}
              onDelete={() => handleDelete(l)}
              onTimeline={(isAdmin(currentUser?.role) || currentUser?.canUseOperationalLog) ? () => {
                setSelectedLog(l);
                setIsTimelineOpen(true);
              } : undefined}
            />
          </div>
        ),
      },
    ];
  }, [handleDelete, currentUser, expenses, onSetActiveModule, sortField, sortDirection, popoverController]);

  const getPeriodText = () => {
    if (filterYear === 0) return "Historico_Completo";
    if (filterMonth === "all") return `Anio_${filterYear}`;
    if (filterMonth.startsWith("week:")) {
      const parts = filterMonth.split(":");
      return `Semana_${parts[1]}_al_${parts[2]}`;
    }
    const monthObj = MONTH_NAMES.find(m => m.value === filterMonth);
    return `${monthObj ? monthObj.label : 'Mes_' + filterMonth}_${filterYear}`;
  };

  // REPAIR HOOKS LEGADOS ELIMINADOS

  try {
    if (isTimelineOpen && selectedLog) {
      return (
        <div className="fixed inset-0 z-50 bg-white overflow-hidden">
          <SharedTimeline
            parentId={selectedLog.id}
            parentCollection="bitacora_vehiculos"
            timelineId={selectedLog.timelineId}
            onBack={() => setIsTimelineOpen(false)}
            onSetActiveModule={onSetActiveModule}
            currentUser={currentUser}
            metadata={{
              title: `Bitácora de Salida: ${(selectedLog as any)._resolvedUnidad || selectedLog.unidadName}`,
              subtitle: `${(selectedLog as any)._resolvedPlaca || ""} - ${(selectedLog as any)._resolvedName || ""}`,
              status: selectedLog.horaLlegada ? "finalizado" : "en_proceso",
              cuadrilla: [selectedLog.conductorName || selectedLog.conductorId],
            }}
          />
        </div>
      );
    }

    return (
      <div className="-mx-2 md:-mx-4 -mt-4">
        <ModulePage
          title={activeSection === "control_vehicular" ? "Control Vehicular" : "Registros de Bitácora"}
          subtitle={
            activeSection === "control_vehicular"
              ? "Administración de documentación, mantenimientos, kilometraje y alertas por unidad vehicular."
              : "Control operativo de salidas, consumo y trazabilidad de vehículos."
          }
        >
          {/* Navegación de Vistas / Sección (Desktop) */}
          <div className="hidden md:flex gap-4 mb-4 border-b border-slate-200">
            <button
              type="button"
              onClick={() => setActiveSection("registros")}
              className={`pb-2 text-xs font-black uppercase tracking-widest transition-all ${
                activeSection === "registros"
                  ? "text-blue-600 border-b-2 border-blue-600"
                  : "text-slate-400 hover:text-slate-600"
              }`}
            >
              Registros de Bitácora
            </button>
            <button
              type="button"
              onClick={() => setActiveSection("control_vehicular")}
              className={`pb-2 text-xs font-black uppercase tracking-widest transition-all ${
                activeSection === "control_vehicular"
                  ? "text-blue-600 border-b-2 border-blue-600"
                  : "text-slate-400 hover:text-slate-600"
              }`}
            >
              Control Vehicular
            </button>
          </div>

          {/* Selector de Sección (Mobile) */}
          <div className="block md:hidden mb-3 px-1">
            <Select
              options={SECTION_OPTIONS}
              value={activeSection}
              onChange={(val) => setActiveSection(val as "registros" | "control_vehicular")}
              className="w-full text-xs font-bold"
              isSearchable={false}
            />
          </div>

          {activeSection === "control_vehicular" ? (
            <ControlVehicularModule
              currentUser={currentUser}
              onSetActiveModule={onSetActiveModule}
            />
          ) : (
            <>
              <ModuleToolbar>
                <div className="flex flex-col md:flex-row items-center gap-3 w-full">
                  {/* Search + Action Button on Mobile Row */}
                  <div className="flex flex-row items-center gap-2 w-full md:flex-1">
                    <div className="flex-1">
                      <SearchInput
                        value={searchTerm}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        placeholder="Buscar unidad..."
                        className="w-full"
                      />
                    </div>
                    <div className="md:hidden">
                      {hasPermission(
                        currentUser,
                        "bitacoraVehiculos",
                        "registros",
                      ) && (
                        <ActionButton
                          variant="primary"
                          label="NUEVO"
                          className="whitespace-nowrap px-3 h-10 min-w-fit"
                          onClick={() => {
                            setSelectedLog(null);
                            setIsModalOpen(true);
                          }}
                        />
                      )}
                    </div>
                  </div>

                  {/* Filters and Desktop Action Button */}
                  <div className="flex flex-row items-center gap-2 w-full md:w-auto">
                    <div className="flex-1 md:w-36">
                      <Select
                        value={filterYear}
                        onChange={(val) => {
                          setFilterYear(val);
                          if (
                            filterMonth &&
                            String(filterMonth).startsWith("week:")
                          )
                            setFilterMonth("all");
                        }}
                        options={yearOptions}
                        isSearchable={false}
                      />
                    </div>

                    <div className="flex-1 md:w-56">
                      <Select
                        value={filterMonth}
                        onChange={(val) => setFilterMonth(val)}
                        options={weekOptions}
                        isSearchable={false}
                      />
                    </div>

                    <div className="hidden md:flex items-center gap-2">
                      <ActionButton
                        variant="secondary"
                        label="Excel"
                        className="whitespace-nowrap px-4 !bg-emerald-600 hover:!bg-emerald-700 !text-white border-none font-bold text-xs uppercase"
                        onClick={() => {
                          const periodText = getPeriodText();
                          exportVehicleLogsListExcel(sortedLogs, periodText);
                        }}
                      />
                      <ActionButton
                        variant="secondary"
                        label="PDF"
                        className="whitespace-nowrap px-4 !bg-rose-600 hover:!bg-rose-700 !text-white border-none font-bold text-xs uppercase"
                        onClick={() => {
                          const periodText = getPeriodText();
                          exportVehicleLogsListPDF(sortedLogs, periodText);
                        }}
                      />
                      {hasPermission(
                        currentUser,
                        "bitacoraVehiculos",
                        "registros",
                      ) && (
                        <ActionButton
                          variant="primary"
                          label="NUEVO"
                          className="whitespace-nowrap px-6 h-10 text-xs font-bold uppercase"
                          onClick={() => {
                            setSelectedLog(null);
                            setIsModalOpen(true);
                          }}
                        />
                      )}
                    </div>
                  </div>
                </div>
              </ModuleToolbar>

              {isLoading && localDocuments.length === 0 ? (
                <div className="text-center py-20 text-slate-500">
                  <FiRefreshCcw className="inline-block animate-spin mr-2" />
                  Cargando registros...
                </div>
              ) : (
                <>
                  <div className="md:hidden space-y-3 pb-10">
                    {sortedLogs.map((log) => (
                      <VehicleLogCard
                        key={log.id}
                        log={log}
                        expenses={expenses.filter(e => e.bitacoraId === log.id)}
                        onEdit={() => {
                          setSelectedLog(log);
                          setIsModalOpen(true);
                        }}
                        onDelete={() => handleDelete(log)}
                        onPdf={() => generateVehicleLogPDF(log)}
                        onTimeline={
                          (isAdmin(currentUser?.role) || currentUser?.canUseOperationalLog)
                            ? () => {
                                setSelectedLog(log);
                                setIsTimelineOpen(true);
                              }
                            : undefined
                        }
                        onCostAnalysis={() => {
                          const unidad = log.unidad || extraerUnidad(log.unidadId);
                          onSetActiveModule?.({ module: 'analisis_costos', selectedId: unidad });
                        }}
                      />
                    ))}
                  </div>

                  <div className="hidden md:block">
                    <DataTable<VehicleLog>
                      data={sortedLogs}
                      columns={columns}
                      keyExtractor={(l) => l.id}
                      getRowClassName={getRowClassName}
                      emptyMessage="No hay registros de bitácora que coincidan con la búsqueda."
                    />
                  </div>

                  {sortedLogs?.length === 0 && (
                    <div className="col-span-full text-center py-10 text-slate-500">
                      No hay registros de bitácora que coincidan con la búsqueda.
                    </div>
                  )}
                </>
              )}
            </>
          )}

          {isModalOpen && (
            <VehicleLogModal
              show={isModalOpen}
              onClose={(result?: any) => {
                if (result?.timelineId) {
                  setSelectedLog(prev => ({
                    ...(prev || {}),
                    ...(result.logDoc || {}),
                    timelineId: result.timelineId
                  }) as VehicleLog);
                }
                setIsModalOpen(false);
                onClearSelectedId?.();
              }}
              currentUser={currentUser}
              initialData={selectedLog}
              initialEmployees={employeesList}
              controlAlerts={controlAlerts}
            />
          )}

          {inspectionAlertLog && (
            <InspectionAlertsModal
              show={!!inspectionAlertLog}
              onClose={() => setInspectionAlertLog(null)}
              log={inspectionAlertLog}
            />
          )}
        </ModulePage>
      </div>
    );
  } catch (err) {
    console.error("🔥 [VehicleLogs] CRITICAL RENDER ERROR:", err);
    return (
      <div className="p-10 bg-red-50 border-2 border-red-100 rounded-2xl m-4">
        <h1 className="text-red-800 text-xl font-black mb-4 flex items-center gap-3">
          <FiInfo className="text-red-500" />
          Error al cargar Bitácora
        </h1>
        <pre className="text-xs bg-white p-4 rounded-lg overflow-auto max-h-60 border border-red-200">
          {String(err)}
        </pre>
        <div className="flex gap-4">
          <ActionButton
            onClick={() => window.location.reload()}
            className="mt-6 px-4 py-2 bg-red-600 text-white rounded-lg font-bold flex items-center gap-2"
            label="Reintentar"
            icon={<FiRefreshCcw className="w-4 h-4" />}
          />
          <ActionButton
            onClick={() => {}}
            className="mt-6 px-4 py-2 bg-slate-600 text-white rounded-lg font-bold"
            label="Ver detalles en consola"
          />
        </div>
      </div>
    );
  }
};
