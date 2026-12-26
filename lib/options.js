/**
 * Configuration: the defaults and the one place a config value is made safe.
 *
 * `resolveOptions` is the interface — a raw config in, options every other module may trust out — so
 * a `NaN` threshold or a negative cap is refused once, with a warning, instead of silently disabling
 * a trigger somewhere downstream.
 *
 * @module lib/options
 */
export const DEFAULTS = {
  /**
   * Diagnostic logging for the survey verdict, the delegated fold, and every file edit. Off by default:
   * a fold logs its whole plan, and a curating step logs twice (probe, then after the fold).
   */
  debug: false,
  /**
   * Context file. `~` expands to the home directory, a relative path resolves against the session
   * working directory, and `{sessionId}` is replaced when present.
   */
  file: '~/.dsh/fhcxt/context.json',
  /** Isolate each session under `<dir>/<sessionId>/context.json`; a fork gets its own id, so it never shares a mirror. */
  sessionScoped: true,
  /** Emit the survey line when curation is due or a status is fresh; `false` keeps the file and drops every survey line. */
  survey: true,
  /** Longest text one item keeps in the file; 0 keeps everything. */
  maxItemChars: 0,
  /** Longest `recall` reply in characters before it is cut with an explicit marker; 0 = uncapped. */
  recallMaxChars: 8000,
  /** Context size in tokens at which the survey line fires `over budget:`; 0 disables the trigger. */
  curateAtContext: 128000,
  /** Growth in tokens since the last curation (or the first request) that triggers the same line. 0 disables it. */
  curateSinceEdit: 0,
  /** Steps (survey renderings) after which a standing `over budget:` fires again without growth; 0 = only on growth. */
  curateRepeatSteps: 5,
  /**
   * What a firing `over budget:` aims at, as a fraction of the current surface, capped at half the
   * `curateAtContext` line; a growth-only firing aims at the last curation's baseline instead. A span folded into a summary
   * keeps the conclusions, the paths and the commands, so it stays correct far below the point where
   * rewriting the transcript would stop being one (measured on this machine: 128k -> 16k read as well
   * as 128k -> 100k). A shallow fold is also the expensive shape: the surface comes back over the line
   * next step and pays a second cache break for the second pass.
   */
  curateAimRatio: 0.125,
  /**
   * Let the plugin run the curation itself when the survey asks for one: one auxiliary model call
   * proposes fold ranges, the plugin validates them through the same `adopt()` path a file edit takes,
   * and the step's survey line carries the resulting `fhcxt status:` line instead of asking the model to
   * edit the file by hand. Off by default: it needs a provider and model that can answer.
   */
  curateDelegation: false,
  /** Provider route for the auxiliary curation call. Empty disables the delegation. */
  curateDelegationProvider: '',
  /** Model for the auxiliary curation call. Empty disables the delegation. */
  curateDelegationModel: '',
  /**
   * Output cap for the auxiliary curation call. Reasoning comes before the JSON object, so the cap
   * covers both: 4000 was spent entirely on reasoning by the free pool and came back
   * `502 empty reply (cut at its length)`.
   */
  curateDelegationMaxTokens: 32000,
  /**
   * Wall-clock budget for the auxiliary curation call; a timeout leaves the step's survey line untouched.
   * A free pool that spends its budget on reasoning before writing the plan has been measured at 77s
   * for a 100-item context, so the default is generous rather than tight.
   */
  curateDelegationTimeoutMs: 150000,
  /**
   * Request header stamped on the auxiliary call, and its value. magpie-style gateways read this to
   * route a call onto the free pool; a blank header leaves the request unmarked.
   */
  curateDelegationHeader: 'x-claude-code-agent-id',
  curateDelegationAgentId: 'freehand-curate',
  /**
   * Human slash command that folds the current context through the fhcxt tool on demand (`/fhcxt-aux`
   * by default). Runs outside a main-model turn, so it spends no main-model cache write; empty string
   * disables the command.
   */
  curateCommand: 'fhcxt-aux',
  /** Target context size in tokens the manual command's fold aims to leave behind. */
  commandTargetTokens: 4000
}

/**
 * Merge a config over the defaults and make every value safe to use.
 * @param config - the raw plugin config.
 * @param warn - sink for a value that had to be replaced.
 * @returns resolved options.
 */
export function resolveOptions(config, warn) {
  const options = { ...DEFAULTS, ...config }
  // `reminder` was this field's old name. A config that still carries it and no `survey` keeps working,
  // so an existing profile does not silently start injecting; the old key is not left on the options.
  if (config?.reminder !== undefined && config?.survey === undefined) options.survey = config.reminder
  delete options.reminder
  // A token count that is not a finite number would turn the trigger off in silence (`NaN > 0` is
  // false) — the exact failure this config exists to prevent. Refuse it and say so once.
  for (const key of ['curateAtContext', 'curateSinceEdit', 'curateRepeatSteps']) {
    const raw = options[key]
    const value = Number(raw)
    if (Number.isFinite(value) && value >= 0) {
      options[key] = Math.floor(value)
      continue
    }
    warn(`${key} must be a non-negative number; got ${JSON.stringify(raw)}, so that trigger is disabled`)
    options[key] = 0
  }
  if (!Number.isInteger(options.recallMaxChars) || options.recallMaxChars < 0) {
    warn(
      `recallMaxChars must be a non-negative integer; got ${JSON.stringify(options.recallMaxChars)}, using ${DEFAULTS.recallMaxChars}`
    )
    options.recallMaxChars = DEFAULTS.recallMaxChars
  }
  if (
    typeof options.curateCommand !== 'string' ||
    (options.curateCommand !== '' && !/^[a-z0-9][a-z0-9-]*$/.test(options.curateCommand))
  ) {
    warn(
      `curateCommand must be lowercase letters, digits and hyphens (or empty to disable); using ${DEFAULTS.curateCommand}`
    )
    options.curateCommand = DEFAULTS.curateCommand
  }
  if (!Number.isInteger(options.commandTargetTokens) || options.commandTargetTokens <= 0) {
    warn(`commandTargetTokens must be a positive integer; using ${DEFAULTS.commandTargetTokens}`)
    options.commandTargetTokens = DEFAULTS.commandTargetTokens
  }
  return options
}

/**
 * Purpose stamped on the auxiliary curation call. Declared purposes live in the Host's
 * `LlmRequestPurposeMap`, but the value is a plain string at runtime, so a linked JS plugin can mint
 * its own; the request-header listener in `index.js` matches on it.
 */
export const CURATE_PURPOSE = 'freehand-curate'

/**
 * Purpose for `/fhcxt-aux` requests. Kept distinct from `CURATE_PURPOSE` so the request-header listener
 * does NOT stamp magpie's free-pool routing header onto the `auxiliary-model` route or an explicit
 * provider/model the user asked for.
 */
export const AUX_COMMAND_PURPOSE = 'freehand-fhcxt-aux'
