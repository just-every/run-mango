import { timestamp } from './import-time';
export { timestamp } from './import-time';
import type {SourceExtras} from '../move-in/source-api';
import {csvSourceRow,sourcePresets} from '../move-in/csv-sources';
import type {PlannedAttestation} from '../move-in/incumbent-attestation';
import {attestedCountryMatches,plainPreset,type IncumbentFile} from '../move-in/incumbent-policy';
import { plainPermission, plainStatus, plainStatuses } from './plain-email';
import {klaviyoListPreset} from '../move-in/klaviyo-list';
import { csvRowError, csvRows, parseCsv } from './csv';
import { brevoColumnCanMap, campaignStatusKeys, isBrevoPreset, readBrevoCsv } from '../move-in/brevo-contacts';
import { isListExport } from '../move-in/kit-contacts';
import { exportTimeAhead, exportTimeMissing } from '../move-in/owner-word';
import { canonicalEmail, canonicalPhone } from './identity';
import { writtenAddress } from './import-address';
import { presetStatuses, type ImportInput, type AudienceSnapshot } from './import-types';
import { exportedPropertyColumns, resolveHeaderMapping, isStatusHeader, isSmsStatusHeader } from './import-mapping';
import { maxContactImportRows } from './import-limits';
import { optOutLedger, optOutStatus, type OptOutLine } from './import-opt-out-lines';
import { isSelectionCsv, selectionPropertyEncoding } from './selection-csv';
import { gateConsent } from './agent-import/consent-gate';
import { wordOf, type Listed } from './listed-elsewhere';

export type NormalizedImportRow = {
  file: string; row: number; email: string; phone: string; smsStatus: string; displayName: string; status: string; reason?: string; skipped?: string; warnings: string[];
  values: Record<string, string>; propertyColumns?:Record<string,string>; ledger?: AudienceSnapshot;
  sourceExtras?:SourceExtras;
  sourceAttestation?:PlannedAttestation;
  emailEvidence?: 'confirmed' | 'owner-attested' | 'kept';
  /** Subscribed in Mango now, and no longer once this import is applied, though the person did not opt out. */
  stopsMail?:boolean;
  incumbent?: {id:string;evidenceAt:number;timeQuality:string;source:string;facts:Record<string,string>};
  /** The channels the source itself says this person unsubscribed from, also when a stricter block decides the status. */
  optedOut?: Array<'email'|'sms'>;
  /** The original name stays in source observations when duplicates supply a fuller name. */
  sourceDisplayName?: string;
  /** A contact another import still attributes: only this row's opt-out or suppression is applied to it.
   * contactId is null while an unfinished import has planned the contact but not written it. */
  held?: { contactId: string | null; reason: string };
  /** They left, and this file calls them subscribed. */
  listed?: Listed;
  /** Recorded on a contact this import may not change: what the file said about somebody who left. */
  noted?: { contactId: string; method: string };
  /** An opt-out-only ledger line: written outside the undo plan when the import starts. */
  optOuts?: OptOutLine;
  /** This row asks for a subscription that only the owner's answers can give. */
  asksConsent?: true;
  /** And the owner has not confirmed it: on these channels the row neither subscribes nor lowers anyone. */
  unconfirmed?: { email: boolean; sms: boolean };
};
/** affirmed: set for files an agent sent, and names those whose consent the owner has confirmed. */
export function normalizeImport(input: ImportInput, incumbentSources:Record<string,IncumbentFile> = {}, affirmed?: ReadonlySet<string>) {
  if (!Array.isArray(input.files) || !input.files.length || input.files.length > 10) throw new Error('Choose between one and ten CSV files.');
  if(new Set(input.files.map(file=>file.name)).size!==input.files.length)throw new Error('Choose distinct filenames for each CSV export.');
  const rows: NormalizedImportRow[] = []; const columns: Array<{name:string;headers:string[];mapping:Record<string,string>}> = [];
  if (input.files.reduce((sum, file) => sum + new TextEncoder().encode(file.csv).length, 0) > 10_000_000) throw new Error('Audience import is limited to 10 MB.');
  for (const file of input.files) {
    if (!Object.hasOwn(presetStatuses,file.preset)) throw new Error(`Unknown CSV preset: ${file.preset}`);
    const brevo = isBrevoPreset(file.preset) ? readBrevoCsv(file.csv) : undefined;
    const headers = brevo?.headers ?? csvRows(file.csv)[0] ?? [];
    const isKlaviyoList = file.preset === klaviyoListPreset;
    const mapping = file.preset === 'mango' ? {} : resolveHeaderMapping(headers, file.mapping, file.preset);
    const plain = file.preset === plainPreset;
    const generic = plain || keepsOff.has(file.preset);
    const reused = plain && mapping.occurred_at && mapping.occurred_at === mapping.confirmed_at;
    if (brevo) {
      for (const field of Object.keys(mapping)) if (!brevoColumnCanMap(field)) delete mapping[field];
      mapping.email = headers.find(header => header.trim().toLowerCase() === 'email')!;
    }
    const propertyHeaders = exportedPropertyColumns(headers);
    const mangoEncoding = headers.some(header => header.trim().toLowerCase() === '__mango_csv_encoding');
    const selection = isSelectionCsv(headers);
    if (selection && file.preset !== 'csv-non-subscribed') {
      throw new Error('Choose CSV: non-subscribed for a selected contacts export. To restore a Mango consent ledger, use Export audience.');
    }
    const mapped = new Set(Object.values(mapping).map(header => header.trim().toLowerCase()));
    const reportedColumns = new Set<string>();
    const skippedProperties = Object.values(propertyHeaders).filter(header => !mapped.has(header.trim().toLowerCase()));
    columns.push({name:file.name,headers,mapping});
    for (const [index, original] of (brevo?.rows ?? parseCsv(file.csv, !isKlaviyoList)).entries()) {
      const values = brevo ? {} : { ...original };
      const rawStatusFields = brevo ? [] : Object.entries(original);
      for (const [field, header] of Object.entries(mapping)) if(!field.startsWith('property:')||header)values[field] = original[header.trim().toLowerCase()] ?? '';
      let sourceRow:ReturnType<typeof csvSourceRow>|undefined;
      const propertyColumns=Object.fromEntries(Object.entries(mapping).filter(([key,header])=>key.startsWith('property:')&&header).map(([key,header])=>[key.slice(9),header]));
      const row: NormalizedImportRow = {file:file.name,row:index+2,email:'',phone:'',smsStatus:'non-subscribed',displayName:'',status:file.preset==='mango'?(values.email_status || 'non-subscribed'):presetStatuses[file.preset],warnings:[],values,...(Object.keys(propertyColumns).length?{propertyColumns}:{})};
      try {
        const parseError = original[csvRowError];
        if (parseError) throw new Error(parseError);
        if (reused) {
          values.confirmed_at = '';
          values.confirmation_ip = '';
          row.warnings.push('The opt-in column cannot also prove confirmation. Map a separate confirmation column or leave Confirmed At unmapped.');
        }
        if (file.preset !== 'mango' && original.ledger_json && mangoEncoding) {
          throw new Error('Choose the Mango audience export preset to retain the consent ledger and restrictions.');
        }
        if (file.preset !== 'mango' && !selection) {
          for (const header of skippedProperties) if (original[header.trim().toLowerCase()]) {
            row.warnings.push(`Column "${header}" is not mapped and will be skipped.`);
          }
        }
        if (selection) {
          for (const [header, value] of Object.entries(original)) {
            if (value && header !== selectionPropertyEncoding && !mapped.has(header) && !reportedColumns.has(header)) {
              reportedColumns.add(header);
              row.warnings.push(header === 'contact id'
                ? 'Contact ID is not imported. Mango matches by email or phone and assigns local IDs to new contacts.'
                : `Column "${header}" is not mapped.`);
            }
          }
          if (original.phone?.includes(';')) throw new Error('Phone contains multiple identities. Use Export audience for the consent-ledger import.');
          for (const header of ['email marketing status', 'sms marketing status']) {
            if (['pending', 'subscribed'].includes(original[header])) {
              row.warnings.push(`Column "${header}" carries no original consent evidence. This import cannot restore that subscription status.`);
            }
          }
          if (headers.includes(selectionPropertyEncoding) && original[selectionPropertyEncoding] !== '1') {
            throw new Error('Unrecognized selected-contact property encoding.');
          }
          values[selectionPropertyEncoding] = original[selectionPropertyEncoding] ?? '';
        } else {
          delete values[selectionPropertyEncoding];
        }
        // An opt-out whose address no contact holds carries only its portable identity (import-opt-out-lines).
        if (Object.hasOwn(sourcePresets, file.preset)) {
          sourceRow = csvSourceRow(file.preset, original, values);
          Object.assign(values, sourceRow.values);
          row.status = sourceRow.status;
          row.warnings.push(...sourceRow.warnings);
          if (sourceRow.unknown) row.warnings.push(isKlaviyoList
            ? 'Unknown source subscription state; no consent inferred.'
            : 'Unknown source subscription state; kept non-subscribed.');
        }
        const optOuts = file.preset === 'mango' && values.ledger_json ? optOutLedger(JSON.parse(values.ledger_json)) : undefined;
        if (optOuts) { row.optOuts = optOuts; row.status = optOutStatus(optOuts); values.source_status = row.status; }
        else {
          if(file.preset==='mango' && values.ledger_json)row.ledger=JSON.parse(values.ledger_json);
          // A ledger names its own address, so that one stays exactly as Mango wrote it.
          row.email = canonicalEmail(row.ledger ? values.email : writtenAddress(values.email)) ?? '';
          // A list export's phone field is whatever people typed. One that is not E.164 stays a profile field.
          const typedPhone = isListExport(file.preset) && !/^\s*\+[1-9]\d{7,14}\s*$/.test(values.phone ?? '');
          if (typedPhone && /^\s*\+/.test(values.phone ?? '')) row.warnings.push('This phone number could not be read as an international number; it stays a profile field only.');
          row.phone = typedPhone ? '' : canonicalPhone(values.phone) ?? '';
          if (selection && ((values.email && !row.email) || (values.phone && !row.phone))) {
            throw new Error('The selected contact has an invalid email or E.164 phone number.');
          }
          if (!row.email && !row.phone && !row.ledger?.tables.contact_phones?.length) throw new Error('An email address or E.164 phone number is required.');
          if (sourceRow && 'smsStatus' in sourceRow && sourceRow.smsStatus) row.smsStatus = sourceRow.smsStatus;
          else {
            const smsState = (raw: string) => {
              const status = raw.trim().toLowerCase().replace(/[_\s]+/g, '-');
              return statusAliases[status] ?? status;
            };
            row.smsStatus = smsState(values.sms_status || 'non-subscribed');
            if (!Object.hasOwn(restrictiveRank, row.smsStatus)) throw new Error('Unknown source SMS status.');
            // Explicit mapping cannot conceal another SMS column's restriction.
            for (const [header, raw] of rawStatusFields) {
              if (!raw || !isSmsStatusHeader(header)) continue;
              const status = smsState(raw);
              if (!Object.hasOwn(restrictiveRank, status)) throw new Error('Unknown source SMS status.');
              if (restrictiveRank[status] > restrictiveRank[row.smsStatus]) row.smsStatus = status;
            }
          }
          // The report has no consent evidence. Restrictive statuses still apply.
          if (selection && restrictiveRank[row.smsStatus] < restrictiveRank['non-subscribed']) row.smsStatus = 'non-subscribed';
          if (row.phone && row.smsStatus === 'subscribed' && file.preset !== 'mango') {
            const required = ['sms_brand','sms_program','sms_category','sms_frequency','sms_jurisdiction','sms_consent_text','sms_consent_version','sms_capture_method','sms_capture_source'];
            const occurred = timestamp(values.sms_occurred_at), confirmed = timestamp(values.sms_confirmed_at);
            if (!occurred || !confirmed || required.some(key => !values[key]?.trim())) {
              row.smsStatus = 'non-subscribed'; row.warnings.push('SMS requires independent original scope, programme, capture source and confirmed consent; email consent does not apply.');
            } else if (confirmed < occurred || occurred > Date.now() || confirmed > Date.now()) throw new Error('Invalid original SMS consent chronology.');
          }
          if(values.sms_location_recorded_at)timestamp(values.sms_location_recorded_at);
          if(values.sms_time_zone)new Intl.DateTimeFormat('en', {timeZone:values.sms_time_zone});
          // A row with no name leaves the contact's name as it is (import-snapshot).
          row.displayName = values.display_name || [values.first_name,values.last_name].filter(Boolean).join(' ');
          const permission = generic ? plainStatuses(original, mapping) : undefined;
          const sourceStatuses = permission?.statuses ?? [values.email_status, values.status,
            ...Object.entries(original).filter(([header]) => isStatusHeader(header)).map(([, value]) => value),
          ].filter(Boolean).map(value => value.trim().toLowerCase().replace(/[_\s]+/g, '-'));
          // A mapping never hides another source column's opt-out or suppression.
          const restrictions = file.preset === 'mango' ? [] : columnRestrictions(original, values.status, generic);
          for (const rawStatus of sourceRow?[]:sourceStatuses) {
            const mapped = (generic && plainStatus(rawStatus) || statusAliases[rawStatus]) ?? rawStatus;
            if (!Object.hasOwn(restrictiveRank, mapped)) {
              if (plain && (restrictions.length || sourceStatuses.some(value =>
                ['non-subscribed','unsubscribed','suppressed'].includes(plainStatus(value) ?? statusAliases[value] ?? value)))) continue;
              // A file of people to keep off keeps them off, whatever word its own status column still holds, such as a tool's "active".
              if (!keepsOff.has(file.preset)) throw new Error(`Unknown source email status: ${rawStatus}`);
              const kept = `Status "${rawStatus}" is not one Mango knows; the row keeps the file's own state, ${presetStatuses[file.preset]}.`;
              if (!row.warnings.includes(kept)) row.warnings.push(kept);
              continue;
            }
            if (restrictiveRank[mapped] > restrictiveRank[row.status]) row.status = mapped;
          }
          values.source_status=sourceRow?.values.source_status??(sourceStatuses.join('; ') || (plain?'source-status-missing':file.preset.replace('csv-','')));
          // The file's own status is the person's word only where no status column says otherwise.
          const unsubscribed = restrictions.includes('unsubscribed') || sourceStatuses.includes('unsubscribed') || generic && sourceStatuses.some(value => plainStatus(value)==='unsubscribed')
            || row.status === 'unsubscribed' && (Boolean(sourceRow) || !sourceStatuses.length);
          for (const state of restrictions) if (restrictiveRank[state] > restrictiveRank[row.status]) row.status = state;
          if (file.preset !== 'mango') values.source_status = wordOf(values.source_status, row.status);
          if (unsubscribed || row.smsStatus === 'unsubscribed') row.optedOut = [...(unsubscribed ? ['email' as const] : []), ...(row.smsStatus === 'unsubscribed' ? ['sms' as const] : [])];
          if (plain && permission) plainPermission(row, original, permission, incumbentSources[file.name], input.consent, Boolean(affirmed));
          if (affirmed) gateConsent(row, file.preset, affirmed.has(file.name), input.consent);
          if (file.preset === 'mango') {
            if (!values.ledger_json) throw new Error('Mango exports require the lossless ledger_json column.');
            // An observation without a name carries no name key, as Mango reads it (import-read).
            for (const observation of row.ledger?.tables?.audience_import_observations ?? []) if (observation.source_display_name === null) delete observation.source_display_name;
          } else if (!plain && Object.hasOwn(incumbentSources,file.name)) {
            const source=incumbentSources[file.name];
            if(row.status==='subscribed')row.asksConsent=true;
            if(!source.accepted&&row.smsStatus==='subscribed'){row.smsStatus='non-subscribed';row.warnings.push(source.reason??'attestation-not-affirmed');}
            if(!source.accepted&&!['unsubscribed','suppressed'].includes(row.status)){row.status='non-subscribed';row.warnings.push(source.reason??'attestation-not-affirmed');}
            if(row.status==='subscribed') {
              let reason=source.accepted?undefined:source.reason;
              if(/^(abuse|postmaster)@/i.test(row.email))reason='reserved-role-mailbox';
              const country = (values.country ?? '').trim().toUpperCase();
              const scope = input.consent?.destinationJurisdiction ?? '';
              const listed = scope.toUpperCase().split(/[,;\s]+/).includes(country);
              const covered = (isKlaviyoList || brevo) ? attestedCountryMatches(country, scope) : listed || (isListExport(file.preset) && attestedCountryMatches(country, scope));
              if (country && !covered) reason = 'outside-attested-jurisdiction';
              const choices=[['CONFIRM_TIME',values.confirmed_at],['OPTIN_TIME',values.occurred_at],['LAST_CHANGED',values.last_changed]] as const;
              const selected=choices.find(([,value])=>Boolean(value?.trim()));
              const at=selected?timestamp(selected[1]):source.exportCreatedAt;
              if(!at)reason??=exportTimeMissing;
              if(at&&at>Date.now())reason=exportTimeAhead;
              if(reason){
                row.status='non-subscribed';row.warnings.push(reason);
                // An agent's file takes nobody off the list because its export time is missing or wrong.
                if(affirmed&&!selected&&(reason===exportTimeMissing||reason===exportTimeAhead))row.unconfirmed={email:true,sms:false};
              }
              else row.incumbent={id:source.id,evidenceAt:at!,timeQuality:selected?selected[0]:'time-unknown',source:`${source.sourceName}; attestation ${source.id}`,facts:{...Object.fromEntries(choices.map(([name,value])=>[name,value??''])),SOURCE_METHOD:values.capture_method??''}};
            }
          }
          if (selection) {
            const emailStatus = row.email ? row.status : 'non-subscribed';
            const smsStatus = row.phone ? row.smsStatus : 'non-subscribed';
            for (const [header, status] of [['email marketing status', emailStatus], ['sms marketing status', smsStatus]]) {
              const exported = original[header]?.trim().toLowerCase();
              if (exported && exported !== status) {
                row.warnings.push(`The selected CSV reports ${header} as ${exported}. The reviewed import uses ${status}. To transfer original consent evidence, use the full Mango audience export.`);
              }
            }
          }
        }
      } catch (error) { row.reason = error instanceof Error ? error.message : 'Invalid CSV row.'; }
      rows.push(row);
      if (rows.length > maxContactImportRows) throw new Error(`Audience import is limited to ${maxContactImportRows} rows per review.`);
    }
  }
  if (!rows.length) throw new Error('Choose at least one export containing contact rows.');
  return { rows, columns };
}
export const restrictiveRank: Record<string,number> = {subscribed:0,pending:1,'non-subscribed':2,unsubscribed:3,suppressed:4};

const keepsOff = new Set(['csv-unsubscribed', 'csv-cleaned', 'csv-non-subscribed']);
const statusAliases: Record<string, string> = {
  cleaned: 'suppressed', bounced: 'suppressed', 'hard-bounce': 'suppressed',
  complained: 'suppressed', blocked: 'suppressed', transactional: 'non-subscribed',
  confirmed: 'subscribed', unconfirmed: 'pending', 'pending-confirmation': 'pending',
};

const restrictionColumns: Record<string, string> = {
  unsubscribed: 'unsubscribed', unsubscribedat: 'unsubscribed', emailunsubscribed: 'unsubscribed', unsubtime: 'unsubscribed',
  bounced: 'suppressed', hardbounced: 'suppressed', suppressed: 'suppressed', issuppressed: 'suppressed', cleantime: 'suppressed',
};
const emailStatusColumns = new Set(['emailstatus', 'emailmarketingstatus', 'emailmarketing', 'marketingstatus',
  'subscriptionstatus', 'subscriptionstate', 'emailconsent', 'emailconsentstatus', ...campaignStatusKeys]);
const refusals = new Set(['false', 'f', '0', 'no', 'n', 'null', 'none', 'never', 'n/a', '-', '0000-00-00-00:00:00', '0000-00-00']);

/** Every restriction a row's own columns state: a status word, a flag or a time. It outranks the preset and
 * the mapping. A blank or unfamiliar value states nothing, and a column named only "status" may describe a
 * customer, so there only an unsubscribe or a block counts. */
const plainStops = new Set([
  'stop', 'stopped', 'requestedstop', 'optout', 'optedout', 'optoutat', 'optedoutat', 'emailoptout', 'emailoptedout',
  'emailoptedoutat', 'emailunsubscribe', 'emailunsubscribedat', 'unsubscribe', 'unsubscribeat', 'withdrawn', 'withdrawnat',
  'consentwithdrawn', 'consentwithdrawnat', 'consentrevoked', 'consentrevokedat', 'donotemail', 'donotcontact',
]);
const plainBlocks = new Set(['emailsuppressed', 'suppressedat', 'emailsuppressedat', 'suppression', 'emailblocked', 'emailbounced']);
function columnRestrictions(original: Record<string, string>, mappedStatus = '', plain = false) {
  const states: string[] = [];
  for (const [name, raw] of [...Object.entries(original).map(([header, value]) => [header.replace(/[\s_-]/g, ''), value]), ['emailstatus', mappedStatus]]) {
    const word = raw.trim().toLowerCase().replace(/[_\s]+/g, '-');
    if (!word) continue;
    if (plain && !refusals.has(word)) {
      if (plainStops.has(name)) states.push('unsubscribed');
      if (plainBlocks.has(name)) states.push('suppressed');
    }
    if (Object.hasOwn(restrictionColumns, name)) { if (!refusals.has(word)) states.push(restrictionColumns[name]); continue; }
    if (name !== 'status' && !emailStatusColumns.has(name)) continue;
    const state = refusals.has(word) ? 'non-subscribed' : statusAliases[word] ?? word;
    if (restrictiveRank[state] >= restrictiveRank[name === 'status' ? 'unsubscribed' : 'pending']) states.push(state);
  }
  return states;
}
