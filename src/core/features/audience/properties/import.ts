import type {NormalizedImportRow} from '../import-normalize';
import type {AudienceSnapshot} from '../import-types';
import type {PropertyDefinition} from './types';
import {propertyFields} from './read';
import {validateProperty} from './validation';
import {changedProperties,changeRow} from './write';
import {selectionPropertyEncoding} from '../selection-csv';
/** Each failed property is reported independently; contact and consent processing
 * remains under the existing import policy. A mapped value grants no consent. */
export function importPropertyValues(row:NormalizedImportRow,definitions:PropertyDefinition[]) {
  const fields:Record<string,unknown>=Object.create(null);
  const selection = Object.hasOwn(row.values, selectionPropertyEncoding);
  const selectionJson = row.values[selectionPropertyEncoding] === '1';
  for(const key of Object.keys(row.propertyColumns??{})){
    const value=row.values['property:'+key],definition=definitions.find(d=>d.key===key);
    // A blank selection cell has no exported value. Leave existing values alone.
    if (selection && value === '') continue;
    if(!definition){row.warnings.push(`property_not_found: ${key}; property skipped`);continue;}
    if (selection && !selectionJson && definition.type === 'list' && value.includes(';') && definition.options.some(option => option.includes(';'))) {
      row.warnings.push(`Legacy selection list "${key}" may use semicolons in option labels. Re-export it to import this property.`);
      continue;
    }
    try{
      fields[key] = selectionJson ? validateProperty(definition, JSON.parse(value)) : validateProperty(definition, value, 'import');
    }
    catch(error){row.warnings.push(`${error instanceof Error&&error.name!=='SyntaxError'?error.message:`property_invalid_json: ${key}`}; property skipped`);}
  }
  return fields;
}
export function appendImportProperties(snapshot:AudienceSnapshot,row:NormalizedImportRow,definitions:PropertyDefinition[],opening:Record<string,unknown>,reference:string,now:number) {
  now=snapshot.tables.contact_history.filter(row=>row.kind==='property-change').reduce((at,row)=>Math.max(at,Number(row.occurred_at)+1),now);
  const before=propertyFields(opening,snapshot.tables.contact_history.map(r=>({kind:String(r.kind),detail:String(r.detail)}))),fields=importPropertyValues(row,definitions);
  const mapping=row.propertyColumns??{};
  for(const change of changedProperties(definitions,before,fields,{kind:'import',label:`CSV import: ${row.file}`,reference})){
    change.source.column=mapping[change.key];
    snapshot.tables.contact_history.push(changeRow(String(snapshot.tables.contacts[0].id),change,now));
  }
}
