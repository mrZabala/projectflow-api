import { NextFunction, Request, Response } from 'express';

export function privateCatalogCache(_req: Request, res: Response, next: NextFunction) {
  res.setHeader('Cache-Control', 'private, max-age=30, stale-while-revalidate=30');
  next();
}
