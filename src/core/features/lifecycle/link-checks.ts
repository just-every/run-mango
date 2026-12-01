import {liveCatalogValues} from '@/core/features/campaigns/catalog-values';
import {catalogBlocks,insertCatalogHtml,catalogTextValues,type CatalogRenderings} from '@/core/features/campaigns/catalog-blocks';
import { textLinkDestinations } from '@/core/features/campaigns/message-links';
import { demoLinkOrigin } from '@/core/features/bootstrap/demo-links';
import { inspectEmailHtml } from '@/core/features/campaigns/email-html-policy';
import {messageDestinationInspector,type InspectDestination} from '@/core/features/campaigns/destination-inspection';
import type { LinkInspection } from '@/core/shared/platform';
import type { LifecyclePlatform } from './types';

export type LinkCheckInput = {
  revision: {emailBody: string; emailText: string; smsBody: string};
  links: ReadonlyArray<{destinationUrl: string}>;
};

export function blockedLinkHosts(destinations: Array<{destination: string; inspection: LinkInspection}>) {
  const hosts = new Map<string, Set<string>>();
  for (const {destination, inspection} of destinations) if (!inspection.ok && inspection.blockedHost) {
    const links = hosts.get(inspection.blockedHost) ?? new Set<string>();
    links.add(destination);
    hosts.set(inspection.blockedHost, links);
  }
  return [...hosts].map(([host, links]) => ({host, links: [...links]}));
}

/** Review, approval and test-send inspect the same transmitted destinations. */
export async function inspectRevisionLinks(snapshot: LinkCheckInput, platform: LifecyclePlatform, options:{inspect?:InspectDestination;catalog?:CatalogRenderings}={}) {
  const inspectDestination=options.inspect??await messageDestinationInspector(platform);
  const demoOrigin = demoLinkOrigin(platform.config);
  let revision=snapshot.revision;
  if(catalogBlocks(revision.emailBody).length){
    try{
      const values=options.catalog??await liveCatalogValues(platform,revision.emailBody,new Date(),inspectDestination);
      revision={...revision,emailBody:insertCatalogHtml(revision.emailBody,values),emailText:catalogTextValues(revision.emailText,values)};
      const issues=inspectEmailHtml(revision.emailBody,undefined,demoOrigin).issues;
      if(issues.length)return [{destination:'Catalog presentation',inspection:{ok:false,detail:issues.join(' ')}}];
    }catch{return [{destination:'Catalog products',inspection:{ok:false,detail:'The catalog values could not be read.'}}];}
  }
  const destinations = new Set(snapshot.links.map(link => link.destinationUrl));
  for (const destination of inspectEmailHtml(revision.emailBody, undefined, demoOrigin).destinations) destinations.add(destination);
  const authored = `${revision.emailBody}\n${revision.emailText}\n${revision.smsBody}`;
  for (const destination of textLinkDestinations(authored)) destinations.add(destination);
  return Promise.all([...destinations].map(async destination => ({destination,inspection:await inspectDestination(destination)})));
}
