import { NextFunction, Request, Response } from 'express';
import { cacheProvider } from './init';

export const withCache =
  (ttl = 3600) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const key = `${req.method}:${req.originalUrl}`;

    try {
      const cached = await cacheProvider.get(key);

      if (cached) {
        res.json(JSON.parse(cached));
        return;
      }

      const originalJson = res.json.bind(res);

      res.json = ((body: unknown) => {
        // Store response in cache without delaying the response
        void cacheProvider
          .set(key, JSON.stringify(body), ttl)
          .catch((error) => {
            console.error('Cache error:', error);
          });

        return originalJson(body);
      }) as Response['json'];

      next();
    } catch (error) {
      // If Redis fails, continue without caching
      next();
    }
  };
