export const webhookEvents = {
  'form.submitted': 'Form submitted',
  subscribed: 'Subscribed',
  confirmed: 'Consent confirmed',
  unsubscribed: 'Unsubscribed',
  'message.sent': 'Message sent',
  clicked: 'Link clicked',
  converted: 'Converted',
  'flow.entered': 'Flow entered',
  'flow.exited': 'Flow exited',
} as const;

export type WebhookEvent = keyof typeof webhookEvents;
export const webhookEventTypes = Object.keys(webhookEvents) as WebhookEvent[];
export type WebhookSubscription = {id: string; url: string; events: WebhookEvent[]; disabledAt: number | null};
export type WebhookDelivery = {
  id: number;
  eventId: string;
  type: WebhookEvent;
  occurredAt: number;
  nextAt: number;
  expiresAt: number;
  state: 'pending' | 'delivered' | 'expired' | 'disabled';
  attempts: {number: number; startedAt: number; httpStatus: number | null; outcome: string}[];
};
