import {useDateFormatter} from '@/core/app/client/lib/use-date-formatter';
import {Link, useLoaderData} from '@tanstack/react-router';
import { Disclosure } from '@/core/app/client/ui/disclosure';
import { useId, useState } from 'react';
import { titleCase } from '@/core/app/client/lib/format';
import { approvalFindingDescription, findingNextStep, readableDetail, readableKind } from '../approval-finding-words';
import type { ApprovalBlocker, Check } from '@/core/app/client/lib/types';

export { approvalFindingDescription };

type ApprovalFinding = Check | ApprovalBlocker;

function findingKey(finding: ApprovalFinding, index: number) {
  return 'id' in finding ? finding.id : `${finding.kind}-${index}`;
}

function findingLabel(finding: ApprovalFinding) {
  return finding.blocking ? 'Blocking' : titleCase(finding.status);
}

export function ApprovalCheckList({
  checks,
  onAcknowledge,
  acknowledgementDisabled = false,
  title = 'What needs attention',
  eyebrow = 'Approval checks',
  emptyMessage = 'No approval checks are stored for this revision.',
}: {
  checks?: ApprovalFinding[];
  onAcknowledge?: (check: Check) => void;
  acknowledgementDisabled?: boolean;
  title?: string;
  eyebrow?: string;
  emptyMessage?: string;
}) {
  const { confirmationEmailOff } = useLoaderData({ from: '/app' });
  const dateTime=useDateFormatter();
  const titleId = useId();
  const [expanded, setExpanded] = useState(true);
  const findings = checks ?? [];
  const attention = findings.filter(check => check.blocking || check.status !== 'passed');
  const mailBlocker = attention.find(check => check.blocking && check.kind === 'mail.sender.v1.configured')
    ?? attention.find(check => check.blocking && check.kind === 'mail.sender.v1');
  const fallback = findings.filter(check => check.kind === 'schedule.recipient-local-fallback');
  const passed = findings.filter(check => !check.blocking && check.status === 'passed' && !fallback.includes(check));
  const renderFindings = (items: ApprovalFinding[]) => items.map((check, index) => (
    <p key={findingKey(check, index)} className={`check-list__item check-list__item--${check.status}`}>
      <strong>{readableKind(check.kind, check.detail)}</strong>
      <span><b aria-label={`Status: ${findingLabel(check)}`}>{findingLabel(check)}</b>{readableDetail(check.detail)}
        {confirmationEmailOff && check === mailBlocker
          ? ' Mango can’t send confirmation emails while sending is off. Pending addresses stay out of email campaigns.' : null}
        {check.blocking ? <small className="check-next-step">Next step: {findingNextStep(check.kind, check.detail)}</small> : null}
        {check.blocking && check.kind === 'audience.source-freshness' ? <Link className="text-link" to="/app/store">Manage source sync</Link> : null}
        {'id' in check && check.acknowledgement ? <small className="check-next-step">Acknowledged by {check.acknowledgement.operatorId} · <time dateTime={check.acknowledgement.acknowledgedAt}>{dateTime(check.acknowledgement.acknowledgedAt)}</time></small>
          : onAcknowledge && 'id' in check && check.findingIdentity && check.status === 'advisory' && !check.blocking
            ? <button type="button" className="text-link" disabled={acknowledgementDisabled} onClick={() => onAcknowledge(check)}>Acknowledge advisory</button> : null}
      </span>
    </p>
  ));
  return (
    <section className="panel approval-checks" aria-labelledby={titleId}>
      <p className="eyebrow">{eyebrow}</p>
      <h2 id={titleId}><button type="button" className="disclosure-toggle" aria-expanded={expanded} aria-controls={`${titleId}-checks`} onClick={() => setExpanded(value => !value)}>{title}</button></h2>
      <div id={`${titleId}-checks`} className="check-list" hidden={!expanded}>
        {attention.length ? <p className="muted-copy">Advisories can be acknowledged for this saved revision. Blocking checks must be corrected before approval.</p> : null}
        {renderFindings(fallback)}
        {renderFindings(attention)}
        {passed.length ? <Disclosure className="passed-checks" title={`${passed.length} checks passed`}>{renderFindings(passed)}</Disclosure> : null}
        {!findings.length ? <p className="muted-copy">{emptyMessage}</p> : null}
      </div>
    </section>
  );
}
