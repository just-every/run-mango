import {z} from 'zod';
import {triggerKey} from './customer-triggers';
export const nodeKinds = {
  unavailable: ['Unavailable source step', 'Unavailable: this imported source step has no executable Mango equivalent.'],
  trigger: ['Trigger', 'A delegated welcome starts on a new confirmed subscription.'],
  delay: ['Time delay', 'Waits for a duration before continuing.'],
  'wait-until': ['Wait until', 'Waits until a chosen date or condition.'],
  condition: ['Conditional split', 'Chooses a path using a contact condition.'],
  'trigger-split': ['Trigger split', 'Chooses a path using the triggering event.'],
  random: ['Random or A/B split', 'Divides contacts between paths.'],
  email: ['Send email', 'Uses a saved email message. Sending requires activation of the exact welcome revision.'],
  sms: ['Send SMS', 'Unavailable: SMS flow transport and consent admission are not connected.'],
  push: ['Send push', 'Unavailable: no push transport is connected.'],
  property: ['Update property', 'Changes a contact property when the flow runs.'],
  tag: ['Tag', 'Adds a contact tag when the flow runs.'],
  webhook: ['Webhook', 'Unavailable: outbound webhook authority is not connected.'],
  notify: ['Notify team', 'Unavailable: team notification delivery is not connected.'],
  task: ['Create CRM task', 'Unavailable: no CRM task connection is configured.'],
  exit: ['Exit', 'Ends this path.'],
} as const;
export type NodeKind = keyof typeof nodeKinds;
const kind = z.enum(Object.keys(nodeKinds) as [NodeKind,...NodeKind[]]);
export const flowDraftLimits = {relevanceDays: 365, delayHours: 8760, preheader: 500};
const relevanceDaysSchema = z.number().int().positive().max(flowDraftLimits.relevanceDays);
const delayHoursSchema = z.number().int().positive().max(flowDraftLimits.delayHours);
// A customer flow starts from a recorded event or a date held on the contact,
// and relies on a reason the owner recorded. Without these rules a graph is
// a newsletter welcome or an inert draft.
const customerRules = z.object({
  reasonId: z.string().min(1).max(100).optional(),
  trigger: z.union([
    z.object({event: z.string().regex(triggerKey)}).strict(),
    z.object({date: z.string().regex(/^[a-z][a-z0-9_]{0,99}$/), months: z.number().int().min(0).max(60),
      days: z.number().int().min(-365).max(365), hourUtc: z.number().int().min(0).max(23)}).strict(),
  ]),
  goalEvent: z.string().regex(triggerKey),
  goalLookbackDays: z.number().int().min(0).max(365),
  sendWithinHours: z.number().int().min(1).max(168),
  enrollDays: z.number().int().min(1).max(730),
}).strict();
export const graphSchema = z.object({
  name: z.string().trim().min(1).max(100),
  trigger: z.string().trim().min(1).max(300),
  goalEvent: z.literal('order').optional(),
  relevanceDays: relevanceDaysSchema.optional(),
  customer: customerRules.optional(),
  nodes: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9-]{1,64}$/),
    kind,
    label: z.string().trim().min(1).max(300),
    next: z.array(z.string()).max(100),
    delayHours: delayHoursSchema.optional(),
    email: z.object({
      templateId: z.string().min(1).max(200).optional(),
      subject: z.string().max(250),
      preheader: z.string().max(flowDraftLimits.preheader),
      html: z.string().max(500000),
      text: z.string().max(500000),
    }).strict().optional(),
  }).strict()).min(2).max(100),
}).strict().refine(graph=>new TextEncoder().encode(JSON.stringify(graph)).byteLength<=1_000_000,'The saved flow draft exceeds one review payload.');
export type FlowGraph = z.infer<typeof graphSchema>;
export function validateGraph(graph: FlowGraph): string[] {
  const errors:string[]=[], nodes=new Map(graph.nodes.map(n=>[n.id,n])), roots=graph.nodes.filter(n=>n.kind==='trigger');
  if (graph.relevanceDays !== undefined && !relevanceDaysSchema.safeParse(graph.relevanceDays).success) {
    errors.push(`Relevance window must be a whole number from 1 to ${flowDraftLimits.relevanceDays} days.`);
  }
  if(nodes.size!==graph.nodes.length)errors.push('Each node needs a distinct identity.');
  if(roots.length!==1)errors.push('Choose exactly one trigger node.');
  for(const node of graph.nodes) {
    if(node.email&&node.kind!=='email')errors.push(`${node.label}: only email nodes can keep an email copy.`);
    if (node.delayHours !== undefined) {
      if (node.kind !== 'delay') errors.push(`${node.label}: only time delay nodes can keep a duration.`);
      if (!delayHoursSchema.safeParse(node.delayHours).success) errors.push(`${node.label}: wait must be a whole number from 1 to ${flowDraftLimits.delayHours} hours.`);
    }
    if(node.next.some(id=>!nodes.has(id)))errors.push(`${node.label}: a connection names a missing node.`);
    if(node.kind==='exit'&&node.next.length)errors.push(`${node.label}: an exit cannot continue.`);
    if(node.kind!=='exit'&&!node.next.length)errors.push(`${node.label}: unended path; connect it to an exit.`);
  }
  const seen=new Set<string>();
  const reach=(id:string)=>{if(seen.has(id)||!nodes.has(id))return;seen.add(id);nodes.get(id)!.next.forEach(reach);};
  roots.forEach(n=>reach(n.id));
  graph.nodes.filter(n=>!seen.has(n.id)).forEach(n=>errors.push(`${n.label}: unreachable node.`));
  // Removing real time-delay nodes must leave an acyclic graph. A wait-until
  // may already be satisfied, so it cannot establish a delay in a loop.
  const visited=new Set<string>(), active=new Set<string>();
  const visit=(id:string)=>{const n=nodes.get(id);if(!n||n.kind==='delay'||visited.has(id))return;
    if(active.has(id)){errors.push(`${n.label}: loop without a time delay.`);return;}
    active.add(id);n.next.forEach(visit);active.delete(id);visited.add(id);};
  graph.nodes.forEach(n=>visit(n.id));
  const ended=new Set(graph.nodes.filter(n=>n.kind==='exit').map(n=>n.id));
  for(let i=0;i<graph.nodes.length;i++)for(const n of graph.nodes)if(n.next.some(id=>ended.has(id)))ended.add(n.id);
  graph.nodes.filter(n=>!ended.has(n.id)).forEach(n=>errors.push(`${n.label}: no path reaches an exit.`));
  return [...new Set(errors)];
}
