import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';

const source = new URL('../src/', import.meta.url);
const dist = new URL('../dist/', import.meta.url);
const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const developmentKey = (await readFile(new URL('./development-public-key.txt', import.meta.url), 'utf8')).trim();
const api = new URL(process.env.EXTENSION_API_ORIGIN ?? 'https://d3291i4f4cvj53.cloudfront.net');
const cognitoDomain = process.env.EXTENSION_COGNITO_DOMAIN ?? '';
const clientId = process.env.EXTENSION_COGNITO_CLIENT_ID ?? '';
const localApi = api.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(api.hostname);
if ((!localApi && api.protocol !== 'https:') || api.username || api.password || api.pathname !== '/' || api.search || api.hash) {
  throw new Error('EXTENSION_API_ORIGIN must be an HTTPS origin or a loopback HTTP origin');
}
if (Boolean(cognitoDomain) !== Boolean(clientId) || (cognitoDomain && !/^[a-z0-9.-]+\.amazoncognito\.com$/.test(cognitoDomain))) {
  throw new Error('Set both the Cognito Hosted UI hostname and the public client ID');
}
if (clientId && !/^[a-z0-9]+$/i.test(clientId)) throw new Error('Invalid public client ID');

const manifest = {
  manifest_version: 3,
  key: developmentKey,
  name: 'TurnNorth for Realtors',
  version: pkg.version,
  description: 'Send a Zillow listing to a paired TurnNorth Buyer.',
  minimum_chrome_version: '116',
  action: { default_title: 'Open TurnNorth listing capture' },
  background: { service_worker: 'background.js' },
  permissions: ['identity', 'storage'],
  // Chrome match patterns ignore ports. Runtime fetches use the exact configured API origin.
  host_permissions: [`${api.protocol}//${api.hostname}/*`, ...(cognitoDomain ? [`https://${cognitoDomain}/*`] : [])],
};

await mkdir(dist, { recursive: true });
await cp(source, dist, { recursive: true });
await writeFile(new URL('manifest.json', dist), JSON.stringify(manifest, null, 2) + '\n');
await writeFile(new URL('config.js', dist), `export const config = ${JSON.stringify({ apiOrigin: api.origin, cognitoDomain, clientId }, null, 2)};\n`);
