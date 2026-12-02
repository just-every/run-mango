import {demoLinkOrigin} from '@/core/features/bootstrap/demo-links';
import {inspectOwnMedia,ownMediaName} from '@/core/features/campaign-assets/own-media';
import {loadLinkHosts} from '@/core/features/settings/link-hosts';
import type {LinkInspection,Platform} from '@/core/shared/platform';
import {contactLink,safeEmailLink} from './contact-links';

export type InspectDestination=(destination:string)=>Promise<LinkInspection>;

export async function messageDestinationInspector(platform:Platform):Promise<InspectDestination> {
  await loadLinkHosts(platform);
  const demoOrigin=demoLinkOrigin(platform.config);
  const inspections=new Map<string,Promise<LinkInspection>>();

  async function inspect(destination:string):Promise<LinkInspection> {
    if(contactLink(destination))return {ok:true,detail:'Validated contact link; no host or network inspection required.'};
    const ownMedia=ownMediaName(destination,platform.config.publicBaseUrl);
    if(ownMedia)return inspectOwnMedia(platform.database.$client,platform.blobs,ownMedia);
    // A demo serves its own pages and sends nothing.
    if(safeEmailLink(destination,false,demoOrigin)&&new URL(destination).origin===demoOrigin)return {ok:true,detail:'A page of this demo; no network inspection required.'};
    return platform.linkInspector.inspect(destination);
  }

  return destination=>{
    let pending=inspections.get(destination);
    if(!pending){pending=inspect(destination);inspections.set(destination,pending);}
    return pending;
  };
}
