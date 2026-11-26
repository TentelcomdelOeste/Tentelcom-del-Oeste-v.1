import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useInventoryMovements } from '../hooks/useInventoryMovements';
import { useInventory } from '../hooks/useInventory';
import { useQuotes } from '../hooks/useQuotes';
import { useMaterialRequests } from '../hooks/useMaterialRequests';
import { useInventoryProviders } from '../hooks/useInventoryProviders';
import { User } from '../utils/types';
import { InventoryMovementModal } from './InventoryMovementModal';
import { ProjectConsumptionModule } from './ProjectConsumptionModule';
import { DispatchModule } from './DispatchModule';
import { InventoryMovement } from '../inventoryMovementTypes';
import { ModulePage } from '../components/ui/ModulePage';
import { ModuleToolbar } from '../components/ui/ModuleToolbar';
import { FiList, FiPieChart, FiTruck } from "react-icons/fi";
import { exportMovementToExcel, exportMovementToPdf } from '../utils/export/inventoryExport';
import { normalizeOrigin } from '../utils/originUtils';
import { 
  DataTable, 
  TableColumn, 
  SearchInput, 
  ActionButton, 
  ACTION_ICONS, 
  ConfirmModal,
  IconButton,
  StatusBadge,
  Select
} from '../design-system';
import { getCostaRicaCurrentMonthAndYear, getMovementMonthAndYear, MONTH_OPTIONS } from '../utils/dateUtils';

interface InventoryMovementsModuleProps {
  currentUser: User;
  selectedId?: string;
  selectedKey?: string;
  onClearSelectedId?: () => void;
}

const InventoryMovementsModule: React.FC<InventoryMovementsModuleProps> = ({ currentUser, selectedId, selectedKey, onClearSelectedId }) => {
  const { 
    movements, 
    isLoading, 
    error, 
    addMovement, 
    updateMovement, 
    deleteMovement,
    loadMore,
    hasMore,
    loadingMore
  } = useInventoryMovements(currentUser);
  const { items: inventoryItems } = useInventory(currentUser, { fetchAll: true });
  const { quotes } = useQuotes(currentUser);
  const { requests } = useMaterialRequests(currentUser);

  // Estado para las pestañas
  const [activeTab, setActiveTab] = useState<'history' | 'consumption' | 'dispatch'>('history');

  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState<'Todos' | 'Entrada' | 'Salida' | 'Devolución'>('Todos');
  const [projectFilter, setProjectFilter] = useState('Todos');
  const defaultCR = useMemo(() => getCostaRicaCurrentMonthAndYear(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(String(defaultCR.month));
  const [selectedYear, setSelectedYear] = useState<string>(String(defaultCR.year));
  const [showModal, setShowModal] = useState(false);
  const [editingMovement, setEditingMovement] = useState<InventoryMovement | null>(null);

  // Años disponibles derivados de los movimientos más años por defecto
  const availableYears = useMemo(() => {
    const yearsSet = new Set<number>();
    const cr = getCostaRicaCurrentMonthAndYear();
    yearsSet.add(cr.year);
    yearsSet.add(2024);
    yearsSet.add(2025);
    yearsSet.add(2026);

    (movements || []).forEach(m => {
      const my = getMovementMonthAndYear(m);
      if (my) yearsSet.add(my.year);
    });

    const sortedYears = Array.from(yearsSet).sort((a, b) => b - a);
    return [
      { value: 'ALL', label: 'Todos los Años' },
      ...sortedYears.map(y => ({ value: String(y), label: String(y) }))
    ];
  }, [movements]);

  // --- AUTO-OPEN AND HIGHLIGHT FROM SEARCH ---
  const autoOpenedIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (selectedId && movements.length > 0) {
      if (autoOpenedIdRef.current !== selectedId) {
        const target = movements.find(m => m.id === selectedId);
        if (target) {
          autoOpenedIdRef.current = selectedId;
          setEditingMovement(target);
          setShowModal(true);
        }
      }
    }
  }, [selectedId, movements]);
  
  // Estado para modal de confirmación de eliminación
  const [confirmDeleteModal, setConfirmDeleteModal] = useState<{ show: boolean, movement: InventoryMovement | null }>({ show: false, movement: null });

  // Filtrar solo cotizaciones aprobadas para el selector de proyecto
  const approvedQuotes = useMemo(() => quotes.filter(q => q.estado === 'Aprobada'), [quotes]);

  // Proyectos únicos presentes en los movimientos para el filtro
  const projectsInHistory = useMemo(() => {
      const projects = new Map<string, string>();
      (movements || []).forEach(m => {
          if (m.projectId && m.projectName) {
              projects.set(m.projectId, m.projectName);
          }
      });
      return Array.from(projects.entries());
  }, [movements]);

  // Proveedores iniciales desde Inventario General para sincronizar catálogo
  const initialItemProviders = useMemo(() => {
      const providers = new Set<string>();
      inventoryItems.forEach(item => {
          if (item.providers) {
              item.providers.forEach(p => {
                  if (p.name && p.name.trim()) providers.add(p.name.trim());
              });
          }
      });
      return Array.from(providers);
  }, [inventoryItems]);

  const {
    providerNames: uniqueProviders,
    addProvider,
    deleteProvider
  } = useInventoryProviders(currentUser, initialItemProviders);

  const filteredMovements = useMemo(() => {
    // Si hay un ID seleccionado de la búsqueda y tenemos datos
    if (selectedId && movements.length > 0) {
      const target = movements.find(m => m.id === selectedId);
      if (target) return [target];
      // Si no se encuentra, mostramos la lista completa (fallback)
    }

    return (movements || []).filter(m => {
        const itemsMatch = m.items 
            ? m.items.some(i => (i.inventoryItemCode || "").toLowerCase().includes(searchTerm.toLowerCase()) || (i.inventoryItemName || "").toLowerCase().includes(searchTerm.toLowerCase()))
            : (m.inventoryItemCode || "").toLowerCase().includes(searchTerm.toLowerCase()) || (m.inventoryItemName || "").toLowerCase().includes(searchTerm.toLowerCase());

        const search = searchTerm.toLowerCase();
        const matchesSearch = itemsMatch || 
            (m.observations && m.observations.toLowerCase().includes(search)) ||
            (m.projectName && m.projectName.toLowerCase().includes(search)) ||
            (m.origin && m.origin.toLowerCase().includes(search)) ||
            (m.provider && m.provider.toLowerCase().includes(search)) ||
            (m.destination && m.destination.toLowerCase().includes(search)) ||
            (m.vehiculoId && m.vehiculoId.toLowerCase().includes(search)) ||
            (m.vehiculoAlias && m.vehiculoAlias.toLowerCase().includes(search)) ||
            (m.recipientName && m.recipientName.toLowerCase().includes(search)) ||
            (m.subtype && m.subtype.toLowerCase().includes(search)) ||
            (m.reference && m.reference.toLowerCase().includes(search)) ||
            (m.requestNumber && m.requestNumber.toLowerCase().includes(search)) ||
            (m.fdh && m.fdh.toLowerCase().includes(search)) ||
            (m.torre && m.torre.toLowerCase().includes(search));
        const matchesType = typeFilter === 'Todos' || m.type === typeFilter;
        const matchesProject = projectFilter === 'Todos' || m.projectId === projectFilter;
        
        const matchesDate = (() => {
          if (selectedMonth === 'ALL' && selectedYear === 'ALL') return true;
          const my = getMovementMonthAndYear(m);
          if (!my) return true;
          if (selectedMonth !== 'ALL' && my.month !== parseInt(selectedMonth, 10)) return false;
          if (selectedYear !== 'ALL' && my.year !== parseInt(selectedYear, 10)) return false;
          return true;
        })();

        return matchesSearch && matchesType && matchesProject && matchesDate;
    });
  }, [movements, searchTerm, typeFilter, projectFilter, selectedMonth, selectedYear, selectedId]);

  const handleEdit = useCallback((movement: InventoryMovement) => {
      setEditingMovement(movement);
      setShowModal(true);
  }, []);

  const handleModalSubmit = useCallback(async (data: any) => {
      if (editingMovement) {
          await updateMovement(editingMovement.id, data);
      } else {
          await addMovement(data);
      }
      setEditingMovement(null);
  }, [editingMovement, updateMovement, addMovement]);

  const handleDeleteClick = useCallback((movement: InventoryMovement) => {
      setConfirmDeleteModal({ show: true, movement });
  }, []);

  const confirmDelete = useCallback(async () => {
      if (confirmDeleteModal.movement) {
          try {
              await deleteMovement(confirmDeleteModal.movement.id);
              setConfirmDeleteModal({ show: false, movement: null });
          } catch (error) {
              alert("Error al eliminar el movimiento.");
          }
      }
  }, [confirmDeleteModal.movement, deleteMovement]);

  const handleCloseModal = useCallback(() => {
      setShowModal(false);
      setEditingMovement(null);
      onClearSelectedId?.();
  }, [onClearSelectedId]);

  // Definición de Columnas para DataTable
  const columns = useMemo<TableColumn<InventoryMovement>[]>(() => [
    {
        header: 'Tipo',
        align: 'center',
        width: '130px',
        render: (m) => {
            const isAssignment = 
                m.isAssignment || 
                m.originType === 'herramientas_asignadas' || 
                m.subtype === 'Asignación de Herramienta' ||
                m.subtype === 'Devolución de Herramienta' ||
                m.origin === 'HERRAMIENTAS Y EQUIPOS ASIGNADOS';

            const badgeVariant = m.type === 'Entrada' ? 'success' : m.type === 'Devolución' ? 'warning' : 'danger';
            const typeLabel = m.type === 'Entrada' ? '+ ENTRADA' : m.type === 'Devolución' ? '↺ DEVOLUCIÓN' : '- SALIDA';
            
            return (
                <div className="flex flex-col items-center gap-1">
                    <StatusBadge label={typeLabel} variant={badgeVariant} />
                    {isAssignment && (
                        <span className="text-[9px] font-bold text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                            {m.subtype || 'Asignación'}
                        </span>
                    )}
                </div>
            );
        }
    },
    {
        header: 'FDH',
        accessorKey: 'fdh',
        width: '80px',
        render: (m) => (
            <span className="text-xs text-slate-600 font-mono">
                {m.fdh || '---'}
            </span>
        )
    },
    {
        header: 'Identificador',
        render: (m) => (
            <div className="flex flex-col">
                <span className="text-[10px] font-mono text-blue-600 font-bold bg-blue-50 px-1.5 py-0.5 rounded border border-blue-100 w-fit">
                    {m.requestNumber || '---'}
                </span>
                <span className="text-[9px] text-slate-400 font-medium mt-1">{m.date || '---'}</span>
            </div>
        )
    },
    {
        header: 'PROYECTO / ORIGEN',
        render: (m) => {
            const isAssignment = 
                m.isAssignment || 
                m.originType === 'herramientas_asignadas' || 
                m.subtype === 'Asignación de Herramienta' ||
                m.subtype === 'Devolución de Herramienta' ||
                m.origin === 'HERRAMIENTAS Y EQUIPOS ASIGNADOS';

            if (isAssignment) {
                if (m.projectName && m.projectName.trim() !== '') {
                    return (
                        <div className="flex flex-col">
                            <span className="text-xs font-bold text-slate-900">
                                {m.projectNumber ? `[${m.projectNumber}] ` : ''}{m.projectName}
                            </span>
                            <span className="text-[10px] text-blue-600 font-medium">
                                Custodia: {m.destination || m.recipientName || 'Colaborador / Unidad'}
                            </span>
                        </div>
                    );
                }
                return (
                    <div className="flex flex-col">
                        <span className="text-xs font-bold text-slate-900">
                            HERRAMIENTAS Y EQUIPOS ASIGNADOS
                        </span>
                        {(m.destination || m.recipientName) && (
                            <span className="text-[10px] text-slate-500 font-medium">
                                Custodia: {m.destination || m.recipientName}
                            </span>
                        )}
                    </div>
                );
            }

            if (m.type === 'Entrada' && (m.origin === 'Proveedor' || normalizeOrigin(m.origin) === 'Proveedor')) {
                return (
                    <div className="flex flex-col">
                        <span className="text-xs font-bold text-slate-900">
                            PROVEEDOR
                        </span>
                        <span className="text-[10px] text-blue-600 font-medium">
                            {m.provider || 'Proveedor no especificado'}
                        </span>
                        {(m.destinationType === 'BODEGA_VEHICULAR' || m.vehiculoId) && (
                            <span className="text-[10px] text-emerald-700 font-bold mt-0.5">
                                Destino: {m.destination || `Bodega Vehicular ${m.vehiculoAlias || m.vehiculoId}`}
                            </span>
                        )}
                    </div>
                );
            }

            if (m.projectName && m.projectName.trim() !== '') {
                return (
                    <div className="flex flex-col">
                        <span className="text-xs font-bold text-slate-900">
                            {m.projectCode ? `[${m.projectCode}] ` : ''}{m.projectName}
                        </span>
                        {m.origin && (
                            <span className="text-[10px] text-slate-400 font-medium">
                                {normalizeOrigin(m.origin)}
                            </span>
                        )}
                    </div>
                );
            }

            return (
                <div className="flex flex-col">
                    <span className="text-xs font-medium text-slate-700">
                        {normalizeOrigin(m.origin || '---')}
                    </span>
                    {m.type === 'Entrada' && (m.destinationType === 'BODEGA_VEHICULAR' || m.vehiculoId) && (
                        <span className="text-[10px] text-emerald-700 font-bold mt-0.5">
                            Destino: {m.destination || `Bodega Vehicular ${m.vehiculoAlias || m.vehiculoId}`}
                        </span>
                    )}
                </div>
            );
        }
    },
    {
        header: 'Acciones',
        align: 'center',
        width: '180px',
        render: (m) => (
            <div className="flex justify-center items-center gap-2">
                <IconButton 
                    icon={<ACTION_ICONS.excel />} 
                    onClick={() => exportMovementToExcel(m)} 
                    variant="success" 
                    title="Exportar Excel" 
                />
                <IconButton 
                    icon={<ACTION_ICONS.pdf />} 
                    onClick={() => exportMovementToPdf(m)} 
                    variant="danger" 
                    title="Exportar PDF" 
                />
                <IconButton 
                    icon={<ACTION_ICONS.edit />} 
                    onClick={() => handleEdit(m)} 
                    variant="primary" 
                    title="Editar Movimiento" 
                />
                <IconButton 
                    icon={<ACTION_ICONS.delete />} 
                    onClick={() => handleDeleteClick(m)} 
                    variant="danger" 
                    title="Eliminar Movimiento" 
                />
            </div>
        )
    }
  ], [handleEdit, handleDeleteClick]);

  return (
    <div className="-mx-2 md:-mx-4 -mt-4">
    <ModulePage 
      title="Movimientos de Inventario" 
      subtitle="Trazabilidad completa de entradas, salidas y devoluciones de materiales."
    >
          <ModuleToolbar>
              <div className="flex border-b border-slate-200 overflow-x-auto w-full md:w-auto">
                  {selectedId ? (
                    <div className="flex items-center gap-3 bg-yellow-50 border border-yellow-200 px-4 py-2 rounded-xl animate-in slide-in-from-top-2 duration-300">
                        <span className="text-xs font-bold text-yellow-800">Mostrando resultado de búsqueda</span>
                        <ActionButton 
                            onClick={onClearSelectedId} 
                            label="Ver todos" 
                            variant="secondary" 
                            className="h-7 px-3 text-[10px] bg-white border-yellow-300 text-yellow-700 hover:bg-yellow-100"
                        />
                    </div>
                  ) : (
                    <>
                      <ActionButton 
                          onClick={() => setActiveTab('history')} 
                          className={`px-6 py-3 text-xs font-black uppercase tracking-widest transition-all border-b-2 whitespace-nowrap rounded-none bg-transparent shadow-none min-h-0 ${activeTab === 'history' ? 'border-purple-600 text-purple-700' : 'border-transparent text-slate-400 hover:text-slate-600'}`}
                          variant="secondary"
                          label="Historial"
                          icon={<FiList />}
                      />
                      <ActionButton 
                          onClick={() => setActiveTab('consumption')} 
                          className={`px-6 py-3 text-xs font-black uppercase tracking-widest transition-all border-b-2 whitespace-nowrap rounded-none bg-transparent shadow-none min-h-0 ${activeTab === 'consumption' ? 'border-purple-600 text-purple-700' : 'border-transparent text-slate-400 hover:text-slate-600'}`}
                          variant="secondary"
                          label="Consumo por Proyecto"
                          icon={<FiPieChart />}
                      />
                      <ActionButton 
                          onClick={() => setActiveTab('dispatch')} 
                          className={`px-6 py-3 text-xs font-black uppercase tracking-widest transition-all border-b-2 whitespace-nowrap rounded-none bg-transparent shadow-none min-h-0 ${activeTab === 'dispatch' ? 'border-purple-600 text-purple-700' : 'border-transparent text-slate-400 hover:text-slate-600'}`}
                          variant="secondary"
                          label="Despacho"
                          icon={<FiTruck />}
                      />
                    </>
                  )}
              </div>

              <ActionButton onClick={() => { setEditingMovement(null); setShowModal(true); }} label="Registrar Movimiento" />
          </ModuleToolbar>

          <div className="mt-6">
              {activeTab === 'history' && (
                  <div className="space-y-6">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                          <SearchInput placeholder="Buscar por Proyecto, ID (SOL-XXXX), FDH..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} />
                          <Select
                              options={[
                                  { label: 'Todos los Tipos', value: 'Todos' },
                                  { label: 'Entradas', value: 'Entrada' },
                                  { label: 'Salidas', value: 'Salida' },
                                  { label: 'Devoluciones', value: 'Devolución' }
                              ]}
                              value={typeFilter}
                              onChange={val => setTypeFilter(val as any)}
                              className="w-full"
                              isSearchable={false}
                          />
                          <Select
                              options={[
                                  { label: 'Todos los Proyectos', value: 'Todos' },
                                  ...projectsInHistory.map(([id, name]) => ({ label: name, value: id }))
                              ]}
                              value={projectFilter}
                              onChange={val => setProjectFilter(val)}
                              className="w-full"
                              isSearchable={false}
                          />
                          <Select
                              options={MONTH_OPTIONS}
                              value={selectedMonth}
                              onChange={val => setSelectedMonth(val)}
                              className="w-full text-xs"
                              isSearchable={false}
                          />
                          <Select
                              options={availableYears}
                              value={selectedYear}
                              onChange={val => setSelectedYear(val)}
                              className="w-full text-xs"
                              isSearchable={false}
                          />
                      </div>

                      <DataTable 
                        data={filteredMovements} 
                        columns={columns} 
                        keyExtractor={(m: InventoryMovement) => m.id} 
                        isLoading={isLoading} 
                        emptyMessage="No se encontraron movimientos registrados." 
                        hasMore={hasMore}
                        onLoadMore={loadMore}
                        isLoadingMore={loadingMore}
                        enableVirtualization={true}
                        virtualHeight={600}
                        highlightedId={selectedId}
                      />
                  </div>
              )}

              {activeTab === 'consumption' && (
                  <ProjectConsumptionModule 
                      movements={movements} 
                      inventoryItems={inventoryItems} 
                      currentUser={currentUser} 
                      initialSearch={searchTerm}
                  />
              )}
              {activeTab === 'dispatch' && <DispatchModule currentUser={currentUser} inventoryItems={inventoryItems} />}
          </div>

          <InventoryMovementModal 
              show={showModal} 
              onClose={handleCloseModal} 
              onSubmit={handleModalSubmit} 
              currentUser={currentUser} 
              inventoryItems={inventoryItems} 
              approvedQuotes={approvedQuotes}
              requests={requests}
              initialData={editingMovement}
              uniqueProviders={uniqueProviders}
              onAddProvider={addProvider}
              onDeleteProvider={deleteProvider}
          />
          
          <ConfirmModal show={confirmDeleteModal.show} onClose={() => setConfirmDeleteModal({ show: false, movement: null })} onConfirm={confirmDelete} title="¿Eliminar Movimiento?" description="Esta acción eliminará el registro del movimiento. ¿Deseas continuar?" />
      </ModulePage>
    </div>
  );
};

export default InventoryMovementsModule;