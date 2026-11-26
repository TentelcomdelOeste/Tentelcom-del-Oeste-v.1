import { useState, useEffect, useCallback } from 'react';
import { db } from '../firebase';
import { 
  collection, 
  query, 
  orderBy, 
  runTransaction, 
  doc,
  deleteDoc,
  onSnapshot,
  limit,
  where,
  getDocs
} from 'firebase/firestore';
import { InventoryMovement, MovementItemDetail } from '../inventoryMovementTypes';
import { User } from '../utils/types';
import { guardedWrite } from '../core/writeGuard';
import { useUserContext } from '../contexts/UserContext';
import { 
  InventoryCostLayer, 
  FifoLayerConsumption 
} from '../types/fifoCostTypes';
import { 
  prepareEntryCostLayer, 
  calculateFifoConsumption, 
  calculateFifoReturnRestoration 
} from '../services/fifoCostService';
import { VehicleWarehouseItem, VehicleMovement, VehicleMovementItem } from '../types/vehicleWarehouse.types';

export const useInventoryMovements = (currentUser: User | null) => {
  const { authReady } = useUserContext();
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Pagination State
  const [currentLimit, setCurrentLimit] = useState(50);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    if (!authReady || !currentUser?.uid) {
      setIsLoading(false);
      return;
    }

    if (movements.length === 0) {
      setIsLoading(true);
    }
    
    const q = query(collection(db, "inventory_movements"), orderBy("createdAt", "desc"), limit(currentLimit));
    
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list = snapshot.docs.map(doc => {
        const data = doc.data();
        return {
          ...data,
          id: doc.id
        } as InventoryMovement;
      });
      
      setMovements(list);
      setHasMore(snapshot.docs.length === currentLimit);
      setIsLoading(false);
      setLoadingMore(false);
    }, (err) => {
      console.error("Error fetching movements:", err);
      setError("No se pudieron cargar los movimientos.");
      setIsLoading(false);
      setLoadingMore(false);
    });
    
    return () => unsubscribe();
  }, [currentUser?.uid, currentLimit, authReady]);

  const loadMore = useCallback(() => {
     if (!hasMore || loadingMore) return;
     setLoadingMore(true);
     setCurrentLimit(prev => prev + 50);
  }, [hasMore, loadingMore]);

  // Transacción: Crear Movimiento + Actualizar Stock + Trazabilidad + Costeo PEPS (FIFO)
  // Soporta payload con múltiples items en `itemsData`
  // Si es Entrada con destinationType === 'BODEGA_VEHICULAR', incrementa únicamente la bodega vehicular sin afectar Inventario General.
  const addMovement = useCallback(async (movementData: any) => {
    if (!currentUser) throw new Error("No autenticado");
    
    const itemsToProcess: any[] = movementData.items || [];
    if (itemsToProcess.length === 0) throw new Error("No hay items en el movimiento.");

    const isDirectVehicleEntry =
      movementData.type === 'Entrada' &&
      movementData.destinationType === 'BODEGA_VEHICULAR';

    if (isDirectVehicleEntry && !movementData.vehiculoId) {
      throw new Error("Debe seleccionar la Bodega Vehicular destino.");
    }

    try {
      // 0. Pre-fetch dispatch data if it's a return
      let preFetchedDispatchRef: any = null;
      if (movementData.type === 'Devolución' && movementData.dispatchId) {
          preFetchedDispatchRef = doc(db, "material_dispatches", movementData.dispatchId);
      }

      // Pre-fetch active cost layers if it's a Salida
      const preFetchedLayersByItem = new Map<string, any[]>();
      if (movementData.type === 'Salida') {
        await Promise.all(
          itemsToProcess.map(async (item) => {
            const q = query(
              collection(db, "inventory_cost_layers"),
              where("inventoryItemId", "==", item.inventoryItemId),
              where("status", "==", "active")
            );
            const snap = await getDocs(q);
            preFetchedLayersByItem.set(item.inventoryItemId, snap.docs);
          })
        );
      }

      // Pre-fetch layers if Devolución to restore
      const preFetchedReturnLayers = new Map<string, any>();
      if (movementData.type === 'Devolución' && movementData.dispatchId) {
        const qMov = query(
          collection(db, "inventory_movements"),
          where("dispatchId", "==", movementData.dispatchId),
          limit(1)
        );
        const movSnap = await getDocs(qMov);
        if (!movSnap.empty) {
          const origMov = movSnap.docs[0].data();
          const allLayerIds: string[] = [];
          if (origMov.items) {
            origMov.items.forEach((it: any) => {
              if (it.fifoLayersConsumed) {
                it.fifoLayersConsumed.forEach((c: any) => {
                  if (c.layerId && !allLayerIds.includes(c.layerId)) allLayerIds.push(c.layerId);
                });
              }
            });
          }
          await Promise.all(
            allLayerIds.map(async (lId) => {
              const lRef = doc(db, "inventory_cost_layers", lId);
              preFetchedReturnLayers.set(lId, lRef);
            })
          );
        }
      }

      await guardedWrite(() => runTransaction(db, async (transaction) => {
        // =========================
        // 1. TODAS LAS LECTURAS
        // =========================

        let dispatchDoc: any = null;
        if (movementData.type === 'Devolución' && preFetchedDispatchRef) {
            dispatchDoc = await transaction.get(preFetchedDispatchRef);
            if (!dispatchDoc.exists()) {
                throw new Error("La entrega (dispatch) no existe");
            }
        }

        let counterRef: any = null;
        let counterSnap: any = null;
        const needsDevCounter = movementData.type === 'Devolución';
        const needsMovCounter = movementData.type !== 'Devolución' && !movementData.requestNumber;
        
        if (needsDevCounter) {
            counterRef = doc(db, "counters", "returnNumber");
            counterSnap = await transaction.get(counterRef);
        } else if (needsMovCounter) {
            counterRef = doc(db, "counters", "movementNumber");
            counterSnap = await transaction.get(counterRef);
        }

        // Leer todos los items de inventario general
        const itemRefs = itemsToProcess.map(item => 
            doc(db, "inventory_items", item.inventoryItemId)
        );
        const itemDocs = await Promise.all(
            itemRefs.map(ref => transaction.get(ref))
        );

        // Si es Entrada directa a Bodega Vehicular: leer registros existentes en vehicle_warehouse_items
        const vehicleItemRefs = isDirectVehicleEntry
          ? itemsToProcess.map(item => doc(db, "vehicle_warehouse_items", `${movementData.vehiculoId}_${item.inventoryItemId}`))
          : [];
        const vehicleItemDocs = isDirectVehicleEntry
          ? await Promise.all(vehicleItemRefs.map(ref => transaction.get(ref)))
          : [];

        // Si es Salida: leer capas activas para asegurar bloqueo de concurrencia
        const readLayersByItem = new Map<string, InventoryCostLayer[]>();
        if (movementData.type === 'Salida') {
          for (const [itemId, layerDocs] of preFetchedLayersByItem.entries()) {
            const layers: InventoryCostLayer[] = [];
            for (const lDoc of layerDocs) {
              const layerSnap = await transaction.get(lDoc.ref);
              if (layerSnap.exists()) {
                layers.push({ ...layerSnap.data(), id: layerSnap.id } as InventoryCostLayer);
              }
            }
            readLayersByItem.set(itemId, layers);
          }
        }

        // Si es Devolución: leer capas a restaurar si existen
        const readReturnLayersMap = new Map<string, InventoryCostLayer>();
        if (movementData.type === 'Devolución' && preFetchedReturnLayers.size > 0) {
          for (const [lId, lRef] of preFetchedReturnLayers.entries()) {
            const lSnap = await transaction.get(lRef);
            if (lSnap.exists()) {
              readReturnLayersMap.set(lId, { ...lSnap.data(), id: lSnap.id } as InventoryCostLayer);
            }
          }
        }

        // =========================
        // 2. VALIDACIONES Y CÁLCULOS
        // =========================
        
        let finalRequestNumber = movementData.requestNumber || null;
        let nextNumber = 1;
        if (needsDevCounter || needsMovCounter) {
            if (counterSnap && counterSnap.exists()) {
                nextNumber = (counterSnap.data().lastNumber || 0) + 1;
            }
            if (needsDevCounter) {
                finalRequestNumber = `DEV-${String(nextNumber).padStart(4, '0')}`;
            } else if (needsMovCounter) {
                finalRequestNumber = `MOV-${String(nextNumber).padStart(4, '0')}`;
            }
        }

        const nowIso = new Date().toISOString();
        const processedItems: MovementItemDetail[] = [];
        const vehicleItemWrites: { ref: any; payload: VehicleWarehouseItem }[] = [];
        const vehicleMovementItems: VehicleMovementItem[] = [];
        const dispatchItems = dispatchDoc?.data()?.items || [];
        const costLayersToCreate: InventoryCostLayer[] = [];
        const costLayersToUpdate: { ref: any; data: any }[] = [];
        const newMovementRef = doc(collection(db, "inventory_movements"));
        const isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true;
        
        itemDocs.forEach((itemDoc, index) => {
            const itemRequest = itemsToProcess[index];
            if (!itemDoc.exists()) {
                throw new Error(`El producto ${itemRequest.inventoryItemCode || 'desconocido'} ya no existe en el inventario.`);
            }

            const itemData = itemDoc.data();
            const currentStock = itemData.stock || 0;
            const catalogPrice = itemData.price || 0;
            const currency = itemRequest.currency || itemData.currency || 'USD';
            const quantity = Number(itemRequest.quantity);
            
            if (isNaN(quantity) || quantity <= 0) throw new Error(`Cantidad inválida para ${itemData.description || 'ítem'}.`);
            
            let newStock = currentStock;

            if (isDirectVehicleEntry) {
                // Entrada directa a Bodega Vehicular: NO altera el stock de Inventario General
                newStock = currentStock;

                const vehSnap = vehicleItemDocs[index];
                const vehRef = vehicleItemRefs[index];
                const prevVehPhysical = vehSnap && vehSnap.exists() ? Number(vehSnap.data().physicalStock || 0) : 0;
                const prevVehCommitted = vehSnap && vehSnap.exists() ? Number(vehSnap.data().committedStock || 0) : 0;
                const newVehPhysical = prevVehPhysical + quantity;
                const newVehAvailable = Math.max(0, newVehPhysical - prevVehCommitted);

                vehicleItemWrites.push({
                    ref: vehRef,
                    payload: {
                        id: `${movementData.vehiculoId}_${itemRequest.inventoryItemId}`,
                        vehiculoId: movementData.vehiculoId,
                        vehiculoPlaca: movementData.vehiculoPlaca || '',
                        vehiculoAlias: movementData.vehiculoAlias || '',
                        inventoryItemId: itemRequest.inventoryItemId,
                        code: itemData.code || itemRequest.inventoryItemCode || '',
                        description: itemData.description || itemRequest.inventoryItemName || '',
                        category: itemData.category || 'General',
                        unit: itemData.unit || 'Unidad',
                        physicalStock: newVehPhysical,
                        committedStock: prevVehCommitted,
                        availableStock: newVehAvailable,
                        updatedAt: nowIso,
                        updatedBy: currentUser.email || currentUser.name || 'Sistema'
                    }
                });

                vehicleMovementItems.push({
                    inventoryItemId: itemRequest.inventoryItemId,
                    code: itemData.code || itemRequest.inventoryItemCode || '',
                    description: itemData.description || itemRequest.inventoryItemName || '',
                    quantity,
                    previousPhysicalStock: prevVehPhysical,
                    newPhysicalStock: newVehPhysical,
                    previousCommittedStock: prevVehCommitted,
                    newCommittedStock: prevVehCommitted
                });
            } else if (movementData.type === 'Entrada' || movementData.type === 'Devolución') {
                newStock = currentStock + quantity;
            } else {
                if (currentStock < quantity) {
                    throw new Error(`Stock insuficiente para ${itemData.description}. Disponible: ${currentStock}, Solicitado: ${quantity}`);
                }
                newStock = currentStock - quantity;
            }

            if (movementData.type === 'Devolución' && movementData.dispatchId && dispatchDoc) {
                const dispatchItem = dispatchItems.find((i: any) => i.inventoryItemId === itemRequest.inventoryItemId);
                if (!dispatchItem) throw new Error(`El ítem ${itemRequest.inventoryItemCode || 'seleccionado'} no fue parte de la entrega original.`);
                
                const delivered = Number(dispatchItem.quantity || 0);
                const returned = Number(dispatchItem.quantityReturned || 0);
                const disponible = delivered - returned;
                
                if (quantity > disponible) {
                    throw new Error(`No se puede devolver más de lo entregado. Entregado: ${delivered}, Devuelto previamente: ${returned}, Disponible: ${disponible}`);
                }
                
                dispatchItem.quantityReturned = returned + quantity;
            }

            // PEPS (FIFO) LOGIC:
            let unitPrice = itemRequest.unitPrice || catalogPrice;
            let subtotal = quantity * unitPrice;
            let total = itemRequest.total || (subtotal + (subtotal * 0.13));
            let fifoLayersConsumed: FifoLayerConsumption[] | undefined = undefined;
            let costMethod: 'FIFO' | 'CATALOG_FALLBACK' | undefined = undefined;
            let costingStatus: 'CONFIRMED' | 'PENDING_COSTING' | undefined = undefined;
            let isFullyCoveredByLayers: boolean | undefined = undefined;
            let uncoveredQuantity: number | undefined = undefined;

            if (movementData.type === 'Entrada') {
                // Entrada: crear capa de costo independiente vinculada al movimiento (con alcance de bodega)
                const unitCostEntry = Number(itemRequest.unitPrice !== undefined ? itemRequest.unitPrice : catalogPrice);
                const costLayer = prepareEntryCostLayer({
                    movementId: newMovementRef.id,
                    movementRequestNumber: finalRequestNumber,
                    itemId: itemRequest.inventoryItemId,
                    itemCode: itemData.code || itemRequest.inventoryItemCode || '',
                    itemName: itemData.description || itemRequest.inventoryItemName || '',
                    quantity,
                    unitPrice: unitCostEntry,
                    currency,
                    provider: movementData.provider || '',
                    invoiceReference: movementData.factura || movementData.reference || finalRequestNumber,
                    date: movementData.date,
                    userEmail: currentUser.email || currentUser.name || 'Sistema',
                    index,
                    ...(isDirectVehicleEntry ? {
                        destinationType: 'BODEGA_VEHICULAR' as const,
                        vehiculoId: movementData.vehiculoId,
                        vehiculoPlaca: movementData.vehiculoPlaca || '',
                        vehiculoAlias: movementData.vehiculoAlias || ''
                    } : {
                        destinationType: 'INVENTARIO_GENERAL' as const
                    })
                });
                costLayersToCreate.push(costLayer);

                unitPrice = unitCostEntry;
                subtotal = quantity * unitCostEntry;
                total = itemRequest.total || (subtotal + (subtotal * 0.13));
                costMethod = 'FIFO';
                costingStatus = isOnline ? 'CONFIRMED' : 'PENDING_COSTING';
            } else if (movementData.type === 'Salida') {
                // Salida: consumir capas PEPS de Inventario General
                const availableLayers = readLayersByItem.get(itemRequest.inventoryItemId) || [];
                const fifoCalc = calculateFifoConsumption({
                    availableLayers,
                    requestedQuantity: quantity,
                    catalogFallbackPrice: catalogPrice,
                    itemCurrency: currency,
                    isOnline
                });

                fifoCalc.layerUpdates.forEach(upd => {
                    costLayersToUpdate.push({
                        ref: doc(db, "inventory_cost_layers", upd.layerId),
                        data: {
                            quantityRemaining: upd.newRemaining,
                            status: upd.newStatus,
                            updatedAt: nowIso
                        }
                    });
                });

                unitPrice = fifoCalc.result.weightedUnitCost;
                subtotal = fifoCalc.result.totalCost;
                total = Math.round((subtotal * 1.13) * 100) / 100;
                fifoLayersConsumed = fifoCalc.result.layersConsumed;
                costMethod = fifoCalc.result.costMethod;
                costingStatus = fifoCalc.result.costingStatus;
                isFullyCoveredByLayers = fifoCalc.result.isFullyCoveredByLayers;
                uncoveredQuantity = fifoCalc.result.uncoveredQuantity;
            } else if (movementData.type === 'Devolución' && readReturnLayersMap.size > 0) {
                // Devolución: restaurar capas si existen en la salida vinculada
                const originConsumed: FifoLayerConsumption[] = [];
                readReturnLayersMap.forEach(l => {
                    const consumedAmount = l.quantityOriginal - l.quantityRemaining;
                    if (consumedAmount > 0) {
                        originConsumed.push({
                            layerId: l.id,
                            movementId: l.movementId,
                            date: l.date,
                            quantityConsumed: consumedAmount,
                            unitCost: l.unitCost,
                            currency: l.currency,
                            subtotal: consumedAmount * l.unitCost
                        });
                    }
                });

                if (originConsumed.length > 0) {
                    const restored = calculateFifoReturnRestoration({
                        consumedLayers: originConsumed,
                        quantityToReturn: quantity,
                        currentLayersMap: readReturnLayersMap
                    });

                    restored.layerUpdates.forEach(upd => {
                        costLayersToUpdate.push({
                            ref: doc(db, "inventory_cost_layers", upd.layerId),
                            data: {
                                quantityRemaining: upd.newRemaining,
                                status: upd.newStatus,
                                updatedAt: nowIso
                            }
                        });
                    });

                    fifoLayersConsumed = restored.restoredLayers;
                    costMethod = 'FIFO';
                    costingStatus = isOnline ? 'CONFIRMED' : 'PENDING_COSTING';
                }
            }

            const detailItem: MovementItemDetail = {
                inventoryItemId: itemRequest.inventoryItemId,
                inventoryItemCode: itemData.code || 'N/A',
                inventoryItemName: itemData.description || 'N/A',
                quantity: quantity,
                previousStock: currentStock,
                newStock: newStock,
                unitPrice: unitPrice,
                unitCost: unitPrice,
                costTotal: subtotal,
                iva: itemRequest.iva || (subtotal * 0.13),
                total: total,
                subtotal: subtotal,
                currency: currency,
                notes: itemRequest.notes || null
            };

            if (costMethod !== undefined) detailItem.costMethod = costMethod;
            if (costingStatus !== undefined) detailItem.costingStatus = costingStatus;
            if (fifoLayersConsumed !== undefined) detailItem.fifoLayersConsumed = fifoLayersConsumed;
            if (isFullyCoveredByLayers !== undefined) detailItem.isFullyCoveredByLayers = isFullyCoveredByLayers;
            if (uncoveredQuantity !== undefined) detailItem.uncoveredQuantity = uncoveredQuantity;

            if (isDirectVehicleEntry && vehicleMovementItems[vehicleMovementItems.length - 1]) {
                const lastVehItem = vehicleMovementItems[vehicleMovementItems.length - 1];
                detailItem.vehiclePreviousStock = lastVehItem.previousPhysicalStock;
                detailItem.vehicleNewStock = lastVehItem.newPhysicalStock;
            }

            processedItems.push(detailItem);
        });

        // =========================
        // 3. ESCRITURAS
        // =========================

        // Actualizar items de Inventario General únicamente cuando NO es entrada directa a Bodega Vehicular
        if (!isDirectVehicleEntry) {
            itemDocs.forEach((itemDoc, index) => {
                transaction.update(itemDoc.ref, { 
                    stock: processedItems[index].newStock,
                    updatedAt: nowIso,
                    updatedBy: currentUser.email 
                });
            });
        } else {
            // Actualizar / crear stock en Bodega Vehicular destino
            vehicleItemWrites.forEach(({ ref, payload }) => {
                transaction.set(ref, payload, { merge: true });
            });

            // Registrar movimiento correspondiente en vehicle_movements para trazabilidad en Bodegas Vehiculares
            const vehicleMovRef = doc(collection(db, "vehicle_movements"));
            const destinationLabel =
              movementData.destination ||
              (movementData.vehiculoAlias ? `Bodega Vehicular ${movementData.vehiculoAlias}` : `Bodega Vehicular ${movementData.vehiculoId}`);
            const originLabel = movementData.provider
              ? `Proveedor: ${movementData.provider}`
              : (movementData.origin || 'Entrada Directa');

            const vehicleMovementData: VehicleMovement = {
                id: vehicleMovRef.id,
                movementNumber: finalRequestNumber || `MOV-${Date.now().toString().slice(-6)}`,
                reference: movementData.factura || finalRequestNumber || 'ENTRADA-DIRECTA',
                type: 'Traslado_Entrada',
                origin: originLabel,
                destination: destinationLabel,
                vehiculoId: movementData.vehiculoId,
                vehiculoPlaca: movementData.vehiculoPlaca || '',
                targetVehiculoId: movementData.vehiculoId,
                targetVehiculoPlaca: movementData.vehiculoPlaca || '',
                targetVehiculoAlias: movementData.vehiculoAlias || '',
                items: vehicleMovementItems,
                date: movementData.date || nowIso.split('T')[0],
                reason: movementData.observations || `Entrada directa (${finalRequestNumber || ''}) hacia ${destinationLabel}`,
                performedBy: currentUser.id || currentUser.uid || 'system',
                performedByName: currentUser.name || currentUser.email || 'Sistema',
                createdAt: nowIso
            };
            transaction.set(vehicleMovRef, vehicleMovementData);
        }

        // Crear capas de costo de Entrada
        costLayersToCreate.forEach(layer => {
            const layerRef = doc(db, "inventory_cost_layers", layer.id);
            transaction.set(layerRef, layer);
        });

        // Actualizar capas de costo consumidas o restauradas
        costLayersToUpdate.forEach(({ ref, data }) => {
            transaction.update(ref, data);
        });

        // Actualizar dispatch si es Devolución y tiene dispatchId
        if (movementData.type === 'Devolución' && preFetchedDispatchRef) {
            transaction.update(preFetchedDispatchRef, { items: dispatchItems });
        }

        // Actualizar el contador si fue utilizado
        if (counterRef) {
            transaction.set(counterRef, {
                lastNumber: nextNumber,
                updatedAt: nowIso
            }, { merge: true });
        }

        // Crear el documento de movimiento en inventory_movements (Trazabilidad global y por material)
        const mainItem = processedItems[0];
        const isMultiple = processedItems.length > 1;
        const totalMovementCost = processedItems.reduce((acc, it) => acc + (it.costTotal || it.subtotal || 0), 0);
        const totalMovementQty = processedItems.reduce((acc, it) => acc + it.quantity, 0);
        const weightedMovementCost = totalMovementQty > 0 ? (totalMovementCost / totalMovementQty) : mainItem.unitPrice;

        const movementPayload: Record<string, any> = {
            ...movementData,
            requestNumber: finalRequestNumber,
            // Datos legacy (usamos el primero o un resumen)
            inventoryItemId: mainItem.inventoryItemId,
            inventoryItemCode: mainItem.inventoryItemCode,
            inventoryItemName: isMultiple ? `${mainItem.inventoryItemName} (+${processedItems.length - 1})` : mainItem.inventoryItemName,
            quantity: isMultiple ? 0 : mainItem.quantity,
            unitPrice: mainItem.unitPrice,
            subtotal: totalMovementCost,
            currency: mainItem.currency,
            previousStock: mainItem.previousStock,
            newStock: mainItem.newStock,
            
            // Metadatos PEPS (FIFO)
            costMethod: mainItem.costMethod || 'FIFO',
            costingStatus: mainItem.costingStatus || (isOnline ? 'CONFIRMED' : 'PENDING_COSTING'),
            totalCost: totalMovementCost,
            weightedUnitCost: weightedMovementCost,

            // Destino explícito para entradas
            destinationType: movementData.type === 'Entrada'
              ? (isDirectVehicleEntry ? 'BODEGA_VEHICULAR' : 'INVENTARIO_GENERAL')
              : (movementData.destinationType || null),
            destination: isDirectVehicleEntry
              ? (movementData.destination || `Bodega Vehicular ${movementData.vehiculoAlias || movementData.vehiculoId}`)
              : (movementData.type === 'Entrada' ? 'Inventario General' : (movementData.destination || null)),
            vehiculoId: isDirectVehicleEntry ? movementData.vehiculoId : (movementData.vehiculoId || null),
            vehiculoPlaca: isDirectVehicleEntry ? (movementData.vehiculoPlaca || '') : (movementData.vehiculoPlaca || null),
            vehiculoAlias: isDirectVehicleEntry ? (movementData.vehiculoAlias || '') : (movementData.vehiculoAlias || null),

            // Nueva estructura detallada
            items: processedItems,
            
            createdAt: nowIso
        };

        if (mainItem.fifoLayersConsumed !== undefined) {
            movementPayload.fifoLayersConsumed = mainItem.fifoLayersConsumed;
        }

        transaction.set(newMovementRef, movementPayload);
      }));
      
      return { success: true };

    } catch (e: any) {
      console.error("Transaction failed: ", e);
      throw new Error(e.message || "Error al registrar el movimiento.");
    }
  }, [currentUser]);

  /**
   * ACTUALIZACIÓN DE MOVIMIENTO (MODO SEGURO CON AJUSTE DE STOCK)
   * Permite actualizar metadatos y también la lista de items.
   * Si se cambian items o cantidades, se ajusta el stock actual del inventario (general o bodega vehicular) basado en la diferencia.
   */
  const updateMovement = useCallback(async (id: string, movementData: any) => {
    if (!currentUser) throw new Error("No autenticado");

    try {
        await guardedWrite(() => runTransaction(db, async (transaction) => {
            const movementRef = doc(db, "inventory_movements", id);
            const movementDoc = await transaction.get(movementRef);
            
            if (!movementDoc.exists()) {
                throw new Error("El movimiento no existe.");
            }

            const oldData = movementDoc.data() as InventoryMovement;
            const newItemsData = movementData.items || [];
            const nowIso = new Date().toISOString();

            const isOldDirectVehicleEntry =
              oldData.type === 'Entrada' &&
              (oldData.destinationType === 'BODEGA_VEHICULAR' || Boolean(oldData.vehiculoId));
            
            // 1. Identificar todos los productos involucrados (viejos y nuevos)
            const allItemIds = new Set<string>();
            const oldItems = oldData.items || [];
            oldItems.forEach(i => allItemIds.add(i.inventoryItemId));
            newItemsData.forEach((i: any) => allItemIds.add(i.inventoryItemId));

            // 2. Leer estado actual de stock para todos los productos
            const itemIdsList = Array.from(allItemIds);
            const itemRefs = itemIdsList.map(itemId => doc(db, "inventory_items", itemId));
            const itemDocs = await Promise.all(itemRefs.map(ref => transaction.get(ref)));
            const inventoryState = new Map<string, any>();
            itemDocs.forEach(docSnap => {
                if (docSnap.exists()) inventoryState.set(docSnap.id, docSnap.data());
            });

            const vehicleItemRefs = isOldDirectVehicleEntry && oldData.vehiculoId
              ? itemIdsList.map(itemId => doc(db, "vehicle_warehouse_items", `${oldData.vehiculoId}_${itemId}`))
              : [];
            const vehicleItemDocs = isOldDirectVehicleEntry && oldData.vehiculoId
              ? await Promise.all(vehicleItemRefs.map(ref => transaction.get(ref)))
              : [];
            const vehicleState = new Map<string, any>();
            vehicleItemDocs.forEach((docSnap, idx) => {
                const itemId = itemIdsList[idx];
                if (docSnap.exists()) {
                    vehicleState.set(itemId, { ...docSnap.data(), _exists: true, _ref: vehicleItemRefs[idx] });
                } else {
                    vehicleState.set(itemId, {
                        id: `${oldData.vehiculoId}_${itemId}`,
                        vehiculoId: oldData.vehiculoId,
                        vehiculoPlaca: oldData.vehiculoPlaca || '',
                        vehiculoAlias: oldData.vehiculoAlias || '',
                        inventoryItemId: itemId,
                        physicalStock: 0,
                        committedStock: 0,
                        availableStock: 0,
                        _exists: false,
                        _ref: vehicleItemRefs[idx]
                    });
                }
            });

            // 3. Procesar diferenciales de stock
            const processedItems: MovementItemDetail[] = [];

            if (isOldDirectVehicleEntry && oldData.vehiculoId) {
                // Revertir stock antiguo en Bodega Vehicular
                oldItems.forEach(item => {
                    const vehItem = vehicleState.get(item.inventoryItemId);
                    if (vehItem) {
                        vehItem.physicalStock = Math.max(0, (vehItem.physicalStock || 0) - item.quantity);
                    }
                });

                // Aplicar nuevo stock en Bodega Vehicular (sin tocar Inventario General)
                newItemsData.forEach((item: any) => {
                    const invItem = inventoryState.get(item.inventoryItemId);
                    if (!invItem) throw new Error(`El producto ${item.inventoryItemCode} no existe.`);

                    const vehItem = vehicleState.get(item.inventoryItemId);
                    const quantity = Number(item.quantity);
                    const prevPhysical = vehItem ? (vehItem.physicalStock || 0) : 0;
                    const newPhysical = prevPhysical + quantity;
                    const committed = vehItem ? (vehItem.committedStock || 0) : 0;
                    if (vehItem) {
                        vehItem.physicalStock = newPhysical;
                        vehItem.availableStock = Math.max(0, newPhysical - committed);
                        vehItem.code = invItem.code || item.inventoryItemCode || '';
                        vehItem.description = invItem.description || item.inventoryItemName || '';
                        vehItem.category = invItem.category || 'General';
                        vehItem.unit = invItem.unit || 'Unidad';
                    }

                    processedItems.push({
                        ...item,
                        currency: item.currency || invItem.currency || 'USD',
                        previousStock: invItem.stock || 0,
                        newStock: invItem.stock || 0,
                        vehiclePreviousStock: prevPhysical,
                        vehicleNewStock: newPhysical
                    });
                });

                // Guardar cambios en vehicle_warehouse_items
                vehicleState.forEach((vehItem) => {
                    const { _exists, _ref, ...cleanData } = vehItem;
                    transaction.set(_ref, {
                        ...cleanData,
                        updatedAt: nowIso,
                        updatedBy: currentUser.email
                    }, { merge: true });
                });
            } else {
                // Comportamiento estándar en Inventario General
                oldItems.forEach(item => {
                    const invItem = inventoryState.get(item.inventoryItemId);
                    if (invItem) {
                        if (oldData.type === 'Entrada' || oldData.type === 'Devolución') {
                            invItem.stock = (invItem.stock || 0) - item.quantity;
                        } else {
                            invItem.stock = (invItem.stock || 0) + item.quantity;
                        }
                    }
                });

                newItemsData.forEach((item: any) => {
                    const invItem = inventoryState.get(item.inventoryItemId);
                    if (!invItem) throw new Error(`El producto ${item.inventoryItemCode} no existe.`);

                    const quantity = Number(item.quantity);
                    if (movementData.type === 'Entrada' || movementData.type === 'Devolución') {
                        invItem.stock = (invItem.stock || 0) + quantity;
                    } else {
                        if ((invItem.stock || 0) < quantity) {
                            throw new Error(`Stock insuficiente para ${item.inventoryItemName}. Disponible: ${invItem.stock}, Requerido: ${quantity}`);
                        }
                        invItem.stock = (invItem.stock || 0) - quantity;
                    }

                    processedItems.push({
                        ...item,
                        currency: item.currency || (inventoryState.get(item.inventoryItemId)?.currency) || 'USD',
                        previousStock: (invItem.stock || 0) + (movementData.type === 'Entrada' || movementData.type === 'Devolución' ? -quantity : quantity),
                        newStock: invItem.stock || 0
                    });
                });

                itemDocs.forEach(docSnap => {
                    const updatedItem = inventoryState.get(docSnap.id);
                    if (updatedItem) {
                        transaction.update(docSnap.ref, { 
                            stock: updatedItem.stock,
                            updatedAt: nowIso,
                            updatedBy: currentUser.email
                        });
                    }
                });
            }

            // 5. Actualizar movimiento
            const mainItem = processedItems[0] || ({} as any);
            const isMultiple = processedItems.length > 1;

            transaction.update(movementRef, {
                items: processedItems,
                // Mantener legacy fields actualizados
                inventoryItemId: mainItem.inventoryItemId || oldData.inventoryItemId,
                inventoryItemCode: mainItem.inventoryItemCode || oldData.inventoryItemCode,
                inventoryItemName: isMultiple ? `${mainItem.inventoryItemName} (+${processedItems.length - 1})` : (mainItem.inventoryItemName || oldData.inventoryItemName),
                quantity: isMultiple ? 0 : (mainItem.quantity || 0),
                unitPrice: mainItem.unitPrice || oldData.unitPrice || 0,
                currency: mainItem.currency || oldData.currency || 'USD',
                subtotal: mainItem.subtotal !== undefined ? mainItem.subtotal : (oldData.subtotal || 0),
                
                // Metadatos mutables
                date: movementData.date,
                projectId: movementData.projectId || null,
                projectCode: movementData.projectCode || null,
                projectName: movementData.projectName || null,
                observations: movementData.observations || '',
                origin: movementData.origin || '',
                provider: movementData.provider !== undefined ? movementData.provider : (oldData.provider || null),
                fdh: movementData.fdh || null,
                torre: movementData.torre || null,
                locationDetails: movementData.locationDetails || null,
                factura: movementData.factura || null,
                linkedRequestId: movementData.linkedRequestId || null,
                requestNumber: movementData.requestNumber || oldData.requestNumber || null,
                dispatchId: movementData.dispatchId || null,
                destinationType: oldData.destinationType || (movementData.type === 'Entrada' ? 'INVENTARIO_GENERAL' : null),
                destination: oldData.destination || (movementData.type === 'Entrada' ? 'Inventario General' : null),
                vehiculoId: oldData.vehiculoId || null,
                vehiculoPlaca: oldData.vehiculoPlaca || null,
                vehiculoAlias: oldData.vehiculoAlias || null,

                updatedAt: nowIso,
                updatedBy: currentUser.email,
                version: (oldData.version || 0) + 1
            });
        }));
    } catch (e: any) {
        console.error("Error updating movement:", e);
        throw new Error(e.message || "No se pudo actualizar el movimiento.");
    }
  }, [currentUser]);

  const deleteMovement = useCallback(async (id: string) => {
    if (!currentUser) throw new Error("No autenticado");
    // Eliminación directa del registro sin revertir stock (según requerimiento de no alterar cálculos)
    await guardedWrite(() => deleteDoc(doc(db, "inventory_movements", id)));
  }, [currentUser]);

  return {
    movements,
    isLoading,
    error,
    addMovement,
    updateMovement,
    deleteMovement,
    loadMore,
    hasMore,
    loadingMore,
    loading: isLoading
  };
};
