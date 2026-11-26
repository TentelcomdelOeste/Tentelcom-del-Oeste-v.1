import React, { useState, useMemo, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { db } from '../firebase';
import { collection, query, orderBy, onSnapshot } from 'firebase/firestore';
import { InventoryItem } from '../inventoryTypes';
import { User } from '../utils/types';
import { useMaterialReports } from '../hooks/useMaterialReports';
import useLockBodyScroll from '../hooks/useLockBodyScroll';
import { useConfirm, DataTable, TableColumn, IconButton, Select } from '../design-system';
import { formatCurrency } from '../utils/formatCurrency';
import { InventoryMovement } from '../inventoryMovementTypes';
import { getCostaRicaCurrentMonthAndYear, getMovementMonthAndYear, MONTH_OPTIONS } from '../utils/dateUtils';
import { 
  FiX, 
  FiMapPin, 
  FiBox, 
  FiDatabase, 
  FiTag, 
  FiClock, 
  FiCamera, 
  FiTrash2, 
  FiChevronLeft, 
  FiChevronRight, 
  FiUpload, 
  FiRefreshCw, 
  FiLoader,
  FiChevronDown,
  FiChevronUp,
  FiFileText,
  FiUser,
  FiTruck,
  FiCheckCircle,
  FiAlertCircle
} from "react-icons/fi";
import { uploadImageToStorage, uploadProcessedImageToStorage, deleteImageFromStorage } from '../utils/storageUtils';
import { ImageViewerModal } from '../components/ImageViewerModal';
import { OptimizedImage } from '../components/OptimizedImage';
import { isHistoricalItem, optimizeHistoricalItemImages } from '../utils/historicalImageOptimizer';
import { OriginalImageContextMenu, useImageContextMenu } from '../components/OriginalImageContextMenu';
import { getItemImageSet } from '../utils/imageUtils';

interface InventoryDetailModalProps {
  show: boolean;
  onClose: () => void;
  item: InventoryItem | null;
  currentUser: User;
  onImageUpdate?: (imageUrl: string, thumbnailUrl?: string, originalImageUrl?: string) => void;
  onImagesUpdate?: (imageUrls: string[], thumbnailUrls?: string[], originalImageUrls?: string[]) => void;
}

/**
 * Tarjeta de Trazabilidad Completa de Movimientos de Inventario
 */
const MovementTraceabilityCard: React.FC<{
  movement: InventoryMovement;
  item: InventoryItem;
  requestMap: Map<string, any>;
}> = ({ movement, item, requestMap }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  // Parse date & time
  const dateObj = new Date(movement.createdAt || movement.date);
  const formattedDate = !isNaN(dateObj.getTime())
    ? dateObj.toLocaleDateString(undefined, { day: '2-digit', month: '2-digit', year: 'numeric' })
    : movement.date || 'N/D';
  const formattedTime = !isNaN(dateObj.getTime())
    ? dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  // Get item-specific quantity, pricing and currency
  let itemQty = movement.quantity || 0;
  let itemUnitPrice = movement.unitPrice;
  let itemCurrency: 'USD' | 'CRC' | undefined = undefined;
  let itemDetail: any = null;
  
  if (movement.items && movement.items.length > 0) {
    const detail = movement.items.find(i => i.inventoryItemId === item.id);
    if (detail) {
      itemDetail = detail;
      itemQty = detail.quantity;
      if (detail.unitCost !== undefined) {
        itemUnitPrice = detail.unitCost;
      } else if (detail.unitPrice !== undefined) {
        itemUnitPrice = detail.unitPrice;
      }
      if (detail.currency) itemCurrency = detail.currency;
    }
  }

  // Si no está definido a nivel de ítem, verificar moneda a nivel de movimiento o campos legacy
  if (!itemCurrency) {
    if (movement.currency) {
      itemCurrency = movement.currency;
    } else if ((movement as any).moneda) {
      itemCurrency = (movement as any).moneda;
    }
  }

  // Fallback para movimientos históricos que no tengan moneda almacenada:
  // Usa la moneda del material del inventario sin asumir la moneda del movimiento más reciente
  const effectiveCurrency: 'USD' | 'CRC' = itemCurrency || item.currency || 'USD';

  // Cross-reference related request if available
  const relatedRequest = movement.linkedRequestId
    ? requestMap.get(movement.linkedRequestId)
    : movement.requestNumber
    ? requestMap.get(movement.requestNumber)
    : null;

  const requesterName =
    (relatedRequest as any)?.user ||
    (relatedRequest as any)?.requestedBy ||
    (relatedRequest as any)?.requesterName ||
    movement.userName ||
    'N/D';

  const isEntrada = movement.type === 'Entrada';
  const isSalida = movement.type === 'Salida';
  const isDevolucion = movement.type === 'Devolución';

  const badgeStyle = isEntrada
    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
    : isSalida
    ? 'bg-rose-100 text-rose-800 border-rose-200'
    : isDevolucion
    ? 'bg-blue-100 text-blue-800 border-blue-200'
    : 'bg-indigo-100 text-indigo-800 border-indigo-200';

  const qtySign = isEntrada || isDevolucion ? '+' : '-';
  const qtyColor = isEntrada || isDevolucion ? 'text-emerald-700' : 'text-rose-700';

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-2xs hover:shadow-xs transition-all overflow-hidden">
      {/* Resumen Superior */}
      <div 
        onClick={() => setIsExpanded(prev => !prev)}
        className="p-3 sm:p-3.5 bg-slate-50/70 hover:bg-slate-100/60 cursor-pointer flex flex-wrap items-center justify-between gap-3 border-b border-slate-100"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <span className={`px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider border shadow-2xs shrink-0 ${badgeStyle}`}>
            {movement.type}
          </span>
          <div className="flex flex-col min-w-0">
            <span className="text-xs font-black text-slate-800 flex items-center gap-1.5 flex-wrap">
              <span>{formattedDate}</span>
              {formattedTime && <span className="text-[10px] text-slate-400 font-semibold">({formattedTime})</span>}
              {isEntrada && (movement.destinationType === 'BODEGA_VEHICULAR' || movement.vehiculoId) && (
                <span className="px-2 py-0.5 rounded text-[9px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                  Destino: {movement.destination || (movement.vehiculoAlias ? `Bodega Vehicular ${movement.vehiculoAlias}` : `Bodega Vehicular ${movement.vehiculoId}`)}
                </span>
              )}
            </span>
            {movement.requestNumber && (
              <span className="text-[10px] font-black text-blue-700 font-mono truncate">
                {movement.requestNumber}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="flex flex-col items-end">
            <span className={`text-sm font-black font-mono ${qtyColor}`}>
              {qtySign}{Math.abs(itemQty)} {item.unit || 'Unid.'}
            </span>
            {itemUnitPrice !== undefined && itemUnitPrice > 0 && (
              <span className="text-[10px] font-mono text-slate-500 font-bold">
                {formatCurrency(itemUnitPrice, effectiveCurrency)} c/u
              </span>
            )}
          </div>
          <button 
            type="button"
            className="p-1 text-slate-400 hover:text-slate-600 transition-colors"
            aria-label="Expandir detalle"
          >
            {isExpanded ? <FiChevronUp className="text-base" /> : <FiChevronDown className="text-base" />}
          </button>
        </div>
      </div>

      {/* Detalle Desplegable de Trazabilidad */}
      {isExpanded && (
        <div className="p-3 sm:p-4 bg-white space-y-3 animate-in fade-in duration-200 text-xs">
          
          {/* CASO 1: SALIDA POR SOLICITUD / DESPACHO */}
          {isSalida && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 bg-rose-50/30 p-3 rounded-lg border border-rose-100/60">
                <div>
                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">N° Solicitud</span>
                  <span className="font-mono font-black text-blue-700 text-xs">
                    {movement.requestNumber || (movement.linkedRequestId ? `SOL-${movement.linkedRequestId.slice(0, 6)}` : 'N/D')}
                  </span>
                </div>
                <div>
                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Solicitante</span>
                  <span className="font-bold text-slate-800">{requesterName}</span>
                </div>
                <div>
                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Proyecto / Origen</span>
                  <span className="font-bold text-slate-800">
                    {movement.projectName || movement.projectCode ? `${movement.projectCode ? movement.projectCode + ' - ' : ''}${movement.projectName || ''}` : movement.origin || 'N/D'}
                  </span>
                </div>
                <div>
                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">FDH / Torre</span>
                  <span className="font-bold text-slate-800">{movement.fdh || movement.torre || 'N/D'}</span>
                </div>
                <div>
                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Lugar / Distrito</span>
                  <span className="font-bold text-slate-800">{movement.locationDetails || 'N/D'}</span>
                </div>
                <div>
                  <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Despachado / Registrado Por</span>
                  <span className="font-bold text-slate-800">{movement.userName || 'N/D'}</span>
                </div>
              </div>

              {/* DESGLOSE COSTEO PEPS (FIFO) */}
              {(itemDetail?.fifoLayersConsumed && itemDetail.fifoLayersConsumed.length > 0) || (movement.fifoLayersConsumed && movement.fifoLayersConsumed.length > 0) ? (
                <div className="pt-2 border-t border-rose-100 bg-rose-50/40 p-3 rounded-lg border">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[9px] font-black uppercase text-rose-800 tracking-wider flex items-center gap-1.5">
                      <FiCheckCircle className="text-emerald-600" />
                      Desglose de Capas Consumidas (PEPS / FIFO)
                    </span>
                    <span className="text-[9px] font-bold text-rose-700 bg-rose-100/80 px-2 py-0.5 rounded font-mono">
                      {itemDetail?.costMethod || movement.costMethod || 'FIFO'}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {((itemDetail?.fifoLayersConsumed || movement.fifoLayersConsumed) as any[]).map((layer: any, idx: number) => (
                      <div key={idx} className="flex flex-wrap items-center justify-between text-[11px] font-mono bg-white p-2 rounded border border-rose-100">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-700">{layer.date}</span>
                          {layer.invoiceReference && (
                            <span className="text-slate-400 text-[10px]">Ref: {layer.invoiceReference}</span>
                          )}
                          {layer.provider && (
                            <span className="text-slate-500 font-semibold text-[10px] truncate max-w-[140px]">({layer.provider})</span>
                          )}
                        </div>
                        <div className="font-bold text-slate-800">
                          {layer.quantityConsumed} {item.unit || 'und'} × {formatCurrency(layer.unitCost, effectiveCurrency)} = {formatCurrency(layer.subtotal, effectiveCurrency)}
                        </div>
                      </div>
                    ))}
                    {itemDetail?.uncoveredQuantity && itemDetail.uncoveredQuantity > 0 && (
                      <div className="text-[10px] text-amber-800 bg-amber-50 p-2 rounded border border-amber-200 font-medium">
                        ⚠️ {itemDetail.uncoveredQuantity} {item.unit || 'und'} valoradas con precio de referencia del catálogo (saldo inicial sin compras registradas en el sistema).
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {/* CASO 2: DEVOLUCIÓN */}
          {isDevolucion && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 bg-blue-50/30 p-3 rounded-lg border border-blue-100/60">
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">ID Devolución</span>
                <span className="font-mono font-black text-blue-700 text-xs">
                  {movement.requestNumber || movement.reference || 'N/D'}
                </span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Proyecto / Código</span>
                <span className="font-bold text-slate-800">
                  {movement.projectName || movement.projectCode ? `${movement.projectCode ? movement.projectCode + ' - ' : ''}${movement.projectName || ''}` : 'N/D'}
                </span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Torre / FDH</span>
                <span className="font-bold text-slate-800">{movement.fdh || movement.torre || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Lugar / Distrito</span>
                <span className="font-bold text-slate-800">{movement.locationDetails || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Persona que Entrega</span>
                <span className="font-bold text-slate-800">{movement.userName || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Persona que Recibe</span>
                <span className="font-bold text-slate-800">{movement.recipientName || movement.destination || 'N/D'}</span>
              </div>
            </div>
          )}

          {/* CASO 3: ENTRADA DE PROVEEDOR / DIRECTA */}
          {isEntrada && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 bg-emerald-50/30 p-3 rounded-lg border border-emerald-100/60">
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Proveedor</span>
                <span className="font-bold text-slate-800">{movement.provider || movement.origin || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Destino</span>
                <span className={`font-bold ${movement.destinationType === 'BODEGA_VEHICULAR' || movement.vehiculoId ? 'text-blue-700' : 'text-slate-800'}`}>
                  {movement.destination || (movement.vehiculoId ? `Bodega Vehicular ${movement.vehiculoAlias || movement.vehiculoId}` : 'Inventario General')}
                </span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Precio Unit. (sin IVA)</span>
                <span className="font-mono font-bold text-slate-800">
                  {itemUnitPrice !== undefined ? formatCurrency(itemUnitPrice, effectiveCurrency) : 'N/D'}
                </span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Precio con IVA (13%)</span>
                <span className="font-mono font-black text-emerald-700">
                  {itemUnitPrice !== undefined ? formatCurrency(itemUnitPrice * 1.13, effectiveCurrency) : 'N/D'}
                </span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Factura / Referencia</span>
                <span className="font-mono font-bold text-slate-800">{(movement as any).factura || movement.reference || movement.requestNumber || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Registrado por</span>
                <span className="font-bold text-slate-800">{movement.userName || 'N/D'}</span>
              </div>
            </div>
          )}

          {/* CASO 4: OTROS MOVIMIENTOS / AJUSTES / TRANSFERENCIAS */}
          {!isSalida && !isDevolucion && !isEntrada && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200/80">
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Origen / Subtipo</span>
                <span className="font-bold text-slate-800">{movement.origin || movement.subtype || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Destino</span>
                <span className="font-bold text-slate-800">{movement.destination || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Responsable</span>
                <span className="font-bold text-slate-800">{movement.userName || movement.assignedBy || 'N/D'}</span>
              </div>
              <div>
                <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block">Referencia</span>
                <span className="font-mono font-bold text-slate-800">{movement.reference || movement.requestNumber || 'N/D'}</span>
              </div>
            </div>
          )}

          {/* OBSERVACIONES / NOTAS */}
          {(movement.observations || movement.reason) && (
            <div className="pt-2 border-t border-slate-100">
              <span className="text-[9px] font-black uppercase text-slate-400 tracking-wider block mb-0.5">Observaciones / Comentarios</span>
              <p className="text-xs text-slate-600 font-medium italic bg-slate-50 p-2 rounded border border-slate-100">
                {movement.observations || movement.reason}
              </p>
            </div>
          )}

        </div>
      )}
    </div>
  );
};

export const InventoryDetailModal: React.FC<InventoryDetailModalProps> = ({ show, onClose, item, currentUser, onImageUpdate, onImagesUpdate }) => {
  useLockBodyScroll(show);

  // Estado para la carga de movimientos específicos del ítem (sin límite global de 50)
  const [itemMovements, setItemMovements] = useState<InventoryMovement[]>([]);
  const [isLoadingMovements, setIsLoadingMovements] = useState<boolean>(true);

  // Inicializar selectores con Mes y Año actuales de Costa Rica por defecto
  const defaultCR = useMemo(() => getCostaRicaCurrentMonthAndYear(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(String(defaultCR.month));
  const [selectedYear, setSelectedYear] = useState<string>(String(defaultCR.year));

  // Resetear filtros al cambiar de ítem o abrir modal
  useEffect(() => {
    if (show) {
      const cr = getCostaRicaCurrentMonthAndYear();
      setSelectedMonth(String(cr.month));
      setSelectedYear(String(cr.year));
    }
  }, [show, item?.id]);

  // Consultar todos los movimientos en Firestore que correspondan a este ítem
  useEffect(() => {
    if (!show || !item) {
      setItemMovements([]);
      return;
    }

    setIsLoadingMovements(true);
    const q = query(
      collection(db, "inventory_movements"),
      orderBy("createdAt", "desc")
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list: InventoryMovement[] = [];
      const seenIds = new Set<string>();

      const targetCode = item.code ? item.code.trim().toLowerCase() : '';

      snapshot.docs.forEach(docSnap => {
        const data = docSnap.data() as InventoryMovement;
        const movId = docSnap.id;

        const matchesId = data.inventoryItemId === item.id;
        const matchesCode = Boolean(targetCode && data.inventoryItemCode && data.inventoryItemCode.trim().toLowerCase() === targetCode);
        const matchesInItems = Boolean(data.items && Array.isArray(data.items) && data.items.some(
          (i: any) => i.inventoryItemId === item.id || (targetCode && i.inventoryItemCode && i.inventoryItemCode.trim().toLowerCase() === targetCode)
        ));

        if ((matchesId || matchesCode || matchesInItems) && !seenIds.has(movId)) {
          seenIds.add(movId);
          list.push({ ...data, id: movId });
        }
      });

      setItemMovements(list);
      setIsLoadingMovements(false);
    }, (err) => {
      console.error("Error cargando historial del material:", err);
      setIsLoadingMovements(false);
    });

    return () => unsubscribe();
  }, [show, item?.id, item?.code]);

  const confirm = useConfirm();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [touchStartX, setTouchStartX] = useState<number | null>(null);
  const [replacingIndex, setReplacingIndex] = useState<number | null>(null);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [isOptimizingHistorical, setIsOptimizingHistorical] = useState<boolean>(false);
  const replacingIndexRef = useRef<number | null>(null);

  const handleOptimizeHistorical = async () => {
    if (!item) return;
    setIsOptimizingHistorical(true);
    try {
      const res = await optimizeHistoricalItemImages(item);
      if (res.success && res.updatedFields && Object.keys(res.updatedFields).length > 0) {
        if (onImagesUpdate && res.updatedFields.imageUrls && res.updatedFields.thumbnailUrls) {
          onImagesUpdate(
            res.updatedFields.imageUrls,
            res.updatedFields.thumbnailUrls,
            res.updatedFields.originalImageUrls
          );
        } else if (onImageUpdate && res.updatedFields.imageUrl && res.updatedFields.thumbnailUrl) {
          onImageUpdate(
            res.updatedFields.imageUrl,
            res.updatedFields.thumbnailUrl,
            res.updatedFields.originalImageUrl
          );
        }
      }
    } catch (err) {
      console.error("Error al optimizar imagen histórica:", err);
    } finally {
      setIsOptimizingHistorical(false);
    }
  };

  // Estado previewGallery igual al de Bodegas Vehiculares (VehicleInventoryTab.tsx)
  const [previewGallery, setPreviewGallery] = useState<{
    images: string[];
    currentIndex: number;
    title: string;
    code: string;
  } | null>(null);

  const [lastTap, setLastTap] = useState<{ id: string; time: number }>({ id: '', time: 0 });
  const [touchStartY, setTouchStartY] = useState<number | null>(null);

  useEffect(() => {
    replacingIndexRef.current = replacingIndex;
  }, [replacingIndex]);

  const imageSet = useMemo(() => getItemImageSet(item), [item]);
  const currentImages = imageSet.hdImages.length > 0 ? imageSet.hdImages : imageSet.thumbnails;
  const currentThumbnails = imageSet.thumbnails.length > 0 ? imageSet.thumbnails : currentImages;
  const currentOriginals = imageSet.originals;

  const selectedOriginalUrl =
    currentOriginals[selectedIndex] ||
    currentOriginals[0] ||
    currentImages[selectedIndex] ||
    currentImages[0] ||
    null;

  const { menuPosition, closeMenu, bindEvents } = useImageContextMenu(
    currentUser,
    selectedOriginalUrl,
    item?.code,
    selectedIndex
  );

  // Keep selectedIndex in bounds if currentImages length changes
  useEffect(() => {
    if (selectedIndex >= currentImages.length && currentImages.length > 0) {
      setSelectedIndex(currentImages.length - 1);
    } else if (currentImages.length === 0) {
      setSelectedIndex(0);
    }
  }, [currentImages, selectedIndex]);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewGallery) {
          handleClosePreviewGallery();
        } else if (show) {
          onClose();
        }
      }
    };
    if (show || previewGallery) window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [show, onClose, previewGallery]);

  const handlePrevImage = () => {
    if (currentImages.length <= 1) return;
    setSelectedIndex(prev => (prev > 0 ? prev - 1 : currentImages.length - 1));
  };

  const handleNextImage = () => {
    if (currentImages.length <= 1) return;
    setSelectedIndex(prev => (prev < currentImages.length - 1 ? prev + 1 : 0));
  };

  const isMobileDevice = () => {
    if (typeof window === 'undefined') return false;
    const isTouch = 'ontouchstart' in window || (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
    const isSmallScreen = window.innerWidth < 1024;
    return isTouch || isSmallScreen;
  };

  const openPreviewGallery = (indexToOpen: number) => {
    if (!currentImages || currentImages.length === 0) return;
    setPreviewGallery({
      images: currentImages,
      currentIndex: indexToOpen,
      title: item?.description || 'Imagen de referencia',
      code: item?.code || ''
    });
  };

  const handleClosePreviewGallery = () => {
    if (previewGallery) {
      setSelectedIndex(previewGallery.currentIndex);
    }
    setPreviewGallery(null);
  };

  // Lógica de click / doble toque idéntica a VehicleInventoryTab.tsx
  const handleImageDoubleClick = (e: React.SyntheticEvent) => {
    if (!currentImages || currentImages.length === 0) return;
    if (!isMobileDevice()) return;
    e.stopPropagation();
    openPreviewGallery(selectedIndex);
  };

  const handleImageClick = (e?: React.MouseEvent | React.TouchEvent) => {
    if (!currentImages || currentImages.length === 0) return;
    if (!isMobileDevice()) return;

    const now = Date.now();
    const itemId = item?.id || item?.code || 'inventory-item';
    if (lastTap.id === itemId && now - lastTap.time < 350) {
      if (e) e.stopPropagation();
      openPreviewGallery(selectedIndex);
      setLastTap({ id: '', time: 0 });
    } else {
      setLastTap({ id: itemId, time: now });
      // Para asegurar respuesta ágil en pantallas táctiles móviles:
      openPreviewGallery(selectedIndex);
    }
  };

  // Handlers para la galería de vista previa (previewGallery) de Bodegas Vehiculares

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches && e.touches.length > 0) {
      setTouchStartX(e.touches[0].clientX);
      setTouchStartY(e.touches[0].clientY);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX === null || !e.changedTouches || e.changedTouches.length === 0) return;
    const touchEndX = e.changedTouches[0].clientX;
    const touchEndY = e.changedTouches[0].clientY;
    const deltaX = touchEndX - touchStartX;
    const deltaY = touchEndY - (touchStartY !== null ? touchStartY : touchEndY);

    if (deltaX > 40 && Math.abs(deltaY) < 40) {
      handlePrevImage();
    } else if (deltaX < -40 && Math.abs(deltaY) < 40) {
      handleNextImage();
    } else if (Math.abs(deltaX) < 15 && Math.abs(deltaY) < 15 && isMobileDevice()) {
      handleImageClick(e);
    }
    setTouchStartX(null);
    setTouchStartY(null);
  };

  const emitImagesUpdate = (newImages: string[], newThumbnails: string[], newOriginals: string[]) => {
    if (onImagesUpdate) {
      onImagesUpdate(newImages, newThumbnails, newOriginals);
    } else if (onImageUpdate) {
      onImageUpdate(
        newImages.length > 0 ? newImages[0] : '',
        newThumbnails.length > 0 ? newThumbnails[0] : '',
        newOriginals.length > 0 ? newOriginals[0] : ''
      );
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !item) return;

    if (!file.type.startsWith('image/')) {
      alert("Por favor seleccione un archivo de imagen válido.");
      return;
    }

    try {
      setIsUploading(true);
      const isReplacing = replacingIndexRef.current !== null && replacingIndexRef.current < currentImages.length;
      
      // Target folder based on item ID (or code as fallback)
      const folderPath = `inventory/${item.id || item.code || 'unknown'}`;
      
      // Desired filename: e.g., image-1, image-2
      const targetIndex = isReplacing ? replacingIndexRef.current! : currentImages.length;
      const baseFileName = `image-${targetIndex + 1}`;
      
      // Upload raw original, processed HD, and Thumbnail images to Firebase Storage
      const { originalUrl, hdUrl, thumbnailUrl } = await uploadProcessedImageToStorage(file, folderPath, baseFileName);
      
      let nextImages = [...currentImages];
      let nextThumbnails = [...currentThumbnails];
      let nextOriginals = [...currentOriginals];

      // Ensure thumbnails and originals arrays match images array length before replacement/addition
      while (nextThumbnails.length < nextImages.length) {
        nextThumbnails.push(nextImages[nextThumbnails.length]);
      }
      while (nextOriginals.length < nextImages.length) {
        nextOriginals.push(nextImages[nextOriginals.length]);
      }
      
      let oldImageUrlToClean: string | null = null;
      let oldThumbUrlToClean: string | null = null;
      let oldOriginalUrlToClean: string | null = null;
      
      if (isReplacing) {
        const replaceIdx = replacingIndexRef.current!;
        oldImageUrlToClean = nextImages[replaceIdx];
        oldThumbUrlToClean = nextThumbnails[replaceIdx];
        oldOriginalUrlToClean = nextOriginals[replaceIdx];

        nextImages[replaceIdx] = hdUrl;
        nextThumbnails[replaceIdx] = thumbnailUrl;
        nextOriginals[replaceIdx] = originalUrl;
        setSelectedIndex(replaceIdx);
      } else if (nextImages.length < 4) {
        nextImages.push(hdUrl);
        nextThumbnails.push(thumbnailUrl);
        nextOriginals.push(originalUrl);
        setSelectedIndex(nextImages.length - 1);
      }
      
      // Update Firestore references
      emitImagesUpdate(nextImages, nextThumbnails, nextOriginals);
      
      // Clean up old images if replacing
      const urlsToClean = new Set([oldImageUrlToClean, oldThumbUrlToClean, oldOriginalUrlToClean].filter(Boolean) as string[]);
      for (const url of urlsToClean) {
        await deleteImageFromStorage(url).catch(console.error);
      }

    } catch (error) {
      console.error("Error uploading image:", error);
      alert("Hubo un error al subir la imagen. Por favor intente nuevamente.");
    } finally {
      setReplacingIndex(null);
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteImage = async () => {
    if (currentImages.length === 0 || selectedIndex < 0 || selectedIndex >= currentImages.length) return;
    const indexToDelete = selectedIndex;

    const shouldDelete = await confirm({
      title: "¿Eliminar imagen de referencia?",
      description: `¿Está seguro de eliminar la imagen #${indexToDelete + 1} del material "${item?.description || ''}"? Esta acción no se puede deshacer.`,
      confirmLabel: "ELIMINAR",
      variant: "danger"
    });

    if (!shouldDelete) return;
    
    setIsUploading(true);
    
    try {
      const urlToDelete = currentImages[indexToDelete];
      const thumbToDelete = currentThumbnails[indexToDelete];
      const originalToDelete = currentOriginals[indexToDelete];
      
      const nextImages = currentImages.filter((_, idx) => idx !== indexToDelete);
      const nextThumbnails = currentThumbnails.filter((_, idx) => idx !== indexToDelete);
      const nextOriginals = currentOriginals.filter((_, idx) => idx !== indexToDelete);

      emitImagesUpdate(nextImages, nextThumbnails, nextOriginals);
      
      const urlsToClean = new Set([urlToDelete, thumbToDelete, originalToDelete].filter(Boolean) as string[]);
      for (const url of urlsToClean) {
        await deleteImageFromStorage(url).catch(console.error);
      }

      if (nextImages.length === 0) {
        setSelectedIndex(0);
      } else if (indexToDelete >= nextImages.length) {
        setSelectedIndex(nextImages.length - 1);
      }
    } catch (error) {
      console.error("Error al eliminar imagen:", error);
    } finally {
      setIsUploading(false);
    }
  };

  const { reports } = useMaterialReports(currentUser);

  const requestMap = useMemo(() => {
    const map = new Map<string, any>();
    if (Array.isArray(reports)) {
      reports.forEach(r => {
        if (r.id) map.set(r.id, r);
        if (r.referenceId) map.set(r.referenceId, r);
        if ((r as any).requestNumber) map.set((r as any).requestNumber, r);
      });
    }
    return map;
  }, [reports]);

  const availableYears = useMemo(() => {
    const yearsSet = new Set<number>();
    const cr = getCostaRicaCurrentMonthAndYear();
    yearsSet.add(cr.year);
    yearsSet.add(2024);
    yearsSet.add(2025);
    yearsSet.add(2026);

    itemMovements.forEach(m => {
      const my = getMovementMonthAndYear(m);
      if (my) yearsSet.add(my.year);
    });

    const sortedYears = Array.from(yearsSet).sort((a, b) => b - a);
    return [
      { value: 'ALL', label: 'Todos los Años' },
      ...sortedYears.map(y => ({ value: String(y), label: String(y) }))
    ];
  }, [itemMovements]);

  const filteredItemMovements = useMemo(() => {
    return itemMovements.filter(m => {
      const my = getMovementMonthAndYear(m);
      if (!my) return true;
      if (selectedMonth !== 'ALL' && my.month !== parseInt(selectedMonth, 10)) {
        return false;
      }
      if (selectedYear !== 'ALL' && my.year !== parseInt(selectedYear, 10)) {
        return false;
      }
      return true;
    });
  }, [itemMovements, selectedMonth, selectedYear]);

  const sortedItemMovements = useMemo(() => {
    const getMovementTimestamp = (m: InventoryMovement): number => {
      if (m.createdAt) {
        const d = new Date(m.createdAt);
        if (!isNaN(d.getTime())) return d.getTime();
      }
      if (m.date) {
        const d = new Date(m.date);
        if (!isNaN(d.getTime())) return d.getTime();
      }
      return 0;
    };
    return [...filteredItemMovements].sort((a, b) => getMovementTimestamp(b) - getMovementTimestamp(a));
  }, [filteredItemMovements]);

  if (!show || !item) return null;

  const providerColumns: TableColumn<{ name: string; price: number }>[] = [
    {
      header: 'Proveedor',
      accessor: 'name',
      className: 'font-bold text-slate-700 pl-4'
    },
    {
      header: 'Precio Unit. (Sin IVA)',
      accessor: (p) => formatCurrency(p.price, item.currency || 'USD'),
      align: 'right',
      className: 'font-mono font-bold text-slate-600'
    },
    {
      header: 'IVA (13%)',
      accessor: (p) => formatCurrency(p.price * 0.13, item.currency || 'USD'),
      align: 'right',
      className: 'font-mono text-slate-500'
    },
    {
      header: 'Total',
      accessor: (p) => formatCurrency(p.price * 1.13, item.currency || 'USD'),
      align: 'right',
      className: 'font-mono font-black text-emerald-600 pr-4'
    }
  ];

  const columns: TableColumn<InventoryMovement>[] = [
      {
          header: 'Fecha',
          accessorKey: 'createdAt',
          render: (m) => {
              const date = new Date(m.createdAt);
              return (
                  <div className="flex flex-col">
                      <span className="font-bold text-slate-700">{date.toLocaleDateString()}</span>
                      <span className="text-[10px] text-slate-400">{date.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</span>
                  </div>
              );
          }
      },
      {
          header: 'Tipo',
          accessorKey: 'type',
          render: (m) => (
              <span className={`px-2 py-1 rounded text-[10px] font-black uppercase tracking-wider ${
                  m.type === 'Entrada' ? 'bg-emerald-100 text-emerald-700' :
                  m.type === 'Salida' ? 'bg-rose-100 text-rose-700' :
                  'bg-blue-100 text-blue-700'
              }`}>
                  {m.type}
              </span>
          )
      },
      {
          header: 'Proveedor',
          render: (m) => {
              if (m.type === 'Entrada' && m.origin === 'Proveedor' && m.provider) {
                  return <span className="text-[10px] font-bold text-slate-600">{m.provider}</span>;
              }
              return <span className="text-[10px] text-slate-300 font-bold">-</span>;
          }
      },
      {
          header: 'Cant.',
          align: 'right',
          render: (m) => {
              let qty = 0;
              if (m.items && m.items.length > 0) {
                  const detail = m.items.find(i => i.inventoryItemId === item.id);
                  qty = detail ? detail.quantity : 0;
              } else {
                  qty = m.quantity;
              }
              return <span className="font-mono font-black text-slate-800">{qty}</span>;
          }
      },
      {
          header: 'Precio Unit.',
          align: 'right',
          render: (m) => {
              let price: number | undefined;
              let movCurrency: 'USD' | 'CRC' | undefined = undefined;
              if (m.items && m.items.length > 0) {
                  const detail = m.items.find(i => i.inventoryItemId === item.id);
                  price = detail ? detail.unitPrice : undefined;
                  if (detail?.currency) movCurrency = detail.currency;
              } else if (m.inventoryItemId === item.id) {
                  price = m.unitPrice;
              }
              if (!movCurrency) {
                  movCurrency = m.currency || (m as any).moneda;
              }
              const effCurrency = movCurrency || item.currency || 'USD';
              
              const ivaRate = (item as any).ivaRate ?? (item as any).iva ?? 0.13;
              const priceWithIva = price !== undefined ? price * (1 + ivaRate) : undefined;
              
              return (
                  <span className="font-mono font-bold text-slate-600 text-xs">
                      {priceWithIva !== undefined ? formatCurrency(priceWithIva, effCurrency) : '-'}
                  </span>
              );
          }
      },
      {
          header: 'Referencia',
          render: (m) => (
              <div className="flex flex-col max-w-[150px]">
                  {m.projectCode && <span className="text-xs font-bold text-blue-600">{m.projectCode}</span>}
                  <span className="text-[10px] text-slate-500 truncate" title={m.projectName || m.observations}>
                      {m.projectName || m.observations || '-'}
                  </span>
              </div>
          )
      }
  ];

  return createPortal(
    <div 
        className="fixed inset-0 bg-blue-950/80 backdrop-blur-sm flex items-center justify-center z-[200] p-4"
        onClick={onClose}
    >
        <div 
            className="bg-white w-full max-w-6xl max-h-[92vh] rounded-3xl shadow-2xl animate-in zoom-in-95 flex flex-col overflow-hidden"
            onClick={e => e.stopPropagation()}
        >
            {/* Header */}
            <div className="p-6 border-b border-slate-100 flex justify-between items-center bg-white flex-none">
                <div>
                    <h3 className="text-xl font-black text-blue-950 uppercase tracking-tight">Detalle del Material</h3>
                    <p className="text-xs text-slate-500 font-bold font-mono mt-1">{item.code}</p>
                </div>
                <IconButton 
                    onClick={onClose} 
                    icon={<FiX  />}
                    variant="neutral"
                    title="Cerrar"
                />
            </div>

            <div className="flex-1 overflow-y-auto p-6 custom-scrollbar bg-slate-50/50 space-y-6">
                {/* Product Info Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                        <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-2">Descripción</label>
                        <p className="text-sm font-bold text-slate-800 leading-relaxed">{item.description}</p>
                    </div>
                    
                    <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm">
                         <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest block mb-2">Ubicación</label>
                         <div className="flex items-center gap-2">
                            <FiMapPin className="text-slate-300"  />
                            <p className="text-sm font-bold text-slate-800">{item.location || 'No asignada'}</p>
                         </div>
                    </div>

                    <div className="bg-blue-50 p-5 rounded-2xl border border-blue-100 shadow-sm relative overflow-hidden">
                        <div className="absolute right-0 top-0 p-4 opacity-10">
                            <FiBox className="text-6xl text-blue-600"  />
                        </div>
                        <label className="text-[10px] font-bold text-blue-400 uppercase tracking-widest block mb-1">Stock Actual</label>
                        <div className="flex flex-col">
                            <p className="text-3xl font-black text-blue-900 tracking-tight">
                                {(item.stock || 0) - (item.reserved || 0)} <span className="text-sm font-bold text-blue-400 ml-1">Disponible</span>
                            </p>
                            <div className="flex gap-3 mt-2">
                                <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-1 rounded-lg border border-slate-200">
                                    Total: {item.stock} {item.unit}
                                </span>
                                {(item.reserved || 0) > 0 && (
                                    <span className="text-[10px] font-bold text-amber-600 bg-amber-100 px-2 py-1 rounded-lg border border-amber-200">
                                        Reservado: {item.reserved} {item.unit}
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>

                    <div className="bg-emerald-50 p-5 rounded-2xl border border-emerald-100 shadow-sm relative overflow-hidden">
                        <div className="absolute right-0 top-0 p-4 opacity-10">
                            <FiDatabase className="text-6xl text-emerald-600"  />
                        </div>
                        <label className="text-[10px] font-bold text-emerald-600 uppercase tracking-widest block mb-1">Valor Total</label>
                        <p className="text-3xl font-black text-emerald-900 tracking-tight">
                            {(() => {
                                const ivaRate = (item as any).ivaRate ?? (item as any).iva ?? 0.13;
                                const priceWithIva = (item.price || 0) * (1 + ivaRate);
                                return formatCurrency(priceWithIva * item.stock, item.currency || 'USD');
                            })()}
                        </p>
                        <p className="text-[10px] text-emerald-600 font-bold mt-2 bg-emerald-100/50 inline-block px-2 py-1 rounded-lg">
                            Unitario: {(() => {
                                const ivaRate = (item as any).ivaRate ?? (item as any).iva ?? 0.13;
                                const priceWithIva = (item.price || 0) * (1 + ivaRate);
                                return formatCurrency(priceWithIva, item.currency || 'USD');
                            })()}
                        </p>
                    </div>

                    {/* Reference Images Card (Visor + Botones Exteriores) */}
                    <div className="bg-white p-5 rounded-2xl border border-slate-100 shadow-sm sm:col-span-2 flex flex-col gap-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
                            <div>
                                <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest block">Imágenes de Referencia</label>
                                <p className="text-xs text-slate-500 mt-0.5">
                                    Visor de imágenes del material. Utiliza los botones inferiores para subir, reemplazar o eliminar imágenes.
                                </p>
                            </div>
                            <div className="shrink-0 flex items-center gap-2">
                                {isHistoricalItem(item) && (
                                    <button
                                        type="button"
                                        onClick={handleOptimizeHistorical}
                                        disabled={isOptimizingHistorical || isUploading}
                                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 border border-amber-300 transition-all cursor-pointer disabled:opacity-50 shrink-0"
                                        title="Esta imagen fue subida con el formato antiguo. Haz clic para generar su miniatura optimizada de forma segura sin modificar el archivo original."
                                    >
                                        {isOptimizingHistorical ? (
                                            <>
                                                <FiLoader className="w-3.5 h-3.5 animate-spin" />
                                                <span>Optimizando...</span>
                                            </>
                                        ) : (
                                            <>
                                                <FiRefreshCw className="w-3.5 h-3.5" />
                                                <span>Optimizar Imagen Histórica</span>
                                            </>
                                        )}
                                    </button>
                                )}
                                <span className={`text-xs font-bold px-2.5 py-1 rounded-full border ${
                                    currentImages.length >= 4 
                                        ? 'bg-amber-50 text-amber-700 border-amber-200' 
                                        : 'bg-slate-100 text-slate-600 border-slate-200'
                                }`}>
                                    {currentImages.length} de 4 imágenes
                                </span>
                            </div>
                        </div>

                        {/* VISOR DE IMÁGENES (Exclusivo para visualización y navegación) */}
                        <div 
                            className="relative w-full aspect-video sm:aspect-[21/9] bg-slate-900 rounded-2xl overflow-hidden flex items-center justify-center p-4 border border-slate-800 shadow-inner select-none touch-pan-y cursor-pointer sm:cursor-default"
                            onTouchStart={(e) => {
                              handleTouchStart(e);
                              bindEvents.onTouchStart(e);
                            }}
                            onTouchMove={bindEvents.onTouchMove}
                            onTouchEnd={(e) => {
                              handleTouchEnd(e);
                              bindEvents.onTouchEnd(e);
                            }}
                            onContextMenu={bindEvents.onContextMenu}
                            onClick={handleImageClick}
                            onDoubleClick={handleImageDoubleClick}
                        >
                            <OriginalImageContextMenu 
                              position={menuPosition} 
                              onClose={closeMenu} 
                              currentUser={currentUser} 
                            />
                            {currentImages.length > 0 ? (
                                <>
                                    {/* Flecha Izquierda (Anterior) */}
                                    {currentImages.length > 1 && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handlePrevImage();
                                            }}
                                            className="absolute left-3 z-10 p-2.5 bg-slate-900/70 hover:bg-slate-900 text-white rounded-full transition-all shadow-md active:scale-95 border border-slate-700/50 backdrop-blur-xs cursor-pointer"
                                            title="Imagen anterior"
                                        >
                                            <FiChevronLeft className="w-5 h-5" />
                                        </button>
                                    )}

                                    {/* Imagen activa centrada sin deformar (HD con fallback a Thumbnail) */}
                                    <OptimizedImage 
                                        src={currentImages[selectedIndex] || currentImages[0]} 
                                        fallbackSrc={currentThumbnails[selectedIndex] || currentThumbnails[0]}
                                        fallbackSrcs={[currentOriginals[selectedIndex], ...currentOriginals, ...currentImages].filter(Boolean) as string[]}
                                        alt={`${item.description} - Imagen ${selectedIndex + 1}`} 
                                        loading="eager"
                                        decoding="async"
                                        className="w-full h-full p-1 pointer-events-none flex items-center justify-center"
                                        objectFit="contain"
                                        referrerPolicy="no-referrer"
                                        iconSize={32}
                                    />

                                    {/* Flecha Derecha (Siguiente) */}
                                    {currentImages.length > 1 && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                handleNextImage();
                                            }}
                                            className="absolute right-3 z-10 p-2.5 bg-slate-900/70 hover:bg-slate-900 text-white rounded-full transition-all shadow-md active:scale-95 border border-slate-700/50 backdrop-blur-xs cursor-pointer"
                                            title="Siguiente imagen"
                                        >
                                            <FiChevronRight className="w-5 h-5" />
                                        </button>
                                    )}

                                    {/* Indicador de posición (ej. "2 / 4") */}
                                    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 bg-slate-950/80 text-white text-xs font-bold px-3 py-1 rounded-full backdrop-blur-md border border-slate-800 tracking-wider shadow-sm">
                                        {selectedIndex + 1} / {currentImages.length}
                                    </div>
                                </>
                            ) : (
                                /* Estado Sin Imágenes */
                                <div className="flex flex-col items-center justify-center gap-2 text-slate-400 p-6 text-center">
                                    <div className="w-12 h-12 rounded-full bg-slate-800/80 border border-slate-700 flex items-center justify-center text-slate-400">
                                        <FiCamera className="text-xl" />
                                    </div>
                                    <div>
                                        <span className="text-xs font-bold text-slate-300 block">Sin imagen de referencia</span>
                                        <span className="text-[10px] text-slate-500 mt-0.5 block">Utiliza el botón "SUBIR IMAGEN" para agregar fotos</span>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* GALERÍA DE MINIATURAS (utiliza thumbnails para hasta 4 fotos) */}
                        {currentImages.length > 1 && (
                            <div className="flex items-center justify-center gap-2.5 pt-1">
                                {currentImages.map((_, idx) => {
                                    const thumbUrl = currentThumbnails[idx] || currentImages[idx];
                                    const isSelected = idx === selectedIndex;
                                    return (
                                        <button
                                            key={idx}
                                            type="button"
                                            onClick={() => setSelectedIndex(idx)}
                                            className={`w-12 h-12 sm:w-14 sm:h-14 rounded-xl border-2 overflow-hidden transition-all cursor-pointer shrink-0 ${
                                                isSelected 
                                                    ? 'border-blue-600 ring-2 ring-blue-400/50 scale-105 shadow-sm' 
                                                    : 'border-slate-200 hover:border-slate-400 opacity-70 hover:opacity-100'
                                            }`}
                                            title={`Ver foto ${idx + 1}`}
                                        >
                                            <OptimizedImage
                                                src={thumbUrl}
                                                fallbackSrc={currentImages[idx]}
                                                fallbackSrcs={[currentOriginals[idx], ...currentImages].filter(Boolean) as string[]}
                                                alt={`Miniatura ${idx + 1}`}
                                                className="w-full h-full p-0.5"
                                                referrerPolicy="no-referrer"
                                                iconSize={16}
                                            />
                                        </button>
                                    );
                                })}
                            </div>
                        )}

                        {/* BOTONES ACCIONES FUERA DEL VISOR */}
                        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
                            {/* SUBIR IMAGEN (Visible cuando hay menos de 4 imágenes) */}
                            {currentImages.length < 4 && (
                                <button
                                    type="button"
                                    disabled={isUploading}
                                    onClick={() => {
                                        setReplacingIndex(null);
                                        fileInputRef.current?.click();
                                    }}
                                    className="w-full sm:w-auto px-5 py-2.5 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white text-xs font-bold rounded-xl transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isUploading && replacingIndex === null ? (
                                        <><FiLoader className="text-sm animate-spin" /> SUBIENDO...</>
                                    ) : (
                                        <><FiUpload className="text-sm" /> SUBIR IMAGEN</>
                                    )}
                                </button>
                            )}

                            {/* REEMPLAZAR Y ELIMINAR (Solo cuando hay al menos 1 imagen) */}
                            {currentImages.length > 0 && (
                                <div className="flex items-center gap-2.5 w-full sm:w-auto">
                                    <button
                                        type="button"
                                        disabled={isUploading}
                                        onClick={() => {
                                            setReplacingIndex(selectedIndex);
                                            fileInputRef.current?.click();
                                        }}
                                        className="flex-1 sm:flex-initial px-4 py-2.5 bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-700 text-xs font-bold rounded-xl transition-colors flex items-center justify-center gap-1.5 border border-slate-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                        title="Reemplazar la imagen actualmente seleccionada"
                                    >
                                        {isUploading && replacingIndex === selectedIndex ? (
                                            <><FiLoader className="text-xs animate-spin" /> CARGANDO</>
                                        ) : (
                                            <><FiRefreshCw className="text-xs" /> REEMPLAZAR</>
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isUploading}
                                        onClick={handleDeleteImage}
                                        className="flex-1 sm:flex-initial px-4 py-2.5 bg-rose-50 hover:bg-rose-100 active:bg-rose-200 text-rose-700 text-xs font-bold rounded-xl transition-colors flex items-center justify-center gap-1.5 border border-rose-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                        title="Eliminar la imagen actualmente seleccionada"
                                    >
                                        <FiTrash2 className="text-xs" /> ELIMINAR
                                    </button>
                                </div>
                            )}
                        </div>

                        <input 
                            ref={fileInputRef} 
                            type="file" 
                            accept="image/*" 
                            onChange={handleFileChange} 
                            className="hidden" 
                            disabled={isUploading}
                        />
                    </div>
                </div>

                {/* Precios por Proveedor Section */}
                {item.providers && item.providers.length > 0 && (
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
                        <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center">
                            <h4 className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-2">
                                <FiTag className="text-slate-400"  /> Precios por Proveedor
                            </h4>
                            <span className="text-[10px] font-bold text-slate-400 bg-slate-100 px-2 py-1 rounded-full">
                                {item.providers.length} proveedores
                            </span>
                        </div>
                        <DataTable<{ name: string; price: number }>
                            data={item.providers}
                            columns={providerColumns}
                            keyExtractor={(p, idx) => `${p.name}-${idx}`}
                        />
                    </div>
                )}

                {/* History Section con Trazabilidad Completa */}
                <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden flex flex-col min-h-[400px]">
                    <div className="p-4 border-b border-slate-100 bg-slate-50/50 flex justify-between items-center flex-wrap gap-3">
                        <div className="flex items-center gap-2">
                            <h4 className="text-xs font-black text-slate-700 uppercase tracking-widest flex items-center gap-2">
                                <FiClock className="text-slate-400" /> Historial de Movimientos & Trazabilidad
                            </h4>
                            <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full border border-slate-200">
                                {sortedItemMovements.length} {sortedItemMovements.length === 1 ? 'movimiento' : 'movimientos'}
                            </span>
                        </div>

                        {/* Filtros por Mes y Año (Mes y Año actual por defecto en zona horaria Costa Rica) */}
                        <div className="flex items-center gap-2 flex-wrap">
                            <div className="w-36">
                                <Select
                                    options={MONTH_OPTIONS}
                                    value={selectedMonth}
                                    onChange={val => setSelectedMonth(val)}
                                    className="w-full text-xs"
                                    isSearchable={false}
                                />
                            </div>
                            <div className="w-28">
                                <Select
                                    options={availableYears}
                                    value={selectedYear}
                                    onChange={val => setSelectedYear(val)}
                                    className="w-full text-xs"
                                    isSearchable={false}
                                />
                            </div>
                        </div>
                    </div>
                    <div className="p-4 space-y-3 flex-1 overflow-y-auto max-h-[550px]">
                        {isLoadingMovements ? (
                            <div className="flex items-center justify-center py-12 text-slate-400 gap-2">
                                <FiLoader className="animate-spin text-lg" />
                                <span className="text-xs font-bold">Cargando historial de movimientos...</span>
                            </div>
                        ) : sortedItemMovements.length === 0 ? (
                            <div className="text-center py-12 text-slate-400">
                                <FiClock className="text-2xl mx-auto mb-2 opacity-50" />
                                <p className="text-xs font-bold">No se encontraron movimientos registrados para este período.</p>
                                {(selectedMonth !== 'ALL' || selectedYear !== 'ALL') && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSelectedMonth('ALL');
                                            setSelectedYear('ALL');
                                        }}
                                        className="mt-2 text-xs text-blue-600 font-bold hover:underline cursor-pointer"
                                    >
                                        Ver todos los movimientos de este material
                                    </button>
                                )}
                            </div>
                        ) : (
                            sortedItemMovements.map(m => (
                                <MovementTraceabilityCard
                                    key={m.id}
                                    movement={m}
                                    item={item}
                                    requestMap={requestMap}
                                />
                            ))
                        )}
                    </div>
                </div>
            </div>
        </div>

        {/* Modal de Vista de Imagen de Referencia (Reutilizando componente común) */}
        {previewGallery && (
          <ImageViewerModal
            images={previewGallery.images}
            originalImages={currentOriginals}
            currentUser={currentUser}
            initialIndex={previewGallery.currentIndex}
            title={previewGallery.title}
            code={previewGallery.code}
            onClose={(lastIndex) => {
              setSelectedIndex(lastIndex);
              setPreviewGallery(null);
            }}
          />
        )}
    </div>,
    document.body
  );
};
