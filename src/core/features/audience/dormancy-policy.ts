import { z } from 'zod';
export const dormancyPolicySchema=z.object({enabled:z.boolean(),windowDays:z.number().int().min(1).max(3650),includeOpenOnly:z.boolean()}).strict();
export const campaignInactivityPolicySchema=dormancyPolicySchema.extend({engagedOnly:z.boolean().default(false)});
export type CampaignInactivityPolicy=z.infer<typeof campaignInactivityPolicySchema>;
export const engagementWindowDays=180;
export type DormancyPolicy=z.infer<typeof dormancyPolicySchema>;
export const defaultDormancyPolicy:DormancyPolicy={enabled:true,windowDays:365,includeOpenOnly:false};
/** Older revisions with no engaged-only choice remain opted out. */
export function readCampaignInactivityPolicy(json?:string):CampaignInactivityPolicy {
  return campaignInactivityPolicySchema.parse(json===undefined?defaultDormancyPolicy:JSON.parse(json));
}
export async function installationDormancyPolicy(db:D1Database) {
  const row=await db.prepare('SELECT policy_json FROM audience_exclusion_settings WHERE id=1').first<{policy_json:string}>();
  return row?dormancyPolicySchema.parse(JSON.parse(row.policy_json)):{...defaultDormancyPolicy};
}
