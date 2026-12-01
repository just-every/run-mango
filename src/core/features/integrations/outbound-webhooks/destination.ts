const hostname = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const privateSuffix = /\.(?:localhost|local|internal|home|lan|onion|arpa)$/;

export function webhookDestination(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash
      && hostname.test(url.hostname) && !privateSuffix.test(url.hostname)) return url;
  } catch {
    return undefined;
  }
}

function publicAddress(type: number, value: string) {
  if (type === 28) {
    // Require global unicast and exclude special-purpose and documentation ranges.
    const address = value.toLowerCase();
    return /^[23][a-f0-9]{3}:/.test(address) && !/^(?:2001:[0-1]?[a-f0-9]{0,2}:|2002:|2001:db8:|3fff:)/.test(address);
  }
  const octets = value.split('.').map(Number);
  if (octets.length !== 4 || octets.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = octets;
  return a > 0 && a < 224 && a !== 10 && a !== 127 && !(a === 100 && b >= 64 && b <= 127)
    && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && (b === 0 || b === 168)) && !(a === 198 && (b === 18 || b === 19));
}

export async function publicWebhookHost(host: string) {
  const addresses = await Promise.all([1, 28].map(async type => {
    const query = new URLSearchParams({name: host, type: type === 1 ? 'A' : 'AAAA'});
    const response = await fetch('https://cloudflare-dns.com/dns-query?' + query, {
      headers: {Accept: 'application/dns-json'},
      redirect: 'manual',
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('DNS lookup failed');
    }
    const data = await response.json() as {Status: number; Answer?: {type: number; data: string}[]};
    if (data.Status !== 0 && data.Status !== 3) throw new Error('DNS lookup failed');
    return (data.Answer ?? []).filter(answer => answer.type === type);
  }));
  const resolved = addresses.flat();
  return resolved.length > 0 && resolved.every(answer => publicAddress(answer.type, answer.data));
}
