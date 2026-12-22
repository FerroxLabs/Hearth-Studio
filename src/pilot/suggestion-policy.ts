// W7 evaluation only. The caller supplies already authorized, local facts.
// No content, commands, storage, prompts, network handles or inferred grants.
type Context = {
  session: string
  project: string
  file: string
  revision: number
  scope: string
}
type Language = 'en-GB' | 'en-US'
type Preference = {
  source: 'file' | 'project' | 'personal'
  owner: string
  language: Language
  confirmed: boolean
  expiresAt: number
}
const reasons = {
  brokenSource: 'A linked source is unavailable. Check the reference.',
  changedSource: 'A linked report uses an earlier revision. Review the difference.',
  conflictingEvidence: 'Two sources disagree. Inspect both passages.',
  dataQuality: 'The selected rows have missing or inconsistent values.',
  missingDeadline: 'A task has no visible deadline.',
  keepCheck: 'You completed the same reviewed check twice. Review its steps before keeping it.',
  spelling: 'Review spelling against your chosen language.',
} as const
type Reason = keyof typeof reasons
type Finding = Exclude<Reason,'keepCheck'|'spelling'>
type Choice = { kind: Reason; why: string; dismissKey: string; muteKey: string }

export interface SuggestionState {
  active: Context
  user: string
  now: number
  idleMs: number
  mode: 'blank' | 'typing' | 'composing' | 'recovering' | 'busy' | 'ready'
  temporary: boolean
  personalization: boolean
  currentLanguage?: Language
  preferences: readonly Preference[]
  dismissed: ReadonlySet<string>
  muted: ReadonlySet<string>
}

export interface SuggestionFacts {
  captured: Context
  accessible: boolean
  findings: readonly Finding[]
  spellingMismatch?: Language
  // Only successful, deliberate, user-reviewed repeats of this exact check.
  // Excludes automated, cancelled, retried and reversed operations.
  reviewedCompletions: number
}

function languageFor(state: SuggestionState) {
  if (state.currentLanguage) return {language:state.currentLanguage, source:'this request'}
  if (state.temporary || !state.personalization) return
  const owners = {file:state.active.file, project:state.active.project, personal:state.user}
  for (const source of ['file','project','personal'] as const) {
    const matches = state.preferences.filter(rule =>
      rule.confirmed && rule.expiresAt>state.now && rule.source===source &&
      owners[source] && rule.owner===owners[source])
    if (matches.length) {
      if (matches.some(rule=>rule.language!==matches[0].language)) return
      return {language:matches[0].language, source}
    }
  }
}

export function rankSuggestions(state: SuggestionState, facts: SuggestionFacts): {
  primary?: Choice
  alternatives: Choice[]
} {
  const {active} = state
  const {captured} = facts
  if (!facts.accessible || state.mode!=='ready' || !Number.isFinite(state.idleMs) || state.idleMs<2000 ||
      active.session!==captured.session || active.project!==captured.project ||
      active.file!==captured.file || active.revision!==captured.revision || active.scope!==captured.scope)
    return {alternatives:[]}

  const language=languageFor(state)
  const eligible=new Set<Reason>(facts.findings)
  eligible.delete('keepCheck')
  eligible.delete('spelling')
  if (state.personalization && !state.temporary && Number.isSafeInteger(facts.reviewedCompletions) &&
      facts.reviewedCompletions>=2 && !eligible.has('conflictingEvidence')) eligible.add('keepCheck')
  if (language && language.language===facts.spellingMismatch) eligible.add('spelling')

  const choices:Choice[]=[]
  // Enumerating the policy, never supplied names, fixes priority and removes duplicates.
  for (const kind of Object.keys(reasons) as Reason[]) {
    if (!eligible.has(kind)) continue
    const muteKey=JSON.stringify([state.user,active.project,active.file,active.scope,kind])
    const dismissKey=JSON.stringify([muteKey,active.session,active.revision])
    if (state.muted.has(muteKey)||state.dismissed.has(dismissKey)) continue
    const why=kind==='spelling' && language
      ? reasons.spelling+' '+language.language+' · '+language.source
      : reasons[kind]
    choices.push({kind,why,dismissKey,muteKey})
    if (choices.length===3) break
  }
  return {primary:choices[0],alternatives:choices.slice(1)}
}
