import { Hono } from 'hono';
import { readCapped, uploadedFile } from '@/core/api/read-capped';
import { hasPermission, productRoles } from '@/core/features/auth/permissions';
import { effectiveRole } from '@/core/features/auth/product-roles';
import type { AuthVariables } from '@/core/features/auth/routes';
import { senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged } from '@/core/features/settings/sender-authority';
import type { Platform } from '@/core/shared/platform';
import { ulid } from '@/core/shared/ids';
import { relaySubscribeSiteKey } from './signup-security';

// Upload policy declared in seed.json.
const maxBytes = 5 * 1024 * 1024;
export const signupGuideContentType = 'application/pdf';
export const signupGuideKey = (id: string) => `signup-guides/${id}.pdf`;
export function signupGuideIdFromKey(key: string) {
  return /^signup-guides\/([0-9a-f]{64})\.pdf$/.exec(key)?.[1];
}

const formManagers = productRoles.filter(role => hasPermission(role, 'form.manage'));
const formManageGuard = `EXISTS(SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id
  LEFT JOIN operator_product_roles r ON r.operator_id=n.id WHERE n.id=? AND n.status='active'
  AND ${effectiveRole} IN (${formManagers.map(() => '?').join(',')}))`;

export function activeSignupGuide(db: D1Database) {
  return db.prepare('SELECT id,filename FROM signup_guides WHERE active=1').first<{id: string; filename: string}>();
}

function pdfFilename(value: string) {
  const name = value.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9 ._-]/g, '_').slice(0, 96).trim();
  return `${name || 'guide'}.pdf`;
}

async function readPdf(request: Request) {
  const limit = maxBytes + 16_384;
  if (Number(request.headers.get('Content-Length') ?? 0) > limit) return {status: 413} as const;
  const body = await readCapped(request.body, limit);
  if (!body) return {status: 413} as const;
  const part = await uploadedFile(request, body);
  if ('error' in part) return {status: 400} as const;
  if (part.file.size > maxBytes) return {status: 413} as const;
  const bytes = await part.file.arrayBuffer();
  const decoder = new TextDecoder();
  if (!/^%PDF-[12]\.\d[\r\n]/.test(decoder.decode(bytes.slice(0, 12)))
    || !/%%EOF[\t\n\f\r ]*$/.test(decoder.decode(bytes.slice(-1024)))) return {status: 415} as const;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const id = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return {id, bytes, filename: pdfFilename(part.file.name)};
}

export function createSignupGuideRoutes(platform: Platform) {
  const routes = new Hono<{Variables: AuthVariables}>();
  const db = platform.database.$client;
  for (const method of ['PUT', 'DELETE'] as const) {
    routes.on(method, '/audience/signup/guide', async context => {
      const operator = context.get('operator');
      if (!operator) return context.json({error: 'unauthenticated'}, 401);
      const authority = await senderWriteAuthority(platform, context.req.raw, operator.id).catch(error => {
        if (!(error instanceof SenderAuthorityChanged)) throw error;
        return null;
      });
      if (!authority) return context.json({error: 'signup_guide_permission_changed'}, 403);
      if (method === 'PUT' && relaySubscribeSiteKey(platform)) {
        return context.json({error: 'signup_guide_unavailable', detail: 'Signup guides are unavailable while managed relay confirmations are active.'}, 409);
      }

      const upload = method === 'PUT' ? await readPdf(context.req.raw) : null;
      if (upload && 'status' in upload) return context.json({error: 'invalid_signup_guide'}, upload.status);
      if (upload) {
        const key = signupGuideKey(upload.id);
        if (!await platform.blobs.head(key)) {
          await platform.blobs.put(key, upload.bytes, {httpMetadata: {contentType: signupGuideContentType}});
        }
      }

      const now = Date.now(), auditId = ulid(now);
      const results = await db.batch([
        db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
          SELECT ?,?,'signup-form','newsletter',?,'operator',?,'{}',?,? WHERE ${senderWriteGuard} AND ${formManageGuard} RETURNING id`)
          .bind(auditId, auditId, upload ? 'signup.guide.published' : 'signup.guide.withdrawn', operator.id, now, now,
            authority.sessionId, authority.operatorId, authority.version, now, operator.id, ...formManagers),
        db.prepare('UPDATE signup_guides SET active=0 WHERE active=1 AND EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?)').bind(auditId),
        ...(upload ? [db.prepare(`INSERT INTO signup_guides(id,filename,active,created_at)
          SELECT ?,?,1,? WHERE EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?)
          ON CONFLICT(id) DO UPDATE SET active=1`).bind(upload.id, upload.filename, now, auditId)] : []),
      ]);
      if (!results[0].results.length) return context.json({error: 'signup_guide_permission_changed'}, 403);
      return context.json({guide: await activeSignupGuide(db)});
    });
  }
  return routes;
}
