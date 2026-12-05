import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';

export interface InviteEmail {
  to: string;
  buyerName?: string;
  realtorName: string;
  inviteUrl: string;
}

export type InviteMailer = (invite: InviteEmail) => Promise<void>;

export function createSesInviteMailer(from: string, client = new SESv2Client({})): InviteMailer {
  return async ({ to, buyerName, realtorName, inviteUrl }) => {
    await client.send(new SendEmailCommand({
      FromEmailAddress: from,
      Destination: { ToAddresses: [to] },
      Content: { Simple: {
        Subject: { Data: 'Your True North invitation', Charset: 'UTF-8' },
        Body: { Text: { Charset: 'UTF-8', Data: [
          buyerName ? `Hi ${buyerName},` : 'Hi,',
          `${realtorName} invited you to True North. It's where you can share what you're looking for, see homes your Realtor sends, and stay in touch as you buy.`,
          `Open your invitation: ${inviteUrl}`,
          'Use this email address to sign in with Google. Your invitation link expires in 14 days.',
        ].join('\n\n') } },
      } },
    }));
  };
}
