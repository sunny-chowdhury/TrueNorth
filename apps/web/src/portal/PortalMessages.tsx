import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Messaging } from '../messaging/Messaging';
import { RealtorFrame } from './RealtorFrame';
import { PortalBrand } from './PortalChrome';

export function PortalMessages({ accessToken, role }: { accessToken: string; role: 'BUYER' | 'REALTOR' }) {
  useEffect(() => { document.title = 'Messages | TurnNorth'; }, []);
  if (role === 'REALTOR') return <RealtorFrame className="portal-messages-main"><Messaging accessToken={accessToken} role={role} /></RealtorFrame>;
  return <div className="portal portal-messages">
    <header className="buyer-chrome portal-messages-nav">
      <PortalBrand to="/buyer/home" />
      <Link to="/buyer/home">Back to Buyer Home</Link>
      <Link className="buyer-account" to="/account">Account</Link>
    </header>
    <main className="portal-messages-main"><Messaging accessToken={accessToken} role={role} /></main>
  </div>;
}
