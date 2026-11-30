import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Messaging } from '../messaging/Messaging';
import { PortalBrand } from './PortalChrome';

export function PortalMessages({ accessToken, role }: { accessToken: string; role: 'BUYER' | 'REALTOR' }) {
  const home = role === 'BUYER' ? '/buyer/home' : '/realtor/today';
  const label = role === 'BUYER' ? 'Buyer Home' : 'Realtor Today';
  useEffect(() => { document.title = 'Messages | TrueNorth'; }, []);
  return <div className="portal portal-messages">
    <header className="buyer-chrome portal-messages-nav">
      <PortalBrand to={home} />
      <Link to={home}>Back to {label}</Link>
      <Link className="buyer-account" to="/account">Account</Link>
    </header>
    <main className="portal-messages-main"><Messaging accessToken={accessToken} role={role} /></main>
  </div>;
}
