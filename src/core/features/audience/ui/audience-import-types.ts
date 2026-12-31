import type { LastAnswers } from '../../move-in/incumbent-policy';
import type { Listed } from '../listed-elsewhere';

export type ImportConsent = {
  brandOrLegalSender: string;
  messageCategory: string;
  frequencyDisclosure: string;
  destinationJurisdiction: string;
  consentText: string;
  consentVersion: string;
};

export type ImportPreset = {
  id: string;
  label: string;
  status: string;
  description: string;
};

export type ImportField = {
  id: string;
  label: string;
};

export type ImportPresetsResponse = {
  messageCategories: string[];
  presets: ImportPreset[];
  fields: ImportField[];
};

export type ImportPreview = {
  attestationSources?:Array<{sourceKey:string;sourceName:string;accepted:boolean;reason?:string;people?:number;undated?:number;waiting?:number;last?:LastAnswers}>;evidenceKinds?:Record<string,number>;stopsMail?:number;
  fingerprint: string;
  counts: {
    created: number;
    updated: number;
    rejected: number;
    unsubscribed: number;
    suppressed: number;
    input?: number;
    unique?: number;
    duplicates?: number;
    unmapped?: number;
    effects?: number;
    byKind?: Record<string, number>;
  };
  columns: Array<{ name: string; headers: string[]; mapping: Record<string, string> }>;
  rows: Array<{
    file: string;
    row: number;
    email: string;
    phone: string;
    smsStatus: string;
    displayName: string;
    status: string;
    emailEvidence?: 'owner-attested' | 'confirmed' | 'kept';
    originalEmail?: {
      status: string; method: string; occurredAt: string; confirmedAt: string; wording: string; version: string;
      brand: string; category: string; frequency: string; jurisdiction: string;
    };
    skipped?: string;
    reason?: string;
    /** An opt-out for an address no contact holds, named only by its portable identity. */
    optOut?: boolean;
    /** They left, and this file calls them subscribed. */
    listed?: Listed;
    warnings: string[];
  }>;
  warnings: string[];
};

export type ImportJob = {
  id: string;
  state: 'queued' | 'applying' | 'completed' | 'failed' | 'undoing' | 'undone' | 'rolling_back' | 'rolled_back';
  checkpoint: number;
  total: number;
  error: string | null;
  abandonedAt?: number;
  abandonedBy?: string | null;
  rolledBack?: number;
  kept?: number;
};

export type ImportApiError = {
  error?: string;
  detail?: string;
};
