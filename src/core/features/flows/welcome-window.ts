export const hour = 3600000
export const windowHours = 6
export const windowMs = windowHours * hour
export const legacyWindow = { enrollmentHours:720, completionHours:0 }
export type WelcomeWindow = typeof legacyWindow

// Reserve every full window, including the first handoff.
export function welcomeWindow(delays: number[], choice: WelcomeWindow = legacyWindow) {
  const required_hours = delays.reduce((sum,delay)=>sum+delay+windowHours,0)
  const last_handoff_hours = choice.enrollmentHours + choice.completionHours
  const cutoff_hours = Math.max(0,Math.min(choice.enrollmentHours,last_handoff_hours-required_hours))
  return { enrollment_hours:choice.enrollmentHours, completion_hours:choice.completionHours,
    required_hours, cutoff_hours, last_handoff_hours, remaining_at_cutoff_hours:last_handoff_hours-cutoff_hours }
}

export type WelcomeClock = { started_at:number; ends_at:number; cutoff_at:number; state:string }

export function remaining(run: WelcomeClock, now: number) {
  const left = (end:number) => run.state==='retired' ? 0 : Math.max(0,end-now)
  return { cutoff_at:run.cutoff_at, last_handoff_at:run.ends_at,
    enrollment_remaining_ms:left(run.cutoff_at), handoff_remaining_ms:left(run.ends_at) }
}

// Use the original delegation and frozen delays even after withdrawal.
// ends_at always wins, including for runs created before window settings.
export const cutoffSql = `min(
  w.started_at + COALESCE((SELECT json_extract(detail_json,'$.limits.window.enrollmentHours')
    FROM lifecycle_audit_entries WHERE id=w.delegation_id),${legacyWindow.enrollmentHours})*${hour},
  w.ends_at - (SELECT sum(delay_hours+${windowHours}) FROM welcome_nodes WHERE flow_id=w.revision_id)*${hour}
)`
