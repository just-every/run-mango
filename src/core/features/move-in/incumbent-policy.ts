import {z} from 'zod';
export const attestationVersion='mailchimp-incumbent.v1';
/** The version of the statements a source is asked about: one for each kind of file, one for an account export. */
export const plainPreset = 'csv-subscribed';
export const plainVersion = 'csv-owner.v1';
export const wordingVersion=(preset?:string)=>preset===plainPreset?plainVersion:preset?`${preset}-incumbent.v1`:attestationVersion;
export const attestationKeys=['brand','category','frequency','jurisdiction','wording','notPurchased'] as const;
export type AttestationKey=typeof attestationKeys[number];
const answer=z.enum(['','yes','no','not-sure']);
export const attestationInputSchema=z.object({nonce:z.string().uuid(),sourceKey:z.string().min(1).max(1000),typedSource:z.string().max(1000),
  requireConfirmation:z.boolean().optional(),
  exportCreatedAt:z.string().datetime({offset:true}).optional(),answers:z.object({brand:answer,category:answer,frequency:answer,jurisdiction:answer,wording:answer,notPurchased:answer}).strict()}).strict();
export const attestationsSchema=z.array(attestationInputSchema).max(10).refine(rows=>new Set(rows.map(row=>row.sourceKey)).size===rows.length,'Each source needs one attestation.');
export type AttestationInput=z.infer<typeof attestationInputSchema>;
export type AttestationScope=Record<'brandOrLegalSender'|'messageCategory'|'frequencyDisclosure'|'destinationJurisdiction'|'consentText'|'consentVersion',string>;
/** What the same person answered the last time a list came in, with the statements as they read then. */
export type LastAnswers={at:number;sourceName:string;statements:Record<AttestationKey,string>;answers:AttestationInput['answers'];scope:AttestationScope};
export function attestationWording(scope:AttestationScope,holder='Mailchimp',plain=false,requireConfirmation=false) {
  return {
    brand:`This audience was collected by ${scope.brandOrLegalSender||'the brand or legal sender named above'}.`,
    category:`The source consent covered ${scope.messageCategory||'the message category named above'}.`,
    frequency:`The disclosed frequency was ${scope.frequencyDisclosure||'the frequency named above'}.`,
    jurisdiction:`The consent covered destinations in ${scope.destinationJurisdiction||'the jurisdiction named above'}.`,
    wording:plain
      ? `The email opt-ins marked in this file were explicit. ${requireConfirmation ? 'I require a separate confirmation record.' : 'I accept recorded opt-ins without a separate confirmation.'} The original wording (${scope.consentVersion || 'version required'}) was “${scope.consentText || 'enter the original text above'}”.`
      :scope.consentText?`The original consent wording was: ${scope.consentText}`:`The original consent wording is held by ${holder} and is not available.`,
    notPurchased:'This list was not purchased, rented or scraped.',
  };
}
export function sourceOf(path:string) {
  const parts=path.split('/');parts.pop();const key=parts.join('/')||'Mailchimp audience';
  return {key,name:parts.at(-1)||'Mailchimp audience'};
}
export type IncumbentFile={id:string;sourceIdentifier:string;sourceKey:string;sourceName:string;accepted:boolean;reason?:string;exportCreatedAt?:number;requireConfirmation?:boolean};

const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const regionCode = /^[A-Z]{2}$/;

function countryName(country: string) {
  return regionCode.test(country) ? regions.of(country)?.toUpperCase() ?? country : country;
}

export function attestedCountryMatches(country: string, scope: string) {
  const source = countryName(country.trim().toUpperCase());
  return scope.toUpperCase().split(/[,;]/).some(entry => {
    const jurisdiction = entry.trim();
    const codes = jurisdiction.split(/\s+/);
    return codes.every(code => regionCode.test(code))
      ? codes.some(code => countryName(code) === source)
      : jurisdiction === source;
  });
}
