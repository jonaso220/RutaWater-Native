/**
 * Saldo a favor de un cliente (18/12/2026).
 *
 * El saldo no se guarda como un número: es la suma de los movimientos de la
 * colección `client_credits` (cada documento, un movimiento con su monto con
 * signo). Así el historial y el saldo no se pueden desincronizar, y dos
 * teléfonos que anotan a la vez suman los dos movimientos en vez de pisarse.
 *
 * Estas funciones solo hacen las cuentas; las usan la app (useCredits) y el
 * asistente (mcp-server) para escribir exactamente lo mismo.
 */

export const CREDITS_COLLECTION = 'client_credits';

export const CREDIT_MAX_AMOUNT = 10_000_000;

/** deposit: dejó plata · use: se descontó una compra · adjust: corrección a mano. */
export type CreditKind = 'deposit' | 'use' | 'adjust';

export interface CreditDebtLine {
  id: string;
  amount: number;
  /** Milisegundos de createdAt; 0 si no tiene fecha. */
  createdAtMs: number;
}

/** newAmount null = la deuda quedó saldada y se borra. */
export interface CreditDebtChange {
  id: string;
  newAmount: number | null;
}

export interface CreditMovementDraft {
  /** Cambio del saldo: positivo suma, negativo resta. */
  amount: number;
  kind: CreditKind;
  /** Lo que se escribió: plata recibida, monto a descontar o saldo corregido. */
  entered: number;
  /** deposit/use: parte que se fue a pagar deuda que ya tenía. */
  debtPaid?: number;
  /** use: parte que el saldo no cubrió y quedó anotada como deuda. */
  debtAdded?: number;
}

export interface CreditPlan {
  debtChanges: CreditDebtChange[];
  /** Deuda nueva a anotar; 0 si no hace falta. */
  newDebtAmount: number;
  /** null cuando el saldo no cambia (p. ej. la plata se fue toda a deuda). */
  movement: CreditMovementDraft | null;
  balanceAfter: number;
  debtAfter: number;
}

const CENT = 0.005;

export const roundCredit = (value: number): number => Math.round(value * 100) / 100;

export const isValidCreditAmount = (value: number): boolean =>
  Number.isFinite(value) && value > 0 && value <= CREDIT_MAX_AMOUNT;

/** Suma de movimientos; nunca negativa (dos descuentos a la vez no dejan «−$80 a favor»). */
export const creditBalance = (movements: Array<{ amount?: unknown }>): number =>
  Math.max(0, rawCreditBalance(movements));

export const rawCreditBalance = (movements: Array<{ amount?: unknown }>): number =>
  roundCredit(movements.reduce((sum, movement) => sum + (Number(movement.amount) || 0), 0));

const debtTotal = (debts: CreditDebtLine[]): number =>
  roundCredit(debts.reduce((sum, debt) => sum + (debt.amount > 0 ? debt.amount : 0), 0));

/** Salda las deudas más viejas primero, como «Registrar pago». */
const payOldestFirst = (
  debts: CreditDebtLine[], amount: number,
): { changes: CreditDebtChange[]; applied: number } => {
  const ordered = debts
    .filter((debt) => debt.amount > 0)
    .sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id));
  let remaining = roundCredit(amount);
  const changes: CreditDebtChange[] = [];
  for (const debt of ordered) {
    if (remaining <= CENT) break;
    if (remaining >= debt.amount - CENT) {
      changes.push({ id: debt.id, newAmount: null });
      remaining = roundCredit(remaining - debt.amount);
    } else {
      changes.push({ id: debt.id, newAmount: roundCredit(debt.amount - remaining) });
      remaining = 0;
    }
  }
  return { changes, applied: roundCredit(amount - Math.max(0, remaining)) };
};

/**
 * El cliente dejó plata. Primero salda lo que debía; solo lo que sobra queda
 * a favor.
 */
export const planCreditDeposit = (
  balance: number, debts: CreditDebtLine[], received: number,
): CreditPlan => {
  const amount = roundCredit(received);
  const { changes, applied } = payOldestFirst(debts, amount);
  const rest = roundCredit(amount - applied);
  return {
    debtChanges: changes,
    newDebtAmount: 0,
    movement: rest > CENT
      ? { amount: rest, kind: 'deposit', entered: amount, ...(applied > CENT ? { debtPaid: applied } : {}) }
      : null,
    balanceAfter: roundCredit(balance + Math.max(0, rest)),
    debtAfter: roundCredit(debtTotal(debts) - applied),
  };
};

/**
 * Se le dejó mercadería por `requested`. Sale del saldo; lo que el saldo no
 * cubre queda anotado como deuda nueva.
 */
export const planCreditUse = (
  balance: number, debts: CreditDebtLine[], requested: number,
): CreditPlan => {
  const amount = roundCredit(requested);
  const available = Math.max(0, roundCredit(balance));
  const fromCredit = Math.min(available, amount);
  const shortfall = roundCredit(amount - fromCredit);
  return {
    debtChanges: [],
    newDebtAmount: shortfall > CENT ? shortfall : 0,
    movement: fromCredit > CENT
      ? { amount: -fromCredit, kind: 'use', entered: amount, ...(shortfall > CENT ? { debtAdded: shortfall } : {}) }
      : null,
    balanceAfter: roundCredit(available - fromCredit),
    debtAfter: roundCredit(debtTotal(debts) + Math.max(0, shortfall)),
  };
};

/**
 * Usa el saldo para pagar deuda que ya estaba anotada. Solo pasa cuando una
 * versión vieja de la app anotó una deuda a alguien que tenía saldo.
 */
export const planCreditSettle = (balance: number, debts: CreditDebtLine[]): CreditPlan => {
  const available = Math.max(0, roundCredit(balance));
  const { changes, applied } = payOldestFirst(debts, available);
  return {
    debtChanges: changes,
    newDebtAmount: 0,
    movement: applied > CENT ? { amount: -applied, kind: 'use', entered: applied, debtPaid: applied } : null,
    balanceAfter: roundCredit(available - applied),
    debtAfter: roundCredit(debtTotal(debts) - applied),
  };
};

/**
 * Corrige el saldo a mano. `rawBalance` es la suma real de movimientos (sin
 * recortar en cero) para que el saldo quede exactamente en `newBalance`.
 */
export const planCreditAdjust = (
  rawBalance: number, debts: CreditDebtLine[], newBalance: number,
): CreditPlan => {
  const target = Math.max(0, roundCredit(newBalance));
  const delta = roundCredit(target - rawBalance);
  return {
    debtChanges: [],
    newDebtAmount: 0,
    movement: Math.abs(delta) > CENT ? { amount: delta, kind: 'adjust', entered: target } : null,
    balanceAfter: target,
    debtAfter: debtTotal(debts),
  };
};

export const creditPlanChangesNothing = (plan: CreditPlan): boolean =>
  !plan.movement && plan.debtChanges.length === 0 && plan.newDebtAmount <= 0;

/** Campos del movimiento tal como se guardan (sin los opcionales vacíos). */
export const creditMovementFields = (movement: CreditMovementDraft) => ({
  amount: movement.amount,
  kind: movement.kind,
  entered: movement.entered,
  ...(movement.debtPaid ? { debtPaid: movement.debtPaid } : {}),
  ...(movement.debtAdded ? { debtAdded: movement.debtAdded } : {}),
});
