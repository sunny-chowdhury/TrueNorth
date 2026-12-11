import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_TEMPLATE, householdThreadId, keys, listingReactions, prefixes, ZillowFeedEntrySchema,
  type BuyerOnboardingInput, type ListingReaction, type PipelineBuyer, type RealtorBuyerWorkspace, type StageKey,
} from '@turnnorth/shared';
import { NotFoundError } from '../utils/errors';
import { logger } from '../utils/logger';
import { createHouseholdAccess, type HouseholdProfile, type PrimaryPairing } from './householdAccess';

interface Journey {
  stage?: StageKey;
  paused?: boolean;
  readiness?: { buyerAgreement?: unknown; preApproval?: unknown };
}

function summarize(householdId: string, profile: HouseholdProfile, pairing: PrimaryPairing, journey?: Journey): PipelineBuyer {
  const onboardingRequired = profile.onboardingStep === 'pending';
  const stage = DEFAULT_TEMPLATE.stages.find(({ key }) => key === journey?.stage)?.key ?? null;
  const paused = journey?.paused === true;
  let nextAction = 'Open buyer workspace';
  if (paused) nextAction = 'Journey paused';
  else if (onboardingRequired || stage === 'get_started') nextAction = 'Buyer to finish setup';
  else if (stage === 'get_ready') {
    if (!journey?.readiness?.buyerAgreement) nextAction = 'Record signed agreement';
    else if (!journey.readiness.preApproval) nextAction = 'Record or waive pre-approval';
  } else if (stage === 'search_tour') nextAction = 'Review homes and tours';
  return { householdId, displayName: profile.displayName || 'Buyer household', stage, paused, onboardingRequired, nextAction,
    threadId: onboardingRequired ? null : householdThreadId(householdId, pairing.pairingId) };
}

export function createDynamoRealtorPipelineRepo({ tableName, client }: { tableName: string; client?: DynamoDBDocumentClient }) {
  const db = client ?? DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  const access = createHouseholdAccess({ tableName, client: db });
  const readJourney = (id: string) => access.get<Journey>(keys.journey(id));
  const authorizedBuyer = (userId: string, id: string) => access.requireRealtor(userId, id, { includePending: true });

  async function countRecentlyLovedHomes(userId: string, householdId: string, window: { from: number; to: number }) {
    const { PK } = keys.household(householdId);
    const rows = await access.queryByPrefix<{
      SK: string; userId: string; listingId: string; reaction: ListingReaction; updatedAt?: string;
    }>(PK, prefixes.reactions);
    const recent = rows.filter((row) => {
      const updatedAt = Date.parse(row.updatedAt ?? '');
      return row.reaction === 'love' && updatedAt >= window.from && updatedAt <= window.to
        && keys.reaction(householdId, row.listingId, row.userId).SK === row.SK;
    });
    if (!recent.length) return 0;

    const members = await access.queryByPrefix<{ userId: string; SK: string }>(PK, prefixes.householdMembers);
    const memberIds = new Set(members.filter(({ userId, SK }) => keys.member(householdId, userId).SK === SK).map(({ userId }) => userId));
    const listingIds = new Set(recent.filter((row) => memberIds.has(row.userId)).map((row) => row.listingId));
    const listings = await Promise.all([...listingIds].map(async (listingId) => {
      const row = await access.get<{ status: string; sentBy?: string; snapshot?: { kind?: string; householdId?: string; listingId?: string } }>(
        keys.feedItem(householdId, listingId));
      return row?.status === 'sent' && row.sentBy === userId && row.snapshot?.kind === 'zillow'
        && row.snapshot.householdId === householdId && row.snapshot.listingId === listingId;
    }));
    return listings.filter(Boolean).length;
  }

  async function listBuyers(userId: string, options?: { recentLoves: { from: number; to: number } }) {
    const profiles = await access.queryByPrefix<{ PK: string; SK: string; userId: string }>(
      keys.realtorByUser(userId, '').GSI1PK, prefixes.realtors, true);
    const ids = await Promise.all(profiles.filter((profile) => profile.userId === userId
      && profile.PK.startsWith(prefixes.realtors) && profile.SK === keys.realtor('').SK).map(async (profile) => {
      const pairings = await access.queryByPrefix<{ householdId?: string }>(profile.PK, prefixes.households, true);
      return pairings.flatMap(({ householdId }) => typeof householdId === 'string' ? [householdId] : []);
    }));
    const buyers = await Promise.all([...new Set(ids.flat())].map(async (id) => {
      try {
        const { profile, pairing } = await authorizedBuyer(userId, id);
        const buyer = summarize(id, profile, pairing, await readJourney(id));
        const recentLovedHomes = options && !buyer.onboardingRequired && !buyer.paused
          ? await countRecentlyLovedHomes(userId, id, options.recentLoves).catch(() => {
            logger.warn('Unable to read recently loved homes for Realtor follow-up');
            return 0;
          })
          : 0;
        return { ...buyer, ...(recentLovedHomes > 0 && { recentLovedHomes }) };
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error;
      }
    }));
    return buyers.filter((buyer) => buyer !== undefined)
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.householdId.localeCompare(b.householdId));
  }

  async function getBuyer(userId: string, id: string): Promise<RealtorBuyerWorkspace> {
    const { profile, pairing } = await authorizedBuyer(userId, id);
    const buyer = summarize(id, profile, pairing, await readJourney(id));
    if (buyer.onboardingRequired) return { ...buyer, preferences: null, threadId: null, listings: [] };

    const { PK } = keys.household(id);
    const [feed, reactions, members, saved, storedPairing] = await Promise.all([
      access.queryByPrefix<{ status: string; sentBy?: string; snapshot?: { kind?: string }; SK: string }>(PK, prefixes.feed),
      access.queryByPrefix<{ userId: string; listingId: string; reaction: ListingReaction; SK: string }>(PK, prefixes.reactions),
      access.queryByPrefix<{ userId: string; SK: string }>(PK, prefixes.householdMembers),
      access.get<{ preferences: BuyerOnboardingInput['preferences']; consents?: { dataSharing?: boolean }; completedAt?: string }>(keys.prefsCurrent(id)),
      access.get<{ permissions?: { canMessage?: boolean } }>(keys.pairing(id, pairing.realtorId, pairing.pairingId)),
    ]);
    const memberIds = new Set(members.filter(({ userId, SK }) => keys.member(id, userId).SK === SK).map(({ userId }) => userId));
    const reactionsByListing = new Map<string, Partial<Record<ListingReaction, number>>>();
    for (const { listingId, userId, reaction, SK } of reactions) {
      if (!memberIds.has(userId) || keys.reaction(id, listingId, userId).SK !== SK || !listingReactions.includes(reaction)) continue;
      const totals = reactionsByListing.get(listingId) ?? {};
      totals[reaction] = (totals[reaction] ?? 0) + 1;
      reactionsByListing.set(listingId, totals);
    }
    const listings = feed.flatMap((entry) => {
      if (entry.status !== 'sent' || entry.sentBy !== userId || entry.snapshot?.kind !== 'zillow') return [];
      const { success, data: listing } = ZillowFeedEntrySchema.safeParse(entry.snapshot);
      return success && listing.householdId === id && entry.SK === keys.feedItem(id, listing.listingId).SK
        ? [{ listing, reactions: reactionsByListing.get(listing.listingId) ?? {} }] : [];
    }).sort((a, b) => b.listing.sentAt.localeCompare(a.listing.sentAt));

    return {
      ...buyer, listings,
      preferences: saved?.completedAt && saved.consents?.dataSharing === true ? saved.preferences : null,
      threadId: storedPairing?.permissions?.canMessage === true ? householdThreadId(id, pairing.pairingId) : null,
    };
  }

  return { listBuyers, getBuyer };
}

export type RealtorPipelineRepo = ReturnType<typeof createDynamoRealtorPipelineRepo>;
