import { boundedJson } from './adapters/bounded-read';

const dnsResolver = 'https://cloudflare-dns.com/dns-query';

function publicAddress(address: string, type: number) {
  if (type === 28) {
    // Require global unicast. Exclude transition, documentation and special-purpose blocks.
    return /^[23][a-f0-9]{3}:/i.test(address)
      && !/^(2001:[0-9a-f]{0,2}:|2001:db8:|2002:|3fff:)/i.test(address);
  }
  const bytes = address.split('.').map(Number);
  if (bytes.length !== 4 || bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) return false;
  const [a,b,c] = bytes;
  return a>0 && a<224 && !(
    a===10 || a===127 || (a===100 && b>=64 && b<=127) || (a===169 && b===254)
    || (a===172 && b>=16 && b<=31) || (a===192 && [0,168].includes(b))
    || (a===198 && [18,19].includes(b)) || (a===198 && b===51 && c===100)
    || (a===203 && b===0 && c===113)
  );
}

export async function readPartnerReport(url: URL, headers: HeadersInit) {
  const signal = AbortSignal.timeout(5000);
  if (url.protocol === 'https:') {
    const families = await Promise.all(['A','AAAA'].map(async family => {
      const query = new URL(dnsResolver);
      query.searchParams.set('name',url.hostname);
      query.searchParams.set('type',family);
      const response = await boundedJson(query.href,{Accept:'application/dns-json'},{signal}) as {
        Status?: number; Answer?: Array<{type:number;data:string}>;
      };
      if (response.Status !== 0) throw new Error('Partner DNS lookup failed.');
      return (response.Answer ?? []).filter(answer => answer.type === 1 || answer.type === 28);
    }));
    const addresses = families.flat();
    if (!addresses.length || addresses.some(({type,data}) => !publicAddress(data,type))) {
      throw new Error('Partner origin must resolve to public addresses.');
    }
  }
  // The caller has already validated an owner-configured, exact origin.
  // boundedJson refuses redirects and sends no cookies or subscriber information.
  return boundedJson(url.href,headers,{maxBytes:1024,signal});
}
