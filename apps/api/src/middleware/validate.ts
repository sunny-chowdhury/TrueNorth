import { Request, Response, NextFunction } from 'express';
import { AnyZodObject } from 'zod';

export function validate(schema: AnyZodObject) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const shape = (schema as any).shape || {};
      const input: Record<string, unknown> = {};

      if ('body' in shape) input.body = req.body;
      if ('query' in shape) input.query = req.query;
      if ('params' in shape) input.params = req.params;

      const parsed = await schema.parseAsync(input);

      if ('body' in parsed) {
        req.body = parsed.body;
      }

      if ('query' in parsed) {
        req.query = parsed.query;
      }

      if ('params' in parsed) {
        req.params = parsed.params;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
