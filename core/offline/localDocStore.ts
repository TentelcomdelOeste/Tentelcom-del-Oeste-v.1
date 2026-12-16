import { localDB } from './localDB';

function normalizeValue(value: any, seen: WeakSet<object>): any {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (seen.has(value)) {
        return '[Circular]';
    }
    if (typeof value.toMillis === 'function') {
        try {
            return `__ts:${value.toMillis()}`;
        } catch {
            return String(value);
        }
    }
    if (
        Object.prototype.hasOwnProperty.call(value, 'seconds') &&
        Object.prototype.hasOwnProperty.call(value, 'nanoseconds') &&
        Object.keys(value).length === 2
    ) {
        return `__ts:${Number(value.seconds) * 1000 + Math.floor(Number(value.nanoseconds) / 1e6)}`;
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    const name = value.constructor?.name;
    if (name && (name === 'Y2' || name === 'Ka' || name === 'DocumentReference' || name === 'CollectionReference' || name === 'DocumentSnapshot')) {
        return '[FirestoreRef]';
    }

    seen.add(value);
    if (Array.isArray(value)) {
        return value.map(item => normalizeValue(item, seen));
    }

    const sorted: Record<string, any> = {};
    const keys = Object.keys(value).sort();
    for (const k of keys) {
        if (k === 'revision' || k === 'isDirty' || k === 'docId' || k === 'id') continue;
        const v = value[k];
        if (v !== undefined) {
            sorted[k] = normalizeValue(v, seen);
        }
    }
    return sorted;
}

function safeStringify(obj: any): string {
    const seen = new WeakSet<object>();
    try {
        return JSON.stringify(normalizeValue(obj, seen));
    } catch {
        return String(Math.random());
    }
}

export interface LocalDocument {
    collection: string;
    docId: string;
    data: any;
    updatedAt: number;
    isDirty: boolean;
    localRevision: number;
}

type Listener = () => void;
const listeners = new Map<string, Set<Listener>>();
const batchTimeout = new Map<string, any>();

const DB_TIMEOUT_MS = 2500;

async function withDbTimeout<T>(promise: Promise<T>, fallback: T, timeoutMs: number = DB_TIMEOUT_MS): Promise<T> {
    let timer: any = null;
    const timeoutPromise = new Promise<T>((resolve) => {
        timer = setTimeout(() => {
            console.warn('[localDocStore] Operación de base de datos local omitida por timeout');
            resolve(fallback);
        }, timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
        if (timer) clearTimeout(timer);
    });
}

export const localDocStore = {
    subscribe(collection: string, listener: Listener) {
        if (!listeners.has(collection)) {
            listeners.set(collection, new Set());
        }
        listeners.get(collection)!.add(listener);
        return () => {
            listeners.get(collection)?.delete(listener);
        };
    },

    notify(collection: string) {
        if (batchTimeout.has(collection)) {
            clearTimeout(batchTimeout.get(collection));
        }
        
        batchTimeout.set(collection, setTimeout(() => {
            listeners.get(collection)?.forEach(l => l());
            batchTimeout.delete(collection);
        }, 50));
    },

    async saveLocalDoc(collection: string, docId: string, data: any, isDirty: boolean = false, _incrementRevision: boolean = true): Promise<void> {
        return withDbTimeout((async () => {
            // Prevenir la resurrección de documentos eliminados (Lápida activa)
            if (!isDirty) {
                const isTomb = await localDB.isTombstoned(collection, docId);
                if (isTomb) {
                    return;
                }
            } else {
                // Si el usuario crea explícitamente un documento nuevo con el mismo ID, limpiar el tombstone
                await localDB.clearTombstone(collection, docId);
            }

            // Optimización: Evitar escrituras redundantes si la data no ha cambiado
            const existing = await localDB.getDoc(collection, docId);
            if (existing) {
                if (safeStringify(existing) === safeStringify(data) && existing.isDirty === isDirty) {
                    return;
                }
            }

            await localDB.saveDoc(collection, docId, data, isDirty);
            this.notify(collection);
        })(), undefined);
    },

    async saveLocalDocsBatch(collection: string, docs: any[]): Promise<void> {
        if (!docs || docs.length === 0) return;
        return withDbTimeout((async () => {
            // Obtener colección actual una sola vez para comparación masiva
            const localItems = await localDB.getCollection(collection);
            const localMap = new Map(localItems.map(item => [item.docId, item]));
            
            const writePromises: Promise<void>[] = [];
            let hasChanges = false;

            for (const doc of docs) {
                const docId = doc.docId || doc.id;
                const existing = localMap.get(docId);
                
                let needsUpdate = true;
                if (existing) {
                    if (safeStringify(existing) === safeStringify(doc) && !existing.isDirty) {
                        needsUpdate = false;
                    }
                }

                if (needsUpdate) {
                    // Limpiar tombstone solo cuando realmente el documento es nuevo o cambió
                    writePromises.push(
                        localDB.clearTombstone(collection, docId).then(() => localDB.saveDoc(collection, docId, doc, false))
                    );
                    hasChanges = true;
                }
            }

            if (hasChanges) {
                await Promise.all(writePromises);
                this.notify(collection);
            }
        })(), undefined, 4000);
    },

    async clearCollectionTombstones(collection: string): Promise<void> {
        return withDbTimeout(localDB.clearTombstonesForCollection(collection), undefined);
    },

    async getLocalDoc(collection: string, docId: string): Promise<LocalDocument | null> {
        return withDbTimeout((async () => {
            const doc = await localDB.getDoc(collection, docId);
            if (!doc) return null;
            
            return {
                collection,
                docId: doc.docId || docId,
                data: doc,
                isDirty: doc.isDirty || false,
                updatedAt: Date.now(),
                localRevision: doc.revision || 1
            };
        })(), null);
    },

    async clearDirtyStateSafe(collection: string, docId: string, expectedRevision: number): Promise<boolean> {
        return withDbTimeout((async () => {
            const doc = await localDB.getDoc(collection, docId);
            if (doc && doc.revision === expectedRevision) {
                await localDB.saveDoc(collection, docId, doc, false);
                this.notify(collection);
                return true;
            }
            return false;
        })(), false);
    },

    async getLocalCollectionIfReady(collection: string): Promise<LocalDocument[] | null> {
        return withDbTimeout((async () => {
            const docs = await localDB.getCollection(collection);
            return docs.map(doc => ({
                collection,
                docId: doc.docId || doc.id || "temp_" + Math.random().toString(36).substring(7),
                data: doc,
                isDirty: doc.isDirty || false,
                updatedAt: Date.now(),
                localRevision: doc.revision || 1
            }));
        })(), null);
    },

    async getLocalCollection(collection: string): Promise<LocalDocument[]> {
        const docs = await this.getLocalCollectionIfReady(collection);
        return docs ?? [];
    },

    async getLocalDocs(collection: string): Promise<LocalDocument[]> {
        return this.getLocalCollection(collection);
    },

    async removeLocalDoc(collection: string, docId: string): Promise<void> {
        return withDbTimeout((async () => {
            await localDB.deleteDoc(collection, docId);
            await localDB.saveTombstone(collection, docId);
            await localDB.cancelMutationsForDoc(collection, docId);
            this.notify(collection);
        })(), undefined);
    },

    /**
     * Reconcilia la colección local contra los IDs devueltos por un snapshot del servidor.
     * Si un documento local no está sucio (isDirty === false) y ya no existe en el servidor, lo elimina.
     */
    async reconcileServerCollection(collection: string, serverDocIds: Set<string>): Promise<void> {
        return withDbTimeout((async () => {
            const localItems = await localDB.getCollection(collection);
            for (const item of localItems) {
                const docId = item.docId || item.id;
                if (!item.isDirty && !serverDocIds.has(docId)) {
                    console.log(`[localDocStore] Reconciliación: Eliminando doc local ${collection}/${docId} ausente en servidor`);
                    await this.removeLocalDoc(collection, docId);
                }
            }
        })(), undefined);
    }
};
