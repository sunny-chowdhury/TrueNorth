import { useRef, useState, type FormEvent } from 'react';
import type { ZillowFeedEntry } from '../../../../packages/shared/src/zillow';
import { PortalDialog } from './PortalChrome';

export function SendHome({ accessToken, householdId, buyerName, onClose, onSent }: {
  accessToken: string; householdId: string; buyerName: string; onClose: () => void;
  onSent: (item: ZillowFeedEntry, alreadySent: boolean) => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const fields = new FormData(event.currentTarget);
    const photoUrl = String(fields.get('photoUrl') ?? '').trim();
    pending.current = true;
    setSending(true);
    setError('');
    try {
      const response = await fetch('/api/v1/realtor/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'X-Active-Role': 'REALTOR', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          householdId, url: fields.get('url'), address: fields.get('address'),
          beds: Number(fields.get('beds')), baths: Number(fields.get('baths')), sqft: Number(fields.get('sqft')),
          ...(photoUrl && { photoUrl }),
        }),
      });
      if (!response.ok) {
        setError(response.status === 400
          ? 'Check the Zillow listing link, address, home details, and optional HTTPS photo link.'
          : response.status === 404 || response.status === 403
            ? 'This buyer’s feed is unavailable. Check that their setup and pairing are active.'
            : 'We couldn’t send this home. Try again.');
        return;
      }
      const { item, alreadySent } = await response.json() as { item: ZillowFeedEntry; alreadySent: boolean };
      onSent(item, alreadySent);
    } catch {
      setError('We couldn’t send this home. Try again.');
    } finally {
      pending.current = false;
      setSending(false);
    }
  }

  return <PortalDialog title="Send a home" onClose={onClose}>
    <p>The home will appear in the feed for <strong>{buyerName}</strong>.</p>
    <form className="send-home-form" onSubmit={send}>
      <fieldset disabled={sending}>
        <label>Zillow listing URL<input name="url" type="url" required maxLength={2048} placeholder="https://www.zillow.com/homedetails/…" /></label>
        <label>Property address<input name="address" required minLength={3} maxLength={200} /></label>
        <div className="send-home-stats">
          <label>Beds<input name="beds" type="number" min={0} max={100} required /></label>
          <label>Baths<input name="baths" type="number" min={0} max={100} step={0.25} required /></label>
          <label>Square feet<input name="sqft" type="number" min={1} max={1000000} required /></label>
        </div>
        <label>Photo URL (optional)<input name="photoUrl" type="url" maxLength={2048} aria-describedby="send-home-photo-help" /></label>
        <p id="send-home-photo-help" className="portal-muted">Use a direct HTTPS link to a photo you have permission to share.</p>
        {error && <p role="alert">{error}</p>}
        <button className="portal-button portal-button--primary" type="submit">{sending ? 'Sending…' : 'Send home'}</button>
      </fieldset>
    </form>
  </PortalDialog>;
}
