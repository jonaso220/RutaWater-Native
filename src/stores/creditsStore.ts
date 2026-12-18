import { create } from 'zustand';
import { Client, CreditMovement } from '../types';
import { CreditPlan } from '../utils/creditMath';
import type { CreditAction } from '../hooks/useCredits';

interface CreditsStore {
  credits: CreditMovement[];
  getClientCredits: (clientId: string) => CreditMovement[];
  getClientCreditTotal: (clientId: string) => number;
  applyCredit: (client: Client, action: CreditAction) => Promise<CreditPlan | null>;
}

export const useCreditsStore = create<CreditsStore>()(() => ({
  credits: [],
  getClientCredits: () => [],
  getClientCreditTotal: () => 0,
  applyCredit: async () => null,
}));
