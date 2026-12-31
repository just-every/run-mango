import { brevoColumnCanMap, isBrevoPreset } from '@/core/features/move-in/brevo-contacts';
import { Field, ValidationForm } from '@/core/app/client/ui/validation-form';
import { useEffect, useState, type ChangeEvent } from 'react';
import { maxContactImportRows } from '../import-limits';
import { archiveLimits } from '@/core/features/move-in/archive-limits';
import { klaviyoConsentFields, klaviyoListPreset } from '../../move-in/klaviyo-list';
import { plainPreset } from '../../move-in/incumbent-policy';
import { plainScopeColumns } from '../import-mapping';

import { ImportConsentFields } from './import-consent-fields';
import type { ImportConsent, ImportField, ImportPreset, ImportPreview } from './audience-import-types';

export type SelectedImportFile = {
  name: string;
  file: File;
  preset: string;
};

type AudienceImportSourceFormProps = {
  files: SelectedImportFile[];
  /** One whole account export (.zip): its parts are recognised from folders and headers. */
  archive?: File;
  presets: ImportPreset[];
  fields: ImportField[];
  messageCategories: string[];
  consent: ImportConsent;
  columns?: ImportPreview['columns'];
  mappings: Record<string, Record<string, string>>;
  canPreview: boolean;
  busy: boolean;
  previewIsCurrent: boolean;
  fileError?: string;
  onFilesSelected: (files: File[]) => void;
  onRemoveFile: (fileName: string) => void;
  onRemoveArchive: () => void;
  onPresetChange: (fileName: string, preset: string) => void;
  onMappingChange: (fileName: string, field: string, header: string) => void;
  onConsentChange: (field: keyof ImportConsent, value: string) => void;
  onPreview: () => void;
};

function titleCase(value: string) {
  return value.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function fieldLabel(field: ImportField) {
  return field.id === 'status' ? 'Email marketing status' : titleCase(field.label);
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AudienceImportSourceForm({
  files,
  archive,
  presets,
  fields: importFields,
  messageCategories,
  consent,
  columns,
  mappings,
  busy,
  previewIsCurrent,
  fileError,
  onFilesSelected,
  onRemoveFile,
  onRemoveArchive,
  onPresetChange,
  onMappingChange,
  onConsentChange,
  onPreview,
}: AudienceImportSourceFormProps) {
  // The streamed form can paint before its change handler hydrates. File
  // selection must stay inert until this component can retain the chosen files.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const onChooseFiles = (event: ChangeEvent<HTMLInputElement>) => {
    onFilesSelected(Array.from(event.currentTarget.files ?? []));
    event.currentTarget.value = '';
  };

  const presetById = new Map(presets.map((preset) => [preset.id, preset]));
  const selectedNames = new Set(files.map((file) => file.name));
  const mappingColumns = archive ? [] : (columns ?? []).filter((column) => selectedNames.has(column.name));

  return (
    <ValidationForm className="audience-import-form" onValidSubmit={onPreview} aria-label="Audience import mapping">
      <section className="panel audience-import-panel" aria-labelledby="import-files-title">
        <div className="audience-import-section-title">
          <span aria-hidden="true">1</span>
          <div>
            <p className="eyebrow">Prepare the source</p>
            <h2 id="import-files-title">Select files and presets</h2>
          </div>
        </div>
        <ul className="audience-import-files" aria-label="Selected CSV files">
          {archive ? (
            <li className="audience-import-file">
              <div className="audience-import-file__details">
                <span className="audience-import-file__icon" aria-hidden="true">ZIP</span>
                <div>
                  <strong>{archive.name}</strong>
                  <small>{formatBytes(archive.size)}</small>
                </div>
              </div>
              <button className="audience-import-file__remove" type="button" aria-label={`Remove ${archive.name}`} onClick={onRemoveArchive} disabled={busy}>Remove</button>
              <p className="audience-import-file__description">Whole account export. Each audience status file, the emails and their content, templates and granular click/open activity are recognised from their folders and headers. Other reports, SMS, events, appointments, ecommerce and gallery files are kept as raw source and never imported.</p>
            </li>
          ) : null}
          {files.map(({ name, file, preset }) => (
            <li className="audience-import-file" key={name}>
              <div className="audience-import-file__details">
                <span className="audience-import-file__icon" aria-hidden="true">CSV</span>
                <div>
                  <strong>{name}</strong>
                  <small>{formatBytes(file.size)}</small>
                </div>
              </div>
              <label className="audience-import-file__preset">
                <span>File preset (required)</span>
                <Field name={`preset.${name}`} label={`Preset for ${name}`} required><select
                  aria-label={`Preset for ${name}`}
                  value={preset}
                  onChange={(event) => onPresetChange(name, event.currentTarget.value)}
                  disabled={busy}
                >
                  <option value="">Choose a preset</option>
                  {presets.map((option) => <option value={option.id} key={option.id}>{option.label}</option>)}
                </select></Field>
              </label>
              <button
                className="audience-import-file__remove"
                type="button"
                aria-label={`Remove ${name}`}
                onClick={() => onRemoveFile(name)}
                disabled={busy}
              >
                Remove
              </button>
              {presetById.get(preset)?.description ? <p className="audience-import-file__description">{presetById.get(preset)?.description}</p> : null}
            </li>
          ))}
        </ul>
        <label className="audience-import-upload">
          <span aria-hidden="true">＋</span>
          <span>Choose CSV files or one account export (required)</span>
          <Field name="files" label="CSV files" validate={() => fileError || (files.length || archive ? undefined : "Choose at least one CSV file or one .zip account export.")}><input aria-label="Choose CSV files" aria-required="true" type="file" accept=".csv,text/csv,.zip,application/zip" multiple onChange={onChooseFiles} disabled={!ready || busy || Boolean(archive)} /></Field>
        </label>
        <p className="quiet-caption">Up to 10 files, 10 MB total, and {maxContactImportRows.toLocaleString('en-US')} rows per review. An account export may be up to {Math.round(archiveLimits.archiveBytes / 1048576)} MB.</p>
        {fileError ? <p className="inline-error" role="alert">{fileError}</p> : null}
      </section>

      {mappingColumns.length ? (
        <section className="panel audience-import-panel" aria-labelledby="import-mapping-title">
          <div className="audience-import-section-title">
            <span aria-hidden="true">2</span>
            <div>
              <p className="eyebrow">Match the columns</p>
              <h2 id="import-mapping-title">Field mapping</h2>
            </div>
          </div>
          <p className="muted-copy">Map email, phone, or both. Only people with recorded permission can be subscribed.</p>
          <div className="audience-import-mappings">
            {mappingColumns.map((column) => {
              const preset = files.find((file) => file.name === column.name)?.preset;
              const brevo = Boolean(preset && isBrevoPreset(preset));
              const fields = brevo ? importFields.filter((field) => brevoColumnCanMap(field.id)) : preset === plainPreset
                ? [...importFields, ...Object.keys(plainScopeColumns).map(id => ({id, label:id}))] : importFields;
              const mapping = {...column.mapping, ...mappings[column.name]};
              const destinationError = () => mapping.email || mapping.phone ? undefined : 'Map an email or E.164 phone column.';
              return (
                <fieldset className="audience-import-mapping-file" key={column.name}>
                  <legend>{column.name}</legend>
                  {preset === plainPreset ? <p className="quiet-caption">Map the affirmative email status, original opt-in date (Occurred At) and Capture Method. Use Confirmed At only for a separate confirmation event. Check any wording or scope columns against the details below.</p> : null}
                  {preset === plainPreset && mapping.occurred_at && mapping.confirmed_at === mapping.occurred_at ? <p className="notice-warning">One column cannot prove two events. Mango will ignore this confirmation.</p> : null}
                  {brevo && <p className="quiet-caption">Brevo uses EMAIL as the address and imports email campaign status with the selected preset. Other fields are preserved as contact attributes.</p>}
                  {preset === 'mango' ? (
                    <p className="quiet-caption">Mango exports use their lossless consent-ledger mapping.</p>
                  ) : (
                    <div className="audience-import-mapping-grid">
                      {fields.filter((field) => preset !== klaviyoListPreset || !klaviyoConsentFields.has(field.id)).map((field) => (
                        <label key={field.id}>
                          <span>{fieldLabel(field)}</span>
                          <Field name={`mapping.${column.name}.${field.id}`} label={`${fieldLabel(field)} in ${column.name}`} validate={field.id === 'email' || field.id === 'phone' ? destinationError : undefined}><select
                            aria-label={`${fieldLabel(field)} in ${column.name}`}
                            value={mappings[column.name]?.[field.id] ?? column.mapping[field.id] ?? ''}
                            onChange={(event) => onMappingChange(column.name, field.id, event.currentTarget.value)}
                            disabled={busy || !column.headers.length}
                          >
                            <option value="">Do not map</option>
                            {column.headers.map((header) => <option value={header} key={header}>{header}</option>)}
                          </select></Field>
                        </label>
                      ))}
                    </div>
                  )}
                  {!column.headers.length ? <p className="inline-error" role="alert">No CSV headers were detected for this file.</p> : null}
                </fieldset>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="panel audience-import-panel" aria-labelledby="import-consent-title">
        <div className="audience-import-section-title">
          <span aria-hidden="true">{mappingColumns.length ? '3' : '2'}</span>
          <div>
            <p className="eyebrow">Keep the original scope</p>
            <h2 id="import-consent-title">Email consent evidence</h2>
          </div>
        </div>
        <p className="muted-copy">These must match what each person saw when they opted in. {files.some(file => file.preset === plainPreset) ? 'For your own list, enter all six details. Preview to review your statement, then refresh the preview after answering. Import different scopes separately.' : ''}</p>
        <ImportConsentFields consent={consent} categories={messageCategories} disabled={busy} onChange={onConsentChange} />
      </section>

      <div className="audience-import-preview-action">
        <button className="primary-action" type="submit" disabled={busy}>
          {busy ? 'Reviewing…' : previewIsCurrent ? 'Refresh preview' : 'Preview import'}
        </button>
      </div>
    </ValidationForm>
  );
}
