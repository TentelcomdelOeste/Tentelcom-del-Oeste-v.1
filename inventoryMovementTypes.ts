
import { FifoLayerConsumption } from './types/fifoCostTypes';

export type MovementType = 'Entrada' | 'Salida' | 'Devolución';

export interface MovementItemDetail {
  inventoryItemId: string;
  inventoryItemCode: string;
  inventoryItemName: string;
  quantity: number;
  previousStock: number;
  newStock: number;
  // Campos calculados automáticamente según proveedor o costeo PEPS
  unitPrice?: number;
  unitCost?: number;
  costTotal?: number;
  costMethod?: 'FIFO' | 'CATALOG_FALLBACK';
  costingStatus?: 'CONFIRMED' | 'PENDING_COSTING';
  fifoLayersConsumed?: FifoLayerConsumption[];
  isFullyCoveredByLayers?: boolean;
  uncoveredQuantity?: number;
  iva?: number;
  total?: number;
  subtotal?: number;
  currency?: 'USD' | 'CRC';
  notes?: string | null;
  vehiclePreviousStock?: number;
  vehicleNewStock?: number;
}

export interface InventoryMovement {
  id: string;
  // Campos legacy (para mantener compatibilidad visual si hay un solo item o resumen)
  inventoryItemId: string; 
  inventoryItemCode: string; 
  inventoryItemName: string; 
  quantity: number; 
  unitPrice?: number;
  subtotal?: number;
  currency?: 'USD' | 'CRC';
  
  // Nuevo campo para múltiples items
  items?: MovementItemDetail[];

  type: MovementType;
  previousStock?: number; // Legacy
  newStock?: number; // Legacy
  date: string; // YYYY-MM-DD
  projectId?: string; // ID de la cotización/proyecto (Opcional)
  projectCode?: string; // Código visual del proyecto (ej: #101-2024)
  projectName?: string; // Nombre del cliente/proyecto
  userId: string;
  userName: string;
  observations?: string;
  createdAt: string;

  // Nuevos campos de Origen y Metadatos
  origin?: 'IBUX-CLARO' | 'CNFL' | 'PRIVADO' | 'Proveedor' | string;
  provider?: string; // Nombre del proveedor si origin === 'Proveedor'
  fdh?: string;
  torre?: string;
  locationDetails?: string;
  linkedRequestId?: string; // ID de la solicitud de materiales vinculada
  dispatchId?: string;
  requestNumber?: string;
  
  // Trazabilidad de Costeo PEPS (FIFO)
  costMethod?: 'FIFO' | 'CATALOG_FALLBACK';
  costingStatus?: 'CONFIRMED' | 'PENDING_COSTING';
  totalCost?: number;
  weightedUnitCost?: number;
  fifoLayersConsumed?: FifoLayerConsumption[];

  // Campos para trazabilidad de asignación de herramientas y destino directo a bodega vehicular
  isAssignment?: boolean;
  subtype?: string;
  originType?: string;
  destination?: string;
  destinationType?: 'INVENTARIO_GENERAL' | 'BODEGA_VEHICULAR';
  vehiculoId?: string | null;
  vehiculoPlaca?: string | null;
  vehiculoAlias?: string | null;
  recipientName?: string;
  recipientType?: string;
  initialCondition?: string;
  reference?: string;
  reason?: string;
  assignedBy?: string;
}

