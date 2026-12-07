import { Link } from 'react-router-dom';

export function Brand() {
  return (
    <Link to="/" className="brand" aria-label="TurnNorth home">
      <span className="brand-mark" aria-hidden="true">✦</span>
      <span>TurnNorth<span className="brand-period">.</span></span>
    </Link>
  );
}
