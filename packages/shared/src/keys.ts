/**
 * DynamoDB key builders for the `truenorth-main` single table (tech spec §4.2).
 * Every key in the codebase is built here; routes never hand-write key strings.
 */

export interface Key { PK: string; SK: string }
export interface Gsi1 { GSI1PK: string; GSI1SK: string }
export interface Gsi2 { GSI2PK: string; GSI2SK: string }

const pad = (n: number, width = 6) => String(n).padStart(width, '0');

export const keys = {
  // Users
  user: (userId: string): Key => ({ PK: `USER#${userId}`, SK: 'METADATA' }),
  userByEmail: (email: string, userId: string): Gsi1 => ({ GSI1PK: `EMAIL#${email.toLowerCase()}`, GSI1SK: `USER#${userId}` }),
  userByCognitoSub: (sub: string, userId: string): Gsi2 => ({ GSI2PK: `COGNITO#${sub}`, GSI2SK: `USER#${userId}` }),

  // Firms & realtors
  firm: (firmId: string): Key => ({ PK: `FIRM#${firmId}`, SK: 'PROFILE' }),
  firmMember: (firmId: string, userId: string): Key => ({ PK: `FIRM#${firmId}`, SK: `MEMBER#${userId}` }),
  firmMemberByUser: (userId: string, firmId: string): Gsi1 => ({ GSI1PK: `USER#${userId}`, GSI1SK: `FIRM#${firmId}` }),
  realtor: (realtorId: string): Key => ({ PK: `REALTOR#${realtorId}`, SK: 'PROFILE' }),
  realtorByUser: (userId: string, realtorId: string): Gsi1 => ({ GSI1PK: `USER#${userId}`, GSI1SK: `REALTOR#${realtorId}` }),

  // Households
  household: (householdId: string): Key => ({ PK: `HH#${householdId}`, SK: 'PROFILE' }),
  householdByFirm: (firmId: string, householdId: string): Gsi2 => ({ GSI2PK: `FIRM#${firmId}`, GSI2SK: `HH#${householdId}` }),
  member: (householdId: string, userId: string): Key => ({ PK: `HH#${householdId}`, SK: `MEMBER#${userId}` }),
  memberByUser: (userId: string, householdId: string): Gsi1 => ({ GSI1PK: `USER#${userId}`, GSI1SK: `HH#${householdId}` }),
  buyerHousehold: (userId: string): Key => ({ PK: `USER#${userId}`, SK: 'BUYER_HOUSEHOLD' }),
  buyerConsent: (userId: string, householdId: string): Key => ({ PK: `USER#${userId}`, SK: `CONSENT#ONBOARDING#${householdId}` }),

  // Pairing
  pairing: (householdId: string, realtorId: string, pairingId: string): Key => ({
    PK: `HH#${householdId}`, SK: `PAIRING#${realtorId}#${pairingId}`,
  }),
  pairingByRealtor: (realtorId: string, householdId: string, pairingId: string): Gsi1 => ({
    GSI1PK: `REALTOR#${realtorId}`, GSI1SK: `HH#${householdId}#${pairingId}`,
  }),
  activeLock: (householdId: string, realtorId: string): Key => ({ PK: `HH#${householdId}`, SK: `ACTIVE#${realtorId}` }),
  pairingState: (householdId: string): Key => ({ PK: `HH#${householdId}`, SK: 'PAIRING_STATE' }),
  accessGrant: (householdId: string, userId: string): Key => ({ PK: `HH#${householdId}`, SK: `ACCESS#${userId}` }),
  invite: (tokenHash: string): Key => ({ PK: `INVITE#${tokenHash}`, SK: 'METADATA' }),
  realtorInvite: (userId: string, inviteId: string): Key => ({ PK: `USER#${userId}`, SK: `INVITE#${inviteId}` }),
  realtorInviteLimit: (userId: string, hour: string): Key => ({ PK: `USER#${userId}`, SK: `INVITE_LIMIT#${hour}` }),

  // Listings & feed
  listing: (hash: string): Key => ({ PK: `LISTING#${hash}`, SK: 'METADATA' }),
  listingAlias: (hash: string, host: string, urlHash: string): Key => ({ PK: `LISTING#${hash}`, SK: `ALIAS#${host}#${urlHash}` }),
  listingByAlias: (host: string, urlHash: string, hash: string): Gsi1 => ({ GSI1PK: `ALIAS#${host}#${urlHash}`, GSI1SK: `LISTING#${hash}` }),
  listingByMls: (mlsId: string, hash: string): Gsi1 => ({ GSI1PK: `MLS#${mlsId}`, GSI1SK: `LISTING#${hash}` }),
  feedItem: (householdId: string, listingHash: string): Key => ({ PK: `HH#${householdId}`, SK: `FEED#${listingHash}` }),
  /** Set only when the item is sent: drafts never carry this GSI, so Buyers can't see them. */
  feedItemSent: (householdId: string, sentAt: string): Gsi2 => ({ GSI2PK: `HH#${householdId}#SENT`, GSI2SK: sentAt }),
  reaction: (householdId: string, listingHash: string, userId: string): Key => ({
    PK: `HH#${householdId}`, SK: `REACT#${listingHash}#${userId}`,
  }),
  feedRead: (userId: string, householdId: string): Key => ({ PK: `USER#${userId}`, SK: `FEEDREAD#HH#${householdId}` }),

  // Tours are keyed by the sent listing, so a repeat cannot create a second request.
  tourRequest: (householdId: string, listingId: string): Key => ({ PK: `HH#${householdId}`, SK: `TOUR#${listingId}` }),
  tourByRealtor: (realtorId: string, requestedAt: string, householdId: string, listingId: string): Gsi1 => ({
    GSI1PK: `REALTOR#${realtorId}`, GSI1SK: `TOUR#${requestedAt}#${householdId}#${listingId}`,
  }),

  // Journey, deals, Today
  journey: (householdId: string): Key => ({ PK: `HH#${householdId}`, SK: 'JOURNEY' }),
  journeyByRealtor: (realtorId: string, stageOrder: number, enteredAt: string, householdId: string): Gsi2 => ({
    GSI2PK: `REALTOR#${realtorId}#STAGE`, GSI2SK: `${pad(stageOrder, 2)}#${enteredAt}#HH#${householdId}`,
  }),
  stageEvent: (householdId: string, ts: string): Key => ({ PK: `HH#${householdId}`, SK: `STAGEEV#${ts}` }),
  task: (householdId: string, stage: string, taskId: string): Key => ({ PK: `HH#${householdId}`, SK: `TASK#${stage}#${taskId}` }),
  deal: (householdId: string, dealId: string): Key => ({ PK: `HH#${householdId}`, SK: `DEAL#${dealId}` }),
  activeDeal: (householdId: string): Key => ({ PK: `HH#${householdId}`, SK: 'ACTIVE_DEAL' }),
  dealEvent: (householdId: string, dealId: string, version: number): Key => ({
    PK: `HH#${householdId}`, SK: `DEALEVENT#${dealId}#${pad(version)}`,
  }),
  keyDate: (realtorId: string, date: string, dealId: string, kind: string): Key => ({
    PK: `REALTOR#${realtorId}`, SK: `KEYDATE#${date}#${dealId}#${kind}`,
  }),
  attention: (realtorId: string, group: string, priority: number, itemId: string): Key => ({
    PK: `REALTOR#${realtorId}`, SK: `ATTN#${group}#${pad(priority, 3)}#${itemId}`,
  }),

  // Preferences
  prefsCurrent: (householdId: string): Key => ({ PK: `HH#${householdId}`, SK: 'PREFS#CURRENT' }),
  prefsVersion: (householdId: string, version: number): Key => ({ PK: `HH#${householdId}`, SK: `PREFS#V#${pad(version)}` }),

  // Messages table
  thread: (threadId: string): Key => ({ PK: `THREAD#${threadId}`, SK: 'META' }),
  threadByHousehold: (householdId: string, threadId: string): Key => ({ PK: `HH#${householdId}`, SK: `THREADIDX#${threadId}` }),
  threadRead: (userId: string, threadId: string, role?: string): Key => ({
    PK: `USER#${userId}`, SK: `THREADREAD#${threadId}${role ? '#' + role : ''}`,
  }),
  message: (threadId: string, messageId: string): Key => ({ PK: `THREAD#${threadId}`, SK: `MSG#${messageId}` }),
  messageDedup: (threadId: string, senderId: string, clientMsgId: string, role?: string): Key => ({
    PK: `THREAD#${threadId}`, SK: `MSGDEDUP#${senderId}${role ? '#' + role : ''}#${clientMsgId}`,
  }),

  // Config
  platformConfig: (): Key => ({ PK: 'PLATFORM#CONFIG', SK: 'METADATA' }),
} as const;

/** Prefixes for `begins_with` queries (tech spec §4.2 access patterns). */
export const prefixes = {
  pairings: 'PAIRING#',
  feed: 'FEED#',
  reactions: 'REACT#',
  tours: 'TOUR#',
  reactionsFor: (listingHash: string) => `REACT#${listingHash}#`,
  deals: 'DEAL#',
  stageEvents: 'STAGEEV#',
  tasksFor: (stage: string) => `TASK#${stage}#`,
  attention: 'ATTN#',
  keyDates: 'KEYDATE#',
  households: 'HH#',
  householdMembers: 'MEMBER#',
  realtors: 'REALTOR#',
  realtorInvites: 'INVITE#',
  messages: 'MSG#',
} as const;
