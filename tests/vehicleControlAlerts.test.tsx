// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { VehicleControlAlert, VehicleLog } from '../types/vehicle.types';

// Mocks for heavy/side-effect modules imported by VehicleLogModal
vi.mock('../firebase', () => ({
  db: {},
  storage: {},
  auth: { currentUser: { uid: 'u_test' } }
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn(),
  query: vi.fn(),
  getDocs: vi.fn(async () => ({ docs: [] })),
  getDocsFromServer: vi.fn(async () => ({ docs: [] })),
  getDocsFromCache: vi.fn(async () => ({ docs: [] })),
  orderBy: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(() => () => {}),
  deleteDoc: vi.fn(),
  doc: vi.fn()
}));

vi.mock('../core/offline/localDocStore', () => ({
  localDocStore: {
    getLocalCollection: vi.fn(async () => []),
    getLocalCollectionIfReady: vi.fn(async () => []),
    subscribe: vi.fn(() => () => {}),
    notify: vi.fn()
  }
}));

vi.mock('../core/offline/offlineQueueEngine', () => ({
  offlineQueueEngine: {
    enqueueMutation: vi.fn(async () => {}),
    getPendingQueue: vi.fn(async () => []),
    subscribe: vi.fn(() => () => {})
  }
}));

vi.mock('../core/photoPolicy', () => ({
  checkVehiclePhotoPolicy: vi.fn(async () => ({
    required: false,
    photosRequired: false,
    inspectionRequired: false,
    reason: 'mock'
  }))
}));

vi.mock('../core/offline/networkProbe', () => ({
  networkProbe: {
    isOnline: () => true,
    subscribe: () => () => {}
  }
}));

vi.mock('../hooks/useAuditPermanence', () => ({
  useAuditPermanence: vi.fn()
}));

vi.mock('../hooks/useHapticFeedback', () => ({
  useHapticFeedback: () => ({ trigger: vi.fn(), light: vi.fn(), medium: vi.fn(), success: vi.fn(), error: vi.fn() })
}));

vi.mock('../components/SignaturePad', () => ({
  SignaturePad: () => <div data-testid="signature-pad" />
}));

vi.mock('../modules/vehicles/vehicleService', () => ({
  saveVehicleLog: vi.fn(),
  deleteVehicleLogPhoto: vi.fn()
}));

vi.mock('../modules/vehicles/components/VehicleExpenseModal', () => ({
  VehicleExpenseModal: () => null
}));

vi.mock('../design-system', () => ({
  Select: ({ options, value, onChange, placeholder }: any) => (
    <select
      aria-label={placeholder || 'select'}
      value={value || ''}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{placeholder || 'Seleccione...'}</option>
      {(options || []).map((opt: any) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  ),
  ActionButton: ({ children, onClick, ...rest }: any) => (
    <button onClick={onClick} {...rest}>{children}</button>
  ),
  IconButton: ({ icon, onClick, ...rest }: any) => (
    <button type="button" onClick={onClick} {...rest}>{icon}</button>
  ),
  ACTION_ICONS: {
    pdf: () => <span>pdf</span>,
    edit: () => <span>edit</span>,
    delete: () => <span>delete</span>,
    timeline: () => <span>timeline</span>,
    view: () => <span>view</span>
  },
  useConfirm: () => vi.fn(async () => true)
}));

import { VehicleLogCard } from '../modules/vehicles/components/VehicleLogCard';
import { VehicleLogModal, getActiveControlAlertsForUnit } from '../modules/vehicles/VehicleLogModal';
import {
  calculateControlAlerts,
  getLatestDocumentIds,
  getLatestMaintenanceIds
} from '../modules/vehicles/controlVehicularService';
import { extraerUnidad } from '../types/vehicle.types';

const sampleAlerts: VehicleControlAlert[] = [
  {
    id: 'alert_doc_u1',
    vehiculoId: 'veh_doc_1',
    unidad: 'U1',
    unidadLabel: 'U1 — NISSAN PATHFINDER — 532995',
    tipoAlerta: 'documento_vencimiento',
    titulo: 'DOCUMENTO VENCIDO',
    nivel: 'danger',
    targetNombre: 'DEKRA',
    detalle: 'El documento DEKRA venció el 10/11/2026 (hace 43 días).',
    fechaOVencimiento: '2026-11-10',
    restanDias: -43,
    recordId: 'doc_1'
  },
  {
    id: 'alert_maint_u6',
    vehiculoId: 'veh_doc_6',
    unidad: 'U6',
    unidadLabel: 'U6 — HYUNDAI HD — CL 255409',
    tipoAlerta: 'mantenimiento_kilometraje',
    titulo: 'MANTENIMIENTO REQUERIDO / SOBREPASADO',
    nivel: 'danger',
    targetNombre: 'Cambio de aceite',
    detalle: 'Cambio de aceite sobrepasado. Km actual: 120,500 km | Próximo: 120,000 km.',
    kilometrajeActual: 120500,
    proximoKilometraje: 120000,
    restanKm: -500,
    recordId: 'maint_1'
  },
  {
    id: 'alert_doc_u10',
    vehiculoId: 'veh_doc_10',
    unidad: 'U10',
    unidadLabel: 'U10 — UNIDAD PRUEBA — ABC-010',
    tipoAlerta: 'documento_vencimiento',
    titulo: 'DOCUMENTO PRÓXIMO A VENCER',
    nivel: 'warning',
    targetNombre: 'Marchamo',
    detalle: 'El documento Marchamo vence el 30/12/2026. Restan: 7 días.',
    fechaOVencimiento: '2026-12-30',
    restanDias: 7,
    recordId: 'doc_10'
  }
];

const mockUser: any = {
  id: 'usr_1',
  name: 'Operador Prueba',
  email: 'op@tentelcom.com',
  role: 'admin'
};

const mockLog: VehicleLog = {
  id: 'log_1',
  fecha: '2026-12-23',
  unidad: 'U1',
  unidadName: 'U1',
  unidadId: 'U1 - NISSAN PATHFINDER - 532995',
  conductorId: 'usr_1',
  conductorName: 'Operador Prueba',
  destino: 'San José',
  horaSalida: '06:00',
  horaLlegada: '16:00',
  kmSalida: 1000,
  kmLlegada: 1120,
  totalKm: 120,
  hasInspectionAlert: true,
  inspectionAlerts: [{ item: 'Frenos', status: 'Mal estado', note: 'Revisar pastillas' }] as any
} as VehicleLog;

describe('Alertas de Control Vehicular en Registro de Bitácoras', () => {
  afterEach(() => {
    cleanup();
  });

  it('Escenario A: VehicleLogCard NO muestra alertas de control vehicular en la vista principal', () => {
    render(
      <VehicleLogCard
        log={mockLog}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onPdf={vi.fn()}
      />
    );

    expect(screen.queryByText(/Alertas de documentación/i)).not.toBeInTheDocument();
    expect(screen.queryByText('DOCUMENTO VENCIDO')).not.toBeInTheDocument();
    expect(screen.queryByText(sampleAlerts[0].detalle)).not.toBeInTheDocument();
    // Conserva el botón de observaciones de inspección (Obs)
    expect(screen.getByRole('button', { name: /observaciones de revisión vehicular/i })).toBeInTheDocument();
  });

  it('Coincidencia exacta de unidad: U1 no mezcla alertas de U10 ni viceversa', () => {
    const u1Alerts = getActiveControlAlertsForUnit(sampleAlerts, 'U1', 'U1 - NISSAN PATHFINDER - 532995');
    expect(u1Alerts).toHaveLength(1);
    expect(u1Alerts[0].id).toBe('alert_doc_u1');

    const u10Alerts = getActiveControlAlertsForUnit(sampleAlerts, 'U10', 'U10 - UNIDAD PRUEBA - ABC-010');
    expect(u10Alerts).toHaveLength(1);
    expect(u10Alerts[0].id).toBe('alert_doc_u10');

    expect(getActiveControlAlertsForUnit(sampleAlerts, '', '')).toEqual([]);
  });

  it('Escenarios B, C, D, E: banner rojo superior en el modal según la unidad seleccionada con texto original', () => {
    render(
      <VehicleLogModal
        show={true}
        onClose={vi.fn()}
        currentUser={mockUser}
        initialEmployees={[{ id: 'usr_1', name: 'Operador Prueba' }]}
        controlAlerts={sampleAlerts}
      />
    );

    // Al abrir sin unidad seleccionada: no hay aviso
    expect(screen.queryByTestId('vehicle-control-alerts-banner')).not.toBeInTheDocument();

    const vehicleSelect = screen.getByLabelText('Buscar vehículo...');

    // B: Seleccionar U1 (tiene alerta de documento vencido)
    fireEvent.change(vehicleSelect, { target: { value: 'U1' } });
    const bannerU1 = screen.getByTestId('vehicle-control-alerts-banner');
    expect(bannerU1).toBeInTheDocument();
    expect(bannerU1).toHaveAttribute('role', 'alert');
    expect(bannerU1.className).toContain('bg-red-50');
    expect(bannerU1.className).toContain('border-red-400');
    expect(bannerU1).toHaveTextContent('DOCUMENTO VENCIDO');
    expect(bannerU1).toHaveTextContent(sampleAlerts[0].detalle);
    expect(bannerU1).not.toHaveTextContent(sampleAlerts[2].detalle); // Nunca alerta de U10

    // Confirmar que aparece en la parte superior del formulario, antes de "Información General"
    const infoHeading = screen.getByText(/Información General/i);
    expect(
      bannerU1.compareDocumentPosition(infoHeading) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // E: Cambiar a U6 (tiene alerta de mantenimiento)
    fireEvent.change(vehicleSelect, { target: { value: 'U6' } });
    const bannerU6 = screen.getByTestId('vehicle-control-alerts-banner');
    expect(bannerU6).toHaveTextContent('MANTENIMIENTO REQUERIDO / SOBREPASADO');
    expect(bannerU6).toHaveTextContent(sampleAlerts[1].detalle);
    expect(bannerU6).not.toHaveTextContent(sampleAlerts[0].detalle);

    // C y D: Cambiar a U2 (sin alertas) -> oculta el aviso anterior
    fireEvent.change(vehicleSelect, { target: { value: 'U2' } });
    expect(screen.queryByTestId('vehicle-control-alerts-banner')).not.toBeInTheDocument();
  });

  it('Escenario F: cerrar y volver a abrir el modal no conserva alertas previas', () => {
    const { unmount } = render(
      <VehicleLogModal
        show={true}
        onClose={vi.fn()}
        currentUser={mockUser}
        initialEmployees={[{ id: 'usr_1', name: 'Operador Prueba' }]}
        controlAlerts={sampleAlerts}
      />
    );

    const vehicleSelect = screen.getByLabelText('Buscar vehículo...');
    fireEvent.change(vehicleSelect, { target: { value: 'U1' } });
    expect(screen.getByTestId('vehicle-control-alerts-banner')).toBeInTheDocument();

    // Al cerrar, VehicleLogs desmonta el modal ({isModalOpen && <VehicleLogModal ... />})
    unmount();

    // Reabrir el modal limpio
    render(
      <VehicleLogModal
        show={true}
        onClose={vi.fn()}
        currentUser={mockUser}
        initialEmployees={[{ id: 'usr_1', name: 'Operador Prueba' }]}
        controlAlerts={sampleAlerts}
      />
    );

    expect(screen.queryByTestId('vehicle-control-alerts-banner')).not.toBeInTheDocument();
  });

  it('Regresión U2/U8: calcula alertas de mantenimiento desde entradas { docId, data } y las muestra al editar bitácora', () => {
    const localDocsFromHook = [
      {
        docId: 'log_u2',
        data: {
          unidadId: 'U2 - KIA BONGO - 420101',
          unidadName: 'U2',
          kmLlegada: 116276,
          isDeleted: false
        }
      },
      {
        docId: 'log_u8',
        data: {
          unidadId: 'U8 - SUZUKI GRAN VITARA - 578994',
          unidadName: 'U8',
          kmLlegada: 536323,
          isDeleted: false
        }
      }
    ];

    const latestKmMap: Record<string, number> = {};
    localDocsFromHook.forEach((entry: any) => {
      const log = entry?.data || entry;
      if (!log || log.isDeleted) return;
      const maxKm = Math.max(Number(log.kmLlegada) || 0, Number(log.kmSalida) || 0, Number(log.kmActual) || 0);
      if (maxKm > 0) {
        if (log.unidadId) latestKmMap[log.unidadId] = Math.max(latestKmMap[log.unidadId] || 0, maxKm);
        if (log.unidad) latestKmMap[log.unidad] = Math.max(latestKmMap[log.unidad] || 0, maxKm);
        if (log.unidadName) latestKmMap[log.unidadName] = Math.max(latestKmMap[log.unidadName] || 0, maxKm);
        const unitCode = extraerUnidad(log.unidad || log.unidadName || log.unidadId);
        if (unitCode) latestKmMap[unitCode] = Math.max(latestKmMap[unitCode] || 0, maxKm);
      }
    });

    const computedAlerts = calculateControlAlerts(
      [
        { id: 'v_u2', alias: 'U2', marca: 'KIA', modelo: 'BONGO', placa: '420101', isActive: true },
        { id: 'v_u8', alias: 'U8', marca: 'SUZUKI', modelo: 'GRAN VITARA', placa: '578994', isActive: true }
      ],
      [],
      [
        {
          id: 'm_u2',
          vehiculoId: 'v_u2',
          unidad: 'U2',
          tipoMantenimiento: 'Cambio de aceite',
          fecha: '2026-10-01',
          kilometrajeActual: 111213,
          proximoKilometraje: 116213,
          responsable: 'Taller',
          createdBy: 'admin',
          createdAt: '2026-10-01T00:00:00Z'
        },
        {
          id: 'm_u8',
          vehiculoId: 'v_u8',
          unidad: 'U8',
          tipoMantenimiento: 'Cambio de aceite',
          fecha: '2026-10-01',
          kilometrajeActual: 526791,
          proximoKilometraje: 531791,
          responsable: 'Taller',
          createdBy: 'admin',
          createdAt: '2026-10-01T00:00:00Z'
        }
      ],
      latestKmMap
    );

    expect(computedAlerts).toHaveLength(2);

    render(
      <VehicleLogModal
        show={true}
        onClose={vi.fn()}
        currentUser={mockUser}
        initialData={{
          ...mockLog,
          id: 'log_edit_u2',
          unidad: 'U2',
          unidadName: 'U2',
          unidadId: 'U2 - KIA BONGO - 420101'
        }}
        initialEmployees={[{ id: 'usr_1', name: 'Operador Prueba' }]}
        controlAlerts={computedAlerts}
      />
    );

    const banner = screen.getByTestId('vehicle-control-alerts-banner');
    expect(banner).toHaveTextContent('MANTENIMIENTO REQUERIDO / SOBREPASADO');
    expect(banner).toHaveTextContent('sobrepasado por 63 km');
    expect(banner).toHaveTextContent('Debía realizarse a los 116,213 km');
    expect(banner).toHaveTextContent('km actual: 116,276 km');
    expect(banner).not.toHaveTextContent('531,791');
  });

  it('Solo el mantenimiento más reciente por unidad y tipo genera alerta activa (caso U8 historial)', () => {
    const vehicles = [
      { id: 'v_u8', alias: 'U8', marca: 'SUZUKI', modelo: 'GRAN VITARA', placa: '578994', isActive: true },
      { id: 'v_u2', alias: 'U2', marca: 'KIA', modelo: 'BONGO', placa: '420101', isActive: true }
    ];

    const maintenances = [
      {
        id: 'm_u8_old',
        vehiculoId: 'v_u8',
        unidad: 'U8',
        tipoMantenimiento: 'Cambio de aceite',
        fecha: '2026-08-21',
        kilometrajeActual: 526791,
        proximoKilometraje: 531791,
        responsable: 'Estación de servicio J y V',
        createdBy: 'admin',
        createdAt: '2026-08-21T00:00:00Z'
      },
      {
        id: 'm_u8_new',
        vehiculoId: 'v_u8',
        unidad: 'U8',
        tipoMantenimiento: 'Cambio de aceite',
        fecha: '2026-12-23',
        kilometrajeActual: 532461,
        proximoKilometraje: 537461,
        responsable: 'ESTACION DE SERVICIO PACIFICO',
        createdBy: 'admin',
        createdAt: '2026-12-23T09:00:00Z'
      },
      {
        id: 'm_u8_frenos',
        vehiculoId: 'v_u8',
        unidad: 'U8',
        tipoMantenimiento: 'Frenos',
        fecha: '2026-07-01',
        kilometrajeActual: 520000,
        proximoKilometraje: 535000,
        responsable: 'Taller',
        createdBy: 'admin',
        createdAt: '2026-07-01T00:00:00Z'
      },
      {
        id: 'm_u2_oil',
        vehiculoId: 'v_u2',
        unidad: 'U2',
        tipoMantenimiento: 'Cambio de aceite',
        fecha: '2026-09-25',
        kilometrajeActual: 111213,
        proximoKilometraje: 116213,
        responsable: 'Taller',
        createdBy: 'admin',
        createdAt: '2026-09-25T00:00:00Z'
      }
    ];

    const latestIds = getLatestMaintenanceIds(vehicles, maintenances);
    expect(latestIds.has('m_u8_old')).toBe(false);
    expect(latestIds.has('m_u8_new')).toBe(true);
    expect(latestIds.has('m_u8_frenos')).toBe(true);
    expect(latestIds.has('m_u2_oil')).toBe(true);

    const alerts = calculateControlAlerts(vehicles, [], maintenances, {
      U8: 536323,
      U2: 116276
    });

    // U8 cambio de aceite ya no alerta; U8 frenos y U2 cambio de aceite sí alertan
    expect(alerts.map((a) => a.recordId).sort()).toEqual(['m_u2_oil', 'm_u8_frenos']);
  });

  it('Solo el documento más reciente por unidad y tipo genera alerta activa (renovación)', () => {
    const vehicles = [
      { id: 'v_u6', alias: 'U6', marca: 'HYUNDAI', modelo: 'HD', placa: 'CL 255409', isActive: true }
    ];

    const docs = [
      {
        id: 'd_dekra_old',
        vehiculoId: 'v_u6',
        unidad: 'U6',
        tipoDocumento: 'DEKRA',
        fechaEmision: '2025-10-01',
        fechaVencimiento: '2026-09-01',
        createdBy: 'admin',
        createdAt: '2025-10-01T00:00:00Z'
      },
      {
        id: 'd_dekra_new',
        vehiculoId: 'v_u6',
        unidad: 'U6',
        tipoDocumento: 'DEKRA',
        fechaEmision: '2026-10-01',
        fechaVencimiento: '2027-09-01',
        createdBy: 'admin',
        createdAt: '2026-10-01T00:00:00Z'
      }
    ];

    const latestDocIds = getLatestDocumentIds(vehicles, docs);
    expect(latestDocIds.has('d_dekra_old')).toBe(false);
    expect(latestDocIds.has('d_dekra_new')).toBe(true);

    const alerts = calculateControlAlerts(vehicles, docs, [], {});
    expect(alerts).toHaveLength(0);
  });
});
