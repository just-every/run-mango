import type {FlowGraph} from './graph';

type Step = Omit<FlowGraph['nodes'][number], 'next'>;

const email = (id: string, label: string, subject: string, text: string): Step => ({
  id, kind: 'email', label, email: {subject, preheader: '', text, html: `<p>${text}</p>`},
});
const delay = (id: string, label: string, delayHours: number): Step => ({id, kind: 'delay', label, delayHours});

function sequence(triggerLabel: string, steps: Step[]): FlowGraph['nodes'] {
  const path: Step[] = [
    {id: 'trigger', kind: 'trigger', label: triggerLabel},
    ...steps,
    {id: 'exit', kind: 'exit', label: 'End flow'},
  ];
  return path.map((step, index) => {
    const next = path[index + 1];
    return {...step, next: next ? [next.id] : []};
  });
}

const welcome: FlowGraph = {
  name: 'Welcome series',
  trigger: 'Contact confirms an email subscription',
  nodes: sequence('Subscription confirmed', [
    email('welcome', 'Welcome email', 'Thanks for joining us', 'Welcome! We’re glad you’re here. Look out for news and updates from us.'),
    delay('wait', 'Wait before the follow-up', 24),
    email('follow-up', 'Welcome follow-up', 'What would you like to hear about?', 'Tell us what brought you here and what you’d like to see in future newsletters.'),
  ]),
};

const abandonedCheckout: FlowGraph = {
  name: 'Abandoned checkout',
  trigger: 'Checkout abandonment is recorded',
  goalEvent: 'order',
  relevanceDays: 7,
  nodes: sequence('Checkout abandoned', [
    email('reminder', 'Checkout reminder', 'Still thinking it over?', 'If you still want the items you picked, return to the store to finish checking out.'),
    delay('wait-follow-up', 'Wait before the follow-up', 24),
    email('follow-up', 'Checkout follow-up', 'Need a hand with checkout?', 'If a question held you up at checkout, reply and we’ll help.'),
    delay('wait-final', 'Wait before the final reminder', 48),
    email('final-reminder', 'Final checkout reminder', 'One last checkout reminder', 'If you’d still like to place your order, return to the store when you’re ready.'),
  ]),
};

export const flowStarters = [
  {
    id: 'welcome',
    graph: welcome,
    timing: 'Welcome subscribers when they confirm, then follow up the next day while the signup is fresh.',
    basis: 'email subscription confirmations',
  },
  {
    id: 'abandoned-checkout',
    graph: abandonedCheckout,
    timing: 'Start when abandonment is recorded, follow up a day later, and give shoppers two more days before a final reminder.',
    basis: 'recorded checkout abandonments',
  },
] as const;

export type FlowStarterLibrary = {
  lookbackDays: number;
  starters: Array<typeof flowStarters[number] & {weeklyEnrollments: number}>;
};
