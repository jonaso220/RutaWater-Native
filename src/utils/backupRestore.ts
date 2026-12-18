import { ClientAddress, ClientAddressType, ClientPhone, PaymentSchedule, RELATIONSHIP_TYPES } from '../types';
import { parseDate, sanitizePhone, sanitizeProductQty, sanitizeString } from './helpers';
import { sanitizeClientPhones } from './clientPhones';
import { sanitizeAddressByDay } from './clientAddresses';
import { sanitizeProductsByDay, sanitizeStarredByDay } from './clientDays';
import { isValidPaymentSchedule } from './paymentSchedule';

export interface BackupClientRecord {
  id: string;
  customerId: string;
  name: string;
  phone: string;
  phones: ClientPhone[];
  address: string;
  addresses: ClientAddress[];
  addressByDay?: Record<string, string>;
  productsByDay?: Record<string, Record<string, string | number>>;
  starredByDay?: Record<string, boolean>;
  notes: string;
  rut: string;
  businessName: string;
  email: string;
  // Ausente en respaldos anteriores al esquema 8 y en clientes sin días de pago.
  paymentSchedule?: PaymentSchedule;
  lat: string;
  lng: string;
  mapsLink: string;
  freq: 'weekly' | 'biweekly' | 'triweekly' | 'monthly' | 'once' | 'on_demand';
  visitDay: string;
  visitDays: string[];
  specificDate: string;
  products: Record<string, string>;
  listOrder: number;
  listOrders: Record<string, number>;
  isCompleted: boolean;
  isStarred: boolean;
  isPinned: boolean;
  isNote: boolean;
  isInactive: boolean;
  alarm: string;
  alarmDay: string;
  alarmScheduledFor: number | null;
  lastVisited: Date | null;
  lastDeliveredAt: Date | null;
  previousDeliveredAt: Date | null;
  completedAt: Date | null;
  doneFor: string;
  relationships: Record<string, string>;
  sameHousehold: Record<string, boolean>;
}

export interface BackupDebtRecord {
  id: string;
  clientId: string;
  customerId?: string;
  clientName: string;
  clientAddress: string;
  amount: number;
  createdAt: Date | null;
}

// Movimiento de saldo a favor (esquema 9). El saldo es la suma de `amount`.
export interface BackupCreditRecord {
  id: string;
  clientId: string;
  customerId?: string;
  clientName: string;
  clientAddress: string;
  amount: number;
  kind: 'deposit' | 'use' | 'adjust';
  entered?: number;
  debtPaid?: number;
  debtAdded?: number;
  createdAt: Date | null;
}

export interface BackupTransferRecord {
  id: string;
  clientId: string;
  customerId?: string;
  clientName: string;
  clientAddress: string;
  clientLat: string;
  clientLng: string;
  clientMapsLink: string;
  // Ausentes en respaldos anteriores al esquema 8.
  amount?: number;
  account?: string;
  createdAt: Date | null;
}

export interface BackupDeliveryRecord {
  clientId: string;
  customerId?: string;
  clientName: string;
  clientAddress: string;
  occurrence: string;
  completedAt: Date | null;
  delivered: boolean;
  undone: boolean;
  products: Record<string, string>;
}

export interface ValidatedBackup {
  schemaVersion: number;
  exportDate: string;
  exportedBy: string;
  profileName: string;
  clients: BackupClientRecord[];
  debts: BackupDebtRecord[];
  transfers: BackupTransferRecord[];
  deliveries: BackupDeliveryRecord[];
  // Ausente en respaldos anteriores al esquema 9.
  credits: BackupCreditRecord[];
}

const VALID_DAYS = new Set(['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']);
const VALID_FREQS = new Set(['weekly', 'biweekly', 'triweekly', 'monthly', 'once', 'on_demand']);
const VALID_RELATIONSHIPS = new Set<string>(RELATIONSHIP_TYPES);
const MAX_CLIENTS = 10000;
const MAX_RELATED_RECORDS = 20000;
// About two years of a busy route (≈ 100 visits a day).
const MAX_DELIVERIES = 100000;

const isObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 && !value.includes('/');

const finiteNumber = (value: unknown, fallback = 0): number => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

const safeMapsLink = (value: unknown): string => {
  const link = sanitizeString(typeof value === 'string' ? value : '', 2048);
  return /^https?:\/\/[^\s]+$/i.test(link) ? link : '';
};

const sanitizeAddresses = (value: unknown): ClientAddress[] => {
  if (!Array.isArray(value)) return [];
  const validTypes = new Set<ClientAddressType>(['home', 'work', 'other']);
  const seen = new Set<string>();
  return value.slice(0, 10).flatMap((entry, index) => {
    if (!isObject(entry)) return [];
    let id = sanitizeString(typeof entry.id === 'string' ? entry.id : '', 100) || `address-${index + 1}`;
    if (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    const type = typeof entry.type === 'string' && validTypes.has(entry.type as ClientAddressType)
      ? entry.type as ClientAddressType
      : (index === 0 ? 'home' : 'other');
    const address = sanitizeString(entry.address, 200);
    const mapsLink = safeMapsLink(entry.mapsLink);
    const lat = sanitizeString(entry.lat, 20);
    const lng = sanitizeString(entry.lng, 20);
    if (!address && !mapsLink && !lat && !lng) return [];
    return [{ id, type, address, mapsLink, lat, lng }];
  });
};

const sanitizeProducts = (value: unknown): Record<string, string> => {
  if (!isObject(value)) return {};
  const products: Record<string, string> = {};
  Object.entries(value).slice(0, 200).forEach(([id, quantity]) => {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return;
    const clean = sanitizeProductQty(quantity);
    if (clean && clean !== '0') products[id] = clean;
  });
  return products;
};

const sanitizeListOrders = (value: unknown): Record<string, number> => {
  if (!isObject(value)) return {};
  const orders: Record<string, number> = {};
  Object.entries(value).forEach(([day, order]) => {
    const number = Number(order);
    if (VALID_DAYS.has(day) && Number.isFinite(number)) orders[day] = number;
  });
  return orders;
};

const sanitizeRelationships = (value: unknown): Record<string, string> => {
  if (!isObject(value)) return {};
  const relationships: Record<string, string> = {};
  Object.entries(value).slice(0, 500).forEach(([clientId, type]) => {
    if (validId(clientId) && typeof type === 'string' && VALID_RELATIONSHIPS.has(type)) {
      relationships[clientId] = type;
    }
  });
  return relationships;
};

const sanitizeSameHousehold = (value: unknown): Record<string, boolean> => {
  if (!isObject(value)) return {};
  const result: Record<string, boolean> = {};
  Object.entries(value).slice(0, 500).forEach(([clientId, same]) => {
    if (validId(clientId) && typeof same === 'boolean') result[clientId] = same;
  });
  return result;
};

const sanitizePaymentSchedule = (value: unknown): PaymentSchedule | null => {
  if (!isObject(value)) return null;
  const reminder = {
    remind: value.remind === true,
    ...(typeof value.remindBy === 'string' && value.remindBy
      ? { remindBy: sanitizeString(value.remindBy, 20) }
      : {}),
  };
  const schedule = value.kind === 'monthly'
    ? { kind: 'monthly' as const, fromDay: Number(value.fromDay), toDay: Number(value.toDay), ...reminder }
    : value.kind === 'date' && typeof value.from === 'string'
      ? {
        kind: 'date' as const,
        from: sanitizeString(value.from, 10),
        ...(typeof value.to === 'string' && value.to ? { to: sanitizeString(value.to, 10) } : {}),
        ...reminder,
      }
      : null;
  return isValidPaymentSchedule(schedule) ? schedule : null;
};

const sanitizeClient = (value: unknown, index: number): BackupClientRecord => {
  if (!isObject(value) || !validId(value.id)) {
    throw new Error(`INVALID_CLIENT_${index}`);
  }
  const name = sanitizeString(value.name, 100);
  if (!name) throw new Error(`INVALID_CLIENT_${index}`);

  const freq = typeof value.freq === 'string' && VALID_FREQS.has(value.freq)
    ? value.freq as BackupClientRecord['freq']
    : 'on_demand';
  const specificDate = typeof value.specificDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.specificDate)
    ? value.specificDate
    : '';
  const doneFor = typeof value.doneFor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.doneFor)
    ? value.doneFor
    : '';
  const rawAlarmScheduledFor = finiteNumber(value.alarmScheduledFor, 0);
  const alarmScheduledFor = rawAlarmScheduledFor > 0 ? rawAlarmScheduledFor : null;
  // Legacy backups stored only the display time. Without the exact one-shot
  // instant there is no safe trigger to restore, so do not create a stale bell.
  const alarm = alarmScheduledFor ? sanitizeString(value.alarm, 10) : '';
  const paymentSchedule = sanitizePaymentSchedule(value.paymentSchedule);

  return {
    id: value.id,
    customerId: validId(value.customerId) ? value.customerId : value.id,
    name,
    phone: sanitizePhone(value.phone),
    phones: sanitizeClientPhones(value.phones),
    address: sanitizeString(value.address, 200),
    addresses: sanitizeAddresses(value.addresses),
    ...(Object.keys(sanitizeAddressByDay(value.addressByDay)).length
      ? { addressByDay: sanitizeAddressByDay(value.addressByDay) } : {}),
    ...(Object.keys(sanitizeProductsByDay(value.productsByDay)).length
      ? { productsByDay: sanitizeProductsByDay(value.productsByDay) } : {}),
    ...(Object.keys(sanitizeStarredByDay(value.starredByDay)).length
      ? { starredByDay: sanitizeStarredByDay(value.starredByDay) } : {}),
    notes: sanitizeString(value.notes, 500),
    rut: sanitizeString(value.rut, 40),
    businessName: sanitizeString(value.businessName, 150),
    email: sanitizeString(value.email, 150),
    ...(paymentSchedule ? { paymentSchedule } : {}),
    lat: sanitizeString(value.lat, 20),
    lng: sanitizeString(value.lng, 20),
    mapsLink: safeMapsLink(value.mapsLink),
    freq,
    visitDay: sanitizeString(value.visitDay, 20) || 'Sin Asignar',
    visitDays: Array.isArray(value.visitDays)
      ? value.visitDays.filter((day: unknown): day is string => typeof day === 'string' && VALID_DAYS.has(day))
      : [],
    specificDate,
    products: sanitizeProducts(value.products),
    listOrder: finiteNumber(value.listOrder),
    listOrders: sanitizeListOrders(value.listOrders),
    isCompleted: value.isCompleted === true,
    isStarred: value.isStarred === true,
    isPinned: value.isPinned === true,
    isNote: value.isNote === true,
    isInactive: value.isInactive === true,
    alarm,
    alarmDay: alarm ? sanitizeString(value.alarmDay, 20) : '',
    alarmScheduledFor: alarm ? alarmScheduledFor : null,
    lastVisited: parseDate(value.lastVisited),
    lastDeliveredAt: parseDate(value.lastDeliveredAt),
    previousDeliveredAt: parseDate(value.previousDeliveredAt),
    completedAt: parseDate(value.completedAt),
    doneFor,
    relationships: sanitizeRelationships(value.relationships),
    sameHousehold: sanitizeSameHousehold(value.sameHousehold),
  };
};

const sanitizeDebt = (value: unknown, index: number): BackupDebtRecord => {
  if (!isObject(value) || !validId(value.id) || !validId(value.clientId)) {
    throw new Error(`INVALID_DEBT_${index}`);
  }
  const amount = finiteNumber(value.amount, -1);
  if (amount <= 0) throw new Error(`INVALID_DEBT_${index}`);
  return {
    id: value.id,
    clientId: value.clientId,
    ...(validId(value.customerId) ? { customerId: value.customerId } : {}),
    clientName: sanitizeString(value.clientName, 100),
    clientAddress: sanitizeString(value.clientAddress, 200),
    amount,
    createdAt: parseDate(value.createdAt),
  };
};

const CREDIT_KINDS = new Set(['deposit', 'use', 'adjust']);

const sanitizeCredit = (value: unknown, index: number): BackupCreditRecord => {
  if (!isObject(value) || !validId(value.id) || !validId(value.clientId)) {
    throw new Error(`INVALID_CREDIT_${index}`);
  }
  // Con signo: un descuento resta. Cero no es un movimiento.
  const amount = finiteNumber(value.amount, 0);
  if (amount === 0 || !CREDIT_KINDS.has(value.kind)) throw new Error(`INVALID_CREDIT_${index}`);
  const positive = (field: unknown): number => Math.max(0, finiteNumber(field, 0));
  return {
    id: value.id,
    clientId: value.clientId,
    ...(validId(value.customerId) ? { customerId: value.customerId } : {}),
    clientName: sanitizeString(value.clientName, 100),
    clientAddress: sanitizeString(value.clientAddress, 200),
    amount,
    kind: value.kind,
    ...(positive(value.entered) > 0 || value.kind === 'adjust' ? { entered: positive(value.entered) } : {}),
    ...(positive(value.debtPaid) > 0 ? { debtPaid: positive(value.debtPaid) } : {}),
    ...(positive(value.debtAdded) > 0 ? { debtAdded: positive(value.debtAdded) } : {}),
    createdAt: parseDate(value.createdAt),
  };
};

const sanitizeTransfer = (value: unknown, index: number): BackupTransferRecord => {
  if (!isObject(value) || !validId(value.id) || !validId(value.clientId)) {
    throw new Error(`INVALID_TRANSFER_${index}`);
  }
  const transferAmount = finiteNumber(value.amount, 0);
  const account = sanitizeString(value.account, 60);
  return {
    id: value.id,
    clientId: value.clientId,
    ...(validId(value.customerId) ? { customerId: value.customerId } : {}),
    clientName: sanitizeString(value.clientName, 100),
    clientAddress: sanitizeString(value.clientAddress, 200),
    clientLat: sanitizeString(value.clientLat, 20),
    clientLng: sanitizeString(value.clientLng, 20),
    clientMapsLink: safeMapsLink(value.clientMapsLink),
    ...(transferAmount > 0 ? { amount: transferAmount } : {}),
    ...(account ? { account } : {}),
    createdAt: parseDate(value.createdAt),
  };
};

const sanitizeDelivery = (value: unknown, index: number): BackupDeliveryRecord => {
  if (!isObject(value) || !validId(value.clientId)
    || typeof value.occurrence !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.occurrence)) {
    throw new Error(`INVALID_DELIVERY_${index}`);
  }
  return {
    clientId: value.clientId,
    ...(validId(value.customerId) ? { customerId: value.customerId } : {}),
    clientName: sanitizeString(value.clientName, 100),
    clientAddress: sanitizeString(value.clientAddress, 200),
    occurrence: value.occurrence,
    completedAt: parseDate(value.completedAt),
    delivered: value.delivered !== false,
    undone: value.undone === true,
    products: sanitizeProducts(value.products),
  };
};

const assertUniqueIds = (records: Array<{ id: string }>, type: string) => {
  const ids = new Set<string>();
  records.forEach((record) => {
    if (ids.has(record.id)) throw new Error(`DUPLICATE_${type}_ID`);
    ids.add(record.id);
  });
};

export const validateBackup = (value: unknown): ValidatedBackup => {
  if (!isObject(value)) throw new Error('INVALID_BACKUP');
  const rawClients = value.clients === undefined ? [] : value.clients;
  const rawDebts = value.debts === undefined ? [] : value.debts;
  const rawTransfers = value.transfers === undefined ? [] : value.transfers;
  // Since schema 7 (27/10/2026); older backups have no delivery history.
  const rawDeliveries = value.deliveries === undefined ? [] : value.deliveries;
  // Since schema 9 (18/12/2026); older backups have no credit balances.
  const rawCredits = value.credits === undefined ? [] : value.credits;
  if (!Array.isArray(rawClients) || !Array.isArray(rawDebts) || !Array.isArray(rawTransfers)
    || !Array.isArray(rawDeliveries) || !Array.isArray(rawCredits)) {
    throw new Error('INVALID_BACKUP');
  }
  if (rawClients.length > MAX_CLIENTS || rawDebts.length > MAX_RELATED_RECORDS || rawTransfers.length > MAX_RELATED_RECORDS
    || rawDeliveries.length > MAX_DELIVERIES || rawCredits.length > MAX_RELATED_RECORDS) {
    throw new Error('BACKUP_TOO_LARGE');
  }
  if (rawClients.length === 0 && rawDebts.length === 0 && rawTransfers.length === 0) {
    throw new Error('EMPTY_BACKUP');
  }

  const clients = rawClients.map(sanitizeClient);
  const debts = rawDebts.map(sanitizeDebt);
  const transfers = rawTransfers.map(sanitizeTransfer);
  const deliveries = rawDeliveries.map(sanitizeDelivery);
  const credits = rawCredits.map(sanitizeCredit);
  assertUniqueIds(clients, 'CLIENT');
  assertUniqueIds(debts, 'DEBT');
  assertUniqueIds(transfers, 'TRANSFER');
  assertUniqueIds(credits, 'CREDIT');

  return {
    schemaVersion: Math.max(1, Math.floor(finiteNumber(value.schemaVersion, 1))),
    exportDate: sanitizeString(value.exportDate, 30),
    exportedBy: sanitizeString(value.exportedBy, 200),
    profileName: sanitizeString(value.profileName, 100),
    clients,
    debts,
    transfers,
    deliveries,
    credits,
  };
};
