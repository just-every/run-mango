import { productConfig } from '@/ext/config';
import { Brand } from './Brand';
import { siteCopy } from './copy';
import { creditUrl, partOfUrl, sitePaths } from './links';
import { SiteLink } from './SiteLink';
import { useRunSite } from './run-site';

/**
 * The shared footer: the lockup, Docs and operator sign-in (the run site's Roadmap instead), never a link to a section of
 * the page being viewed, then the deployment owner's name and one-line summary (the run site has no owner: it names
 * Mango). The credit shows only while the owner keeps `showPoweredByCredit` on. The run site has no sign-in, and it
 * alone says whose product Mango is.
 */
export function SiteFooter() {
  const { footer } = siteCopy;
  const runSite = useRunSite();
  const owner = runSite ? footer.runSite : { name: productConfig.organizationName, summary: productConfig.landingSummary };
  return (
    <footer className="site-footer">
      <div className="site-footer-row">
        <Brand />
        <nav aria-label={footer.label}>
          <ul className="site-footer-links">
            <li><SiteLink to={sitePaths.docs}>{footer.docs}</SiteLink></li>
            {runSite ? <li><SiteLink to={sitePaths.contract}>{footer.contract}</SiteLink></li> : <li><SiteLink to={sitePaths.signIn}>{footer.signIn}</SiteLink></li>}
          </ul>
        </nav>
      </div>
      <div className="site-footer-meta">
        <p className="site-footer-owner">
          <strong>{owner.name}</strong>
          <span className="site-footer-dash"> — </span>
          <span>{owner.summary}</span>
        </p>
        {productConfig.showPoweredByCredit ? (
          <p className="site-footer-credit">{footer.poweredBy} {productConfig.productName} · <a href={creditUrl}>{footer.creditLabel}</a></p>
        ) : null}
        {runSite ? <p className="site-footer-credit"><a href={partOfUrl}>{footer.partOf}</a></p> : null}
      </div>
    </footer>
  );
}
