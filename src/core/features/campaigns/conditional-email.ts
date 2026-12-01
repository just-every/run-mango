import {parseFragment, serialize, serializeOuter, type DefaultTreeAdapterTypes as Tree} from 'parse5';
import {z} from 'zod';
import {completeExclusionRuleSchema, completeInclusionRuleSchema, flattenPredicates, type ExclusionRule, type InclusionRule} from '../lifecycle/rules';
import {parseEditableRules} from './authoring-rules';
import {generateMobileStyle, mobileClass, mobileDocument, mobileEnvelope} from './email-mobile';

export const conditionAttribute = 'data-mango-condition';
export const otherwiseAttribute = 'data-mango-otherwise';
export const conditionalFields = ['emailStatus', 'smsStatus', 'tags', 'property', 'consent', 'topic'];
export type ConditionalRule = {inclusion: InclusionRule; exclusions: ExclusionRule[]};
export type BranchSelection = 'all' | 'omit' | readonly boolean[];

const ruleSchema = z.object({
  inclusion: completeInclusionRuleSchema,
  exclusions: z.array(completeExclusionRuleSchema).max(50),
}).strict().refine(({inclusion, exclusions}) => [...flattenPredicates(inclusion), ...exclusions.map(rule => rule.predicate)]
  .every(predicate => predicate.sourceType === 'contact' && conditionalFields.includes(predicate.field)));

export class ConditionalEmailError extends Error {}

export function completeConditionalRule(value: unknown): value is ConditionalRule {
  return ruleSchema.safeParse(value).success;
}

export function hasConditionalEmail(source: string) {
  return source.includes(conditionAttribute) || source.includes(otherwiseAttribute);
}

function readRule(value: string, editing: boolean): ConditionalRule | undefined {
  if (value.length > 20_000) return undefined;
  try {
    const rule = JSON.parse(value);
    if (editing) {
      const draft = parseEditableRules(JSON.stringify(rule.inclusion), JSON.stringify(rule.exclusions));
      if (draft.ok) return {inclusion: draft.inclusion, exclusions: draft.exclusions};
    }
    return completeConditionalRule(rule) ? rule : undefined;
  } catch { return undefined; }
}

const managedToken = /\{\{\s*(?:physical_address|unsubscribe_url)\s*\}\}/;
const isElement = (node: Tree.ChildNode): node is Tree.Element => 'tagName' in node;
const attribute = (node: Tree.Element, name: string) => node.attrs.find(attr => attr.name === name);
const withoutMarkers = (node: Tree.Element) => {
  node.attrs = node.attrs.filter(attr => attr.name !== conditionAttribute && attr.name !== otherwiseAttribute);
  return node;
};

export function writeConditionalBlock(html: string, rule: ConditionalRule, fallback?: string) {
  const fragment = parseFragment(html);
  const [main] = fragment.childNodes;
  if (fragment.childNodes.length !== 1 || !main || !isElement(main)) {
    throw new ConditionalEmailError('Choose a complete email block for this condition.');
  }
  main.attrs.push({name: conditionAttribute, value: JSON.stringify(rule)});
  if (fallback === undefined) return serialize(fragment);
  const other = parseFragment(fallback).childNodes[0];
  if (!other || !isElement(other)) throw new ConditionalEmailError('Add a fallback block.');
  other.attrs.push({name: otherwiseAttribute, value: ''});
  return serialize(fragment) + serializeOuter(other);
}

/** Adjacent top-level branches keep the normal email layout and validation for both alternatives. */
export function readConditionalEmail(source: string, editing = false) {
  const envelope = mobileEnvelope(source);
  const fragment = parseFragment(envelope.body, {sourceCodeLocationInfo: true});
  const blocks: Array<{rule: ConditionalRule; main: Tree.Element; otherwise?: Tree.Element}> = [];
  const issues = new Set<string>();
  let previous: typeof blocks[number] | undefined;
  const allowed = new Set<Tree.Element>();
  for (const node of fragment.childNodes) {
    if (node.nodeName === '#text' && 'value' in node && !node.value.trim()) continue;
    if (!isElement(node)) { previous = undefined; continue; }
    const condition = attribute(node, conditionAttribute);
    const otherwise = attribute(node, otherwiseAttribute);
    if (otherwise?.value === '' && !condition && previous && !previous.otherwise && node.tagName === 'div') {
      previous.otherwise = node;
      allowed.add(node);
      if (node.attrs.length !== 1 || node.childNodes.some(child => child.nodeName !== '#text' && (!isElement(child) || child.tagName !== 'br' || child.attrs.length))) {
        issues.add('The fallback block contains text and line breaks only.');
      }
    }
    previous = undefined;
    if (condition && !otherwise) {
      const rule = readRule(condition.value, editing);
      if (!rule) issues.add('Complete the conditional block with supported audience rules.');
      else {
        previous = {rule, main: node};
        blocks.push(previous);
        allowed.add(node);
      }
    }
  }

  function check(node: Tree.ChildNode, inBranch = false) {
    if (!isElement(node)) {
      if (inBranch && node.nodeName === '#text' && 'value' in node && managedToken.test(node.value)) {
        issues.add('The postal address and unsubscribe link must sit outside conditional blocks.');
      }
      return;
    }
    if (!allowed.has(node) && (attribute(node, conditionAttribute) || attribute(node, otherwiseAttribute))) {
      issues.add('Conditional content needs a top-level block with its optional fallback immediately after it.');
    }
    const branch = inBranch || allowed.has(node);
    if (branch && node.attrs.some(attr => attr.name !== conditionAttribute && managedToken.test(attr.value))) {
      issues.add('The postal address and unsubscribe link must sit outside conditional blocks.');
    }
    for (const child of node.childNodes) check(child, branch);
  }
  for (const node of fragment.childNodes) check(node);
  return {envelope, fragment, blocks, issues: [...issues]};
}

export function conditionalRules(source: string) {
  if (!hasConditionalEmail(source)) return [];
  const {blocks, issues} = readConditionalEmail(source);
  if (issues.length) throw new ConditionalEmailError(issues.join(' '));
  return blocks.map(block => block.rule);
}

/** Remove all authoring metadata before rendering. The same selection drives both MIME parts. */
export function selectConditionalEmail(source: string, selection: BranchSelection = []) {
  if (!hasConditionalEmail(source)) return source;
  const {fragment, envelope, blocks, issues} = readConditionalEmail(source);
  if (issues.length) throw new ConditionalEmailError(issues.join(' '));
  if (!blocks.length) return source;
  const removed = new Set<Tree.ChildNode>();
  blocks.forEach(({main, otherwise}, index) => {
    const matches = Array.isArray(selection) && selection[index] === true;
    if (selection !== 'all' && !matches) removed.add(main);
    if (otherwise && (selection === 'omit' || matches)) removed.add(otherwise);
    withoutMarkers(main);
    if (otherwise) withoutMarkers(otherwise);
  });
  fragment.childNodes = fragment.childNodes.filter(node => !removed.has(node));
  if (!envelope.settings.length || !removed.size) return mobileDocument(serialize(fragment), envelope.style);
  const classes = new Set<string>();
  function collect(node: Tree.ChildNode) {
    if (!isElement(node)) return;
    const name = attribute(node, 'class')?.value;
    if (name) classes.add(name);
    node.childNodes.forEach(collect);
  }
  fragment.childNodes.forEach(collect);
  const style = generateMobileStyle(envelope.settings.filter(row => classes.has(mobileClass(row.block))));
  return mobileDocument(serialize(fragment), style);
}

export function editableBranch(node: Tree.Element) {
  return serializeOuter(withoutMarkers(node));
}
