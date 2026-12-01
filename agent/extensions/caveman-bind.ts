// Keeps the caveman and i-have-adhd styles on for every session by putting their SKILL.md rules in
// named system prompt sections ("caveman", "adhd") on every run. The system prompt is re-sent with every
// request, survives compaction (the compaction entry snapshots it), and is not offered for folding by
// billion-context. A one-off user-role message sent at session_start did worse: it landed before the
// system message, which demoted the whole pi system prompt to a mid-conversation update.
// "stop caveman" / "stop adhd mode" turn one off, "normal mode" both; "caveman mode" / "adhd mode" turn them back on.
// Needs ~/.pi/agent/i-have-adhd.json "alwaysOn": false, else that package also injects its rules as a message.

import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent"

const GIT_DIR = join(homedir(), ".pi", "agent", "git", "github.com")
const CAVEMAN_DIR = join(GIT_DIR, "JuliusBrussee", "caveman", "skills")
const STATE_ENTRY = "caveman-bind-state"

type Mode = "caveman" | "adhd"
type State = Record<Mode, boolean>

const MODES: Mode[] = ["caveman", "adhd"]
const PATHS: Record<Mode, string> = {
  // ultracave, not caveman: caveman/SKILL.md allows full sentences ("voice, not broken grammar"), so replies stayed prose
  caveman: join(CAVEMAN_DIR, "ultracave", "SKILL.md"),
  adhd: join(GIT_DIR, "ayghri", "i-have-adhd", "skills", "i-have-adhd", "SKILL.md"),
}
const SUPERSEDES = "This section is the current state: it overrides any earlier ON or OFF notice in the conversation."
const HEADERS: Record<Mode, string> = {
  caveman: `CAVEMAN MODE ACTIVE. Apply this ruleset to every response, final reports included, until turned off. "stop caveman" or "normal mode" turns it off. ${SUPERSEDES}`,
  adhd: `ADHD MODE ACTIVE. Apply this ruleset to every response until turned off. "stop adhd mode" or "normal mode" turns it off. ${SUPERSEDES}`,
}
// The section alone did not hold: replies stayed prose. A short note beside each user prompt did.
const REMINDER_MSG = "caveman-bind-reminder"
const REMINDER =
  "Reminder: system section <caveman> (ultracave) applies to this reply, final report included. Fragments. Drop articles, copulas, 'I'."
// OFF is checked before ON: "stop adhd mode" contains the ON phrase "adhd mode".
const OFF_PHRASES: Array<[string, Mode[]]> = [
  ["stop caveman", ["caveman"]],
  ["stop adhd mode", ["adhd"]],
  ["normal mode", ["caveman", "adhd"]],
]
const ON_PHRASES: Array<[string, Mode[]]> = [
  ["caveman mode", ["caveman"]],
  ["adhd mode", ["adhd"]],
]

function loadRules(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").trim() || undefined
  } catch {
    return undefined // skill not installed: that section stays off
  }
}

// Newest entry wins; `enabled` is the caveman key kept from earlier versions of this extension.
function savedState(ctx: ExtensionContext): Partial<State> {
  const state: Partial<State> = {}
  for (const e of ctx.sessionManager.getBranch()) {
    if (e.type !== "custom" || e.customType !== STATE_ENTRY) continue
    const data = e.data as { enabled?: unknown; adhd?: unknown } | undefined
    if (typeof data?.enabled === "boolean") state.caveman = data.enabled
    if (typeof data?.adhd === "boolean") state.adhd = data.adhd
  }
  return state
}

export default function cavemanBind(pi: ExtensionAPI) {
  const rules: Record<Mode, string | undefined> = { caveman: loadRules(PATHS.caveman), adhd: loadRules(PATHS.adhd) }
  if (!rules.caveman && !rules.adhd) return
  let state: State = { caveman: true, adhd: true }

  const restore = (ctx: ExtensionContext): void => {
    state = { caveman: true, adhd: true, ...savedState(ctx) }
  }

  pi.on("input", async (event) => {
    const text = event.text.trim().toLowerCase()
    // short messages only: long pastes that quote "normal mode" must not flip a mode
    if (text.length > 40) return { action: "continue" }
    const match = (list: Array<[string, Mode[]]>) => list.filter(([p]) => text.includes(p)).flatMap(([, modes]) => modes)
    const off = match(OFF_PHRASES)
    const changes: Array<[Mode, boolean]> =
      off.length > 0 ? off.map((m) => [m, false]) : match(ON_PHRASES).map((m) => [m, true])
    let changed = false
    for (const [mode, value] of changes) {
      if (state[mode] !== value) {
        state[mode] = value
        changed = true
      }
    }
    if (changed) pi.appendEntry(STATE_ENTRY, { enabled: state.caveman, adhd: state.adhd })
    return { action: "continue" } // model still sees the phrase and confirms in one line
  })

  // Runs after `input`, so a toggle applies to the same run. Options are rebuilt per run: set every time.
  // An unchanged section adds nothing to the transcript; a toggle appends one section update or removal.
  pi.on("before_agent_start", async (event) => {
    const { sections } = event.systemPromptOptions
    for (const mode of MODES) {
      const text = rules[mode]
      if (state[mode] && text) sections[mode] = `${HEADERS[mode]}\n\n${text}`
      else delete sections[mode]
    }
    if (state.caveman && rules.caveman && event.messageType === "user") {
      return { message: { customType: REMINDER_MSG, content: REMINDER, display: false } }
    }
  })

  pi.on("session_start", async (_e, ctx) => restore(ctx))
  pi.on("session_tree", async (_e, ctx) => restore(ctx))
}
