import { FirebaseFirestoreTypes } from '@react-native-firebase/firestore';
import type { VisitCommand, VisitReceipt, VisitResult } from '../utils/visitCompletion';

export type ClientAddressType = 'home' | 'work' | 'other';

export interface ClientAddress {
  id: string;
  type: ClientAddressType;
  address: string;
  mapsLink: string;
  lat?: string;
  lng?: string;
}

export interface ClientPhone {
  id: string;
  number: string;
  isPrimary: boolean;
}

// Referencia a un documento de 'client_photos'; `at` es cuándo se guardó (epoch ms).
export interface HousePhotoRef {
  id: string;
  at: number;
}

// Client document in Firestore 'clients' collection
// `remindBy`: uid de quien pidió «Recordarme». En un reparto compartido el
// aviso sale solo en sus teléfonos, no en los de los demás integrantes.
export type PaymentSchedule =
  | { kind: 'monthly'; fromDay: number; toDay: number; remind: boolean; remindBy?: string }
  | { kind: 'date'; from: string; to?: string; remind: boolean; remindBy?: string };

export interface Client {
  id: string;
  // Identidad estable del cliente humano. Los pedidos extra conservan un id
  // de documento propio, pero comparten customerId con la ficha original.
  customerId?: string;
  name: string;
  // Lista de contacto opcional. `phone` sigue siendo el numero principal
  // efectivo para WhatsApp, llamadas y compatibilidad con versiones previas.
  phones?: ClientPhone[];
  phone: string;
  address: string;
  // Ubicaciones guardadas en la ficha. `address/mapsLink/lat/lng` continúan
  // siendo la ubicación efectiva de la visita para compatibilidad con rutas,
  // alarmas, exportaciones y documentos anteriores a esta lista.
  addresses?: ClientAddress[];
  // Ubicación elegida para cada día de visita (día → id de `addresses`), para
  // clientes que reciben en lugares distintos según el día. Un día sin entrada
  // usa la ubicación efectiva de arriba.
  addressByDay?: Record<string, string>;
  // Con varios días de visita, cada día es una tarjeta con sus propios
  // productos y su propia estrella (día → valor). Un día sin entrada usa
  // `products` / `isStarred`, que es lo único que conocen versiones anteriores.
  productsByDay?: Record<string, Record<string, string | number>>;
  starredByDay?: Record<string, boolean>;
  // Fotos del frente de cada dirección (id de `addresses` → foto; las que siguen
  // a la primera, con «#2», «#3»). Cada imagen va aparte, en 'client_photos'.
  housePhotos?: Record<string, HousePhotoRef>;
  notes: string;
  // Datos de facturación opcionales (Uruguay: RUT + razón social). Ausentes
  // en documentos anteriores a esta ficha.
  rut?: string;
  businessName?: string;
  email?: string;
  // Cuándo suele pagar: todos los meses entre dos días, o una fecha (o rango)
  // puntual. `remind` agenda una notificación local para el primer día.
  paymentSchedule?: PaymentSchedule | null;
  lat: string;
  lng: string;
  mapsLink: string;
  freq: 'weekly' | 'biweekly' | 'triweekly' | 'monthly' | 'once' | 'on_demand';
  visitDay: string;
  visitDays: string[];
  specificDate: string;
  products: Record<string, string | number>;
  listOrder: number;
  listOrders: Record<string, number>;
  isCompleted: boolean;
  isStarred: boolean;
  isPinned: boolean;
  isNote: boolean;
  alarm: string;
  // Día canónico elegido para la alarma (importante en clientes con varios días).
  // Opcional para documentos anteriores; en ese caso se deriva de visitDays/visitDay.
  alarmDay?: string;
  // Instante exacto (epoch ms) del único disparo pendiente. Las alarmas no se
  // repiten: después de este momento se limpian y deben programarse de nuevo.
  alarmScheduledFor?: number | null;
  lastVisited: FirebaseFirestoreTypes.Timestamp | null;
  // Fecha canónica de la última entrega REAL. A diferencia de lastVisited,
  // nunca se usa como estado interno para calcular/reiniciar la agenda.
  // Opcional para compatibilidad con documentos creados antes de este campo.
  lastDeliveredAt?: FirebaseFirestoreTypes.Timestamp | null;
  // Snapshot temporal usado para que deshacer un pedido "once" restaure la
  // entrega anterior incluso después de cerrar el banner rápido de deshacer.
  previousDeliveredAt?: FirebaseFirestoreTypes.Timestamp | null;
  doneFor?: string; // yyyy-mm-dd de la ocurrencia agendada que completó el último "Listo".
                    // Permite reagendar exacto aunque la entrega sea días antes/después
                    // del día de visita (ver getNextVisitDate). Vacío/ausente = usar heurística.
  scheduleRevision?: string;
  visitCommands?: VisitCommand[];
  visitReceipt?: VisitReceipt | null;
  visitResults?: VisitResult[];
  completedAt: FirebaseFirestoreTypes.Timestamp | null;
  updatedAt: FirebaseFirestoreTypes.Timestamp | null;
  userId: string;
  groupId?: string;
  // Canonical authorization/query scope. Optional only for legacy documents
  // while the additive backfill is rolled out.
  scopeKey?: string;
  relationships?: Record<string, string>; // clientId → relationship type
  // clientId → whether both clients belong to the same household. Missing
  // entries are treated as true for backwards compatibility with links made
  // before this distinction existed; every newly edited link writes a value.
  sameHousehold?: Record<string, boolean>;
  backupSourceId?: string; // id original del JSON; evita duplicar al restaurar el mismo respaldo
  isInactive?: boolean; // "ya no es cliente": se mantiene en el directorio pero
                        // fuera de los filtros de trabajo (solo en Todos / Inactivos / Deuda)
  // LEGACY (webapp retirada): ya no se escriben ni se leen; pueden seguir
  // existiendo en documentos viejos. El estado real se deriva en vivo de las
  // colecciones (getClientDebtTotal / hasPendingTransfer de los stores).
  hasDebt?: boolean;
  hasPendingTransfer?: boolean;
}

// Relationship types for client family links
export const RELATIONSHIP_TYPES = [
  'conyuge',
  'padre_madre',
  'hijo_a',
  'hermano_a',
  'suegro_a',
  'yerno_nuera',
  'abuelo_a',
  'nieto_a',
  'tio_a',
  'sobrino_a',
  'primo_a',
  'cunado_a',
  'otro',
] as const;

export type RelationshipType = typeof RELATIONSHIP_TYPES[number];

// Inverse relationship mapping (gender-neutral)
export const RELATIONSHIP_INVERSE: Record<string, string> = {
  conyuge: 'conyuge',
  padre_madre: 'hijo_a',
  hijo_a: 'padre_madre',
  hermano_a: 'hermano_a',
  suegro_a: 'yerno_nuera',
  yerno_nuera: 'suegro_a',
  abuelo_a: 'nieto_a',
  nieto_a: 'abuelo_a',
  tio_a: 'sobrino_a',
  sobrino_a: 'tio_a',
  primo_a: 'primo_a',
  cunado_a: 'cunado_a',
  otro: 'otro',
};

// Debt document in Firestore 'debts' collection
export interface Debt {
  id: string;
  // Exact client document id, kept for compatibility with older app builds.
  clientId: string;
  // Stable customer identity. Missing only on legacy debt documents.
  customerId?: string;
  clientName: string;
  clientAddress?: string;
  amount: number;
  createdAt: FirebaseFirestoreTypes.Timestamp | null;
  userId: string;
  groupId?: string;
  scopeKey?: string;
  backupSourceId?: string;
}

// Movimiento del saldo a favor de un cliente, colección 'client_credits'
// (18/12/2026). El saldo es la suma de `amount` de sus movimientos; ver
// utils/creditMath.
export interface CreditMovement {
  id: string;
  // Exact client document id, like debts.
  clientId: string;
  customerId?: string;
  clientName: string;
  clientAddress?: string;
  // Signed change of the balance: positive adds, negative subtracts.
  amount: number;
  kind: 'deposit' | 'use' | 'adjust';
  // What was typed: money received, amount to discount or corrected balance.
  entered?: number;
  // Part that paid debt the client already had.
  debtPaid?: number;
  // Part the balance did not cover and became a new debt.
  debtAdded?: number;
  createdAt: FirebaseFirestoreTypes.Timestamp | null;
  userId: string;
  groupId?: string;
  scopeKey?: string;
  backupSourceId?: string;
}

// Transfer document in Firestore 'transfers' collection
export interface Transfer {
  id: string;
  // Exact client document id, kept for compatibility with older app builds.
  clientId: string;
  // Stable customer identity. Missing only on legacy transfer documents.
  customerId?: string;
  clientName: string;
  clientAddress?: string;
  clientLat?: string | null;
  clientLng?: string | null;
  clientMapsLink?: string | null;
  // Monto a controlar: la deuda del cliente al marcarla, o lo del comprobante.
  amount?: number | null;
  // Cuenta de destino, si se sabe (Mercado Pago, OCA Blue, Prex, BROU…).
  account?: string | null;
  createdAt: FirebaseFirestoreTypes.Timestamp | null;
  userId: string;
  groupId?: string;
  scopeKey?: string;
  backupSourceId?: string;
}

// Group document in Firestore 'groups' collection
export interface Group {
  groupId: string;
  role: 'admin' | 'member';
  code: string;
}

// User data
export interface UserData {
  uid: string;
  email: string | null;
  displayName: string | null;
}
