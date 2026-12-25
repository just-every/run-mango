/** Whether a revision is one message of a flow. People join a flow over time,
 * so its messages never finish the way an issue does. */
export const flowMessage = (revision: string) => `(EXISTS(SELECT 1 FROM welcome_nodes WHERE revision_id=${revision})
  OR EXISTS(SELECT 1 FROM customer_flow_nodes WHERE revision_id=${revision}))`;
export type FlowKind = 'welcome' | 'customer';
/** Which kind of flow a revision is one message of. Null for an ordinary issue. */
export const flowKind = (revision: string) => `CASE WHEN EXISTS(SELECT 1 FROM welcome_nodes WHERE revision_id=${revision}) THEN 'welcome'
  WHEN EXISTS(SELECT 1 FROM customer_flow_nodes WHERE revision_id=${revision}) THEN 'customer' END`;
/** How long a welcome email may still go out once it is due. */
export const welcomeWindowMs = 6 * 3600000;
const running = (flow: string, revision: string) => `EXISTS(SELECT 1 FROM ${flow}_nodes n JOIN ${flow}_runs w ON w.revision_id=n.flow_id
  WHERE n.revision_id=${revision} AND w.state<>'retired')`;
export const flowRunning = (revision: string) => `(${running('welcome', revision)} OR ${running('customer_flow', revision)})`;
