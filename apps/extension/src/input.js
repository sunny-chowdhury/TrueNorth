export function normalizeListingUrl(input) {
  const value = input.trim();
  if (/[\\\u0000-\u0020\u007f]/.test(value)) return undefined;
  let url;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || !['zillow.com', 'www.zillow.com'].includes(url.hostname) || url.username || url.password || url.port) return undefined;
  const match = /^\/homedetails\/(?:[^/]+\/)?([1-9]\d{0,19})_zpid\/?$/.exec(url.pathname);
  if (!match) return undefined;
  url.search = '';
  url.hash = '';
  return { url: url.href, propertyId: match[1] };
}
