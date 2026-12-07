import { Router, type NextFunction, type Response } from 'express';
import { MESSAGE_TEXT_LIMIT, type MessagingRole } from '@turnnorth/shared';
import { z } from 'zod';
import { requireRole, webClientOnly, type AuthedRequest } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { isThreadId, MESSAGE_ID, type MessagingActor, type MessagingRepo } from '../repo/messaging';

const params = z.object({ id: z.string().refine(isThreadId, 'Invalid thread ID') });
const messageId = z.string().regex(MESSAGE_ID);
const messageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(40),
  cursor: messageId.optional(),
}).strict();
const messageBody = z.object({
  text: z.string().trim().min(1).max(MESSAGE_TEXT_LIMIT).refine((value) => Buffer.byteLength(value, 'utf8') <= MESSAGE_TEXT_LIMIT, 'Message is too long'),
  clientMsgId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
}).strict();
const readBody = z.object({ lastReadMsgId: messageId }).strict();

function endpoint(action: (actor: MessagingActor, req: AuthedRequest, res: Response) => Promise<void>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    const auth = req.auth!;
    void action({ userId: auth.user.userId, role: auth.activeRole as MessagingRole }, req, res).catch(next);
  };
}

export function messagingRouter(repo: MessagingRepo) {
  const router = Router();
  router.use(webClientOnly, requireRole('BUYER', 'REALTOR'), (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', endpoint(async (actor, _req, res) => {
    res.json({ threads: await repo.listThreads(actor) });
  }));
  router.get('/:id', validate(z.object({ params })), endpoint(async (actor, req, res) => {
    res.json({ thread: await repo.getThread(actor, req.params.id!) });
  }));
  router.get('/:id/messages', validate(z.object({ params, query: messageQuery })), endpoint(async (actor, req, res) => {
    res.json(await repo.listMessages(actor, req.params.id!, req.query as unknown as z.infer<typeof messageQuery>));
  }));
  router.post('/:id/messages', validate(z.object({ params, body: messageBody })), endpoint(async (actor, req, res) => {
    const result = await repo.sendMessage(actor, req.params.id!, req.body);
    res.status(result.created ? 201 : 200).json(result.message);
  }));
  router.post('/:id/read', validate(z.object({ params, body: readBody })), endpoint(async (actor, req, res) => {
    await repo.markRead(actor, req.params.id!, req.body.lastReadMsgId);
    res.sendStatus(204);
  }));
  return router;
}
