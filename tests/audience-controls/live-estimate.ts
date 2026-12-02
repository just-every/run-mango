import {expect, type Page} from '@playwright/test';
import type {ExclusionRule, InclusionRule} from '../../src/core/features/lifecycle/rules';

export async function waitForAudienceEstimate(page: Page, action: () => Promise<unknown>,
  matches: (inclusion: InclusionRule, exclusions: ExclusionRule[]) => boolean) {
  const [response] = await Promise.all([
    page.waitForResponse(response => {
      const request = response.request();
      if (request.method() !== 'POST' || new URL(response.url()).pathname !== '/api/campaign-authoring/audience') return false;
      const {inclusionRuleJson, exclusionRulesJson} = request.postDataJSON();
      return matches(JSON.parse(inclusionRuleJson), JSON.parse(exclusionRulesJson));
    }),
    action(),
  ]);
  expect(response.status()).toBe(200);
}
