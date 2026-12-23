/** Production answers a signup first and settles it in waitUntil. Journeys read the outcome right after the answer, so their
 * Workers hand that answer over once the settling is done. `X-Answer-First` keeps the production order and its timing. */
export async function settledSignup(request: Request, context: ExecutionContext, answer: (context: ExecutionContext) => Response | Promise<Response>) {
  if (request.method !== 'POST' || request.headers.has('X-Answer-First')
    || !/^\/(subscribe|join\/[^/]+|paid\/checkout)$/.test(new URL(request.url).pathname)) return answer(context);
  const settling: Promise<unknown>[] = [];
  const response = await answer({passThroughOnException() {}, props: {}, waitUntil(work: Promise<unknown>) {
    settling.push(work);
    context.waitUntil(work);
  }} as unknown as ExecutionContext);
  await Promise.allSettled(settling);
  return response;
}
