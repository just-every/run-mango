const today = 'com.runeditrun/business-request';

/**
 * A waiting answer carries what the owner's Business needs for their Today: identities, hashes and the facts the
 * policy decided on. The agent passes it on, so it can read those facts. Returns them apart from the rest of the
 * answer, which still shows none. An answer that does not wait has no such part.
 */
export function waitingAnswer(answer) {
  const rest = structuredClone(answer.body), meta = rest?.result?._meta, request = meta?.[today]?.arguments;
  if (!request) return { facts: undefined, rest };
  const { classes, ...reference } = request;
  meta[today].arguments = reference;
  return { facts: classes, rest };
}
