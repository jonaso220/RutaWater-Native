import { useCallback, useMemo, useRef } from 'react';
import { reportError } from '../lib/crashReporting';
import { db } from '../config/firebase';
import { Client, CreditMovement, Debt } from '../types';
import { shareInFlightOperation } from '../utils/inFlightOperation';
import { useCreditsQuery } from './queries/useCreditsQuery';
import { dataScopeFields } from '../utils/dataScope';
import { settleWriteWithinGrace } from '../utils/pendingWrite';
import { parseDate } from '../utils/helpers';
import {
  ClientStableIdIndex,
  getRelatedClientReference,
  getRelatedRecordStableClientId,
  getStableClientId,
} from '../utils/clientIdentity';
import {
  CREDITS_COLLECTION,
  CreditDebtLine,
  CreditPlan,
  creditBalance,
  creditMovementFields,
  creditPlanChangesNothing,
  isValidCreditAmount,
  planCreditAdjust,
  planCreditDeposit,
  planCreditSettle,
  planCreditUse,
  rawCreditBalance,
} from '../utils/creditMath';

/**
 * deposit: el cliente dejó plata · use: se descuenta una compra · adjust:
 * corrige el saldo a `amount` · settle: usa el saldo para deuda ya anotada.
 */
export type CreditAction =
  | { type: 'deposit' | 'use' | 'adjust'; amount: number }
  | { type: 'settle' };

interface UseCreditsProps {
  userId: string;
  groupId?: string;
  identityIndex: ClientStableIdIndex;
  scopeReadVersion?: number;
  // Deudas vivas del cliente: dejar plata salda primero lo que debía.
  getClientDebts: (clientId: string) => Debt[];
}

const CREDIT_WRITE_GRACE_MS = 1500;

export const debtLinesForCredit = (debts: Debt[]): CreditDebtLine[] => debts.map((debt) => ({
  id: debt.id,
  amount: Number(debt.amount) || 0,
  createdAtMs: parseDate(debt.createdAt)?.getTime() || 0,
}));

/** Las mismas cuentas que hace applyCredit, para mostrarlas antes de guardar. */
export const planCreditAction = (
  action: CreditAction, movements: CreditMovement[], debts: Debt[],
): CreditPlan | null => {
  const lines = debtLinesForCredit(debts);
  const balance = creditBalance(movements);
  if (action.type === 'settle') return planCreditSettle(balance, lines);
  if (action.type === 'adjust') {
    if (!Number.isFinite(action.amount) || action.amount < 0) return null;
    return planCreditAdjust(rawCreditBalance(movements), lines, action.amount);
  }
  if (!isValidCreditAmount(action.amount)) return null;
  return action.type === 'deposit'
    ? planCreditDeposit(balance, lines, action.amount)
    : planCreditUse(balance, lines, action.amount);
};

export const useCredits = ({
  userId,
  groupId,
  identityIndex,
  scopeReadVersion = 0,
  getClientDebts,
}: UseCreditsProps) => {
  const creditsQuery = useCreditsQuery({ userId, groupId, scopeReadVersion });
  const credits = useMemo<CreditMovement[]>(
    () => creditsQuery.snapshotReady ? (creditsQuery.data ?? []) : [],
    [creditsQuery.data, creditsQuery.snapshotReady],
  );
  const inFlightRef = useRef<Map<string, Promise<CreditPlan | null>>>(new Map());

  // Un índice por identidad estable, como useDebts: cada consulta es O(1).
  const { creditsByStableId, creditTotals } = useMemo(() => {
    const byStableId = new Map<string, CreditMovement[]>();
    credits.forEach((movement) => {
      const stableId = getRelatedRecordStableClientId(movement, identityIndex);
      const matches = byStableId.get(stableId);
      if (matches) matches.push(movement);
      else byStableId.set(stableId, [movement]);
    });
    const totals = new Map<string, number>();
    byStableId.forEach((movements, stableId) => {
      const balance = creditBalance(movements);
      if (balance > 0) totals.set(stableId, balance);
    });
    return { creditsByStableId: byStableId, creditTotals: totals };
  }, [credits, identityIndex]);

  const getClientCredits = useCallback(
    (clientId: string): CreditMovement[] => {
      const stableId = getRelatedRecordStableClientId(clientId, identityIndex);
      return [...(creditsByStableId.get(stableId) || [])];
    },
    [creditsByStableId, identityIndex],
  );

  const getClientCreditTotal = useCallback(
    (clientId: string): number => {
      const stableId = getRelatedRecordStableClientId(clientId, identityIndex);
      return creditTotals.get(stableId) || 0;
    },
    [creditTotals, identityIndex],
  );

  // Lo último que se ve en pantalla, para que applyCredit calcule sobre eso
  // sin cambiar de identidad con cada snapshot.
  const liveRef = useRef({ getClientCredits, getClientDebts });
  liveRef.current = { getClientCredits, getClientDebts };

  /**
   * Aplica el movimiento en un solo batch: deudas saldadas o reducidas, la
   * deuda nueva por lo que el saldo no cubrió y el movimiento del historial
   * se guardan juntos o no se guarda ninguno. Devuelve las cuentas hechas, o
   * null si el monto no era válido.
   */
  const applyCredit = useCallback(
    (client: Client, action: CreditAction): Promise<CreditPlan | null> => {
      const key = `credit-${getStableClientId(client)}`;
      return shareInFlightOperation(inFlightRef.current, key, async () => {
        const plan = planCreditAction(
          action,
          liveRef.current.getClientCredits(client.id),
          liveRef.current.getClientDebts(client.id),
        );
        if (!plan) return null;
        if (creditPlanChangesNothing(plan)) return plan;
        try {
          const record = {
            ...dataScopeFields(userId, groupId),
            ...getRelatedClientReference(client),
            clientName: client.name,
            clientAddress: client.address || '',
            createdAt: new Date(),
          };
          const batch = db.batch();
          plan.debtChanges.forEach((change) => {
            const ref = db.collection('debts').doc(change.id);
            if (change.newAmount === null) batch.delete(ref);
            else batch.update(ref, { amount: change.newAmount });
          });
          if (plan.newDebtAmount > 0) {
            batch.set(db.collection('debts').doc(), { ...record, amount: plan.newDebtAmount });
          }
          if (plan.movement) {
            batch.set(db.collection(CREDITS_COLLECTION).doc(), {
              ...record,
              ...creditMovementFields(plan.movement),
            });
          }
          await settleWriteWithinGrace(
            batch.commit(),
            CREDIT_WRITE_GRACE_MS,
            (error) => reportError(error, 'Error saving credit movement'),
          );
          return plan;
        } catch (e) {
          reportError(e, 'Error saving credit movement');
          throw e;
        }
      });
    },
    [groupId, userId],
  );

  return {
    credits,
    getClientCredits,
    getClientCreditTotal,
    applyCredit,
  };
};
