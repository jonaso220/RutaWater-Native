import { useEffect, useMemo, useState } from 'react';
import { reportError } from '../../lib/crashReporting';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { db } from '../../config/firebase';
import { CreditMovement } from '../../types';
import { sortByCreatedAtDesc } from '../../utils/sortByCreatedAt';
import { belongsToProfileScope } from '../../utils/profileScope';
import { dataScopeCacheKey, dataScopeQuery } from '../../utils/dataScope';
import { CREDITS_COLLECTION } from '../../utils/creditMath';
import { isLiveSnapshotReady, liveSnapshotGeneration } from '../../utils/liveSnapshot';

interface UseCreditsQueryArgs {
  userId: string;
  groupId?: string;
  scopeReadVersion?: number;
}

export const creditsQueryKey = (scopeKey: string, scopeReadVersion = 0) =>
  dataScopeCacheKey(CREDITS_COLLECTION, scopeKey, scopeReadVersion);

/**
 * Movimientos de saldo a favor del reparto activo, en vivo. Mismo patrón que
 * useDebtsQuery: el listener empuja cada snapshot al caché.
 */
export const useCreditsQuery = ({
  userId,
  groupId,
  scopeReadVersion = 0,
}: UseCreditsQueryArgs) => {
  const queryClient = useQueryClient();
  const scopeKey = groupId || userId;
  const queryKey = useMemo(
    () => creditsQueryKey(scopeKey, scopeReadVersion),
    [scopeKey, scopeReadVersion],
  );
  const generation = liveSnapshotGeneration(scopeKey, scopeReadVersion);
  const [readyGeneration, setReadyGeneration] = useState('');

  useEffect(() => {
    if (!userId) return;
    const { field: scopeField, value: scopeValue, additionalFilter } = dataScopeQuery(
      userId,
      groupId,
      scopeReadVersion,
    );
    let scopedQuery = db
      .collection(CREDITS_COLLECTION)
      .where(scopeField, '==', scopeValue);
    if (additionalFilter) {
      scopedQuery = scopedQuery.where(
        additionalFilter.field,
        '==',
        additionalFilter.value,
      );
    }
    const unsubscribe = scopedQuery.onSnapshot(
        (snapshot) => {
          const inScope: CreditMovement[] = [];
          snapshot.docs.forEach((doc) => {
            const data = doc.data();
            if (belongsToProfileScope(data, userId, groupId)) {
              inScope.push({ id: doc.id, ...data } as CreditMovement);
            }
          });
          const loaded = sortByCreatedAtDesc(inScope);
          queryClient.setQueryData<CreditMovement[]>(queryKey, loaded);
          setReadyGeneration(generation);
        },
        (error) => {
          reportError(error, 'Error loading credits');
          // A listener error terminates this generation. Never expose an old
          // cached snapshot as if it had been authorized by the new listener.
          queryClient.setQueryData<CreditMovement[]>(queryKey, []);
          setReadyGeneration(generation);
        },
      );
    return () => unsubscribe();
  }, [userId, groupId, scopeReadVersion, queryClient, queryKey, generation]);

  const query = useQuery<CreditMovement[]>({
    queryKey,
    queryFn: () => new Promise<CreditMovement[]>(() => {}),
    enabled: !!userId,
  });
  return {
    ...query,
    snapshotReady: isLiveSnapshotReady(readyGeneration, generation),
  };
};
