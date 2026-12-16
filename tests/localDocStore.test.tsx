// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

const mockDbStore = vi.hoisted(() => {
  const store = new Map<string, any>();
  let simulateReadDelayMs = 0;

  return {
    store,
    get simulateReadDelayMs() {
      return simulateReadDelayMs;
    },
    set simulateReadDelayMs(v: number) {
      simulateReadDelayMs = v;
    },
    reset() {
      store.clear();
      simulateReadDelayMs = 0;
    }
  };
});

const saveDocSpy = vi.fn(async (collection: string, docId: string, data: any, isDirty = false) => {
  const key = `${collection}:${docId}`;
  const prev = mockDbStore.store.get(key);
  mockDbStore.store.set(key, {
    ...data,
    docId,
    revision: (prev?.revision || 0) + 1,
    isDirty
  });
});

const clearTombstoneSpy = vi.fn(async () => {});

vi.mock('../core/offline/localDB', () => ({
  localDB: {
    getCollection: vi.fn(async (collection: string) => {
      if (mockDbStore.simulateReadDelayMs > 0) {
        await new Promise((r) => setTimeout(r, mockDbStore.simulateReadDelayMs));
      }
      const items: any[] = [];
      for (const [k, v] of mockDbStore.store.entries()) {
        if (k.startsWith(`${collection}:`)) {
          items.push({ ...v });
        }
      }
      return items;
    }),
    getDoc: vi.fn(async (collection: string, docId: string) => {
      return mockDbStore.store.get(`${collection}:${docId}`) || null;
    }),
    saveDoc: (...args: [string, string, any, boolean?]) => saveDocSpy(...args),
    deleteDoc: vi.fn(async (collection: string, docId: string) => {
      mockDbStore.store.delete(`${collection}:${docId}`);
    }),
    saveTombstone: vi.fn(async () => {}),
    isTombstoned: vi.fn(async () => false),
    clearTombstone: () => clearTombstoneSpy(),
    clearTombstonesForCollection: vi.fn(async () => {}),
    cancelMutationsForDoc: vi.fn(async () => {})
  }
}));

import { localDocStore } from '../core/offline/localDocStore';
import { useLocalCollection } from '../hooks/useLocalCollection';

const CollectionViewer = ({ name }: { name: string }) => {
  const docs = useLocalCollection(name);
  return <div data-testid="doc-count">{docs.length}</div>;
};

describe('Estabilidad de localDocStore y useLocalCollection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDbStore.reset();
  });

  afterEach(() => {
    cleanup();
  });

  it('saveLocalDocsBatch no reescribe ni notifica cuando los documentos tienen distinto orden de claves, id extra o Timestamps equivalentes', async () => {
    await localDocStore.saveLocalDocsBatch('bitacora_test_1', [
      {
        id: 'log_1',
        fecha: '2026-12-16',
        unidad: 'U6',
        updatedAt: { seconds: 1700000000, nanoseconds: 0 }
      }
    ]);

    expect(saveDocSpy).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 80));
    saveDocSpy.mockClear();
    clearTombstoneSpy.mockClear();

    const notifyListener = vi.fn();
    const unsub = localDocStore.subscribe('bitacora_test_1', notifyListener);

    // Mismo documento con orden de claves diferente, sin campo `id` pero con `docId`, y Timestamp con toMillis()
    await localDocStore.saveLocalDocsBatch('bitacora_test_1', [
      {
        unidad: 'U6',
        docId: 'log_1',
        updatedAt: { toMillis: () => 1700000000000 },
        fecha: '2026-12-16'
      }
    ]);

    await new Promise((r) => setTimeout(r, 80));
    expect(saveDocSpy).not.toHaveBeenCalled();
    expect(clearTombstoneSpy).not.toHaveBeenCalled();
    expect(notifyListener).not.toHaveBeenCalled();
    unsub();
  });

  it('useLocalCollection conserva los registros existentes si getLocalCollectionIfReady sufre timeout', async () => {
    await localDocStore.saveLocalDocsBatch('bitacora_test_2', [
      { id: 'log_a', fecha: '2026-12-16' },
      { id: 'log_b', fecha: '2026-12-15' }
    ]);

    render(<CollectionViewer name="bitacora_test_2" />);

    await waitFor(() => {
      expect(screen.getByTestId('doc-count')).toHaveTextContent('2');
    });

    // Simular timeout de lectura (mayor que DB_TIMEOUT_MS = 2500ms) devolviendo null internamente
    const spyTimeout = vi.spyOn(localDocStore, 'getLocalCollectionIfReady').mockResolvedValueOnce(null);

    localDocStore.notify('bitacora_test_2');
    await new Promise((r) => setTimeout(r, 100));

    // El conteo debe seguir en 2, nunca parpadear a 0
    expect(screen.getByTestId('doc-count')).toHaveTextContent('2');
    spyTimeout.mockRestore();
  });
});
