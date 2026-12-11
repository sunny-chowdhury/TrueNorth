import { useState } from 'react';
import { House } from 'lucide-react';
import type { ZillowFeedEntry } from '../../../../packages/shared/src/zillow';
import './listing-presentation.css';

export function listingTitle(listing: ZillowFeedEntry) {
  return listing.address ?? 'Home on Zillow';
}

export function ListingPhoto({ src, className = '' }: { src?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  return <div className={`listing-photo ${className}`}>
    {src && !failed
      ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      : <span className="listing-photo-empty"><House size={22} aria-hidden="true" /> Photo unavailable</span>}
  </div>;
}
