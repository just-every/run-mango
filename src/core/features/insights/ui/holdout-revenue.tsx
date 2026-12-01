import {performanceMoney} from '../campaign-performance-model';
import type {OverviewReport} from '../overview-report';

const utcTime = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;

export function HoldoutRevenue({results}: {results: OverviewReport['incrementalRevenue']}) {
  return <section aria-label="Incremental revenue">
    <h3>Observed holdout revenue</h3>
    {results ? <>
      <p>Net recorded USD order revenue per contact for subscribers enrolled at the start of each holdout, including contacts with no orders. Merged and erased contacts are excluded. The marketing-eligible cohort includes contacts who did or did not receive a campaign.</p>
      {results.map(result => <div key={result.from}>
        <p>{result.percentage}% holdout · {utcTime(result.from)} to {utcTime(result.until)} UTC</p>
        <div className="table-scroll" role="region" tabIndex={0} aria-label={`Holdout cohorts from ${utcTime(result.from)} UTC`}>
          <table className="responsive-table report-table">
            <thead><tr><th scope="col">Cohort</th><th scope="col">Contacts</th><th scope="col">Net order revenue</th><th scope="col">Revenue per contact</th></tr></thead>
            <tbody>
              {([['Held out', result.heldOut], ['Marketing eligible', result.marketingEligible]] as const).map(([label, cohort]) =>
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td data-label="Contacts">{cohort.contacts}</td>
                  <td data-label="Net order revenue">{performanceMoney(cohort.netRevenueUsdMinor, 'USD')}</td>
                  <td data-label="Revenue per contact">{cohort.revenuePerContactUsdMinor === null ? 'Unavailable' : performanceMoney(cohort.revenuePerContactUsdMinor, 'USD')}</td>
                </tr>)}
            </tbody>
          </table>
        </div>
      </div>)}
    </> : <p>No holdout configured for the selected dates.</p>}
  </section>;
}
