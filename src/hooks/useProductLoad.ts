import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Client } from '../types';
import { useAllProducts } from '../stores/productCatalogStore';
import { calculateProductTotals } from '../utils/productCounter';

export interface ProductLoadItem {
  id: string;
  quantity: number;
  label: string;
  /** Aclaración entre paréntesis: los sifones que entran en los cajones. */
  detail?: string;
  /** El producto ya no está en el catálogo. */
  missing: boolean;
}

/** Lo que hay que cargar para esos clientes, en el orden del catálogo. */
export const useProductLoad = (clients: Client[], day?: string): ProductLoadItem[] => {
  const { t } = useTranslation();
  // Existing scheduled quantities must remain in the truck load even after a
  // product is hidden from pickers.
  const products = useAllProducts();

  return useMemo(() => {
    const totals = calculateProductTotals(clients, products, day);
    const productsById = new Map(products.map((product) => [product.id, product]));
    const ids = [
      ...products.map((product) => product.id),
      ...Object.keys(totals).filter((id) => !productsById.has(id)).sort(),
    ];
    return ids.filter((id) => totals[id] > 0).map((id) => {
      const product = productsById.get(id);
      if (id === 'soda') {
        // Soda is delivered by the crate (6 sifones), so the crate count is the
        // number actually loaded onto the truck — show it big, sifones in parens.
        const crates = Math.ceil(totals[id] / 6);
        return {
          id,
          quantity: crates,
          label: t('productCounter.crate', { count: crates }),
          detail: `(${totals[id]} ${product?.short})`,
          missing: !product,
        };
      }
      return {
        id,
        quantity: totals[id],
        label: product?.short || `${t('productCounter.notInCatalog')} · ${id.slice(-4)}`,
        missing: !product,
      };
    });
  }, [clients, products, day, t]);
};
