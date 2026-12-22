import {test} from '@playwright/test';
import {walk0} from './resend-delivery.flow';
import {resendShippedSettings} from './resend-shipped-settings';
test('[SEND-001][SEND-005][SEND-006][SEND-007][SEND-008] reconcile uncertain Resend handoffs without duplicate sends or fabricated delivery',async({page})=>{test.setTimeout(600000);await resendShippedSettings(page);await walk0({page});});
