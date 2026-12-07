import { BuyerOnboardingInput, InviteBuyerInput } from '@turnnorth/shared';
import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { AuthedRequest, requireRole, webClientOnly } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { HouseholdOnboardingRepo } from '../repo/householdOnboarding';
import { InviteMailer } from '../services/inviteMailer';
import { AppError } from '../utils/errors';
import { logger } from '../utils/logger';

export interface HouseholdOnboardingDependencies {
  repo: HouseholdOnboardingRepo;
  origin: string;
  sendInvite?: InviteMailer;
}

function privateResponse(_req: Request, res: Response, next: NextFunction) {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  next();
}

function inviteToken(req: Request) {
  const { token } = req.params;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new AppError('This invitation link is invalid. Ask your Realtor for a new one.', 404, 'INVITE_INVALID');
  }
  return token;
}

export function publicInvitationRoutes(repo: HouseholdOnboardingRepo) {
  const router = Router();
  router.get('/invites/:token', privateResponse, async (req, res, next) => {
    try {
      res.json(await repo.previewInvite(inviteToken(req)));
    } catch (error) {
      next(error);
    }
  });
  return router;
}

export function householdOnboardingRoutes(deps: HouseholdOnboardingDependencies) {
  const { repo, origin, sendInvite } = deps;
  const router = Router();
  const realtor = Router();
  const inviteId = validate(z.object({ params: z.object({ inviteId: z.string().regex(/^[0-9a-f]{32}$/) }) }));
  realtor.use(privateResponse, webClientOnly, requireRole('REALTOR'));

  async function publish({ invite, token }: Awaited<ReturnType<HouseholdOnboardingRepo['createInvite']>>, realtorName: string) {
    const inviteUrl = new URL(`/invite/${token}`, origin).href;
    let delivery: 'sent' | 'failed' | 'unconfigured' = 'unconfigured';
    if (sendInvite) {
      try {
        await sendInvite({ to: invite.email, buyerName: invite.buyerName, realtorName, inviteUrl });
        delivery = 'sent';
      } catch {
        logger.warn('Invitation email could not be sent');
        delivery = 'failed';
      }
    }
    return { invite, inviteUrl, delivery };
  }

  realtor.get('/', async (req: AuthedRequest, res, next) => {
    try {
      res.json({ invites: await repo.listInvites(req.auth!.user) });
    } catch (error) {
      next(error);
    }
  });
  realtor.post('/', validate(z.object({ body: InviteBuyerInput })), async (req: AuthedRequest, res, next) => {
    try {
      const { user } = req.auth!;
      res.status(201).json(await publish(await repo.createInvite(user, req.body), user.name?.trim() || 'Your Realtor'));
    } catch (error) {
      next(error);
    }
  });
  realtor.post('/:inviteId/resend', inviteId, async (req: AuthedRequest, res, next) => {
    try {
      const { user } = req.auth!;
      res.json(await publish(await repo.resendInvite(user, req.params.inviteId!), user.name?.trim() || 'Your Realtor'));
    } catch (error) {
      next(error);
    }
  });
  realtor.get('/:inviteId/household', inviteId, async (req: AuthedRequest, res, next) => {
    try {
      res.json(await repo.getInvitedHousehold(req.auth!.user, req.params.inviteId!));
    } catch (error) {
      next(error);
    }
  });
  router.use(['/households/invites', '/pairings/invites'], realtor);

  const buyer = [privateResponse, webClientOnly, requireRole('BUYER')];
  router.post('/invites/:token/accept', ...buyer, async (req: AuthedRequest, res, next) => {
    try {
      res.json(await repo.acceptInvite(req.auth!.user, inviteToken(req)));
    } catch (error) {
      next(error);
    }
  });
  router.get('/buyer/household', ...buyer, async (req: AuthedRequest, res, next) => {
    try {
      res.json(await repo.getHousehold(req.auth!.user));
    } catch (error) {
      next(error);
    }
  });
  router.patch('/buyer/household/onboarding', ...buyer, validate(z.object({ body: BuyerOnboardingInput })), async (req: AuthedRequest, res, next) => {
    try {
      res.json(await repo.completeOnboarding(req.auth!.user, req.body));
    } catch (error) {
      next(error);
    }
  });
  return router;
}
