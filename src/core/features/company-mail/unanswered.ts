/** The relay may have taken this email. `othersHeld` says that answers got lost in a row, so the people behind it wait. */
export class CompanyMailUnanswered extends Error {
  constructor(readonly othersHeld: boolean) { super('company_mail_outcome_unknown'); }
}
