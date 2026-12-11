export type MessagingRole = 'BUYER' | 'REALTOR';

export interface ThreadParticipant {
  userId: string;
  name: string;
  role: MessagingRole;
}

export interface MessageThread {
  id: string;
  title: string;
  householdName: string;
  participants: ThreadParticipant[];
  canSend: boolean;
  unreadCount: number;
  lastMessageAt?: string;
  lastMessagePreview?: string;
  latestBuyerReply?: boolean;
}

export interface ThreadMessage {
  id: string;
  text: string;
  senderName: string;
  createdAt: string;
  isMine: boolean;
  seen: boolean;
}

export interface MessagePage {
  messages: ThreadMessage[];
  nextCursor: string | null;
}

export const MESSAGE_TEXT_LIMIT = 8_192;

export const householdThreadId = (householdId: string, pairingId: string) => `hp_${householdId}_${pairingId}`;
