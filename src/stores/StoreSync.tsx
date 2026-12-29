import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { Client } from '../types';
import { useAuthContext } from '../context/AuthContext';
import { useClients } from '../hooks/useClients';
import { useDebts } from '../hooks/useDebts';
import { useCredits } from '../hooks/useCredits';
import { useTransfers } from '../hooks/useTransfers';
import { useDailyLoads } from '../hooks/useDailyLoads';
import { useSubscription } from '../hooks/useSubscription';
import { usePromoCode } from '../hooks/usePromoCode';
import { useClientsAutoCleanup } from '../hooks/useClientsAutoCleanup';
import { useProductCatalog } from '../hooks/useProductCatalog';
import { useProfiles } from '../hooks/useProfiles';
import { useHousePhotoUploads } from '../hooks/useHousePhotoUploads';
import { ALL_DAYS } from '../constants/products';
import { FREE_CLIENT_LIMIT } from '../constants/subscription';
import { useClientsStore } from './clientsStore';
import { useDebtsStore } from './debtsStore';
import { useCreditsStore } from './creditsStore';
import { useTransfersStore } from './transfersStore';
import { useDailyLoadsStore } from './dailyLoadsStore';
import { useSubscriptionStore } from './subscriptionStore';
import { useProductCatalogStore } from './productCatalogStore';
import { useProfileStore } from './profileStore';
import { queryClient } from '../lib/queryClient';
import { buildClientStableIdIndex, ClientStableIdIndex } from '../utils/clientIdentity';

/**
 * StoreSync bridges the existing React hooks (which manage Firebase listeners)
 * with Zustand stores. This gives us selective subscriptions without rewriting
 * the proven hook logic.
 *
 * CONTRATO DE SCOPES — qué datos cambian al cambiar de reparto/perfil:
 *   - POR PERFIL ACTIVO (effectiveGroupId): clients, debts, transfers.
 *     Cambiar de reparto cambia estos datos y nada más.
 *   - POR CUENTA (grupo familiar primario o uid, doc settings/{groupId||uid},
 *     ver settingsDocId en utils/helpers): catálogo de productos y plantillas
 *     de WhatsApp. Son configuración compartida entre todos los repartos, a
 *     propósito; además las reglas de Firestore solo autorizan uid/groupId
 *     como id de settings.
 *   - POR USUARIO (uid): daily_loads, premiumOverrides, suscripción.
 * Si se agrega una colección nueva, elegir un scope de esta tabla y
 * documentarlo acá.
 */
export const StoreSync: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, groupData, scopeReadVersion } = useAuthContext();
  const userId = user?.uid || '';
  const groupId = groupData?.groupId;

  // --- Profiles / Repartos ---
  // The active profile decides the scope value used for clients/debts/transfers.
  // Reparto 1 (primary) resolves to the user's real group (or userId) → no change.
  // A custom profile resolves to its own id, isolating its data.
  const profilesHook = useProfiles(userId, groupId, user?.displayName, user?.email);
  const effectiveGroupId = profilesHook.activeProfile.scopeGroupId;

  // --- Subscription ---
  const subscription = useSubscription({ userId: user?.uid });
  const promo = usePromoCode({ userId: user?.uid });

  const isPremium = subscription.isPremium || promo.hasPromo;
  const subLoading = subscription.loading || promo.promoLoading;

  useEffect(() => {
    useSubscriptionStore.setState({
      ...subscription,
      isPremium,
      loading: subLoading,
      hasPromo: promo.hasPromo,
      promoLoading: promo.promoLoading,
      redeemCode: promo.redeemCode,
      removePromo: promo.removePromo,
    });
  }, [subscription.isPremium, subscription.loading, subscription.packages, subscription.introEligibility, subscription.currentPlan, subscription.expirationDate, subscription.isTrialActive, promo.hasPromo, promo.promoLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Clients ---
  const clientsHook = useClients({
    userId,
    groupId: effectiveGroupId,
    scopeReadVersion,
  });

  const dayCounts = useMemo(() => {
    // Single pass over clients (one bucket-increment per assigned day) instead
    // of 7 × getVisibleClients(day) — each of which filtered AND sorted the
    // whole 600+ client array just to read .length. Matches getAllDayClients'
    // filter: skip on_demand/completed; count each day in visitDays ∪ visitDay.
    const counts: Record<string, number> = {};
    ALL_DAYS.forEach((day) => { counts[day] = 0; });
    clientsHook.clients.forEach((c) => {
      if (c.freq === 'on_demand' || c.isCompleted) return;
      const days = new Set<string>();
      if (Array.isArray(c.visitDays)) c.visitDays.forEach((d) => days.add(d));
      if (c.visitDay) days.add(c.visitDay);
      days.forEach((d) => { if (counts[d] !== undefined) counts[d] += 1; });
    });
    return counts;
  }, [clientsHook.clients]); // eslint-disable-line react-hooks/exhaustive-deps

  const clientCount = useMemo(
    () => clientsHook.clients.filter((c) => c.name && !c.isNote).length,
    [clientsHook.clients],
  );
  const canAddClient = isPremium || clientCount < FREE_CLIENT_LIMIT;

  // Scope key = same value the clients query is keyed by; `loaded` gates the
  // pass until the real active profile arrived from users/{uid}.
  useClientsAutoCleanup(clientsHook.clients, effectiveGroupId || userId, profilesHook.loaded);

  // Layout effects for the clients/debts/transfers bridges: a passive effect
  // runs after the frame is painted, so an optimistic change (reorder, alarm,
  // visit) used to show one frame late and cost an extra commit. Publishing
  // before paint lets the screens re-render within the same frame.
  useLayoutEffect(() => {
    useClientsStore.setState({
      ...clientsHook,
      scopeKey: effectiveGroupId || userId,
      dayCounts,
      canAddClient,
      clientCount,
    });
  }, [clientsHook.clients, clientsHook.loading, effectiveGroupId, userId, dayCounts, canAddClient, clientCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Fotos de casas sin subir ---
  // Espera las fichas: la foto también va a las otras del mismo cliente.
  useHousePhotoUploads(clientsHook.loading ? '' : userId);

  // --- Debts ---
  // Índice de clients para resolver customerId estable y clientId legacy,
  // compartido por deudas y transferencias. Conserva su identidad mientras no
  // cambie ningún id, así los lookups de deudas/transferencias (y las filas
  // que dependen de ellos) no se recalculan con cada snapshot de clientes.
  const clientStableIdIndexRef = useRef<ClientStableIdIndex | null>(null);
  const clientStableIdIndex = useMemo(() => {
    const next = buildClientStableIdIndex(clientsHook.clients, clientStableIdIndexRef.current);
    clientStableIdIndexRef.current = next;
    return next;
  }, [clientsHook.clients]);

  const debtsHook = useDebts({
    userId,
    groupId: effectiveGroupId,
    identityIndex: clientStableIdIndex,
    scopeReadVersion,
  });


  // --- Saldo a favor ---
  const creditsHook = useCredits({
    userId,
    groupId: effectiveGroupId,
    identityIndex: clientStableIdIndex,
    scopeReadVersion,
    getClientDebts: debtsHook.getClientDebts,
  });

  useLayoutEffect(() => {
    useCreditsStore.setState({
      credits: creditsHook.credits,
      getClientCredits: creditsHook.getClientCredits,
      getClientCreditTotal: creditsHook.getClientCreditTotal,
      applyCredit: creditsHook.applyCredit,
    });
  }, [creditsHook.credits, creditsHook.getClientCredits, creditsHook.getClientCreditTotal, creditsHook.applyCredit]);

  // Un cliente no queda con deuda y saldo a favor a la vez: lo que se anota
  // como deuda sale primero del saldo, y solo lo que falta queda de deuda.
  const creditTotalRef = useRef(creditsHook.getClientCreditTotal);
  creditTotalRef.current = creditsHook.getClientCreditTotal;
  const { addDebt: addPlainDebt } = debtsHook;
  const { applyCredit } = creditsHook;
  const addDebt = useCallback(async (client: Client, amount: number): Promise<void> => {
    if (amount > 0 && creditTotalRef.current(client.id) > 0) {
      await applyCredit(client, { type: 'use', amount });
      return;
    }
    await addPlainDebt(client, amount);
  }, [addPlainDebt, applyCredit]);

  useLayoutEffect(() => {
    useDebtsStore.setState({
      debts: debtsHook.debts,
      getClientDebts: debtsHook.getClientDebts,
      getClientDebtTotal: debtsHook.getClientDebtTotal,
      addDebt,
      markDebtPaid: debtsHook.markDebtPaid,
      editDebt: debtsHook.editDebt,
      markAllDebtsPaid: debtsHook.markAllDebtsPaid,
    });
  }, [debtsHook.debts, debtsHook.getClientDebts, debtsHook.getClientDebtTotal, addDebt, debtsHook.markDebtPaid, debtsHook.editDebt, debtsHook.markAllDebtsPaid]);

  // --- Transfers ---
  const transfersHook = useTransfers({
    userId,
    groupId: effectiveGroupId,
    identityIndex: clientStableIdIndex,
    scopeReadVersion,
  });

  useLayoutEffect(() => {
    useTransfersStore.setState({
      transfers: transfersHook.transfers,
      getClientTransfers: transfersHook.getClientTransfers,
      hasPendingTransfer: transfersHook.hasPendingTransfer,
      addTransfer: transfersHook.addTransfer,
      markTransferReviewed: transfersHook.markTransferReviewed,
    });
  }, [transfersHook.transfers, transfersHook.getClientTransfers, transfersHook.hasPendingTransfer, transfersHook.addTransfer, transfersHook.markTransferReviewed]);

  // --- Daily Loads ---
  const dailyLoadsHook = useDailyLoads({ userId });

  useEffect(() => {
    useDailyLoadsStore.setState({
      dailyLoad: dailyLoadsHook.dailyLoad,
      loadForDay: dailyLoadsHook.loadForDay,
      saveDailyLoad: dailyLoadsHook.saveDailyLoad,
    });
  }, [dailyLoadsHook.dailyLoad, dailyLoadsHook.loadForDay, dailyLoadsHook.saveDailyLoad]);

  // --- Product catalog (editable: rename / hide / add) ---
  // groupId PRIMARIO a propósito (no effectiveGroupId): el catálogo es de la
  // cuenta y se comparte entre repartos — ver el contrato de scopes arriba.
  const catalog = useProductCatalog(userId, groupId);

  useLayoutEffect(() => {
    useProductCatalogStore.setState({
      products: catalog.products,
      allProducts: catalog.allProducts,
      customProducts: catalog.customProducts,
      hidden: catalog.hidden,
      productNames: catalog.productNames,
      scopeKey: catalog.scopeKey,
      generation: catalog.generation,
      loaded: catalog.loaded,
      loadError: catalog.loadError,
      reload: catalog.reload,
      renameProduct: catalog.renameProduct,
      setProductEmoji: catalog.setProductEmoji,
      setProductHidden: catalog.setProductHidden,
      addProduct: catalog.addProduct,
      moveProduct: catalog.moveProduct,
    });
  }, [catalog.products, catalog.allProducts, catalog.scopeKey, catalog.generation, catalog.loaded, catalog.loadError]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Profiles store bridge ---
  useEffect(() => {
    useProfileStore.setState({
      profiles: profilesHook.profiles,
      activeProfileId: profilesHook.activeProfileId,
      activeProfile: profilesHook.activeProfile,
      loaded: profilesHook.loaded,
      setActiveProfile: profilesHook.setActiveProfile,
      createProfile: profilesHook.createProfile,
      renameProfile: profilesHook.renameProfile,
      deleteProfile: profilesHook.deleteProfile,
      leaveProfile: profilesHook.leaveProfile,
      removeMember: profilesHook.removeMember,
    });
  }, [profilesHook.profiles, profilesHook.activeProfileId, profilesHook.activeProfile, profilesHook.loaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset all stores on unmount (sign out) to prevent stale references.
  // Also clear the TanStack Query cache so a different user signing in
  // during the same app session can't see the previous user's clients,
  // debts, or transfers leftover under the prior scope key.
  useEffect(() => {
    return () => {
      useClientsStore.setState(useClientsStore.getInitialState());
      useDebtsStore.setState(useDebtsStore.getInitialState());
      useCreditsStore.setState(useCreditsStore.getInitialState());
      useTransfersStore.setState(useTransfersStore.getInitialState());
      useDailyLoadsStore.setState(useDailyLoadsStore.getInitialState());
      useSubscriptionStore.setState(useSubscriptionStore.getInitialState());
      useProductCatalogStore.setState(useProductCatalogStore.getInitialState());
      useProfileStore.setState(useProfileStore.getInitialState());
      queryClient.clear();
    };
  }, []);

  return <>{children}</>;
};
