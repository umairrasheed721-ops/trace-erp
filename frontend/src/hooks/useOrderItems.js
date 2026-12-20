import { useState, useMemo, useCallback } from 'react';

export default function useOrderItems({ editingOrder, apiBase }) {
  // CS Items state
  const [localItems, setLocalItems] = useState([]);
  const [masterProducts, setMasterProducts] = useState([]);
  const [showProductSearch, setShowProductSearch] = useState(false);
  const [productSearchQuery, setProductSearchQuery] = useState('');

  // Live Subtotal
  const liveSubtotal = useMemo(() => {
    return localItems.reduce((acc, item) => acc + ((parseFloat(item.price) || 0) * (parseInt(item.quantity) || 0)), 0);
  }, [localItems]);

  // Group master products into Parent -> Colors -> Sizes hierarchy
  const groupedProducts = useMemo(() => {
    const groups = {};

    masterProducts.forEach(mp => {
      let pTitle = (mp.parent_title || 'Unnamed Product').trim();
      let extractedVariant = '';
      if (pTitle.includes(' - ')) {
        const parts = pTitle.split(' - ');
        pTitle = parts[0].trim();
        extractedVariant = parts.slice(1).join(' - ').trim();
      }

      let vTitle = (mp.variant_title || '').trim();
      if (!vTitle || vTitle.toLowerCase().includes('default')) {
        vTitle = extractedVariant || vTitle;
      }

      let color = 'Default';
      let size = 'One Size';

      if (vTitle && !vTitle.toLowerCase().includes('default')) {
        const parts = vTitle.split(/[\/\-\|]/).map(p => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
          const isSize = (str) => /^(xs|s|m|l|xl|2xl|3xl|4xl|\d+[a-z]*)$/i.test(str);
          if (isSize(parts[0])) {
            size = parts[0].toUpperCase();
            color = parts[1];
          } else if (isSize(parts[1])) {
            color = parts[0];
            size = parts[1].toUpperCase();
          } else {
            color = parts[0];
            size = parts[1];
          }
        } else if (parts.length === 1) {
          if (/^(xs|s|m|l|xl|2xl|3xl|4xl|\d+[a-z]*)$/i.test(parts[0])) {
            size = parts[0].toUpperCase();
          } else {
            color = parts[0];
          }
        }
      }

      color = color.charAt(0).toUpperCase() + color.slice(1);

      const resolvedImage = mp.variant_image_url || mp.image_url || '';

      if (!groups[pTitle]) {
        groups[pTitle] = {
          parent_title: pTitle,
          image_url: resolvedImage,
          colors: {},
          all_skus: [],
          all_variants: [],
          min_price: mp.selling_price || mp.unit_cost || 0
        };
      }

      if (!groups[pTitle].colors[color]) {
        groups[pTitle].colors[color] = {
          color_name: color,
          image_url: resolvedImage,
          sizes: []
        };
      }

      if (mp.sku) groups[pTitle].all_skus.push(mp.sku.toLowerCase());
      if (vTitle) groups[pTitle].all_variants.push(vTitle.toLowerCase());
      if (resolvedImage && !groups[pTitle].image_url) {
        groups[pTitle].image_url = resolvedImage;
      }
      if (resolvedImage && !groups[pTitle].colors[color].image_url) {
        groups[pTitle].colors[color].image_url = resolvedImage;
      }

      groups[pTitle].colors[color].sizes.push({
        ...mp,
        image_url: resolvedImage,
        clean_size: size,
        clean_color: color
      });
    });

    const SIZE_ORDER = {
      XXS: 1, XS: 2, S: 3, M: 4, L: 5, XL: 6,
      '2XL': 7, XXL: 7, '3XL': 8, XXXL: 8, '4XL': 9, XXXXL: 9, '5XL': 10
    };
    const getSizeRank = (sizeStr) => {
      const s = String(sizeStr || '').trim().toUpperCase();
      if (SIZE_ORDER[s]) return SIZE_ORDER[s];
      const num = parseFloat(s);
      if (Number.isFinite(num)) return 100 + num;
      return 1000;
    };

    const list = Object.values(groups).map(g => {
      let totalVariants = 0;
      let availableVariants = 0;
      let totalStock = 0;

      Object.values(g.colors).forEach(col => {
        let colAvail = 0;
        let colStock = 0;
        col.sizes.forEach(sz => {
          const qty = Number(sz.inventory_qty ?? sz.stock ?? 0);
          totalVariants += 1;
          if (qty > 0) {
            colAvail += 1;
            colStock += qty;
            availableVariants += 1;
            totalStock += qty;
          }
        });
        // Sort sizes inside each color: available sizes first, then standard size order (XS -> 4XL)
        col.sizes.sort((a, b) => {
          const qa = Number(a.inventory_qty ?? a.stock ?? 0);
          const qb = Number(b.inventory_qty ?? b.stock ?? 0);
          const aAvail = qa > 0 ? 1 : 0;
          const bAvail = qb > 0 ? 1 : 0;
          if (aAvail !== bAvail) return bAvail - aAvail;
          const ra = getSizeRank(a.clean_size);
          const rb = getSizeRank(b.clean_size);
          if (ra !== rb) return ra - rb;
          return String(a.clean_size || '').localeCompare(String(b.clean_size || ''));
        });
        col.available_variants = colAvail;
        col.total_stock = colStock;
        col.is_out_of_stock = colAvail === 0;
      });

      // Sort colors so in-stock colors always appear first and auto-select cleanly
      const sortedColorKeys = Object.keys(g.colors).sort((ca, cb) => {
        const a = g.colors[ca];
        const b = g.colors[cb];
        const aIn = a.available_variants > 0 ? 1 : 0;
        const bIn = b.available_variants > 0 ? 1 : 0;
        if (aIn !== bIn) return bIn - aIn;
        if (b.available_variants !== a.available_variants) return b.available_variants - a.available_variants;
        if (b.total_stock !== a.total_stock) return b.total_stock - a.total_stock;
        return ca.localeCompare(cb);
      });

      const orderedColors = {};
      sortedColorKeys.forEach(k => { orderedColors[k] = g.colors[k]; });

      return {
        ...g,
        colors: orderedColors,
        sorted_color_keys: sortedColorKeys,
        total_variants: totalVariants,
        available_variants: availableVariants,
        total_stock: totalStock,
        is_fully_out_of_stock: availableVariants === 0
      };
    });

    // Global Stock-First Sort:
    // 1) Products with available stock at the VERY TOP (more available sizes & stock higher)
    // 2) 100% Out of Stock products pushed ALL THE WAY TO THE BOTTOM
    list.sort((a, b) => {
      const aHas = a.available_variants > 0 ? 1 : 0;
      const bHas = b.available_variants > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      if (aHas === 1) {
        if (b.available_variants !== a.available_variants) return b.available_variants - a.available_variants;
        if (b.total_stock !== a.total_stock) return b.total_stock - a.total_stock;
      }
      return String(a.parent_title || '').localeCompare(String(b.parent_title || ''));
    });

    return list;
  }, [masterProducts]);

  // Helper for Levenshtein Distance
  const getEditDistance = useCallback((a, b) => {
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;
    const matrix = [];
    for (let i = 0; i <= b.length; i++) { matrix[i] = [i]; }
    for (let j = 0; j <= a.length; j++) { matrix[0][j] = j; }
    for (let i = 1; i <= b.length; i++) {
      for (let j = 1; j <= a.length; j++) {
        if (b.charAt(i - 1) === a.charAt(j - 1)) {
          matrix[i][j] = matrix[i - 1][j - 1];
        } else {
          matrix[i][j] = Math.min(matrix[i - 1][j - 1] + 1, matrix[i][j - 1] + 1, matrix[i - 1][j] + 1);
        }
      }
    }
    return matrix[b.length][a.length];
  }, []);

  // Helper for Lenient Search
  const isLenientMatch = useCallback((query, target) => {
    if (!query || !target) return false;
    const qClean = query.toLowerCase().replace(/[^a-z0-9]/g, '');
    const tClean = target.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!qClean) return true;
    if (!tClean) return false;

    if (tClean.includes(qClean)) return true;

    if (qClean.length >= 3) {
      const tWords = target.toLowerCase().split(/[\s\-\/\(\)]/).filter(Boolean);
      for (const word of tWords) {
        const wClean = word.replace(/[^a-z0-9]/g, '');
        if (wClean.length >= qClean.length - 1 && wClean.length <= qClean.length + 1) {
          const dist = getEditDistance(qClean, wClean);
          if (dist <= 1 || (qClean.length >= 4 && dist <= 2)) return true;
        }
      }
    }

    return false;
  }, [getEditDistance]);

  // Filter grouped products by search query
  const filteredGroups = useMemo(() => {
    if (!productSearchQuery.trim()) return groupedProducts;
    const q = productSearchQuery.trim();
    return groupedProducts.filter(g => 
      isLenientMatch(q, g.parent_title) ||
      g.all_skus.some(sku => isLenientMatch(q, sku)) ||
      g.all_variants.some(v => isLenientMatch(q, v)) ||
      Object.keys(g.colors).some(c => isLenientMatch(q, c))
    );
  }, [groupedProducts, productSearchQuery, isLenientMatch]);

  return {
    localItems,
    setLocalItems,
    masterProducts,
    setMasterProducts,
    showProductSearch,
    setShowProductSearch,
    productSearchQuery,
    setProductSearchQuery,
    groupedProducts,
    filteredGroups,
    liveSubtotal
  };
}
