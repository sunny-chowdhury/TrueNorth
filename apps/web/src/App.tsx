import { useQuery } from '@tanstack/react-query';
import type { HealthResponse } from '@truenorth/shared';
import { Route, Routes } from 'react-router-dom';

// SPA shell. Role routing (/buyer, /realtor, /admin) and Google sign-in land with M0 auth.
function Home() {
  const health = useQuery({
    queryKey: ['health'],
    queryFn: async (): Promise<HealthResponse> => {
      const res = await fetch('/api/v1/health');
      if (!res.ok) throw new Error(`API returned ${res.status}`);
      return res.json();
    },
  });

  return (
    <main className="shell">
      <h1>True North</h1>
      <p className="tag">From first search to closing day.</p>
      <section className="status" aria-live="polite">
        <span>API</span>
        {health.isPending && <strong>checking…</strong>}
        {health.isError && <strong className="bad">unreachable</strong>}
        {health.data && (
          <strong className="ok">
            {health.data.status} · {health.data.env} · {health.data.version.slice(0, 7)}
          </strong>
        )}
      </section>
      <p className="meta">Web build {import.meta.env.VITE_APP_VERSION?.slice(0, 7) ?? 'local'}</p>
    </main>
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="*" element={<Home />} />
    </Routes>
  );
}
