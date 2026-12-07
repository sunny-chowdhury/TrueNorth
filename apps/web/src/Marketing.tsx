import { useEffect, useState } from 'react';
import { CalendarDays, ChevronRight, Compass, FileCheck2, House, Image, Layers3, ListChecks, Mail, Menu, MessageCircle, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Brand } from './Brand';
import { authEnabled } from './session';

const photos = import.meta.glob<string>('./assets/photos/*.webp', { eager: true, query: '?url', import: 'default' });

const navigation = [
  ['For Realtors', '#realtors'],
  ['For buyers', '#buyers'],
  ['How it works', '#how-it-works'],
] as const;

const realtorFeatures = [
  { title: 'Today', description: 'See the messages, tour requests, and deadlines that need your attention.', icon: ListChecks },
  { title: 'Pipeline', description: 'See every buyer’s stage and upcoming dates at a glance.', icon: Layers3 },
  { title: 'Client workspace', description: 'Keep each buyer’s homes, preferences, documents, and messages together.', icon: House },
];

const steps = [
  { title: 'Invite your buyer', description: 'Give them a place to get ready and tell you what they’re looking for.', icon: Mail },
  { title: 'Share homes worth seeing', description: 'Send your picks, see which homes they love, and decide what to tour together.', icon: House },
  { title: 'Keep the deal moving', description: 'Track documents, key dates, and the next step together.', icon: FileCheck2 },
];

export function PhotoSlot({ asset, position }: { asset: 'hero' | 'buyer' | 'signin'; position: string }) {
  const url = photos[`./assets/photos/${asset}.webp`];
  return (
    <div className={`photo photo--${asset}`} aria-hidden="true">
      {url ? (
        <img
          src={url}
          alt=""
          decoding="async"
          fetchPriority={asset === 'hero' ? 'high' : undefined}
          loading={asset === 'hero' ? 'eager' : 'lazy'}
        />
      ) : <span className="photo-label"><Image size={16} /> {position} photo</span>}
    </div>
  );
}

export function Marketing() {
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { document.title = 'TurnNorth — A clearer path home'; }, []);

  return (
    <div className="marketing">
      <a className="skip-link" href="#content">Skip to content</a>
      <header className="site-header">
        <div className="site-nav wrap">
          <Brand />
          <nav aria-label="Main navigation" className={`nav-links${menuOpen ? ' nav-links--open' : ''}`} id="site-links">
            {navigation.map(([label, href]) => <a key={href} href={href} onClick={() => setMenuOpen(false)}>{label}</a>)}
            <Link className="mobile-signin" to="/login">Sign in</Link>
          </nav>
          <Link className="button button-outline nav-signin" to="/login">Sign in</Link>
          <button className="menu-toggle" type="button" aria-label={menuOpen ? 'Close menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls="site-links" onClick={() => setMenuOpen(!menuOpen)}>
            {menuOpen ? <X size={24} /> : <Menu size={24} />}
          </button>
        </div>
      </header>
      <main id="content">
        <section className="hero wrap" aria-labelledby="hero-title">
          <div className="hero-copy">
            <p className="eyebrow"><span className="eyebrow-line" /> The homebuying workspace</p>
            <h1 id="hero-title">Keep every buyer moving <em>toward home.</em></h1>
            <p className="lede">Give buyers one place to review the homes you send and see what comes next. Start your day knowing which clients need your attention.</p>
            <div className="actions">
              <Link className="button button-primary" to="/login/realtor">Realtor sign-in</Link>
              <a className="button button-outline" href="#buyers">I’m a buyer</a>
            </div>
          </div>
          <div className="hero-visual">
            <PhotoSlot asset="hero" position="Hero" />
            <div className="hero-compass" aria-hidden="true"><Compass size={33} strokeWidth={1.1} /></div>
            <div className="journey-preview">
              <div className="journey-preview-top">
                <span className="journey-icon"><House size={20} /></span>
                <div><p>Example buyer journey</p><strong>Search &amp; Tour</strong></div>
                <span className="journey-count">Step 3 of 7</span>
              </div>
              <div className="journey-bars" aria-hidden="true">{Array.from({ length: 7 }, (_, index) => <span key={index} className={index === 2 ? 'current' : index < 2 ? 'complete' : ''} />)}</div>
              <p className="journey-next"><span>Up next</span> Review homes from your Realtor <ChevronRight size={15} aria-hidden="true" /></p>
            </div>
          </div>
        </section>
        <div className="preview-band"><div className="wrap"><span className="small-star" aria-hidden="true">✦</span><p>TurnNorth is in preview. {authEnabled ? 'Explore the product vision and try Google sign-in.' : 'Explore what’s coming for Realtors and buyers.'}</p></div></div>
        <section id="realtors" className="realtors section wrap" aria-labelledby="realtor-title">
          <div className="section-intro">
            <div><p className="eyebrow">For Realtors</p><h2 id="realtor-title">Know who needs you today.</h2></div>
            <p>Start with the clients who need a reply, a decision, or a reminder. Pick up where you left off when you open their workspace.</p>
          </div>
          <div className="feature-grid">
            {realtorFeatures.map(({ title, description, icon: Icon }) => (
              <article className="feature" key={title}>
                <span className="feature-icon"><Icon size={23} strokeWidth={1.6} aria-hidden="true" /></span>
                <h3>{title}</h3><p>{description}</p>
              </article>
            ))}
          </div>
        </section>
        <section id="buyers" className="buyers section" aria-labelledby="buyer-title">
          <div className="wrap buyer-grid">
            <div className="buyer-visual"><PhotoSlot asset="buyer" position="Buyer story" /><span className="buyer-visual-icon" aria-hidden="true"><House size={27} strokeWidth={1.3} /></span></div>
            <div className="buyer-copy">
              <p className="eyebrow">For buyers</p>
              <h2 id="buyer-title">See where you are. <em>Know what comes next.</em></h2>
              <p>Follow your journey from getting ready to getting the keys, with your Realtor alongside you.</p>
              <ul className="buyer-list">
                <li><House size={17} aria-hidden="true" /> Review homes picked for you.</li>
                <li><CalendarDays size={17} aria-hidden="true" /> See what you’ll need to sign and when.</li>
                <li><MessageCircle size={17} aria-hidden="true" /> Keep the conversation in one place.</li>
              </ul>
              <Link className="button button-primary" to="/login/buyer">Buyer sign-in</Link>
            </div>
          </div>
        </section>
        <section id="how-it-works" className="section wrap how" aria-labelledby="how-title">
          <p className="eyebrow">How it works</p><h2 id="how-title">From the first invite to the keys.</h2>
          <ol className="steps">
            {steps.map(({ title, description, icon: Icon }) => <li key={title}><span className="step-icon"><Icon size={21} strokeWidth={1.7} aria-hidden="true" /></span><h3>{title}</h3><p>{description}</p></li>)}
          </ol>
        </section>
        <section className="closing" aria-labelledby="closing-title">
          <div className="wrap closing-inner"><div><h2 id="closing-title">Give your next buyer a clear path home.</h2></div><Link className="button button-light" to="/login/realtor">Realtor sign-in</Link></div>
        </section>
      </main>
      <footer className="site-footer wrap">
        <Brand /><p>From search to close.</p><Link to="/login">Sign in</Link>
      </footer>
    </div>
  );
}
