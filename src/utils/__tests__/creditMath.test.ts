import {
  creditBalance,
  creditPlanChangesNothing,
  planCreditAdjust,
  planCreditDeposit,
  planCreditSettle,
  planCreditUse,
  rawCreditBalance,
} from '../creditMath';

const debt = (id: string, amount: number, createdAtMs = 0) => ({ id, amount, createdAtMs });

describe('saldo a favor', () => {
  test('descontar con saldo suficiente deja el resto a favor', () => {
    const plan = planCreditUse(1000, [], 380);
    expect(plan.movement).toEqual({ amount: -380, kind: 'use', entered: 380 });
    expect(plan.newDebtAmount).toBe(0);
    expect(plan.balanceAfter).toBe(620);
    expect(plan.debtAfter).toBe(0);
  });

  test('descontar más que el saldo anota la diferencia como deuda', () => {
    const plan = planCreditUse(300, [], 380);
    expect(plan.movement).toEqual({ amount: -300, kind: 'use', entered: 380, debtAdded: 80 });
    expect(plan.newDebtAmount).toBe(80);
    expect(plan.balanceAfter).toBe(0);
    expect(plan.debtAfter).toBe(80);
  });

  test('descontar justo el saldo no crea deuda', () => {
    const plan = planCreditUse(380, [], 380);
    expect(plan.newDebtAmount).toBe(0);
    expect(plan.balanceAfter).toBe(0);
    expect(plan.movement?.debtAdded).toBeUndefined();
  });

  test('descontar sin saldo es solo una deuda', () => {
    const plan = planCreditUse(0, [debt('a', 100)], 380);
    expect(plan.movement).toBeNull();
    expect(plan.newDebtAmount).toBe(380);
    expect(plan.debtAfter).toBe(480);
  });

  test('dejar plata sin deuda queda toda a favor', () => {
    const plan = planCreditDeposit(200, [], 1000);
    expect(plan.movement).toEqual({ amount: 1000, kind: 'deposit', entered: 1000 });
    expect(plan.debtChanges).toEqual([]);
    expect(plan.balanceAfter).toBe(1200);
  });

  test('dejar plata con deuda salda primero las más viejas', () => {
    const plan = planCreditDeposit(0, [debt('nueva', 200, 2000), debt('vieja', 100, 1000)], 1000);
    expect(plan.debtChanges).toEqual([
      { id: 'vieja', newAmount: null },
      { id: 'nueva', newAmount: null },
    ]);
    expect(plan.movement).toEqual({ amount: 700, kind: 'deposit', entered: 1000, debtPaid: 300 });
    expect(plan.balanceAfter).toBe(700);
    expect(plan.debtAfter).toBe(0);
  });

  test('plata que no alcanza para la deuda no deja saldo', () => {
    const plan = planCreditDeposit(0, [debt('vieja', 100, 1000), debt('nueva', 400, 2000)], 250);
    expect(plan.debtChanges).toEqual([
      { id: 'vieja', newAmount: null },
      { id: 'nueva', newAmount: 250 },
    ]);
    expect(plan.movement).toBeNull();
    expect(plan.balanceAfter).toBe(0);
    expect(plan.debtAfter).toBe(250);
  });

  test('usar el saldo para una deuda que ya estaba', () => {
    const plan = planCreditSettle(300, [debt('a', 500)]);
    expect(plan.debtChanges).toEqual([{ id: 'a', newAmount: 200 }]);
    expect(plan.movement).toEqual({ amount: -300, kind: 'use', entered: 300, debtPaid: 300 });
    expect(plan.balanceAfter).toBe(0);
    expect(plan.debtAfter).toBe(200);

    const covered = planCreditSettle(1000, [debt('a', 380)]);
    expect(covered.debtChanges).toEqual([{ id: 'a', newAmount: null }]);
    expect(covered.balanceAfter).toBe(620);
  });

  test('corregir el saldo guarda la diferencia', () => {
    expect(planCreditAdjust(620, [], 600).movement).toEqual({ amount: -20, kind: 'adjust', entered: 600 });
    expect(planCreditAdjust(0, [], 500).movement).toEqual({ amount: 500, kind: 'adjust', entered: 500 });
    expect(planCreditAdjust(-80, [], 0).movement).toEqual({ amount: 80, kind: 'adjust', entered: 0 });
    expect(creditPlanChangesNothing(planCreditAdjust(620, [], 620))).toBe(true);
  });

  test('centavos no dejan restos', () => {
    const plan = planCreditUse(100.1, [], 33.37);
    expect(plan.balanceAfter).toBe(66.73);
    expect(planCreditUse(0.3, [], 0.1 + 0.2).newDebtAmount).toBe(0);
  });

  test('el saldo es la suma de movimientos y nunca negativo', () => {
    expect(creditBalance([{ amount: 1000 }, { amount: -380 }])).toBe(620);
    expect(creditBalance([{ amount: 100 }, { amount: -180 }])).toBe(0);
    expect(rawCreditBalance([{ amount: 100 }, { amount: -180 }])).toBe(-80);
    expect(creditBalance([{ amount: 'x' }, {}])).toBe(0);
  });
});
