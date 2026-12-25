import { Router, Request, Response } from 'express';
import { Catalog, defaultCatalog } from '../tools/catalog';
import { PostgresCatalog } from '../tools/postgresCatalog';

export function createProductsRouter(catalog: Catalog = defaultCatalog): Router {
  const router = Router();

  router.get('/api/products', async (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const diet = typeof req.query.diet === 'string' ? req.query.diet.trim() : '';
    const inStockOnly = req.query.in_stock_only === 'true';
    const maxPriceRaw = typeof req.query.max_price === 'string' ? parseFloat(req.query.max_price) : NaN;
    const maxPrice = !isNaN(maxPriceRaw) && maxPriceRaw > 0 ? maxPriceRaw : undefined;
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.page_size || '24'), 10) || 24));

    try {
      if (catalog instanceof PostgresCatalog) {
        const result = await catalog.listProducts({
          q,
          category,
          diet,
          inStockOnly,
          maxPrice,
          page,
          pageSize
        });
        res.status(200).json(result);
        return;
      }

      // Fallback for in-memory catalog
      let items = q ? catalog.search(q, { category: category || undefined, diet: diet || undefined, in_stock_only: inStockOnly, max_price: maxPrice, limit: 100 }).products : catalog.getAll();
      if (!q) {
        items = items.filter((p) => {
          if (category && p.category !== category) return false;
          if (diet && p.diet !== diet) return false;
          if (inStockOnly && !p.in_stock) return false;
          if (maxPrice !== undefined && p.price_inr > maxPrice) return false;
          return true;
        });
      }

      const start = (page - 1) * pageSize;
      res.status(200).json({
        items: items.slice(start, start + pageSize),
        total: items.length,
        page,
        pageSize
      });
    } catch (err: any) {
      console.error('[API:Products] Error:', err?.message || err);
      res.status(500).json({ error: 'Failed to list products.' });
    }
  });

  return router;
}
