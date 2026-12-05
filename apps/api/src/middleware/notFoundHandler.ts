import { Request, Response } from 'express';
import { safeRequestPath } from '../utils/requestPath';

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    error: {
      message: `Route ${req.method} ${safeRequestPath(req.originalUrl)} not found`,
      code: 'NOT_FOUND',
    },
  });
}
