import { useResource } from '@/core/app/client/lib/use-resource';
import type { SignupFormsReport } from '../signup-forms-report';
import './report-tables.css';

const reasons: Record<string,string> = {
  'network-rate-limit':'Network', 'daily-allowance':'Destination', 'global-allowance':'Global', 'kiosk-allowance':'Kiosk',
};
const percent = new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1});
const points = new Intl.NumberFormat(undefined,{maximumFractionDigits:1,signDisplay:'exceptZero'});

function ReportTable({label, columns, children}: {label:string; columns:string[]; children:React.ReactNode}) {
  return <div className="table-scroll" role="region" tabIndex={0} aria-label={label}>
    <table className="responsive-table report-table" aria-label={label}>
      <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

export function SignupForms() {
  const {data,error,loading} = useResource<SignupFormsReport>('/api/insights/signup-forms');
  return <section className="panel page-flow" aria-labelledby="signup-forms-title">
    <header><h2 id="signup-forms-title">Signup form performance</h2>
      <p>Hosted email signup activity since recording began, including approved embeds.</p></header>
    {loading ? <p role="status">Loading signup form performance…</p> : error ? <p role="alert">Signup form performance could not be loaded.</p> : data ? <SignupFormsReportContent report={data}/> : null}
  </section>;
}

function SignupFormsReportContent({report}: {report:SignupFormsReport}) {
  const {breakdown,refusals,ordersAvailable,experiment} = report;
  const {result} = experiment;
  return <>
    <h3>Acquisition by device, page and source</h3>
    {breakdown.length ? <ReportTable label="Signup funnel by device, page and source"
      columns={['Page','Device','Source','Views','Submissions','Confirmation requests','Confirmations','Confirmation rate','Resubscriptions','Allowance refusals','Later purchasers']}>
      {breakdown.map(row => <tr key={JSON.stringify([row.page,row.device,row.source])}>
        <th scope="row">{row.page}</th><td data-label="Device">{row.device}</td><td data-label="Source">{row.source}</td>
        <td data-label="Views">{row.views}</td><td data-label="Submissions">{row.submissions}</td>
        <td data-label="Confirmation requests">{row.confirmationRequests}</td><td data-label="Confirmations">{row.confirmations}</td>
        <td data-label="Confirmation rate">{row.confirmationRequests ? percent.format(row.confirmations/row.confirmationRequests) : '—'}</td>
        <td data-label="Resubscriptions">{row.resubscriptions}</td><td data-label="Allowance refusals">{row.refusals}</td>
        <td data-label="Later purchasers">{ordersAvailable ? row.purchasers : 'Unavailable'}</td>
      </tr>)}
    </ReportTable> : <p>No hosted email signup activity has been recorded yet.</p>}
    <p>Submissions are requests with valid consent that reached form validation. Confirmation rate uses captured requests that require an email confirmation. Resubscriptions count after the reader confirms. Later purchasers are distinct contacts with a qualifying order after signup within each row.</p>
    {!ordersAvailable && <p>Later purchaser counts become available when order data is recorded.</p>}

    <h3>Signup headline comparison</h3>
    <p>The two-proportion test compares completed email signups within {experiment.outcomeDays} days per form view. It uses the first {experiment.samplePerVariant.toLocaleString()} views per variant, powered at {percent.format(experiment.power)} to detect a {experiment.minimumEffect * 100}-percentage-point difference at {percent.format(experiment.confidence)} confidence. The decision waits for both samples to complete their full outcome window.</p>
    <ReportTable label="Signup copy variant funnel" columns={['Variant','Headline','Views','Submissions','Confirmations','Sample views','Completed signups']}>
      {experiment.variants.map(row => <tr key={row.variant}>
        <th scope="row">{row.variant.toUpperCase()}</th><td data-label="Headline">{experiment.headlines[row.variant]}</td>
        <td data-label="Views">{row.views}</td><td data-label="Submissions">{row.submissions}</td><td data-label="Confirmations">{row.confirmations}</td>
        <td data-label="Sample views">{result[row.variant].n}</td><td data-label="Completed signups">{result[row.variant].conversions}</td>
      </tr>)}
    </ReportTable>
    <p role="status">{result.winner ? `Variant ${result.winner.toUpperCase()} wins on completed email signups.`
      : result.ready ? 'No reliable difference. No winner.' : 'No reliable difference yet. The evidence threshold has not been met. No winner.'}</p>
    {result.difference !== null && result.interval
      ? <p>Observed difference (B minus A) is {points.format(result.difference*100)} percentage points. The {percent.format(experiment.confidence)} Wilson-based interval spans {points.format(result.interval[0]*100)} to {points.format(result.interval[1]*100)} percentage points.</p>
      : <p>The difference and interval appear after both variants have views.</p>}

    <h3>Hourly allowance refusals</h3>
    {refusals.length ? <ReportTable label="Hosted signup allowance refusals by hour"
      columns={['Hour (UTC)','Page','Device','Source','Reason','Refusals']}>
      {refusals.map(row => <tr key={JSON.stringify([row.hour,row.page,row.device,row.source,row.reason])}>
        <th scope="row">{row.hourStart.slice(0,16).replace('T',' ')}</th><td data-label="Page">{row.page}</td>
        <td data-label="Device">{row.device}</td><td data-label="Source">{row.source}</td>
        <td data-label="Reason">{reasons[row.reason] ?? row.reason}</td><td data-label="Refusals">{row.refusals}</td>
      </tr>)}
    </ReportTable> : <p>No hosted signup allowance refusals in the last seven days.</p>}
    {refusals.length > 0 && <p>Shows the last seven days of recorded allowance refusals.</p>}
  </>;
}
