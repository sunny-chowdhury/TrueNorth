import { Link } from 'react-router-dom';
import wordmark from './assets/brand/turnnorth-wordmark.webp';

export function Wordmark() {
  return <span className="turnnorth-wordmark" style={{ maskImage: `url("${wordmark}")` }} aria-hidden="true" />;
}

export function Brand() {
  return (
    <Link to="/" className="brand" aria-label="TurnNorth home">
      <Wordmark />
    </Link>
  );
}
