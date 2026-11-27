export const meta = {
  name: 'omni-deliver',
  description: 'Delivers a track\'s tasks from the OmniState board: in a setup run, the task "Set up the project" first and alone, straight in the folder; clarity checks with a council in front of every question for the human, which goes on a node of the behaviour tree; implement and review in task worktrees, at most `implementers` tasks implementing and `reviewers` in review at once; then a lane that tests one task at a time in a worktree of its own, compares the built screen with the design boards the task links, and lands it on deliver/<track slug>, its regression tests and its write-back to Operations and Tables done once it has landed, outside the lane; a task that fails 5 tries (args.tries) is parked for the next run. A run also builds the tasks on other parts\' tracks that its tasks wait on, each in its part\'s repository, first. The run ends with deliver/<track slug> pushed and one pull request per repository, opened or updated, whose text is the report, which the Run thread gets too. Every git, omni and gh command runs in the host helper, reached through courier agents',
  whenToUse: 'Started by the human, never by another skill or workflow. Run it with the Workflow tool, as the workflow omni-deliver with args {track: "<name>"} (optional: implementers (3), reviewers (3), storyLimit, force, clarity, tests, tries (5), checks, models, agentTypes, helper), from a session in the main worktree of a folder linked to the track\'s project (omni link, or OMNI_PROJECT). The run may start in a folder without a git repository when the track has the task "Set up the project": while that task is not done, the run builds it first and alone, straight in the folder, and the other tasks the normal way once it has landed; a folder without a repository and no such task is refused, with the reason. That session needs the stories folder beside the folder, <folder>-stories, among its working directories, and the host helper at ~/.claude/omni/deliver-step.mjs, as make install-agent-tools links it; args.helper names another path. One run per folder: the helper\'s .omni/run.lock refuses a second live run, and force takes over a lock whose run the human knows is dead. args.clarity false skips the clarity phase: no clarity check runs in that run, the tasks go straight to delivery, and the report\'s notes say that clarity was skipped. args.tests says when regression tests are written: end, the default, once for the whole track, at the end of the first run after which no task of the track is open; now, that step at the end of this run, whatever is still open; task, after each task lands; off, none in this run. In every mode each task is tried by hand before it lands. args.checks ({fast, stack_up, stack, stack_reset, seed, lint}) sets checks on top of omni checks; every check command runs with OMNI_STORY and OMNI_RUN in its environment. args.models overrides the model of a role (clarity, council, impl, implRetry, review, verify, tests, final, docs, courier, and courierRetry, the model of a courier for every try after a miscopy), and args.agentTypes the agent type of a role: by default each role runs as omni-<role> (omni-impl for implRetry too), an agent type that lists only the tools the role needs, as make install-agent-tools links them into ~/.claude/agents/; a role whose type is not installed runs without it, which the log and the report\'s notes say once per type. Tasks land on deliver/<track slug>, never on the checkout\'s branch. A task of the track that waits on a task of another part\'s track gets that task built in the same run, in that part\'s repository (its folder linked with omni link <project> --part <part>=<path>), on deliver/<slug of the started track> there, and one pull request per repository; a part with no folder linked stops the start with that command. A question the council does not settle goes on a node of the track\'s behaviour tree, with a recommendation, and blocks only its own task; the run does not wait for the answer, and the next run takes the task up once every question of it is answered, with a new round of tries. A track without a behaviour tree gets a thread for such a question instead. A task that links a design board is built to it, and its verifier compares the built screen with each board: any difference sends the task back and uses a try. A verifier that could not exercise its task for a cause outside the task\'s code, such as a browser session that is gone or a stack that does not serve an API the task needs, says so with blocked and the reason: the task goes back to reviewed with no try used and no finding, the lane goes on with the next task, and the report names the task and the reason; a second task blocked so stops the lane for the rest of the run. A task is parked after its last failed try (args.tries, 5 by default): back in the backlog, not blocked, its findings open, its worktree removed but its branch story/<key> kept, and no thread; the next run tries it again, on that branch, its implementer told to continue from the commits there. A run takes a new task only while its agent calls leave room under 900 for the tasks in flight, at 90 each, the clarity checks in flight, at 20 each, the landed tasks\' tests in flight, at 30 each, and their write-backs in flight, at 5 each, and stops a task at 960, released with no try used; the next run carries on. An agent that returns nothing is asked again after 30 s and after 2 minutes, with no try used; agents that return nothing for 3 tasks in a row stop new claims. A task whose delivery stops on an error is released; when the same error stops a second task, the run takes no new task. A failed check that fails again on deliver/<slug> without the task, after stack_reset for a stack check, stops the lane for the rest of the run, and the task goes back to reviewed with no try used. None of this opens a thread: each is a line in the report. A task lands once its verifier has passed. With args.tests end or now, the track\'s regression tests are written once, by one author, in the lane worktree, after every task, write-back and clarity check of the run has ended, and land like a task; tests that do not land, or that find a defect, are dropped, and the report notes why. With args.tests task, its regression tests are written after it lands, by one author at a time, in the task\'s worktree: tests whose author cannot get them to land are dropped, as are tests that find a defect, which uses no try since the task has landed, and the report notes each. In a track with an Operations or a Tables doc, a docs agent writes what each landed task changed into them. The run ends, once every clarity check, every task\'s tests, every write-back and the track\'s tests have ended, with the journeys check of the tasks it landed and finish, after an error too: finish pushes deliver/<slug> and opens or updates one pull request with gh, into the branch the checkout had checked out, with the report as its text, and merges nothing. Where no pull request can be opened (no branch checked out, no remote, the base branch not on the remote, gh missing or unable to list pull requests there, nothing on deliver/<slug> that the base lacks), nothing is pushed and the report\'s second line says why and names the branch. finish then posts the report on the Run thread and gives the lock up.',
  phases: [
    { title: 'Start', detail: 'the helper takes the lock, opens the Run thread, reconciles claims and the lane worktree, sets deliver/<slug>, at HEAD again when its pull request was merged at its tip, and reads the checks; in a setup run it does nothing with git, which repo-open does once the setup task has landed' },
    { title: 'Unblock', detail: 'a blocked task whose questions on the behaviour tree are all answered, and whose threads all have a conclusion, gets each answer as a decision, its open findings resolved, and is unblocked, with a new round of tries; then retry-pass takes up each task parked after its last try: its open findings are resolved, and its tries count from 0' },
    { title: 'Setup', detail: 'in a setup run, the task "Set up the project" runs first and alone, straight in the folder, with no worktree and no lane: one implementer, setup-check, the fast command as a job there and one verifier, then setup-land and repo-open, which creates deliver/<slug> and the lane; no other task is claimed and no clarity check starts before it has landed, and a setup that does not land ends the run' },
    { title: 'Clarity', detail: 'none with args.clarity false, which the report\'s notes say; else beside the delivery, which takes the tasks in the board\'s order and waits for the check of the next one, not for the checks of those after it: one check per backlog task whose text, criteria, linked nodes or decisions changed, leaving out what the run itself writes, the links to the track\'s Operations and Tables docs and the decisions by agent, so that a human\'s decision starts a check and the run\'s own writes do not: a criterion that names a test becomes a test obligation, and one that asks for the write-back to Operations and Tables a write-back obligation, and once a task is checked its obligations come from these decisions alone; a minor gap takes its recommendation, the 3 blocking gaps of most impact go to the council and the rest take their recommendation, deferred by the cap; the council settles a question when all three members pick the same option and one quotes its source, or all three call the gap minor, or two pick the same option and one of the two quotes its source, a decision that then says 2 of 3 and names the pick of the third; what it cannot settle becomes a question on a node of the behaviour tree, with a recommendation, that blocks the task (a thread, in a track without a tree)' },
    { title: 'Deliver', detail: 'at most `implementers` tasks implementing at once, each slot free again once its task is implemented: claim, after which the board is listed for the next task, worktree, implementer (on implRetry from try 2, reading every finding by try from the board, as every agent reads its task itself, and building to the design boards the task links), files; then at most `reviewers` in review, with a verdict per criterion and every defect, from which the script decides, never judging a test obligation or the write-back; a failed review, or a failure in the lane, sends the task back for the next try, held where it failed until an implementer slot is free, ahead of new claims, then moved to the backlog and claimed in one step; after 3 failed tries the task is parked: in the backlog, not blocked, its findings open, its worktree removed and its branch story/<key> kept, no thread, and the next round\'s worktree is made on that branch again, once what an older run left registered of it is pruned or moved into place, its first implementer told to continue from the commits there; a worktree an implementer left on another branch goes back on story/<key> when it is clean, and the next implementer is told which commits to bring over; a question goes to the council first, and one it does not settle goes on a node of the behaviour tree and blocks only its own task' },
    { title: 'Lane', detail: 'one task at a time in the lane worktree <stories dir>/_lane: lane-prepare rebases story/<key> onto deliver/<slug> and checks it out, detached (a conflict or a missing worktree sends the task back with no try used, but from the third conflict of a task in a run; uncommitted changes, a rebase left in progress, an index.lock or another branch use one; trouble that is not the task\'s stops the lane); fast, stack_up and stack run there as jobs, the run\'s first stack_up after stack_reset, for what a stopped run left on the stack, and a failed one runs again on the base, after stack_reset for a stack check, where failing too stops the lane and passing uses a try; a verifier runs every criterion but the test obligations and the write-back, and compares the built screen with each design board the task links, the images design-export wrote once per run beside the boards\' tags: a part missing or extra, another order or place, other text, a missing state, a colour or a type style that is not the board\'s, but not size or position; any criterion not met or difference from a board is a finding and uses a try, but a verifier that returns blocked, for it could not open or exercise the screen or the API the criteria need for a cause outside the task\'s diff, judges nothing: the task goes back to reviewed with no try used and no finding, the lane goes on, the report\'s notes name the task and the reason, and a second task blocked so stops the lane for the rest of the run; lane-clean throws away what it left uncommitted, and lane-land moves deliver/<slug> by a compare-and-swap, makes the task done and keeps its worktree for its test author, after which a docs agent writes the task\'s changes into Operations and Tables, one write-back at a time, outside the lane; after a failure the lane goes back to the tip, and the stack, when it holds the task\'s build, is reset with stack_reset and rebuilt there' },
    { title: 'Tests', detail: 'with args.tests end, the default: none per task; once the run has ended its tasks, write-backs and clarity checks and tests-due finds no task of the track open (with now, whatever is open) and deliver/<slug> moved since the track\'s tests last landed, one author writes them for the whole track in the lane worktree, idle at the tip, and commits there; lane-clean, its check as a job, lane-clean and tests-land, which lands them by the compare-and-swap and records where they are up to; a red check or a refused landing gets the author once more, and a second failure, a defect, a question or an author that is blocked or returns nothing drops them, with a note; with off, none. With task: a landed task\'s regression tests, outside the lane\'s lock, one author at a time: tests-prepare brings the task\'s worktree to the tip of deliver/<slug>, the author writes and commits there, never using the stack, and its questions go to the council; then a short turn in the lane, where lane-prepare rebases story/<key> onto the tip, the author\'s check runs as a job, with no fast, stack_up or stack check, and lane-land lands the tests and removes the worktree; a turn that fails, on a rebase conflict, a red check or a refused landing, gets the author once more, and a second failure drops the tests, as does a defect, which uses no try since the task has landed, a question the council does not settle, an author that is blocked or returns nothing, a lane that has stopped and the hard cap: the report notes each task that landed without regression tests' },
    { title: 'Report', detail: 'once every clarity check, every task\'s tests and every write-back have ended, the journeys check of the tasks landed, which runs no check and is told the lane\'s last one; then finish pushes deliver/<slug> and opens or updates one pull request with gh into the branch the checkout had checked out, with the report as its text, merging nothing, or says in the report\'s second line why there is none; posts the report, with the pull request\'s address, on the Run thread: the tasks built, waiting on a question, failed (parked after their last try, with the last try\'s findings), waiting for another task and not started, the boards not compared, the pending human checks, the council\'s counts, with how many it settled by a majority of 2, the notes, the journeys and the timings; and gives the lock up' },
  ],
}

// omni-deliver as a native workflow (tasks/omni-deliver-native-design.md).
// The script holds the flow: which story goes where, attempts and retries,
// the council, the lane's lock and the report.
// It has no files, no processes and no clock, so every git, omni and check
// command runs in the host helper, workflows/deliver-step.mjs, which a
// courier agent runs for each step, or for a batch of steps that always
// follow each other. No agent writes to the board itself, and
// no courier carries story content: each agent reads its story from OmniState
// with omni story read, and the helper gives the script only small facts. Nor
// does a courier carry an agent's text: the helper writes it to the board
// from the file the agent wrote its result to.

// ---- args ------------------------------------------------------------------
const A = args && typeof args === 'object' ? args : {}
if (typeof A.track !== 'string' || !A.track.trim()) throw new Error('Pass the track: args {track: "<name>"}')
const track = A.track
const implementers = Number.isInteger(A.implementers) && A.implementers > 0 ? A.implementers : 3
const reviewers = Number.isInteger(A.reviewers) && A.reviewers > 0 ? A.reviewers : 3
// The distinct stories a run takes at most, for a first run on a track.
const storyLimit = Number.isInteger(A.storyLimit) && A.storyLimit > 0 ? A.storyLimit : Infinity
// clarity false: no clarity check runs in this run, and the tasks go straight
// to delivery.
const skipClarity = A.clarity === false
// When regression tests are written. end, the default: once, for the whole
// track, at the end of the first run after which no task of the track is
// open. now: that step at the end of this run, whatever is still open. task:
// after each task lands, by a test author of its own. off: none in this run.
// In every mode the verifier tries each task by hand before it lands.
const TESTS_MODES = ['end', 'now', 'task', 'off']
const testsMode = TESTS_MODES.includes(A.tests) ? A.tests : 'end'
// Where make install-agent-tools links the helper. The script cannot read
// HOME; the courier's shell expands the ~.
const HELPER = typeof A.helper === 'string' && A.helper ? A.helper : '~/.claude/omni/deliver-step.mjs'
// Opus judges and takes over rework, Sonnet builds the first attempt, Haiku
// carries the steps.
const MODELS = { clarity: 'opus', council: 'opus', impl: 'sonnet', implRetry: 'opus', review: 'opus', verify: 'opus', tests: 'opus', final: 'opus', docs: 'sonnet', courier: 'haiku', courierRetry: 'opus', ...(A.models || {}) }
// Each role's agent type lists only the tools the role needs, since every
// tool definition is in an agent's starting context: the agent files in
// workflows/agents/, which make install-agent-tools links into
// ~/.claude/agents/. A tool a machine lacks, such as the browser's, is left out.
const AGENT_TYPES = { clarity: 'omni-clarity', council: 'omni-council', impl: 'omni-impl', implRetry: 'omni-impl', review: 'omni-review', verify: 'omni-verify', tests: 'omni-tests', final: 'omni-final', docs: 'omni-docs', courier: 'omni-courier', ...(A.agentTypes || {}) }

// Attempts a story gets since the human's latest answer: args.tries, 5 when
// it is not a whole number above 0.
const MAX_ATTEMPTS = Number.isInteger(A.tries) && A.tries > 0 ? A.tries : 5
// Blocking questions one clarity check asks; the rest take their
// recommendation, deferred by the cap.
const CLARITY_QUESTIONS = 3
// An implementer or reviewer runs again after each question the council
// settles. Past this many in one attempt, the next question goes to the
// human, so that a stream of settled questions cannot run on.
const QUESTIONS_PER_ATTEMPT = 3
// The runtime stops a workflow at 1000 agent calls, couriers included. One
// story used 89, through three failed passes of the lane, when every step
// had a courier of its own; with the steps that follow each other in one
// call, such a story makes about 50, and a clean one 10 couriers. A story is
// claimed, and a clarity check started, only while the calls made and those
// set aside for the work in flight, stories and clarity checks, leave room
// under AGENT_CAP; the next run carries on. Work that reaches HARD_CAP all the same stops there: its story
// is released with no attempt used.
// The tests of a story that has landed are set aside for too, from its
// landing until they have landed or are dropped. Such a chain makes 5 calls
// when all goes well, and 23 when its author has two questions settled (6
// each: the council's 3, the decision, the context, the author again) and
// its first turn in the lane fails (the prepare, 2 authors, and 4 for each
// turn in the lane): TESTS_CALLS leaves room past that.
// A landed task's write-back is set aside for too, until it has ended: its
// docs agent, asked twice more when it returns nothing, and the two waits.
const AGENT_CAP = 900
const HARD_CAP = 960
const STORY_CALLS = 90
const CHECK_CALLS = 20
const TESTS_CALLS = 30
const DOCS_CALLS = 5
const COUNCILS = 2
// Rebase conflicts that send a story back with no attempt used, per story in
// a run. One the implementer resolves by a merge, which the lane's rebase
// meets again, would otherwise cycle with no end.
const CONFLICTS = 2
const COURIER_RETRIES = 3
// A review that leaves a criterion without a verdict is asked again this
// many times.
const REVIEW_RETRIES = 2
// The seconds one courier waits for a job, within its Bash call.
const JOB_WAIT = 480
// An agent that returns nothing is asked again after each of these waits, in
// seconds, with no attempt used. Agents that return nothing for this many
// stories in a row stop the run taking stories.
const AGAIN_AFTER = [30, 120]
const EMPTY_STORIES = 3

let agentCalls = 0
// Set once the run stops taking new work for the cap.
let capped = false
// Whether the calls made, and those set aside for that many stories, clarity
// checks and landed stories' tests in flight, and for the write-backs in
// flight, fit under AGENT_CAP.
const fits = (stories, checksInFlight, testsInFlight) => agentCalls + STORY_CALLS * stories + CHECK_CALLS * checksInFlight + TESTS_CALLS * testsInFlight + DOCS_CALLS * docsRuns.size <= AGENT_CAP
// Notes for the run's report.
const notes = []
// An agent type this machine has not installed: the runtime refuses it at
// once, and its role runs without it, as the default agent, for the rest of
// the run. A type's first call holds back the others of that type until the
// runtime has refused it or a few turns have passed, so that the type is
// tried once; a call that tries it all the same falls back too.
const missingTypes = new Set()
const tried = new Map()
const notFound = (e, type) => String((e && e.message) || e).includes(`agent type '${type}' not found`)
const missingType = (type, role) => {
  if (missingTypes.has(type)) return
  missingTypes.add(type)
  const line = `agent type ${type} is not installed (make install-agent-tools); running role ${role} without it`
  log(line)
  notes.push(line)
}
const turns = async (n) => { for (let i = 0; i < n; i++) await null }
const typed = async (role, prompt, opts) => {
  const type = AGENT_TYPES[role]
  if (type && tried.has(type)) await tried.get(type)
  if (!type || missingTypes.has(type)) return agent(prompt, opts)
  let call
  try { call = Promise.resolve(agent(prompt, { ...opts, agentType: type })) } catch (e) { call = Promise.reject(e) }
  if (!tried.has(type)) {
    let open
    tried.set(type, new Promise((resolve) => { open = resolve }))
    call.then(open, (e) => { if (notFound(e, type)) missingType(type, role); open() })
    turns(10).then(open)
  }
  try {
    return await call
  } catch (e) {
    if (!notFound(e, type)) throw e
    missingType(type, role)
    return agent(prompt, opts)
  }
}
// past: the cleanup of work stopped at HARD_CAP, which the cap lets through.
const ask = (role, prompt, opts, model = MODELS[role], past = false) => {
  if (agentCalls >= HARD_CAP && !past) throw Object.assign(new Error(`the run has made ${agentCalls} agent calls, at its hard cap of ${HARD_CAP}`), { atCap: true })
  agentCalls++
  return typed(role, prompt, { ...opts, model })
}

// At most n holders at once; the others wait their turn, first come first
// served, after those that asked to go ahead.
const semaphore = (n) => {
  let free = n
  const ahead = []
  const queue = []
  const acquire = (first = false) => {
    if (free > 0) {
      free--
      return Promise.resolve()
    }
    return new Promise((resolve) => (first ? ahead : queue).push(resolve))
  }
  const release = () => {
    const next = ahead.shift() || queue.shift()
    if (next) next()
    else free++
  }
  const run = async (task) => {
    await acquire()
    try { return await task() } finally { release() }
  }
  return { acquire, release, run }
}

// ---- the courier -----------------------------------------------------------
// 32-bit FNV-1a over the string's UTF-16 code units, as 8 lowercase hex
// digits. The helper carries its own copy; a test checks that the two agree.
function fnv1a(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`
// A path as a command carries it: quoted when the shell would read anything
// in it, with a leading ~/ left outside the quotes so that it still expands.
const shellPath = (p) => (/^~?[\w@%+=:,./-]+$/.test(p) ? p : p.startsWith('~/') ? `~/${quote(p.slice(2))}` : quote(p))

const COURIER_SCHEMA = {
  type: 'object',
  required: ['exitCode', 'output'],
  properties: {
    exitCode: { type: 'integer', description: 'The exit code of the command' },
    output: { type: 'string', description: 'What the command printed on standard output, exactly as printed' },
  },
}
// The payload goes through a file the Write tool creates, so that it never
// meets shell quoting or command hooks, and the Bash command stays short. A
// wait step can take 8 minutes, past the Bash tool's default of 2.
const courierPrompt = (command, file, payload) => `You are a courier: you carry one step of a workflow to its host helper. Do exactly what follows, and nothing else.
${file ? `
1. Write the payload. Use the Write tool to create this file:
${file}
Its whole content is the one line between the two marker lines below, copied character for character: change, add or drop nothing, not a space, a quote or a backslash. If the Write tool refuses because the file exists, Read the file, then Write it.
<<<PAYLOAD
${payload}
PAYLOAD>>>
` : ''}
${file ? '2' : '1'}. Run the helper. Use the Bash tool, with its timeout set to 600000, to run this command exactly as written, once:
${command}

Return exitCode, the exit code of the command, and output, what it printed on standard output, exactly as printed. Run nothing else, and fix or retry nothing: the workflow checks the output.`

// What a courier brought back: the helper's body once the envelope's hash
// matches its body and the helper received what the script sent, else what
// went wrong. The answer is the last line that starts as the helper's does,
// so that a warning the shell or node prints around it changes nothing.
const unpack = (r, expected) => {
  if (!r) return { problem: 'the courier returned nothing' }
  if (r.exitCode !== 0) return { problem: `the helper exited with ${r.exitCode}` }
  const line = String(r.output).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('{"body":')).pop()
  if (!line) return { problem: 'its output holds no answer of the helper' }
  let out
  try { out = JSON.parse(line) } catch { return { problem: 'its output is not JSON' } }
  if (!out || typeof out !== 'object' || !out.body || typeof out.body !== 'object' || typeof out.hash !== 'string') return { problem: 'its output is not the helper\'s answer' }
  if (out.hash !== fnv1a(JSON.stringify(out.body))) return { problem: 'its output does not match its hash: the courier changed it' }
  if (out.body.received !== expected) return { problem: `the helper received another payload than the script sent${out.body.error ? `: ${out.body.error}` : ''}` }
  return { body: out.body }
}

// The start track's unit: the run root, its delivery branch and its lane.
let runId = null
let root = null
let branch = null
let laneDir = null
// A run can build the tasks of other tracks that the start track's tasks wait
// on, each in its part's repository: start gives those units, and every
// answer that names such a task gives its track (trackOf), which each step of
// that task carries, so that the helper runs it on that track's board. A run
// of one track has neither, and every step goes as it always did.
let units = []
const trackOf = new Map()
const learn = (body) => {
  if (body && body.trackOf && typeof body.trackOf === 'object') for (const [key, t] of Object.entries(body.trackOf)) trackOf.set(key, t)
  return body
}
// A story's unit: a task of another track in a repository of its own builds
// there, in that repository's lane, on its delivery branch, with its checks;
// one of another track in the start repository shares the start's lane,
// branch and checks, under its own track; any other is the start track's.
const unitOf = (key) => {
  const t = key ? trackOf.get(key) : undefined
  const u = t ? units.find((x) => x.track === t) : undefined
  if (u && u.tipDir) return { track: t, root: u.root, laneDir: u.laneDir, branch: u.branch, checks: u.checks }
  return { track: t || track, root, laneDir, branch, checks }
}
let current = 'Start'
const enter = (title) => {
  current = title
  phase(title)
}

// Op ids count per label and story, so that a story's steps get the same ids
// however the stories in flight interleave: a resumed run then gives a step
// the id its first run gave it, and the helper answers it from its record
// instead of writing it twice.
const opCounts = new Map()
const opIdOf = (base) => {
  const clean = base.replace(/[^A-Za-z0-9._-]+/g, '-')
  const n = (opCounts.get(clean) || 0) + 1
  opCounts.set(clean, n)
  return `${clean}-${n}`
}

// A courier that failed, and a step the helper says may work again (retry
// true: a payload that came wrong, a command that failed), are tried again
// with the same opId: the helper answers a write it made from its record,
// and carries on a write it left half done. A start that failed has given
// the lock up, so its repeat starts again. A step the helper refused for
// good (retry false: the board refused the write, another run holds the
// lock, a story worktree with no story/<key> to go back on) is not tried
// again. Nor is one whose agent's result file was missing or held something
// else, which cannot change once its agent has finished: the error names the
// file as outFile, and step() carries its parts another way. A batch that
// failed names the sub-step that stopped it, as step.
// A courier that miscopied the payload or changed the output tends to make
// the same slip again (one dropped the same node ID four times running), so
// every try after one goes to courierRetry.
const MISCOPIED = /the courier changed it|another payload than the script sent/
const carry = async (name, prompt, expected, label, past = false, phase = current) => {
  let problem = ''
  let model = MODELS.courier
  for (let i = 0; i <= COURIER_RETRIES; i++) {
    if (i) log(`${label}: ${problem}; trying again (${i} of ${COURIER_RETRIES})`)
    if (MISCOPIED.test(problem)) model = MODELS.courierRetry
    const { body, problem: wrong } = unpack(await ask('courier', prompt, { label, phase, schema: COURIER_SCHEMA, effort: 'low' }, model, past), expected)
    if (body && body.ok === true) return body
    const failed = body && typeof body.step === 'string' ? body.step : name
    if (body && body.retry !== true) throw Object.assign(new Error(`${label}: ${failed} failed: ${body.error}`), typeof body.outFile === 'string' ? { outFile: body.outFile } : {})
    problem = wrong || `${failed} failed: ${body.error}`
  }
  throw new Error(`${label}: ${problem}, after ${COURIER_RETRIES} retries`)
}

// ---- what agents return, as files --------------------------------------------
// A courier cannot copy an agent's long text exactly: a finding with a
// reviewer's evidence, a few KB of escaped JSON, failed the copy 4 times. So
// every role agent also writes its result, the object it returns, to a file
// in the run's out folder, and a payload names the parts of it a step writes:
// part(r, path) for a text in it, list(r, path) for a list of strings,
// words(...) for a text of literal strings and parts, each part trimmed by
// the helper. step() turns them into {$out, at} and
// {$join}, and gives each file the fnv1a of the parts it takes from the
// object the agent returned; the helper reads the file and refuses parts that
// hash otherwise (deliver-step.mjs).
// act() puts the file on the result itself, under WRITTEN, with the role,
// model and label that wrote it: the runtime may hand the script a copy of
// the object an agent returned, so nothing hangs on its identity. A part of
// a result with no file on it is the script's mistake, and throws.
const WRITTEN = '$written'
const PART = Symbol('part')
const WORDS = Symbol('words')
const valueAt = (r, at) => at.reduce((v, k) => (v !== null && typeof v === 'object' && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined), r)
const writtenOf = (r, at) => {
  const w = r && typeof r === 'object' ? r[WRITTEN] : undefined
  if (!w || typeof w.file !== 'string') throw new Error(`the script names the part ${JSON.stringify(at)} of an agent's result with no result file on it`)
  return w
}
// A part of an agent's result that is a text, else the fallback, a literal.
const part = (r, at, fallback = '') => {
  const w = writtenOf(r, at)
  const value = valueAt(r, at)
  return typeof value === 'string' && value.trim() ? { [PART]: true, file: w.file, at, value, r } : fallback
}
// A list of strings in an agent's result, such as a defect's files.
const list = (r, at) => {
  const w = writtenOf(r, at)
  const value = valueAt(r, at)
  return Array.isArray(value) && value.length ? { [PART]: true, file: w.file, at, value, r } : []
}
const words = (...parts) => ({ [WORDS]: parts.flat() })
const encode = (fields) => {
  const files = []
  const parts = []
  const walk = (v) => {
    if (v && v[PART]) {
      let i = files.indexOf(v.file)
      if (i === -1) {
        i = files.push(v.file) - 1
        parts.push([])
      }
      parts[i].push(v.value === undefined ? null : v.value)
      return { $out: i, at: v.at }
    }
    // A text of literals only, such as one whose parts went inline, is joined
    // here: the helper reads $join only in a payload with outs.
    if (v && v[WORDS]) {
      const joined = v[WORDS].map((p) => (typeof p === 'string' ? p : walk(p)))
      return joined.every((p) => typeof p === 'string') ? joined.join('') : { $join: joined }
    }
    if (Array.isArray(v)) return v.map(walk)
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    return v
  }
  const out = walk(fields)
  return files.length ? { ...out, outs: files.map((file, i) => ({ file, hash: fnv1a(JSON.stringify(parts[i])) })) } : out
}
// The prompt's section that asks for the file.
const resultFile = (file) => `## Your result, as a file
The workflow writes to the board from a file of yours, not from a copy of your words. Before you return, use the Write tool to create this file:
${file}
Its whole content is your result as JSON: the same object you return, with the same fields and the same text, character for character. If the Write tool refuses because the file exists, Read the file, then Write it.
`
// A role agent, whose result the script may write to the board: the prompt,
// a function of the file, asks for that file as well.
const act = async (role, prompt, opts, model = MODELS[role]) => {
  const file = `${root}/.omni/runs/${runId}/out/${opIdOf(opts.label)}.json`
  const r = await ask(role, prompt(file), opts, model)
  return r && typeof r === 'object' && !Array.isArray(r) ? { ...r, [WRITTEN]: { file, role, model, label: opts.label } } : r
}

// ---- a result file the helper cannot take ------------------------------------
// An agent that wrote no file, or another object than it returned, is a slip
// of that agent: the file cannot change once it has finished, so the helper
// refuses it for good (outFile), and step() carries that file's parts another
// way, in this order: inline, as before the files, when they are short
// (CARRY_LIMIT characters in all); else from a file the same role writes
// again from the result, asked once per file; else inline, cut to
// CARRY_LIMIT characters, saying so. No story stops on a missing file.
const CARRY_LIMIT = 500
const CUT = '[cut: the agent\'s full result could not be carried]'
// A result file → the promise of the file its role wrote it to again.
const rewrites = new Map()
const AGAIN_SCHEMA = { type: 'object', required: ['written'], properties: { written: { type: 'boolean', description: 'true once the file is written' } } }
const againPrompt = (file, result) => `An agent of a workflow returned the result below, but its result file is missing or holds something else, and the workflow writes to the board from that file. Write it, and do nothing else: run no command and change no other file.

Use the Write tool to create this file:
${file}
Its whole content is the one line between the two marker lines below, copied character for character: change, add or drop nothing, not a space, a quote or a backslash. If the Write tool refuses because the file exists, Read the file, then Write it.
<<<RESULT
${JSON.stringify(result)}
RESULT>>>

Then return written true.`
const rewrite = (r, past, phase = current) => {
  const w = r[WRITTEN]
  if (!rewrites.has(w.file)) {
    const file = w.file.replace(/\.json$/, '-again.json')
    const { [WRITTEN]: _, ...result } = r
    // An agent that cannot be asked, at the hard cap too, leaves the cut.
    rewrites.set(w.file, Promise.resolve().then(() => ask(w.role, againPrompt(file, result), { label: `again:${w.label}`, phase, schema: AGAIN_SCHEMA }, w.model, past)).then(() => file, (e) => {
      log(`${w.label}: its result could not be written again: ${(e && e.message) || e}`)
      return null
    }))
  }
  return rewrites.get(w.file)
}
// Files the helper refused: a part of one is never sent from it again.
const lost = new Set()
// The parts in a step's fields, and the fields with some of them replaced.
const partsIn = (v, found = []) => {
  if (v && v[PART]) found.push(v)
  else if (v && v[WORDS]) v[WORDS].forEach((p) => partsIn(p, found))
  else if (Array.isArray(v)) v.forEach((x) => partsIn(x, found))
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => partsIn(x, found))
  return found
}
const mapParts = (v, fn, joined = false) => {
  if (v && v[PART]) return fn(v, joined)
  if (v && v[WORDS]) return { [WORDS]: v[WORDS].map((p) => (typeof p === 'string' ? p : mapParts(p, fn, true))) }
  if (Array.isArray(v)) return v.map((x) => mapParts(x, fn, joined))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapParts(x, fn, joined)]))
  return v
}
const textOf = (value) => (Array.isArray(value) ? value.join('') : String(value))
// A part as a literal: trimmed in a text, as the helper trims it, and cut to
// `room` characters when given.
const literal = (node, joined, room = Infinity) => {
  if (Array.isArray(node.value)) {
    let used = 0
    return node.value.filter((x) => (used += String(x).length) <= room)
  }
  const text = joined ? node.value.trim() : node.value
  return text.length <= room ? text : `${text.slice(0, room).trimEnd()}… ${CUT}`
}
// The room each part gets when they are cut: an even share of CARRY_LIMIT,
// a short one leaving what it does not use to the others.
const shares = (nodes) => {
  const room = new Map()
  let left = CARRY_LIMIT
  const order = [...nodes].sort((a, b) => textOf(a.value).length - textOf(b.value).length)
  for (const [i, n] of order.entries()) {
    const take = Math.min(textOf(n.value).length, Math.floor(left / (order.length - i)))
    room.set(n, take)
    left -= take
  }
  return room
}
// The fields with the parts from `file` carried another way, or null when
// they name none.
const recover = async (fields, file, label, past, phase) => {
  const nodes = partsIn(fields).filter((n) => n.file === file)
  if (!nodes.length) return null
  lost.add(file)
  const size = nodes.reduce((s, n) => s + textOf(n.value).length, 0)
  if (size <= CARRY_LIMIT) {
    log(`${label}: ${file} cannot be read as its agent returned it; its ${size} characters go in the payload`)
    return mapParts(fields, (n, joined) => (n.file === file ? literal(n, joined) : n))
  }
  // Parts from their agent's own file get it written again; parts from a file
  // written again already are cut.
  const again = nodes[0].r[WRITTEN].file === file ? await rewrite(nodes[0].r, past, phase) : null
  if (again && !lost.has(again)) {
    log(`${label}: ${file} cannot be read as its agent returned it; its agent wrote it again, to ${again}`)
    return mapParts(fields, (n) => (n.file === file ? { ...n, file: again } : n))
  }
  log(`${label}: ${file} cannot be read as its agent returned it, nor written again; its ${size} characters go in the payload cut to ${CARRY_LIMIT}`)
  const room = shares(nodes)
  return mapParts(fields, (n, joined) => (n.file === file ? literal(n, joined, room.get(n)) : n))
}
// One courier call to the helper. Its payload, wrap(opId, fields), goes in a
// file under the run's folder, and the command carries the payload's hash. A
// payload the helper refuses for an agent's result file goes again, with that
// file's parts carried another way (recover), under an opId of its own.
// phase: the progress group of its courier, when not the run's current one.
const send = async (name, courier, opId, wrap, fields, past, phase) => {
  let sent = fields
  for (let n = 0; ; n++) {
    const id = n ? `${opId}.r${n}` : opId
    const payload = JSON.stringify(encode(wrap(id, sent)))
    const file = `${root}/.omni/runs/${runId}/in/${id}.json`
    const command = `node ${shellPath(HELPER)} ${name} --run ${runId} --payload ${shellPath(file)} --hash ${fnv1a(payload)}`
    try {
      const body = learn(await carry(name, courierPrompt(command, file, payload), fnv1a(payload), courier, past, phase))
      for (const r of Array.isArray(body.results) ? body.results : []) learn(r)
      return body
    } catch (e) {
      const next = e && e.outFile ? await recover(sent, e.outFile, courier, past, phase) : null
      if (!next) throw e
      sent = next
    }
  }
}
// A step about a task of another track carries that track, unless its caller
// gave one: the helper refuses that task's key on the start track's board,
// and a lane step without a key (lane-reset, lane-clean ...) takes the track
// to find the task's repository.
const tracked = (fields, key) => {
  const t = key ? trackOf.get(key) : undefined
  return t && fields.track === undefined ? { ...fields, track: t } : fields
}
// One host step. opId: the one the caller took for the step already, as
// job() does.
const step = (name, fields = {}, { label = name, key = fields.key, past = false, opId = opIdOf(key ? `${label}-${key}` : label), phase } = {}) =>
  send(name, key ? `courier:${name}:${key}` : `courier:${name}`, opId, (id, sent) => ({ opId: id, ...sent }), tracked(fields, fields.key || key), past, phase)
// Several host steps in one courier call, for steps that always follow each
// other with nothing to decide in between: [name, fields] pairs, which the
// helper's batch runs in order, each under the opId <opId>.<n>, n from 1. It
// stops at the first that fails, whose name the error carries, and a repeat
// carries on after those that were applied. Gives their bodies, in order. One
// step goes as itself, and none makes no call. The courier is named after
// the steps, a row of the same one once.
const steps = async (list, { key, past = false, opId, phase } = {}) => {
  if (!list.length) return []
  if (list.length === 1) return [await step(list[0][0], list[0][1], { key, past, phase, ...(opId ? { opId } : {}) })]
  const names = list.map(([name]) => name).filter((name, i, all) => name !== all[i - 1]).join('+')
  const batch = await send('batch', key ? `courier:${names}:${key}` : `courier:${names}`, opId || opIdOf(key ? `${names}-${key}` : names), (id, sent) => ({ opId: id, steps: sent }), list.map(([name, fields = {}]) => ({ name, fields: tracked(fields, fields.key || key) })), past, phase)
  return batch.results
}

// ---- the design ------------------------------------------------------------
// A task points at a board with a link to a design doc: context gives them as
// boards. The track's boards are exported once per run, by design-export,
// before the first implementer or verifier of a task that has boards. An
// export that fails stops no task: the run notes it once, the prompts name
// only omni design read, and the verifier compares from the tags.
let design = null
const designFor = (ctx) => {
  if (!ctx.boards || !ctx.boards.length) return null
  if (!design) {
    design = step('design-export', {}).then((b) => ({ dir: b.dir }), (e) => {
      if (e && e.atCap) {
        design = null
        throw e
      }
      const why = String((e && e.message) || e).replace(/^courier:design-export: (design-export failed: )?/, '').replace(/^the design could not be exported: /, '')
      notes.push(`The design could not be exported: ${why}`)
      log(`The design could not be exported: ${why}; the prompts name omni design read instead`)
      return { failed: why }
    })
  }
  return design
}

// ---- prompts ---------------------------------------------------------------
// An omni command as an agent runs it, as this run and in the track: the
// story's own, when key names one, since a story of another track is no
// story of the start track's. The project needs no naming: omni finds the
// link of the main worktree from any git worktree of it.
const omniAs = (role, key) => `OMNI_RUN=${runId} OMNI_ROLE=${role} OMNI_TRACK=${quote(unitOf(key).track)} omni`
const READ_ONLY = 'You are read-only: you change no file but your result file, make no commit, and write nothing to the board.'
const BOARD = `## The board
The workflow makes every write to the board itself, through its helper, from what you return. Never run an omni command that writes (a story claim, move, finding, decision, edit or block, a post, a thread create); reading with omni is fine.`

// Every agent reads the story from OmniState itself, with omni story read:
// no courier carries its text, its criteria, its decisions or its findings,
// which a courier could not copy back exactly once they grew long. The script
// has only the facts the helper's context gives (the attempt, how many
// criteria and findings, which criteria are test obligations), and the
// prompt keeps what depends on them.
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
const range = (n) => Array.from({ length: n }, (_, i) => i)
const storyRead = (ctx, role) => `\`${omniAs(role, ctx.key)} story read ${ctx.key} --json\``
// decisions: what the agent does with the story's decisions. docs: whether
// it reads the linked docs. findings: what it does with the open findings,
// for an implementer or a reviewer; the others leave them alone.
const storySection = (ctx, role, { decisions, docs = true, findings = '' }) => `## The story
Read the story ${ctx.key} first, from OmniState, with ${storyRead(ctx, role)}. It prints the story as JSON:
- title and text: what the story is; files_planned: the files it plans to change; blocked_by: the ids of the stories it waits on.
- criteria: its acceptance criteria, numbered from 0 in the order they come; human_check true marks one that a human confirms later.
- decisions: each a question, the choice taken, and by whom, agent or human. ${decisions}${docs ? `
- links: each one with a doc_id and a node_id is a node of a doc the story links. Read the linked nodes of each of those docs in one call, with \`${omniAs(role, ctx.key)} doc read <doc_id> --node <node_id>\`, with one --node for each node of that doc: it prints each node with what is inside it. A doc can be hundreds of KB, so read one whole, without --node, only when a linked node cannot be understood without the rest of it.` : ''}${ctx.nodes && ctx.nodes.length ? `
- covered nodes: the story covers the nodes of the track's behaviour tree that its text lists (${ctx.nodes.join(', ')}). Read each one with \`${omniAs(role, ctx.key)} behaviour read <node id>\`. An answered question on a node is settled: take its answer as the spec. A rule that reaches the node binds the story. An open question is not decided: do not build, judge or test as if it were.` : ''}${findings ? `
- findings: each with its stage, text, files and resolved. An open one has resolved false: one whose text starts with [attempt N] is what failed attempt N of this round, and one without that number used no attempt, such as a rebase conflict. A resolved one whose text starts with [attempt N] is from an earlier round, and says what failed then. ${findingCounts(ctx, findings)}` : ''}`
const findingCounts = (ctx, task) => {
  const { open, uncounted, earlier } = ctx.findings
  if (!open && !uncounted && !earlier) return 'The story has no finding now.'
  return `The story has ${plural(open, 'open finding', 'open findings')} of earlier attempts, ${plural(uncounted, 'open finding', 'open findings')} that used no attempt, and ${plural(earlier, 'finding', 'findings')} from an earlier round. ${task}`
}
// The criteria by number, with the test obligations, which the lane's test
// author owns, and the write-back, which the docs agent does once the task has
// landed; clarity, which decides them, is told none.
const writeBackOf = (ctx) => ctx.writeBack || []
const owedList = (ctx) => `${ctx.obligations.length ? `${ctx.obligations.length === 1 ? 'Criterion' : 'Criteria'} ${ctx.obligations.join(', ')} ${ctx.obligations.length === 1 ? 'is a test obligation' : 'are test obligations'}` : 'No criterion is a test obligation'}${writeBackOf(ctx).length ? `. ${writeBackOf(ctx).length === 1 ? 'Criterion' : 'Criteria'} ${writeBackOf(ctx).join(', ')} ${writeBackOf(ctx).length === 1 ? 'is' : 'are'} the write-back, which comes after landing: the workflow's docs agent writes \`Operations\` and \`Tables\` once the task has landed` : ''}`
// Criteria nobody judges before landing: the test obligations and the write-back.
const unjudged = (ctx) => new Set([...ctx.obligations, ...writeBackOf(ctx)])
const criteriaSection = (ctx, owed = true) => `## Acceptance criteria
${ctx.criteria ? `The story's ${plural(ctx.criteria, 'criterion', 'criteria')}, numbered from 0 to ${ctx.criteria - 1} in the order the story gives them.${owed ? ` ${owedList(ctx)}.` : ''}` : 'The story has no criteria.'}`

const TWO_IMPLEMENTATIONS = `
## The two-implementation test (MUST apply to every acceptance criterion)
For each criterion, imagine two implementations a reasonable developer could build
that BEHAVE DIFFERENTLY. If both satisfy the criterion's wording, the criterion does
not decide the behaviour: it is a gap. Example: "an inverted limit gets a defined
result" is met both by rejecting with 422 and by accepting, so it is a gap; "fails
with HTTP 422 and the detail X" is not.
- Words like handled, supported, works, correctly, gracefully, appropriate, sensible,
  a defined result, as expected often mark a gap; the test above decides.
- A general principle elsewhere in the spec fills a gap only when it names this exact
  case. When you believe a principle points to an answer, it is still a gap: give
  that answer as the recommendation.
- Not a gap: a criterion with a concrete observable outcome, standard checks
  (typecheck, lint, build), and choices the spec leaves to the implementer on purpose
  (internal structure, names, which helper to use).
For each gap give the question, two or more concrete options, and your recommended
option with the spec text behind it.
`
const BLOCKING_OR_MINOR = `
## Blocking or minor (decide for every gap)
Judge each criterion as written, at the case it describes. Not every open case is
worth a stop: an answer to a minor question only makes the criterion longer, and the
next check finds a smaller edge in it.
- BLOCKING: the answer changes what a user sees or can do in the normal flow the
  story describes; what is stored, sent or deleted; permissions, security or money; or the spec contradicts itself.
- MINOR: timing and concurrency (races, late or stale responses, requests in flight
  during unmount or while the input changes, overlapping retries); ordering,
  duplicates or normalisation of inputs the story does not name; cosmetic detail
  the spec does not fix; a case that only arises when two or more edge conditions
  combine; a case the codebase already handles by a convention a reasonable
  developer would follow.
- The test: if the spec author would accept either option shipped without noticing,
  it is minor. For a minor gap, recommend the most conventional, least surprising
  option; it will be built and verified as if the spec said so, and recorded as an
  agent decision for the human to see.
- NOT A GAP: the shape of an operation: how it is called, what it returns and how it
  fails, unless a covered node or a criterion states it. The builder chooses it.
`
const TESTS_AND_IMPACT = `
## A criterion that names a test
A criterion that names a test (a test, test file, suite or case to write or to pass)
does not describe outside behaviour. List its number in testObligations, counting
from 0 in the order the story gives its criteria, and raise no gap for it: the
workflow records it as a test obligation, which the test author owns and the
verifier skips.

## The write-back
A criterion that asks that \`Operations\` and \`Tables\` say what the landed code
does is the write-back. List its number in writeBack, counting from 0, and raise
no gap for it: the workflow's docs agent does it once the task has landed, and
the reviewer and the verifier skip it.

## Impact (decide for every gap)
Say what the answer decides: scope (what the story does at all), data_security (what
is stored, sent or deleted; permissions, security or money), ux (what the user sees
or can do), or technical (other technical behaviour the user or another system can observe). The
workflow asks the human at most ${CLARITY_QUESTIONS} blocking questions per story, the highest impact
first, and takes your recommendation for the rest.
`

const CLARITY_SCHEMA = {
  type: 'object',
  required: ['testObligations', 'writeBack', 'gaps'],
  properties: {
    testObligations: { type: 'array', items: { type: 'integer', minimum: 0 }, description: 'The numbers of the criteria that name a test instead of outside behaviour, counting from 0 in the order the story gives them' },
    writeBack: { type: 'array', items: { type: 'integer', minimum: 0 }, description: 'The numbers of the criteria that ask that Operations and Tables say what the landed code does, counting from 0 in the order the story gives them' },
    gaps: {
      type: 'array',
      description: 'Criteria in this story that fail the two-implementation test. Empty when every criterion decides the behaviour',
      items: {
        type: 'object',
        required: ['criterion', 'question', 'options', 'recommendation', 'reason', 'blocking', 'impact'],
        properties: {
          blocking: { type: 'boolean', description: 'true only for a blocking gap per the rule; a minor gap is decided by your recommendation' },
          impact: { type: 'string', enum: ['scope', 'data_security', 'ux', 'technical'], description: 'What the answer decides, per the rule' },
          criterion: { type: 'string', description: 'The criterion text, verbatim' },
          question: { type: 'string', description: 'The decision the spec leaves open, as one plain question' },
          options: { type: 'array', items: { type: 'string' }, minItems: 2, description: 'Concrete behaviours, each one a reasonable implementation would show' },
          recommendation: { type: 'string', description: 'The option you suggest' },
          reason: { type: 'string', description: 'The spec text behind the recommendation, quoted' },
          node: { type: 'string', description: 'The ID of the node of the story\'s Covers lines this question belongs to; leave out when none fits' },
        },
      },
    },
  },
}
const clarityPrompt = (ctx, file) => `You check ONE story of the track "${unitOf(ctx.key).track}" for gaps before any code is written. ${READ_ONLY}

${storySection(ctx, 'clarity', { decisions: 'They are settled: a gap one of them already settles is NOT raised again.' })}

## The shared parts
The rule below refers to the track's Spec, Architecture, DB and UI docs. List them with \`${omniAs('clarity', ctx.key)} doc list\`, which gives each doc's pillar, and read each spec, architecture and db doc once, whole, with \`${omniAs('clarity', ctx.key)} doc read <doc>\`. A ui doc can be hundreds of KB: read of it only the nodes the story links, as above, and another part of it only when a criterion names it. Treat these docs as the shared parts of every story: a criterion they already settle is not a gap. The story's links name the nodes of them it rests on.

${BOARD}
${TWO_IMPLEMENTATIONS}${BLOCKING_OR_MINOR}${TESTS_AND_IMPACT}
${criteriaSection(ctx, false)} A criterion with human_check true is confirmed by a human later.

${resultFile(file)}
## Your task now
Apply the rules above to every criterion of the story, and return the test obligations, the write-back and the gaps.
Return raw structured data only.`

const IMPL_SCHEMA = {
  type: 'object',
  required: ['status', 'summary'],
  properties: {
    status: { type: 'string', enum: ['ready', 'blocked', 'needs_decision'] },
    summary: { type: 'string', description: '3-6 sentences: what was built and how. For blocked: what blocks you' },
    decisions: {
      type: 'array',
      description: 'Non-obvious technical decisions you took',
      items: { type: 'object', required: ['question', 'choice'], properties: { question: { type: 'string' }, choice: { type: 'string' } } },
    },
    commits: { type: 'array', items: { type: 'string' }, description: 'Commit hashes you made, oldest first' },
    nodes: {
      type: 'array',
      description: 'With ready, when the story covers nodes of the behaviour tree: one item for each answered question and each rule on each covered node',
      items: {
        type: 'object',
        required: ['node', 'case', 'where'],
        properties: {
          node: { type: 'string', description: 'The node ID, copied exactly from the story\'s Covers lines' },
          case: { type: 'string', description: 'The answered question or rule, in a few words' },
          where: { type: 'string', description: 'Where the code does it (file:line), or why it does not apply to this story' },
        },
      },
    },
    question: { type: 'string', description: 'Only with needs_decision: the product decision the story cannot avoid, as one plain question' },
    options: { type: 'array', items: { type: 'string' }, description: 'Only with needs_decision: the concrete options' },
    recommendation: { type: 'string', description: 'Only with needs_decision: the option you suggest' },
    node: { type: 'string', description: 'Only with needs_decision: the ID of the node of the story\'s Covers lines the question belongs to; leave out when none fits' },
  },
}
// The last line says where to commit: the implementer and the test author
// each on the story's branch, in its worktree.
const conventions = (where) => `
## Repo conventions (MUST follow)
- Commit messages: "type: Capitalized subject" (e.g. "feat: Add booking list").
  NO parenthetical scope. End the message body with the Co-Authored-By line
  from your own commit-attribution reminder, copied exactly (it names the model
  you are running on, which differs between roles).
- Stage files EXPLICITLY with git add <paths>. NEVER git add -A / git add .
- NEVER stage or commit: anything under tasks/ (PRDs are local planning artifacts),
  anything under .claude/, scratch or debug files, service-level CLAUDE.md files.
- Do not add extra whitespace for column alignment in code.
- Match the surrounding code's style, comment density, and idiom.
- Do NOT create notes, plan, progress, or memory files anywhere in the repo.
  Everything you learned or decided goes in your structured return value.
  Temp/debug files go in your scratchpad directory, never the repo.
- ${where}
`
const CONVENTIONS = conventions('Work on the CURRENT branch. Do not push, create branches or amend.')
const FRESH = 'Implement the story: build what its criteria require, commit it, and return the result.'
const CONTINUE = 'A worktree of an earlier attempt is in place, with its commits and what it left uncommitted: continue from it, do not start over, and fix every open finding of the story.'
const RESUME = 'An earlier session of this attempt stopped to ask a question, which the story\'s decisions now settle. What it committed or left uncommitted is in the worktree: continue from it, do not start over.'
// A task parked after its last failed try keeps its branch, and this run took it
// up again: its worktree is on that branch, and retry-pass resolved the
// findings of that round, which are its findings from an earlier round now.
// An implementer that returned ready with a covered node left out of its
// nodes is asked once more in the same attempt, which uses no try.
const unreadNodes = (ctx, r) => (ctx.nodes || []).filter((id) => !(Array.isArray(r.nodes) ? r.nodes : []).some((n) => n && String(n.node || '').includes(id)))
const NODES = (ctx, ids) => `An earlier session of this attempt returned ready, but its nodes list nothing for ${ids.join(', ')}. What it committed or left uncommitted is in the worktree: continue from it, do not start over. Read each of those nodes with \`${omniAs('impl', ctx.key)} behaviour read <node id>\`, check the code against each answered question and rule on it, build and commit what the code does not do yet, and return ready again, with nodes filled for every covered node and all your decisions.`
const ROUND = 'The story was parked after the failed attempts of its earlier round, and its branch kept: the worktree is on it again, with the commits of that round. Continue from those commits, do not start over. The findings of that round, resolved now that this round has started, say what failed then, and those of its last attempt what was still left to fix: fix each of those that still holds.'
// found: what the worktree step found when the worktree was not on
// story/<key>, and what to do about it.
// What an implementer builds a task with boards to.
const buildSection = (ctx, design) => (ctx.boards && ctx.boards.length ? `
## The design
The story links ${plural(ctx.boards.length, 'board', 'boards')} of the track's design. Build the screen to them:
${boardLines(ctx, 'impl')}
${design && !design.failed ? `${boardImages(design, 'built')}\n` : ''}Every part, its order and place, its text, each state the boards show, and each colour and type style come from the board. Where the project's code has the design tokens, use a token by its name (a value such as $color.brand in the tags), not its value: \`${omniAs('impl', ctx.key)} tokens export\` prints them.
` : '')
// Where the commands to start and test the app are, when the project has a
// Setup doc.
const setupLine = (role, key) => (setupDoc ? `\n- The commands to start and test the app are in the project's Setup doc: read it with \`${omniAs(role, key)} doc read ${setupDoc}\`.` : '')
const implPrompt = (ctx, wt, attempt, task, found, file, design, u = unitOf(ctx.key)) => `You implement ONE story of the track "${u.track}" in its own git worktree.

## Your worktree
${wt} (branch story/${ctx.key}, cut from ${u.branch}). Work only there: cd into it first, and run every command there.${found ? `\n${found}` : ''}

${storySection(ctx, 'impl', { decisions: 'They are settled: build against them as if the spec said so.', findings: 'Fix every open one.' })}

${BOARD}
${CONVENTIONS}
## Rules
- Implement only this story. No unrelated cleanup, no groundwork for later stories.
- Commit a feat: commit, then fix: commits for later corrections. Commit the story's production files.
- Write NO tests: no new test, test file, test helper, fixture or snapshot. A test author writes the story's tests from the story, once a verifier has confirmed that it works and it has landed; a criterion that is a test obligation is theirs. The one exception: an existing test that asserts the behaviour this story changes may be updated to the story's decision; name it in decisions.
- Before you finish, run the typecheck of each package you changed${u.checks.lint ? ` and the lint check, \`${u.checks.lint}\`` : ''}, and fix what they report, also in an existing test your change no longer compiles against: the lane fails a story on them, and a failure there costs a try. Beyond that, run the narrowest existing check that proves your change, such as one crate's existing tests. Do not run the full check command: the lane runs it, in a worktree of its own, after the review.
- Never start the stack or run the stack tests${u.checks.stack ? ` (\`${u.checks.stack}\`)` : ''}, and never run \`docker compose up\` or \`docker compose run\`: the stack is shared, and the lane runs it on the story after the review. When your change needs the stack to be checked, say so in decisions.
- If the story needs a product decision the spec does not make and the story cannot avoid, STOP: status needs_decision with question, options and recommendation. Never guess a product rule. Ordinary technical choices are yours.
- If you genuinely cannot continue, status blocked with the reason in summary.
- Return decisions for every non-obvious technical choice.${setupLine('impl', ctx.key)}
${ctx.nodes && ctx.nodes.length ? `- Read every covered node before you write code. The criteria sum the nodes up; the cases the review holds the story to (a second press, a right-click, a pen, a hold, a lost focus, an answer that comes late) are settled on the nodes. Before you return ready, go through each answered question and each rule on each covered node, check that your code does what it says, and list it in nodes with where the code does it.\n` : ''}${writeBackOf(ctx).length ? `- The criteria named below as the write-back come after landing: the workflow's docs agent writes \`Operations\` and \`Tables\` from what you built once the task has landed, so leave those docs alone. The how they hold is a starting point: build what the task needs, also where the docs say otherwise. Name in decisions each operation and table you built or changed, and each place you went against the docs.\n` : ''}${buildSection(ctx, design)}
${criteriaSection(ctx)}

${resultFile(file)}
## Your task now
This is attempt ${attempt} of ${MAX_ATTEMPTS} of this round. ${task}
Return raw structured data only.`

// Every criterion gets an entry, numbered from 0 as the story orders them.
const reviewSchema = (n) => ({
  type: 'object',
  required: ['verdict', 'criteria', 'defects'],
  properties: {
    verdict: { type: 'string', enum: ['pass', 'fail', 'needs_decision'] },
    criteria: {
      type: 'array',
      minItems: n,
      maxItems: n,
      description: 'One entry for every acceptance criterion of the story, by its number counting from 0',
      items: {
        type: 'object',
        required: ['index', 'criterion', 'obligation', 'met', 'evidence'],
        properties: {
          index: { type: 'integer', minimum: 0, maximum: Math.max(n - 1, 0), description: 'The number of the criterion in the list, counting from 0' },
          criterion: { type: 'string', description: 'The criterion text, verbatim' },
          obligation: { type: 'boolean', description: 'true for a criterion the prompt names as a test obligation or as the write-back, which you do not judge; false for every other' },
          met: { type: 'boolean', description: 'Whether the code meets the criterion; not read for a test obligation' },
          evidence: { type: 'string', description: 'What the code does about it, with path:line; for a criterion not met, what is wrong and where' },
        },
      },
    },
    defects: {
      type: 'array',
      description: 'Every defect you found, one per problem, not only the first. Empty on pass',
      items: {
        type: 'object',
        required: ['text', 'files', 'criterion'],
        properties: {
          text: { type: 'string', description: 'What is wrong, what the story requires, and where' },
          files: { type: 'array', items: { type: 'string' } },
          criterion: { type: 'string', description: 'The acceptance criterion it breaks, verbatim; empty when it breaks an interface or doc node' },
        },
      },
    },
    question: { type: 'string', description: 'Only with needs_decision: the product decision the story cannot avoid, as one plain question' },
    options: { type: 'array', items: { type: 'string' }, description: 'Only with needs_decision: the concrete options' },
    recommendation: { type: 'string', description: 'Only with needs_decision: the option you suggest' },
    node: { type: 'string', description: 'Only with needs_decision: the ID of the node of the story\'s Covers lines the question belongs to; leave out when none fits' },
  },
})
const reviewPrompt = (ctx, wt, file, u = unitOf(ctx.key)) => `You review ONE story of the track "${u.track}" before it goes to the test lane. ${READ_ONLY} You run no test, build or app either.

## The change
Worktree ${wt}, branch story/${ctx.key}, cut from ${u.branch}. See the diff with \`git -C ${wt} diff refs/heads/${u.branch}...HEAD\` and read the changed files there.

${storySection(ctx, 'review', { decisions: 'They are settled: judge against them as if the spec said so.', findings: 'Check that each open one is fixed.' })}

${BOARD}

## Rules
- Read the diff and the files against every criterion, the interfaces and the linked doc nodes.
- A new test, test file, test helper, fixture or snapshot in the diff is a defect: the implementer writes no tests, the test author does. An existing test updated to a decision the story names is fine. A missing test is never a defect.
- A criterion named below as a test obligation is the test author's, and the review never judges it. Give it obligation true, and every other criterion obligation false: every other criterion is judged.
${writeBackOf(ctx).length ? '- A criterion named below as the write-back comes after landing, and the review never judges it either: give it obligation true too.\n' : ''}- A criterion with human_check true: met unless the code contradicts it; a human confirms it later.
- Give every criterion an entry, by its number counting from 0, with its text copied verbatim: met or not, with the evidence, or obligation true for a test obligation.
- List every defect you find, not only the first: one per problem, with the files it is in and the criterion it breaks.
- verdict pass: every criterion that is not a test obligation is met, and you found no defect.
- verdict fail: a criterion is not met, or you found a defect.
- verdict needs_decision: only when the spec does not decide the behaviour and the story cannot avoid it; give question, options and recommendation.

${criteriaSection(ctx)}

${resultFile(file)}
## Your task now
Review the change against every criterion of the story.
Return raw structured data only.`

// ---- the lane's agents ---------------------------------------------------------
// They work in the lane worktree, on the detached HEAD lane-prepare checked
// out: a branch checked out there would move with each commit, past the
// lane's compare-and-swap.
const LANE_HEAD = 'Stay on the detached HEAD: never check out or create a branch.'
const VERIFY_SCHEMA = {
  type: 'object',
  required: ['criteria'],
  properties: {
    criteria: {
      type: 'array',
      description: 'One entry per acceptance criterion in the story, by its number counting from 0',
      items: {
        type: 'object',
        required: ['index', 'criterion', 'ok', 'evidence'],
        properties: {
          index: { type: 'integer', description: 'The number of the criterion in the list, counting from 0' },
          criterion: { type: 'string', description: 'The criterion text, verbatim' },
          ok: { type: 'boolean' },
          evidence: { type: 'string', description: 'The command or steps, the input, and what you actually observed. For a failure: what is wrong and where' },
        },
      },
    },
    boards: {
      type: 'array',
      description: 'One entry per board the story links, by its board ID',
      items: {
        type: 'object',
        required: ['board', 'compared', 'reason', 'differences'],
        properties: {
          board: { type: 'string', description: 'The board ID' },
          compared: { type: 'boolean', description: 'true once you compared the built screen with the board' },
          reason: { type: 'string', description: 'With compared false: why you could not compare it. Empty otherwise' },
          differences: {
            type: 'array',
            description: 'Every difference between the built screen and the board, by the rule. Empty when there is none',
            items: {
              type: 'object',
              required: ['kind', 'what'],
              properties: {
                kind: { type: 'string', enum: ['missing_part', 'extra_part', 'order_or_place', 'text', 'missing_state', 'colour', 'type_style'] },
                what: { type: 'string', description: 'What differs and where: what the board has, and what the screen has' },
              },
            },
          },
        },
      },
    },
  },
}
// How a lane verifier says that the environment, not the code, kept it from
// the task. The setup task's verifier, which runs in the folder with no stack
// of the run's, has no such way.
const BLOCKED = {
  type: 'object',
  required: ['reason'],
  description: 'Only when you could not exercise the story at all for a cause outside its diff, such as a browser session that is gone or a stack that does not serve an API the criteria need; never for a defect of the story. Leave it out otherwise',
  properties: {
    reason: { type: 'string', description: 'What you tried, what you saw, and why its cause is outside the story\'s diff' },
  },
}
// A task with boards must report on them; one without has no design section.
const verifySchema = (ctx) => ({ ...VERIFY_SCHEMA, properties: { ...VERIFY_SCHEMA.properties, blocked: BLOCKED }, required: [...VERIFY_SCHEMA.required, ...(ctx.boards && ctx.boards.length ? ['boards'] : [])] })
// The kinds of a difference from a board, in words.
const KINDS = { missing_part: 'a part missing', extra_part: 'a part extra', order_or_place: 'another order or place', text: 'other text', missing_state: 'a missing state', colour: 'a colour that is not the board\'s', type_style: 'a type style that is not the board\'s' }
// A task's boards, each by its doc ID and board ID with the command that
// prints its tags, and, unless the export failed, where its image is: the
// script never builds a board's file path, the export's manifest gives it.
const boardLines = (ctx, role) => ctx.boards.map((x) => `- the board ${x.board} of the design doc ${x.doc}: \`${omniAs(role, ctx.key)} design read --doc ${x.doc} --board ${x.board}\` prints its tags`).join('\n')
const boardImages = (design, verb = 'compared') => `The run exported the track's boards to ${design.dir}. In ${design.dir}/manifest.json, the entry of files with a board's doc ID as doc_id and its board ID as board_id has path, the board's tags file relative to ${design.dir}. The board's image is the file of the same name ending .png, beside it: open it with the Read tool. A board without such an image is ${verb} from its tags.`
const designSection = (ctx, design) => (ctx.boards && ctx.boards.length ? `
## The design
The story links ${plural(ctx.boards.length, 'board', 'boards')} of the track's design. Compare the built screen with each one:
${boardLines(ctx, 'verify')}
${design && !design.failed ? boardImages(design) : 'The design could not be exported in this run, so there is no image of a board: compare each one from its tags.'} A value such as $color.brand in the tags is a token of the design system: \`${omniAs('verify', ctx.key)} tokens export\` prints the values of the tokens.

Open the built screen in ${unitOf(ctx.key).laneDir}, in each state the boards show, and compare it with each board. A difference is a part missing (missing_part) or extra (extra_part), parts in another order or place (order_or_place), other text (text), a state the boards show missing (missing_state), or a colour (colour) or type style (type_style) that is not the board's. Small differences in size and position are fine: they are no difference. Compare what the story builds or changes, and only that: the app's frame around it as your session happens to show it (the navigation sidebar expanded or collapsed, the header, a panel the member opens and closes, such as a side panel left closed) is no difference, and neither is the focus ring or the hover style of the element that has the focus or the pointer while you look, where the board draws it at rest. Put such a part in the state the board shows when you can, and compare the rest. Return in boards one entry per board, by its board ID: compared true once you compared it, with every difference by its kind and what differs; compared false, with the reason, when you could not compare it.
` : '')
// The project's commands a criterion about one is checked by; those unset
// are left out.
const commandsOf = (checks) => ['fast', 'stack', 'lint'].filter((name) => checks[name]).map((name) => `${name} is \`${checks[name]}\``)
// A run without a stack_up check: the verifier starts the app itself, with
// the start command the Setup doc gives, else the Project spec or the
// project's own files, and stops it again.
const startApp = (ctx) => `This run has no stack command. To run what the story needs running, start the app in ${unitOf(ctx.key).laneDir} yourself, with the start command ${setupDoc ? `the project's Setup doc gives (\`${omniAs('verify', ctx.key)} doc read ${setupDoc}\`); where it gives none, take it from` : 'from'} the project's Spec doc (\`${omniAs('verify', ctx.key)} doc list --global\` lists it) or the project's own files, such as its README or its build files.${ctx.boards && ctx.boards.length ? ' When you find no start command, return compared false for each board, with that reason.' : ' When you find no start command, say so in the evidence of each criterion that needs the app running.'} Stop the app before you return, and confirm that nothing you started is left running.`
// The parts of the run built in repositories of their own, for the verifier
// of a story of the start repository: the stack its checks started runs
// their landed code from each one's tip worktree, which the helper gives
// every check as OMNI_PART_<PART>_ROOT and OMNI_PART_<PART>_DIR, so that a
// stack_up can run it. None, for a story in such a repository itself, and in
// a run of one track.
const partVar = (part) => `OMNI_PART_${String(part).toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
const partsLine = (u) => {
  const others = u.root === root ? units.filter((x) => x.tipDir) : []
  if (!others.length) return ''
  return `\n\nThe run builds this story's slice across parts: ${others.map((x) => `the part ${x.part}, on the track "${x.track}", is landed in ${x.tipDir}, the tip worktree of its repository`).join('; ')}. Every check command gets ${others.map((x) => `\`${partVar(x.part)}_ROOT\` (that worktree) and \`${partVar(x.part)}_DIR\` (the part's folder in it)`).join(', ')} in its environment, so the stack it started runs that landed code: exercise the story against it, and change nothing there.`
}
const verifyPrompt = (ctx, file, design, u = unitOf(ctx.key)) => `You check ONE story of the track "${u.track}" by running it. ${READ_ONLY}

## Where
The lane worktree ${u.laneDir} holds story/${ctx.key} rebased onto ${u.branch}, on a detached HEAD, and the story's checks passed there${u.checks.stack_up ? `; the stack is up, as \`${u.checks.stack_up}\` started it from there. Exercise the story against that stack, not another copy on the machine` : ''}. Work only there: cd into it first, and run every command there. ${LANE_HEAD}${u.checks.stack_up ? '' : `\n\n${startApp(ctx)}`}${partsLine(u)}

${storySection(ctx, 'verify', { decisions: 'They are settled: judge against them as if the spec said so.' })}

${BOARD}

## Rules
- Exercise EVERY criterion by running the behaviour in ${u.laneDir}: call the endpoint, run the command, and for a criterion about a page, open the page: use a browser tool if one is available. Reading code is not a check.
- A criterion named below as a test obligation is the test author's: skip it, with ok true and the evidence "a test obligation".
${writeBackOf(ctx).length ? '- A criterion named below as the write-back comes after landing: skip it, with ok true and the evidence "the write-back".\n' : ''}- The stack has no users until the seed runs${u.checks.seed ? `. For a credential, run the seed command as \`OMNI_STORY=${ctx.key} OMNI_RUN=${runId} sh -c ${quote(u.checks.seed)}\` in ${u.laneDir}: it prints what to sign in with` : ', and this run has no seed command'}. Never write into the stack's database yourself.
${commandsOf(u.checks).length ? `- A criterion about a command is checked by running that command: ${commandsOf(u.checks).join(', ')}.\n` : ''}- A criterion with human_check true: exercise what you can; ok is true unless what you ran contradicts it. A human confirms it later.
- ok false only for a criterion the behaviour does not meet. Say what is wrong and where.
- blocked is for the environment, never for the story. Return blocked, with the reason, only when you could not open or exercise the built screen, or the API the criteria need, for a cause outside the story's diff (\`git diff ${u.branch}...HEAD\` in ${u.laneDir}): the browser's session is gone, as a redirect to /login that you cannot sign in past shows, or the stack does not serve an endpoint the criteria need that the diff neither adds nor changes. The story then goes back with no try used, and your criteria${ctx.boards && ctx.boards.length ? ' and boards' : ''} are not read. Never return blocked for a defect of the story: a page or an endpoint the diff adds or changes that fails, errors or is missing, an app that does not start because of the diff, or a criterion its code does not meet is a criterion with ok false${ctx.boards && ctx.boards.length ? ', or a difference from a board' : ''}.${setupLine('verify', ctx.key)}
${designSection(ctx, design)}
${criteriaSection(ctx)}

${resultFile(file)}
## Your task now
Exercise every criterion of the story, and return one entry for each, by its number, with its text copied verbatim.
Return raw structured data only.`

// The task "Set up the project" is built straight in the root, before every
// other task: no worktree, no branch of its own, no lane, no reviewer and no
// test author. Its implementer makes the repository, the stack, the checks
// and the project-level Setup doc, and its verifier runs it there.
const SETUP_FRESH = 'Set the project up as the rules above say, commit it, and return the result.'
const SETUP_CONTINUE = 'The folder holds the earlier try\'s work: continue from it, do not start over, and fix every open finding of the task.'
const SETUP_ROUND = 'The folder holds the work of the earlier round of tries: continue from it, do not start over. The task\'s resolved findings say what failed then.'
const setupPrompt = (ctx, attempt, task, file) => `You set up the project of the track "${track}": the task ${ctx.key}, "Set up the project", which is built before every other task of the track.

## Where
${root}, the project's folder. Work only there: cd into it first, and run every command there. There is no worktree and no branch of the task's own: you work straight in the folder.

${storySection(ctx, 'impl', { decisions: 'They are settled: build against them as if the spec said so.', findings: 'Fix every open one.' })}

${BOARD} The one exception is the Setup doc below.

## Conventions (MUST follow)
- Write each commit message in plain words, a short subject line first. End the message body with the Co-Authored-By line from your own commit-attribution reminder, copied exactly.
- Stage files EXPLICITLY with git add <paths>. NEVER git add -A / git add .
- NEVER stage or commit scratch or debug files, or anything under .claude/.
- Do NOT create notes, plan, progress, or memory files anywhere in the folder. Everything you learned or decided goes in your structured return value. Temp/debug files go in your scratchpad directory, never the folder.
- Commit on the branch checked out in the folder. Never push, and never add a remote.

## What the setup does
- Run \`git init\` in ${root}, unless ${root} is itself the top folder of a git repository (\`git rev-parse --show-toplevel\` there prints ${root}).
- Set up the stack the Project spec names. Find the Project spec with \`${omniAs('impl')} doc list --global --json\` and read it with \`${omniAs('impl')} doc read <its ID>\`. Where it leaves a choice open, choose, and name the choice in decisions.
- Write \`.omni.toml\` in ${root} with a \`[checks]\` table whose \`fast\` command runs the project's lint or typecheck and its tests. It must pass.
- Add \`.omni/\` to \`.gitignore\`: the workflow keeps its run there.
- Commit what the setup made, so that nothing is left uncommitted. Never push, and never add a remote.
- Last, write the project-level doc \`Setup\` in the pillar \`architecture\`: the folders, the libraries, and the commands to start the app and to run the tests. When a project-level doc titled Setup exists (\`${omniAs('impl')} doc list --global --json\`), update that doc with \`${omniAs('impl')} doc edit <its ID>\`; else create it with \`${omniAs('impl')} doc create --global --kind html --pillar architecture --title Setup\`.

## Rules
- Build only the setup: nothing a later task of the track builds.
- If the setup needs a product decision the spec does not make and the task cannot avoid, STOP: status needs_decision with question, options and recommendation. Never guess a product rule. Ordinary technical choices are yours.
- If you genuinely cannot continue, status blocked with the reason in summary.
- Return decisions for every non-obvious technical choice.

${criteriaSection(ctx)}

${resultFile(file)}
## Your task now
This is attempt ${attempt} of ${MAX_ATTEMPTS} of this round. ${task}
Return raw structured data only.`
const setupVerifyPrompt = (ctx, file) => `You check the task ${ctx.key}, "Set up the project", of the track "${track}" by running it. ${READ_ONLY}

## Where
${root}, the project's folder, where the task was built and committed, and where its fast check (\`${checks.fast}\`) passed. Work only there: cd into it first, and run every command there. Never check out or create a branch.

${storySection(ctx, 'verify', { decisions: 'They are settled: judge against them as if the spec said so.' })}

${BOARD}

## Rules
- Exercise EVERY criterion by running it in ${root}: start the app with the start command the Project spec or the project's own files give, run the test command, and read the project-level doc titled Setup: find it with \`${omniAs('verify')} doc list --global --json\` and read it with \`${omniAs('verify')} doc read <its ID>\`. Reading code is not a check. Stop the app before you return, and confirm that nothing you started is left running.
- A criterion named below as a test obligation is the test author's: skip it, with ok true and the evidence "a test obligation".
- A criterion with human_check true: exercise what you can; ok is true unless what you ran contradicts it. A human confirms it later.
- ok false only for a criterion the setup does not meet. Say what is wrong and where.

${criteriaSection(ctx)}

${resultFile(file)}
## Your task now
Exercise every criterion of the task, and return one entry for each, by its number, with its text copied verbatim.
Return raw structured data only.`

// The policy carries the rules of the writing-tests skill itself: another
// machine may not have the skill.
const TEST_SKILL = '~/.claude/skills/writing-tests/SKILL.md'
// The choice of a decision that makes a criterion a test obligation, as the
// helper writes it (TEST_OBLIGATION there); a test checks that the two agree.
const TEST_OBLIGATION_TEXT = 'treated as a test obligation: the lane\'s test author owns it, and the verifier skips it'
const TEST_ASSETS = `test and spec files, test helpers, fixtures, snapshots, test-runner,
coverage and lint configuration, and skip/only/todo markers`
const TEST_POLICY = `
## Regression-test policy (MUST follow)
These rules are complete. The writing-tests skill (${TEST_SKILL}), where this
machine has it, explains them at more length; reading it is optional.
- The story already WORKS: a verifier exercised it. You are not proving it works.
  You are choosing the few tests that would catch it breaking later. Criteria are not
  test cases: one test per criterion is the pattern this replaces. The story,
  its decisions and its linked doc nodes are the spec, and the verifier's list of
  confirmed criteria tells you which behaviours were confirmed.
- THE ORACLE TABLE: one row per key example, with the input, the expected result and
  the words of the spec it comes from, written from the spec alone, before you read
  the production code. Rank the rows, highest first: a defect found in this work;
  each explicit decision where another answer was plausible, one row per input it
  covers; each business rule with real logic, at its normal case and at each
  boundary the spec states; each error path the spec defines; a seam the story
  introduces that nothing else exercises. A detail with no rule behind it (an exact
  message, a field list, a default no decision explains, rendering with no logic)
  gets no row.
- THE INVENTORY: find the existing tests of the behaviour, by the functions, routes,
  components and types involved and by the domain terms, and run them. Each row is
  already caught (reuse that test and write nothing), nearly caught (strengthen that
  test) or not caught (write one). A behaviour is tested once, at the smallest seam
  that catches it.
- A TEST: its expected values come from the table as written, never from the code's
  output. It enters through the public boundary the behaviour was specified at, at
  the smallest size that reaches it, with real collaborators, and doubles only where
  the test cannot own the dependency. One behaviour, named for condition and
  outcome, no logic in the test, exact assertions (the value, the state, the error,
  the absence of a side effect; never only non-null, a type, a length or a call
  count), and nothing that depends on the clock, randomness or test order.
- PROVE IT GOES RED: break the behaviour with small mutants in the production code,
  one at a time (flip a comparison, drop a condition, move a boundary by one, delete
  a statement, return a default), and run the new test and the existing ones on
  each. A new test must go red on a mutant that no other test catches; when every
  mutant it catches is caught already, it is a duplicate: drop it. Restore each file
  after its mutant. Then run each new test several times, alone and with its file:
  a test that fails once is flaky, so fix the cause.
- NO TARGET COUNT: admit tests in rank order, each only when it meets every rule
  above. Zero is a correct answer when existing tests already catch everything. A row
  you rank but do not write, because a test already catches it, goes in notAdmitted
  with the test that catches it. List added tests in rank order, highest first.
- The implementer wrote no tests for this story: every test of its behaviour is yours
  to rank and admit, and the inventory tells you what earlier tests already catch.
- Tests added by earlier stories in this run are part of the existing suite.
  Using earlier stories' features as setup is fine; do not re-test their rules.
`
const TESTS_SCHEMA = {
  type: 'object',
  required: ['status', 'commit', 'check', 'oracle', 'existingCoverage', 'added', 'reused', 'changedOrRemoved', 'notAdmitted'],
  properties: {
    status: { type: 'string', enum: ['done', 'found_defect', 'needs_decision', 'blocked'] },
    question: { type: 'string', description: 'Only with needs_decision: what the story does not settle, as one plain question' },
    options: { type: 'array', items: { type: 'string' }, description: 'Only with needs_decision: the concrete options' },
    recommendation: { type: 'string', description: 'Only with needs_decision: the option you suggest' },
    node: { type: 'string', description: 'Only with needs_decision: the ID of the node of the story\'s Covers lines the question belongs to; leave out when none fits' },
    commit: { type: 'string', description: 'The test: commit hash, or empty string when no test change was needed' },
    check: { type: 'string', description: 'The one command, run from the root of your worktree, as the workflow runs it from the root of its lane worktree, that runs exactly the tests you added (e.g. cargo test -p omni-core --test design_tokens, or pnpm --filter web exec vitest run src/x.test.tsx); empty when you added nothing' },
    oracle: {
      type: 'array',
      description: 'The oracle table, written from the story before reading the implementation: one row per key example',
      items: {
        type: 'object',
        required: ['input', 'expected', 'clause'],
        properties: {
          input: { type: 'string' },
          expected: { type: 'string' },
          clause: { type: 'string', description: 'The story text the expected value comes from' },
        },
      },
    },
    existingCoverage: {
      type: 'array',
      description: 'Inventory made BEFORE writing anything: every existing test that exercises this story\'s behaviour, and what it already pins',
      items: { type: 'object', required: ['test', 'file', 'covers'], properties: { test: { type: 'string' }, file: { type: 'string' }, covers: { type: 'string' } } },
    },
    added: {
      type: 'array',
      items: {
        type: 'object',
        required: ['test', 'file', 'risk', 'overlapCheck', 'sensitivity'],
        properties: {
          test: { type: 'string' },
          file: { type: 'string' },
          risk: { type: 'string', description: 'What breakage this catches, and the story line its expected values come from' },
          overlapCheck: { type: 'string', description: 'The closest existing tests you compared it with, and why none of them already catches this breakage' },
          sensitivity: { type: 'string', description: 'Each mutant applied (file, line, change), that this test went red on it, and the existing tests run against it that stayed green' },
        },
      },
    },
    reused: { type: 'array', items: { type: 'object', required: ['test', 'risk'], properties: { test: { type: 'string' }, risk: { type: 'string' } } }, description: 'Existing tests that already protect a risk, so none was added' },
    changedOrRemoved: { type: 'array', items: { type: 'object', required: ['test', 'action', 'reason'], properties: { test: { type: 'string' }, action: { type: 'string', enum: ['changed', 'removed'] }, reason: { type: 'string' } } } },
    notAdmitted: {
      type: 'array',
      description: 'Ranked oracle rows you did not write a test for, because another test already catches them',
      items: { type: 'object', required: ['row', 'caughtBy'], properties: { row: { type: 'string' }, caughtBy: { type: 'string', description: 'The existing or newly added test that already catches it' } } },
    },
    defects: {
      type: 'array',
      items: { type: 'object', required: ['test', 'observed', 'expected'], properties: { test: { type: 'string' }, observed: { type: 'string' }, expected: { type: 'string' } } },
      description: 'With status found_defect: every failing test that exposed behaviour as wrong against the story, one per test, not only the first',
    },
    blockers: { type: 'string' },
    learnings: { type: 'array', items: { type: 'string' } },
  },
}
// The tests this run's test authors added, for the authors after them.
const testsAdded = []
const WRITE_TESTS = 'Write the story\'s regression tests by the policy above, commit them, and return the result.'
const RESUME_TESTS = 'An earlier session stopped to ask a question, which the story\'s decisions now settle. What it committed is in your worktree: continue from it, do not start over.'
// The author asked once more, after its tests did not land: why holds the
// reason, with the log of their check when that came out red.
const fixTests = (key, why, u = unitOf(key)) => `An earlier session committed tests in your worktree, and they did not land on ${u.branch}: ${why}.
The story itself has landed. Fix the tests, never the production code, so that they land: for a check that failed, read the end of its output and make the check pass; for a rebase conflict, rebase story/${key} onto ${u.branch} and resolve it in your tests. Commit the fix, and return the result with the check.`
// base and final: the tip the story was rebased onto, and the commit it
// landed as, between which lies what the story changed.
const authorPrompt = (ctx, wt, base, final, confirmed, task, file, u = unitOf(ctx.key)) => `You write the lasting regression tests for one story of the track "${u.track}", with a fresh context.

## Your worktree
${wt} (branch story/${ctx.key}), at the tip of ${u.branch}, where the story has landed: the lane ran its checks on it, and a verifier confirmed that it matches its criteria. Work only there: cd into it first, and run every command there. Commit your tests on story/${ctx.key}: the workflow lands your commits on ${u.branch}. You own tests; you never change production code.

${storySection(ctx, 'tests', { decisions: 'They are settled: test against them as if the spec said so.' })}
- findings: ignore them, though the JSON holds them. They say what earlier attempts got wrong, not what the story requires: your oracle comes from the story's text, its criteria, its decisions and its linked doc nodes only.

## Criteria the verifier confirmed (observed values are withheld so they cannot shape your oracle)
${confirmed.length ? `${confirmed.length === 1 ? 'Criterion' : 'Criteria'} ${confirmed.join(', ')} of the story.` : '(none)'}
${testsAdded.length ? `\n## Tests added earlier in this run (part of the existing suite; do not re-test what they pin)\n${testsAdded.map((x) => `- ${x}`).join('\n')}\n` : ''}
${BOARD}
${CONVENTIONS}${TEST_POLICY}
## Rules
- Record \`git rev-parse HEAD\` first. You may change only ${TEST_ASSETS}.
- A criterion named below as a test obligation names a test the story owes: the verifier skipped it, and it is yours. Meet it with a test the gate admits, or name in reused the existing test that already does.
- ORACLE FIRST: write the oracle table from the story BEFORE you open any production file or run the code. Return it in oracle. Every expected value in your tests comes from a row. If the code disagrees with a row and the story clearly supports the row, that is a defect (status found_defect, with every failing test in defects, not only the first); if the story does not settle it, return status needs_decision with question, options and recommendation. In both cases leave no uncommitted test changes.
- INVENTORY, before writing any test. Besides the search the policy names, search by the names in the story's files and by what \`git diff ${base}..${final}\` touches, which is what the story changed. Record each existing test found in existingCoverage, and for each new test the closest existing ones in overlapCheck.
- PROVE IT GOES RED for every new test: record in sensitivity each mutant you applied, that the new test went red, and which existing tests you ran against it that stayed green. Production files must be unchanged when you finish (git status shows no production changes).
- Never start the stack or run the stack tests${u.checks.stack ? ` (\`${u.checks.stack}\`)` : ''}, and never run \`docker compose up\` or \`docker compose run\`: the stack is shared, and by now it may hold another story's build. A risk that only a test against the stack would catch gets no test from you: list it in notAdmitted, with "needs the stack" as what catches it.
- Before you commit, run the test files you touched and the typecheck of their crate or package, not the full suite: the lane ran its checks on the story before it landed, and runs your new tests once more after you, in a worktree of its own, with the command you return in check. Leave the working tree clean: no mutant left in a production file, no uncommitted test file. Commit only test files: "test: <summary>". If you add nothing, commit nothing and return an empty commit and an empty check.
- If you genuinely cannot continue, status blocked with the reason in blockers.

${criteriaSection(ctx)}

${resultFile(file)}
## Your task now
${task}
Return raw structured data only.`

// The docs agent writes back what a landed task changed to the track's how,
// the docs Operations and Tables. The rules are those of the omni-how skill's
// write-back.md, carried here in full: another machine may not have the skill.
const DOCS_SCHEMA = {
  type: 'object',
  required: ['status', 'changed', 'reason'],
  properties: {
    status: { type: 'string', enum: ['written', 'nothing', 'blocked'], description: 'written: you edited a doc; nothing: the docs already said what the landed code does; blocked: you could not write what you had to' },
    changed: { type: 'array', items: { type: 'string' }, description: 'Each operation and table whose nodes you edited, by the name the docs give it' },
    reason: { type: 'string', description: 'Why: what was written, why nothing had to be, or what blocks you' },
  },
}
const docsList = () => [['Operations', 'architecture', how.operations], ['Tables', 'db', how.tables]]
// The how is the start track's, whatever track the task is on: a task of
// another part builds a piece of the start track's change, which its how
// covers whole. Its diff is read in its own repository.
const docsPrompt = (ctx, base, final, file, u = unitOf(ctx.key)) => `You write back to the how of the track "${track}" what one landed task changed. You are read-only in the checkout: you change no file there but your result file, and make no commit. You write only to the docs named below.

## What landed
The task ${ctx.key}${u.track === track ? '' : `, of the track "${u.track}",`} has landed on ${u.branch}. Work in ${u.root}: cd into it first. What it changed is \`git diff ${base}..${final}\`; read the changed files at ${final} with \`git show ${final}:<path>\`.

${storySection(ctx, 'docs', { decisions: 'The implementer named in them each operation and table it built or changed, and each place it went against the docs.', docs: false })}

## The docs
${docsList().map(([title, pillar, id]) => (id ? `- \`${title}\` (pillar ${pillar}): doc ${id}.` : `- \`${title}\` does not exist in this track: it gets no write.`)).join('\n')}
Read each with \`${omniAs('docs')} doc read <doc>\`: it prints every node with its \`data-omni-id\` and its \`data-rev\`.

## The rules
The how is a starting point: the task built what it needed, also where the docs say otherwise, and the docs now have to say what the landed code does.
- An operation the task built: \`set\` its \`Shape\` cell to the exact shape: how it is called, what goes in, what comes back, how it fails.
- An operation it added, renamed or gave another job: \`insert\` or \`replace\` its row. One the track no longer needs: \`delete\` its row.
- A table it built or changed differently from the doc: \`replace\` the column rows and key lines that differ, so the doc states the table as the code has it. A table the doc lacks: \`insert\` its section in the doc's shape. One the track no longer needs: \`delete\` its section.
- An existing part it started to use, or stopped using: \`insert\` or \`delete\` its row under \`Builds on\` or \`Used as they are\`.
- A choice (a \`Choice C<n>\` block) it went against: \`set\` the block to what now holds and why, under the same ID.
- Write the state as it now is ("status is booked, cancelled or done"). Edit only the nodes that change, each with the \`rev\` you read.
- A conflict means another task wrote first: read the doc again and resend.
- Leave the \`Map\` doc as it is: the next run of the how step draws a fresh one.

## How to edit a doc
\`${omniAs('docs')} doc edit <doc> --body-file -\` takes on standard input a JSON array of operations, applied all or nothing:
- \`{"op": "set", "node": "<id>", "rev": <rev>, "properties": {"html": "<inner HTML>"}}\` changes a node's inner HTML.
- \`{"op": "replace", "node": "<id>", "rev": <rev>, "content": "<one block-level element>"}\` swaps a node for new content.
- \`{"op": "insert", "parent": "<id> or null", "position": {"after": "<sibling id> or null"}, "content": "<one block-level element>"}\` adds a child of parent after that sibling (null is first); it needs no rev.
- \`{"op": "delete", "node": "<id>", "rev": <rev>}\` removes a node.
Each rev is the node's \`data-rev\` from your read. Leave \`data-omni-id\` and \`data-rev\` out of what you write. A stale rev is a conflict: nothing changes, and the error names the current revision. Write any scratch file outside the checkout.

${BOARD} The one exception is the docs named above, which you edit with \`${omniAs('docs')} doc edit\`.

${resultFile(file)}
## Your task now
Make the docs say what the landed code does for every operation and table the task touched, and return the result: status written when you edited a doc, nothing when the docs already said it, blocked with the reason when you could not.
Return raw structured data only.`

const FINAL_SCHEMA = {
  type: 'object',
  required: ['healthy', 'journeys', 'report'],
  properties: {
    healthy: { type: 'boolean', description: 'The lane\'s last check passed and every cross-story journey worked' },
    journeys: { type: 'array', items: { type: 'string' }, description: 'Each cross-story journey you exercised, with the outcome' },
    report: { type: 'string' },
  },
}
const finalPrompt = (landed, file) => `You run the final check after a delivery run on the track "${track}". ${READ_ONLY}

## Where
The lane worktree ${laneDir}, on a detached HEAD at the tip of ${branch}, where this run landed its stories. Work only there: cd into it first, and run every command there. ${LANE_HEAD}

## The stories this run landed
${landed.map((key) => `- ${key}${unitOf(key).track === track ? '' : `, of the track "${unitOf(key).track}": read it with \`${omniAs('final', key)} story read ${key}\``}`).join('\n')}

## The lane's checks
The lane ran its checks on every story before it landed, so run none of them yourself, not even the fast command: your Bash call stops after 10 minutes, and a check can take longer. ${lastCheck ? `The lane's last check, ${lastCheck.name} (\`${lastCheck.cmd}\`) on ${lastCheck.on}, ${lastCheck.run.ok ? 'passed.' : `${ended(lastCheck.run)}.`}` : 'The lane ran no check in this run.'}

${BOARD}

${resultFile(file)}
## Your task now
1. Each story was checked on its own. Find the user journeys in these stories (\`${omniAs('final')} story read <key>\`) and in the track's docs (\`${omniAs('final')} doc list\`, which gives each doc's pillar, then \`${omniAs('final')} doc read <doc>\` for a spec doc; a ui doc can be hundreds of KB, so read of it the nodes the stories link, with \`${omniAs('final')} doc read <doc> --node <node_id>\`, one --node for each) that span several of them (one story's output is another's input, a flow through several screens or endpoints), and exercise up to 3 of them for real, with the real components. Report each with its outcome.
2. Stop every process and remove every container you started for the journeys, and confirm none is left.
Do NOT change any code. healthy is false if the lane's last check failed or a journey fails; a failure is reported, not repaired.
Return raw structured data only.`

// ---- the council -----------------------------------------------------------
// Three members, each reading one thing, answer a question with options on
// their own, in one round: agents that talk it over give up right answers to
// agree.
const READINGS = [
  { id: 'spec', name: 'The spec docs and decisions' },
  { id: 'code', name: 'The code' },
  { id: 'user', name: 'What the user would expect' },
]
const VOTE_SCHEMA = {
  type: 'object',
  required: ['pick', 'quote', 'source', 'minor'],
  properties: {
    pick: { type: 'integer', minimum: 0, description: 'The number of the option your reading supports, or 0 for none' },
    quote: { type: 'string', description: 'The words that support your pick, quoted exactly; empty when you have no evidence' },
    source: { type: 'string', description: 'Where the quote is: doc <id> node <id>, the decision "<question>", or path:line; empty when you have no evidence' },
    minor: { type: 'boolean', description: 'true when the gap is minor under the rule' },
    why: { type: 'string', description: 'One sentence: why your reading supports that option, or none' },
  },
}
const readingText = (reading, ctx, code) => {
  if (reading.id === 'spec') {
    return `You read the spec, and nothing else: the story's linked docs and the track's decisions. The story's links with a doc_id and a node_id are the doc nodes it links: read the linked nodes of each of those docs in one call, with \`${omniAs('council', ctx.key)} doc read <doc_id> --node <node_id>\`, with one --node for each node of that doc, and a doc whole, without --node, only when a node cannot be understood without the rest of it; a story with no such link links no doc node. The track's decisions are those on its stories: \`${omniAs('council', ctx.key)} story list --json\` gives every story with its decisions. Pick what they say; when they say nothing about the question, pick none.`
  }
  if (reading.id === 'code') {
    const u = unitOf(ctx.key)
    return `You read the code, and nothing else: ${code ? `the story's worktree ${code}` : `the tip of ${u.branch}, with \`git -C ${u.root} grep -n <pattern> refs/heads/${u.branch}\` and \`git -C ${u.root} show refs/heads/${u.branch}:<path>\``}. Pick what the code already does or plainly expects: an existing behaviour, a convention, an interface. Quote it, with path:line as its source.`
  }
  return 'You judge as the product\'s user, and nothing else: which option would surprise them least? The story says who they are and what they are doing. Quote a doc node or a decision only when one says so; otherwise give no evidence.'
}
const councilPrompt = (ctx, q, reading, code, file) => `You are one member of a council of three that settles a question a story raised, so that the human is asked only what the spec, the code and the user's expectations leave open. ${READ_ONLY} You answer on your own: the other members never see your answer, and there is one round.

${storySection(ctx, 'council', { decisions: 'They are settled.', docs: false })}

## Your reading
${readingText(reading, ctx, code)}

${BOARD}
${BLOCKING_OR_MINOR}
## The question
${q.question}
${q.criterion ? `Criterion: ${q.criterion}\n` : ''}Asked by ${q.asker}, who recommends: ${q.recommendation || '(nothing)'}${q.reason ? `. Why: ${q.reason}` : ''}

Options:
${(q.options || []).map((o, i) => `${i + 1}. ${o}`).join('\n') || '(none given)'}

${resultFile(file)}
## Your task now
Pick the option your reading supports, or 0 when it supports none. Give your evidence: the words that support the pick, quoted exactly, with their source (doc <id> node <id>, the decision "<question>", or path:line); leave quote and source empty when you have none. Say whether the gap is minor under the rule above.
Return raw structured data only.`

const councilSlots = semaphore(COUNCILS)
// For the run's report: questions the council settled, how many of those by
// a majority of 2 to 1, and those sent to the human.
const tally = { settled: 0, majority: 0, asked: 0 }
// Whether the track has a behaviour tree, as start found it.
let tree = false
// The IDs of the track's docs Operations and Tables, as start found them.
let how = { operations: null, tables: null }
// A question an agent asked, at `at` in its result r: its text, for the
// prompts and the logs, and where it is, for what the board gets, which
// comes from the agent's file (said).
const questionOf = (r, at, asker) => {
  const q = valueAt(r, at) || {}
  return { r, at, asker, question: String(q.question || '(no question given)'), criterion: q.criterion || '', options: Array.isArray(q.options) ? q.options : [], recommendation: q.recommendation || '', reason: q.reason || '', node: q.node || '' }
}
const said = (q, path, fallback = '') => part(q.r, [...q.at, ...path], fallback)
const option = (q, n) => said(q, ['options', n - 1], String(q.options[n - 1]))
// A member's quote and its source, as the council's evidence.
const quoted = (v) => ['"', part(v, ['quote']), '" (', part(v, ['source']), ')']
// A question for the human: on its node of the track's behaviour tree,
// with the options and a recommendation, blocking the story until it is
// answered; in a track without a tree, a thread named after the story and
// linked from it. recommendation and council: the parts of their text.
// how, here and for the council below: phase, as for step(), and link, false
// for a story that has landed, which no question blocks and the board lets no
// thread be linked from: its thread names it in its title only.
const askHuman = async (ctx, q, label, recommendation, council, { phase, link = true } = {}) => {
  const key = ctx.key
  // A track with a tree gets the question on the node it belongs to, which
  // blocks the story unless it has landed (link false). A step that fails is
  // an error of the story, with no thread to fall back on.
  if (tree) {
    const { question: id } = await step('question-ask', { key, node: said(q, ['node'], ''), question: said(q, ['question'], q.question), recommendation: words(...recommendation), options: list(q.r, [...q.at, 'options']), asker: q.asker, block: link }, { label: `${label}-ask`, key, phase })
    tally.asked++
    log(`${key}: asked the human "${q.question}" as question ${id} on the behaviour tree`)
    return { settled: false, question: id }
  }
  const body = words(
    said(q, ['question'], q.question),
    ...(q.criterion ? ['\n\nCriterion: ', said(q, ['criterion'])] : []),
    `\n\nAsked by ${q.asker}.`,
    '\n\nOptions:\n',
    ...(q.options.length ? q.options.flatMap((o, i) => [`${i ? '\n' : ''}${i + 1}. `, option(q, i + 1)]) : ['(none given)']),
    '\n\nThe council: ', ...council,
    '\n\nRecommendation: ', ...recommendation,
    ...(q.reason ? ['\n\nWhy: ', said(q, ['reason'])] : []),
    '\n',
  )
  const { thread } = await step('thread-open', { ...(link ? { key } : {}), title: words(`${key}: `, said(q, ['question'], q.question)), body }, { label: `${label}-thread`, key, phase })
  tally.asked++
  log(`${key}: asked the human "${q.question}" on thread ${thread}`)
  return { settled: false, thread }
}
// The members' votes, in one round; a member that died votes nothing.
const convene = (ctx, q, code, phase = current) => councilSlots.run(() => parallel(READINGS.map((reading) => () =>
  act('council', (file) => councilPrompt(ctx, q, reading, code, file), { label: `council:${ctx.key}:${reading.id}`, phase, schema: VOTE_SCHEMA }))))
// The council settles a question when all three pick the same option and a
// quote supports it, or all three call the gap minor, or two of the three
// pick the same option and one of the two quotes its source: it becomes an
// agent decision and the human is not asked. A decision of two notes that it
// was 2 of 3 and names the third member's pick, so the human sees the split.
// Otherwise the human is asked, with the majority's pick, else the asker's, as
// the recommendation, and a thread gives each member's pick and evidence.
const conclude = async (ctx, q, votes, label, how = {}) => {
  const key = ctx.key
  const options = q.options
  const picks = votes.map((v) => (v && Number.isInteger(v.pick) && v.pick >= 1 && v.pick <= options.length ? v.pick : 0))
  const supported = (v) => v && String(v.quote || '').trim() && String(v.source || '').trim()
  const evidenced = votes.filter(supported)
  const decide = async (pick, evidence) => {
    await step('decision', { key, question: said(q, ['question'], q.question), choice: words(option(q, pick), ' (council', ...evidence, ')'), by: 'agent' }, { label: `${label}-decision`, phase: how.phase })
    tally.settled++
    log(`${key}: the council settled "${q.question}"`)
    return { settled: true }
  }
  const quotes = (vs) => vs.flatMap((v, i) => [...(i ? ['; '] : []), ...quoted(v)])
  if (picks[0] && picks.every((p) => p === picks[0]) && (evidenced.length || votes.every((v) => v && v.minor === true))) {
    return decide(picks[0], [': ', ...(evidenced.length ? quotes(evidenced) : ['all three members call the gap minor'])])
  }
  const majority = picks.find((p) => p && picks.filter((x) => x === p).length >= 2)
  const two = majority ? READINGS.map((_, i) => i).filter((i) => picks[i] === majority) : []
  if (two.length === 2 && two.some((i) => supported(votes[i]))) {
    const d = READINGS.findIndex((_, i) => !two.includes(i))
    const dissent = !votes[d] ? ['returned nothing'] : picks[d] ? [`option ${picks[d]}, `, option(q, picks[d])] : ['no option']
    const settled = await decide(majority, [', 2 of 3: ', ...quotes(two.map((i) => votes[i]).filter(supported)), `; dissent: ${READINGS[d].name}: `, ...dissent])
    tally.majority++
    return settled
  }
  const members = READINGS.flatMap((reading, i) => {
    const v = votes[i]
    if (!v) return [`\n- ${reading.name}: returned nothing`]
    return [
      `\n- ${reading.name}: `,
      ...(picks[i] ? [`option ${picks[i]}, `, option(q, picks[i])] : ['no option']),
      '; evidence: ', ...(supported(v) ? quoted(v) : ['no evidence']),
      `; minor: ${v.minor === true ? 'yes' : 'no'}`,
      ...(part(v, ['why']) ? ['. ', part(v, ['why'])] : []),
    ]
  })
  const recommendation = majority ? [option(q, majority), " (the council's majority)"] : [said(q, ['recommendation'], '(none)'), ` (the recommendation of ${q.asker})`]
  return askHuman(ctx, q, label, recommendation, ['it did not settle this, in one round with each member on its own:', ...members], how)
}
const settle = async (ctx, q, { code, label, ...how }) => conclude(ctx, q, await convene(ctx, q, code, how.phase), label, how)
// A question of an implementer, a reviewer or a test author: to the
// council, or past the questions it settles in one attempt, to the human.
const question = (ctx, r, asker, code, label, asked, how = {}) => {
  const q = questionOf(r, [], asker)
  if (asked < QUESTIONS_PER_ATTEMPT) return settle(ctx, q, { code, label, ...how })
  return askHuman(ctx, q, label, [said(q, ['recommendation'], '(none)'), ` (the recommendation of ${asker})`], [`not asked: it settled ${QUESTIONS_PER_ATTEMPT} questions of ${asker} in this attempt already`], how)
}

// ---- 1. start ----------------------------------------------------------------
// start has no run or root yet, so its small payload goes as flags.
enter('Start')
const force = A.force === true
const startOp = opIdOf('start')
const startHash = fnv1a(JSON.stringify({ opId: startOp, track, force }))
const started = await carry('start', courierPrompt(`node ${shellPath(HELPER)} start --op ${startOp} --track ${quote(track)}${force ? ' --force' : ''} --hash ${startHash}`), startHash, 'courier:start')
runId = started.run
root = started.root
branch = started.branch
laneDir = started.lane
// The units of the other tracks the run builds, each with its repository's
// lane, branch, checks and tip worktree; none in a run of one track.
units = Array.isArray(started.units) ? started.units : []
tree = started.tree === true
how = started.how || { operations: null, tables: null }
for (const line of started.log || []) log(line)
// A setup run: the task that sets the project up goes first, and branch,
// tip and the lane come from repo-open once it has landed.
const setupKey = started.setupTask || null
// The project's Setup doc, which says how to start and test the app, or null:
// start gives it, and repo-open again once a setup run has written it.
let setupDoc = typeof started.setup === 'string' && started.setup ? started.setup : null
log(setupKey ? `Run ${runId} on ${track}: ${setupKey} sets the project up first, in ${root}` : `Run ${runId} on ${track}: stories land on ${branch}, now at ${String(started.tip).slice(0, 7)}`)
for (const u of units) log(`The run also builds the tasks of the track ${u.track} that ${track} waits on, in ${u.root}${u.tipDir ? `, on its own ${u.branch}` : ''}`)
let checks = started.checks
// The tip of deliver/<slug>: where start left it, then where each story landed.
let tip = started.tip
// From here on every step runs in the try at the end, whose finally finishes
// the run: it posts the report and gives the lock up, after a throw too.

// ---- 2. unblock --------------------------------------------------------------
// An answer to a story's question starts its next round of attempts.
// One call carries the run's first steps: the checks args.checks sets, the
// unblock pass, and the stories the clarity pass has to check.
let unblocked = { unblocked: [] }
let pendingClarity = []
let retried = []
// The checks args.checks sets and the stories the clarity pass has to check:
// in a setup run, in a call of their own after repo-open. The setup task
// gets no clarity check.
const own = A.checks && typeof A.checks === 'object'
const settings = () => [...(own ? [['checks-set', { checks: A.checks }]] : []), ['clarity-pending', {}]]
const takeSettings = (bodies) => {
  if (own) checks = bodies[0].checks
  pendingClarity = bodies[bodies.length - 1].keys.filter((key) => key !== setupKey)
}
const unblock = async () => {
  const later = setupKey ? [] : settings()
  const bodies = await steps([...later.slice(0, -1), ['unblock-pass', {}], ['retry-pass', { tries: MAX_ATTEMPTS }], ...later.slice(-1)])
  if (later.length) takeSettings([...bodies.slice(0, later.length - 1), bodies[bodies.length - 1]])
  unblocked = bodies[later.length ? later.length - 1 : 0]
  retried = bodies[later.length ? later.length : 1].retried || []
  for (const line of unblocked.log || []) log(line)
  if (unblocked.unblocked.length) log(`Unblocked ${unblocked.unblocked.join(', ')}`)
  if (retried.length) log(`Parked tasks tried again: ${retried.join(', ')}`)
}

// ---- 3. clarity --------------------------------------------------------------
const IMPACT = ['scope', 'data_security', 'ux', 'technical']
const clarity = []
// Stories whose clarity check returned nothing, or failed: not delivered in
// this run, and checked again at the next start.
const unclear = new Set()
// Clarity checks in flight, which the agent cap sets calls aside for, beside
// those of the stories in flight.
let checking = 0
// The clarity pass runs beside the delivery. The stories whose check has not
// ended, which the deliver loop waits for when one is next in the board's
// order; the checks themselves, which
// it waits on when nothing else is left, and which the run waits for before
// its report; and how many have ended.
const unchecked = new Set()
const clarityRuns = new Set()
let checksEnded = 0
const clarify = async (key) => {
  if (!fits(running.size, checking + 1, testsRuns.size)) {
    unclear.add(key)
    capped = true
    log(`${key}: not checked: the run has made ${agentCalls} agent calls, with ${checking} clarity checks${running.size ? ` and ${running.size} stories` : ''} in flight, and keeps the rest for them; the story is checked at the next start`)
    return
  }
  checking++
  try {
    await check(key)
  } finally {
    checking--
  }
}
// Every call of a check, its couriers and its councils included, is in the
// phase Clarity, whatever phase the run is in by then.
const CLARITY = 'Clarity'
const check = async (key) => {
  const ctx = await step('context', { key }, { phase: CLARITY })
  const r = await act('clarity', (file) => clarityPrompt(ctx, file), { label: `clarity:${key}`, phase: CLARITY, schema: CLARITY_SCHEMA })
  if (!r) {
    unclear.add(key)
    log(`${key}: the clarity check returned nothing; the story is not delivered in this run, and is checked again at the next start`)
    return
  }
  // The test obligations go by index: the helper writes each decision from
  // the criterion's text on the board, and refuses an index the story has no
  // criterion for, which fails the check.
  const owed = [...new Set(r.testObligations || [])]
  const backs = [...new Set(r.writeBack || [])]
  // The obligations and the decisions the check takes by itself go to the
  // board in one call, in this order: the obligations, the write-back, the
  // minor gaps, then the blocking gaps past the cap.
  const writes = [...(owed.length ? [['obligations', { key, indexes: owed }]] : []), ...(backs.length ? [['obligations', { key, indexes: backs, kind: 'write-back' }]] : [])]
  // A question the story has a decision on is settled. The context gives the
  // fnv1a of each decision's question, not its text. A gap's decision is
  // written from the clarity check's file: its question, and its
  // recommendation with what follows it.
  const known = new Set(ctx.questions)
  const decide = (g, ...after) => {
    if (known.has(fnv1a(String(g.question)))) return
    known.add(fnv1a(String(g.question)))
    writes.push(['decision', { key, question: part(r, ['gaps', g.at, 'question'], String(g.question)), choice: words(part(r, ['gaps', g.at, 'recommendation']), ...after), by: 'agent' }])
  }
  const gaps = (r.gaps || []).map((g, at) => ({ ...g, at })).filter((g) => !known.has(fnv1a(String(g.question))))
  for (const g of gaps.filter((x) => !x.blocking)) decide(g)
  const rank = (g) => (IMPACT.includes(g.impact) ? IMPACT.indexOf(g.impact) : IMPACT.length)
  const blocking = gaps.filter((x) => x.blocking).sort((a, b) => rank(a) - rank(b))
  for (const g of blocking.slice(CLARITY_QUESTIONS)) decide(g, ` (deferred by the cap: a story asks at most ${CLARITY_QUESTIONS} blocking questions)`)
  await steps(writes, { key, phase: CLARITY })
  // The councils sit side by side, within the run's limit, and every one is
  // waited for. Their answers go to the board one at a time, in order: two
  // thread-opens of one story at once could each link the story without the
  // other's thread.
  const asked = blocking.slice(0, CLARITY_QUESTIONS).map((g) => questionOf(r, ['gaps', g.at], 'the clarity check'))
  const ballots = await Promise.all(asked.map((q) => convene(ctx, q, null, CLARITY).then((votes) => ({ votes }), (error) => ({ error }))))
  const answers = []
  const failures = []
  for (const [i, q] of asked.entries()) {
    try {
      if (ballots[i].error) throw ballots[i].error
      answers.push(await conclude(ctx, q, ballots[i].votes, `gap${i + 1}`, { phase: CLARITY }))
    } catch (e) {
      if (e && e.atCap) throw e
      failures.push(`"${q.question}": ${(e && e.message) || e}`)
    }
  }
  // A question neither settled nor asked keeps the story unrecorded, so that
  // the next start checks it again.
  if (failures.length) throw new Error(`a question was neither settled nor asked: ${failures.join('; ')}`)
  // Recorded after the check's own writes, so that they do not make the
  // story pending again.
  await step('clarity-record', { key }, { phase: CLARITY })
  const threads = answers.filter((a) => !a.settled && a.thread).map((a) => a.thread)
  const questions = answers.filter((a) => !a.settled && a.question).map((a) => a.question)
  clarity.push({ key, obligations: owed.length, minor: gaps.filter((x) => !x.blocking).length, deferred: Math.max(blocking.length - CLARITY_QUESTIONS, 0), settled: answers.filter((a) => a.settled).length, threads, ...(questions.length ? { questions } : {}) })
}
// Starts every pending story's check, and waits for none: the delivery starts
// beside them, with the first story in the board's order once its own check
// has ended. With args.clarity false it starts none, and the report says so:
// the stories go to delivery unchecked, and the next run checks those that
// were due, since none is recorded.
const clarityPass = () => {
  if (skipClarity) {
    notes.push(`Clarity was skipped in this run (args.clarity false): no task got a clarity check${pendingClarity.length ? `, also not the ${plural(pendingClarity.length, 'task', 'tasks')} whose check was due` : ''}.`)
    log(`Clarity is skipped in this run (args.clarity false)${pendingClarity.length ? `: ${pendingClarity.join(', ')} go to delivery unchecked` : ''}`)
    return
  }
  for (const key of pendingClarity) {
    unchecked.add(key)
    const run = clarify(key).catch((e) => {
      unclear.add(key)
      if (e && e.atCap) capped = true
      log(`${key}: the clarity check ${e && e.atCap ? 'stopped at the agent cap' : 'failed'}: ${(e && e.message) || e}; the story is not delivered in this run`)
    }).finally(() => {
      unchecked.delete(key)
      clarityRuns.delete(run)
      checksEnded++
    })
    clarityRuns.add(run)
  }
}

// ---- 4. deliver ----------------------------------------------------------------
const outcomes = []
// Why the run takes no new story, once a breaker has stopped it: the stories
// in flight finish.
let halted = null

// Infrastructure trouble with agents. An agent that returns nothing is asked
// again after each wait in AGAIN_AFTER, with no attempt used, and one that
// returns something ends the row of stories sent back for nothing.
let emptyRow = []
const persist = async (key, who, call) => {
  for (let i = 0; ; i++) {
    const r = await call()
    if (r) {
      emptyRow = []
      return r
    }
    if (i === AGAIN_AFTER.length) return null
    log(`${key}: ${who} returned nothing; asking again in ${AGAIN_AFTER[i]} s, with no attempt used`)
    await step('sleep', { seconds: AGAIN_AFTER[i] }, { key })
  }
}

// An agent that returned nothing after its retries, or nothing usable: the
// story goes back to its waiting state, with no attempt used. Agents that
// returned nothing for EMPTY_STORIES stories in a row are the
// infrastructure's trouble: the run takes no new story, and the report
// notes the row.
let emptied = false
const noResult = async (key, what, empty = true) => {
  await step('release', { key })
  if (empty) emptyRow.push(key)
  if (empty && emptyRow.length >= EMPTY_STORIES && !emptied) {
    emptied = true
    const row = emptyRow.join(', ')
    halted = halted || `agents returned nothing for ${row}, in a row`
    notes.push(`The run took no new story once agents returned nothing for ${row}, in a row, each after ${AGAIN_AFTER.length} retries; those stories went back to their waiting states with no attempt used.`)
    log(`Agents returned nothing for ${row}, in a row: the run takes no new story`)
  }
  return { key, outcome: 'no_result', detail: `${what}; the story is released without using an attempt` }
}

// A story stopped at the hard cap goes back to its waiting state, with no
// attempt used; the next run carries on with it.
const stopped = async (key) => {
  capped = true
  try {
    await step('release', { key }, { past: true })
  } catch (e) {
    log(`${key}: the release failed too: ${(e && e.message) || e}`)
  }
  log(`${key}: stopped at ${HARD_CAP} agent calls, and released without using an attempt; the next run carries on`)
  return { key, outcome: 'stopped', detail: `stopped at the agent cap of ${HARD_CAP}` }
}

// A story whose delivery stopped on an error goes back to its waiting state,
// released, with no thread. The same error stopping a second story, its key
// aside, has a lasting cause, such as a deleted deliver branch: the run takes
// no new story, the report notes the error, and from then on a story that
// fails is only released.
const errors = new Map()
let repeated = false
// An error as the breaker compares it: the story's key taken out where it
// stands as a word of its own, so that US-1 is not taken out of US-10.
const causeOf = (message, key) => message.replace(new RegExp(`(^|\\W)${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`, 'g'), '$1<story>')
// An error over an agent's result file is that agent's slip, not a lasting
// cause, and its path names the story: step() carries such a file's parts
// another way, so none should get here, and one that does only releases the
// story. It neither counts toward the stop nor blocks the story.
const fileSlip = (e, message) => Boolean(e && e.outFile) || /\/\.omni\/runs\/[^/\s]+\/out\//.test(message)
const failed = async (key, e) => {
  const message = String((e && e.message) || e)
  if (fileSlip(e, message)) {
    try {
      await step('release', { key }, { past: true })
    } catch (r) {
      log(`${key}: the release failed too: ${(r && r.message) || r}`)
    }
    log(`${key}: stopped on an agent's result file, and released without a thread: ${message}`)
    return { key, outcome: 'failed', detail: message }
  }
  const cause = causeOf(message, key)
  // Decided before any wait, in the order the chains threw.
  const first = repeated ? null : errors.get(cause)
  if (!repeated && first === undefined) errors.set(cause, key)
  if (first) {
    repeated = true
    halted = `${first} and ${key} stopped on the same error`
  }
  try {
    await step('release', { key }, { past: true })
  } catch (r) {
    log(`${key}: the release failed too: ${(r && r.message) || r}`)
  }
  if (first) {
    notes.push(`The run took no new story once ${first} and ${key} stopped on the same error: ${message}`)
    log(`${key}: stopped on the same error as ${first}: the run takes no new story`)
  }
  return { key, outcome: 'failed', detail: message }
}

// A task that failed its third try is parked: the helper leaves it in the
// backlog with its findings open and removes its worktree, but keeps its
// branch, which the next round continues on (ROUND). No thread; the next run
// retries it.
const park = async (key) => {
  const { attempt } = await step('park', { key })
  log(`${key}: parked after ${attempt} failed tries`)
  return { key, outcome: 'parked', detail: `failed ${MAX_ATTEMPTS} tries` }
}

// The findings of a failed attempt, or of a send-back that uses none (counts
// false), go on the story. After its last attempt the story is parked; else it is sent back for its next attempt, and
// stays held where it failed until that starts (deliverStory).
const sendBack = async (key, stage, findings, counts, what) => {
  const { attempt } = await step('finding', { key, stage, findings, counts })
  log(counts ? `${key}: attempt ${attempt} failed ${what}` : `${key}: sent back with no attempt used: ${what}`)
  if (!counts || attempt < MAX_ATTEMPTS) return { rework: true }
  return park(key)
}

// The decisions this run recorded, by story, which an agent asked again
// gives again: the helper skips one the story has already, and this spares
// its courier.
const recorded = new Map()
// A criterion as a finding names it: as the agent copied it, else by number.
// r: the agent's result, and pos: where in its criteria the verdict is.
const named = (i, r, pos) => (pos !== undefined && part(r, ['criteria', pos, 'criterion']) ? ['"', part(r, ['criteria', pos, 'criterion']), '"'] : [`criterion ${i} of the story`])
// An implementer's decisions, from its file, as the steps that write them.
const decisionSteps = (key, r) => {
  if (!recorded.has(key)) recorded.set(key, new Set())
  const known = recorded.get(key)
  const writes = []
  for (const [i, d] of (Array.isArray(r.decisions) ? r.decisions : []).entries()) {
    if (!d || !d.question || !d.choice || known.has(`${d.question}\n${d.choice}`)) continue
    known.add(`${d.question}\n${d.choice}`)
    writes.push(['decision', { key, question: part(r, ['decisions', i, 'question'], String(d.question)), choice: part(r, ['decisions', i, 'choice'], String(d.choice)), by: 'agent' }])
  }
  return writes
}

// What the worktree step found when a review started, for the story's next
// implementer: a worktree it put back on story/<key>, with the commits to
// bring over, which the next implementing finds on story/<key> with nothing
// to say, or one it left with work in progress, which it finds again. A
// review that passes clears it: the story went on without those commits, and
// an implementer after a failure in the lane is not told to bring them over.
const foundAt = new Map()

// One attempt's implementing: the claim, the worktree, the implementer, run
// again after each question the council settles, the files and the move to
// implemented. Gives the worktree, else the story's outcome. claimed is
// called once the claim is made, or has failed.
const implement = async (key, rework, claimed) => {
  // A story sent back waited for this slot held where it failed, which kept
  // its files busy: rework moves it to the backlog and claims it again in one
  // helper call, so that no story planned on its files is claimed between
  // the two. Past the hard cap too: a story left where it failed would be
  // judged again with nothing changed.
  // The claim, the story's context and its worktree come in one call. A
  // worktree an implementer left on another branch: a clean one is back on
  // story/<key>, and the next implementer is told what to bring over.
  let ctx = null
  let wt = null
  try {
    ;[, ctx, wt] = await steps([rework ? ['rework', { key }] : ['claim', { key, stage: 'implementing' }], ['context', { key }], ['worktree', { key }]], { key, past: rework })
  } finally {
    claimed()
  }
  if (ctx.attempt >= MAX_ATTEMPTS) return park(key)
  // The design is exported before the first agent that builds to it.
  const design = await designFor(ctx)
  if (wt.reason) log(`${key}: ${wt.reason}`)
  const found = [...new Set([foundAt.get(key), wt.reason].filter(Boolean))].join('\n')
  foundAt.delete(key)
  let task = wt.created ? FRESH : ctx.attempt === 0 && retried.includes(key) ? ROUND : CONTINUE
  let nodesAsked = false
  for (let asked = 0; ; asked++) {
    const attempt = ctx.attempt + 1
    const r = await persist(key, 'the implementer', () => act(attempt >= 2 ? 'implRetry' : 'impl', (file) => implPrompt(ctx, wt.path, attempt, task, found, file, design), { label: `impl:${key}`, phase: 'Deliver', schema: IMPL_SCHEMA }))
    if (!r) return noResult(key, `the implementer returned nothing, ${AGAIN_AFTER.length + 1} times`)
    const unread = r.status === 'ready' && !nodesAsked ? unreadNodes(ctx, r) : []
    if (unread.length) {
      log(`${key}: the implementer listed nothing for ${unread.join(', ')}; asked once more`)
      nodesAsked = true
      task = NODES(ctx, unread)
      continue
    }
    // Its decisions, and for a story that is ready its files and its move to
    // implemented, go to the board in one call.
    await steps([...decisionSteps(key, r), ...(r.status === 'ready' ? [['files', { key }], ['move', { key, to: 'implemented' }]] : [])], { key })
    if (r.status === 'needs_decision') {
      const answer = await question(ctx, r, 'the implementer', wt.path, 'impl-q', asked)
      if (!answer.settled) return { key, outcome: 'waiting', ...(answer.question ? { question: answer.question } : { thread: answer.thread }) }
      ctx = await step('context', { key })
      task = RESUME
      continue
    }
    if (r.status !== 'ready') {
      return sendBack(key, 'implementing', [{ text: part(r, ['summary'], String(r.summary)), files: [] }], true, 'the implementer was blocked')
    }
    return { path: wt.path }
  }
}

// The reviewer, run again after each question the council settles. Every
// criterion gets a verdict: a review without one for each is asked again, and
// after REVIEW_RETRIES the story is released, since a criterion left out is
// not a criterion met. The script decides the review from those verdicts and
// the defects, not from the reviewer's verdict, which it reads only for a
// question. A test obligation, or the write-back, is never judged: the reviewer's obligation
// true counts for no other criterion, and a defect that names only an
// obligation is not the implementer's. A pass needs every other criterion
// met and no other defect; anything else gives the findings, one per
// criterion not met and one per defect.
const review = async (key, wt, first) => {
  let asked = 0
  let malformed = 0
  // The context the claim's call brought, then one read again for each pass.
  let read = first
  for (;;) {
    const ctx = read || await step('context', { key })
    read = null
    const n = ctx.criteria
    const v = await persist(key, 'the reviewer', () => act('review', (file) => reviewPrompt(ctx, wt, file), { label: `review:${key}`, phase: 'Deliver', schema: reviewSchema(n) }))
    if (!v) return noResult(key, `the reviewer returned nothing, ${AGAIN_AFTER.length + 1} times`)
    if (v.verdict === 'needs_decision') {
      const answer = await question(ctx, v, 'the reviewer', wt, 'review-q', asked++)
      if (!answer.settled) return { key, outcome: 'waiting', ...(answer.question ? { question: answer.question } : { thread: answer.thread }) }
      continue
    }
    // Each criterion's verdict, and where it is in the reviewer's criteria.
    const judged = new Map()
    const at = new Map()
    for (const [pos, c] of (v.criteria || []).entries()) {
      if (c && Number.isInteger(c.index) && c.index >= 0 && c.index < n && !judged.has(c.index)) {
        judged.set(c.index, c)
        at.set(c.index, pos)
      }
    }
    const missing = range(n).filter((i) => !judged.has(i))
    if (missing.length) {
      if (malformed++ < REVIEW_RETRIES) {
        log(`${key}: the review gave no verdict on criteria ${missing.join(', ')}; asking again`)
        continue
      }
      return noResult(key, `the reviewer gave no verdict on criteria ${missing.join(', ')}, ${REVIEW_RETRIES + 1} times`, false)
    }
    // The script has no criterion's text: the reviewer copies each one, and
    // a defect that names an obligation names it as the reviewer copied it.
    const owed = unjudged(ctx)
    const owedText = new Set([...owed].map((i) => String(judged.get(i).criterion || '').trim()).filter(Boolean))
    const unmet = range(n).filter((i) => !owed.has(i) && judged.get(i).met !== true)
    const defects = (v.defects || []).map((d, pos) => ({ d, pos })).filter(({ d }) => d && d.text && !owedText.has(String(d.criterion || '').trim()))
    if (!unmet.length && !defects.length) return { pass: true }
    // The findings' text comes from the reviewer's file.
    const its = (...path) => part(v, path, String(valueAt(v, path) ?? ''))
    return {
      findings: [
        ...unmet.map((i) => ({ text: words('Criterion not met: ', ...named(i, v, at.get(i)), '. ', its('criteria', at.get(i), 'evidence')), files: [] })),
        ...defects.map(({ d, pos }) => ({ text: d.criterion ? words(its('defects', pos, 'text'), ' (criterion: "', its('defects', pos, 'criterion'), '")') : words(its('defects', pos, 'text')), files: list(v, ['defects', pos, 'files']) })),
      ],
    }
  }
}

// One attempt's review: the claim, the reviewer, and the move to reviewed,
// or the findings. Gives reviewed, rework when the story is sent back for the
// next attempt, or the story's outcome.
const assess = async (key, wt) => {
  // The claim and the story's context come in one call, with its worktree
  // when the story starts at its review.
  const [, ctx, found] = await steps([['claim', { key, stage: 'review' }], ['context', { key }], ...(wt ? [] : [['worktree', { key }]])], { key })
  let path = wt
  if (!path) {
    if (found.reason) {
      log(`${key}: ${found.reason}`)
      foundAt.set(key, found.reason)
    }
    path = found.path
  }
  const verdict = await review(key, path, ctx)
  if (verdict.outcome) return verdict
  if (verdict.pass) {
    foundAt.delete(key)
    await step('move', { key, to: 'reviewed' })
    return { reviewed: true }
  }
  return sendBack(key, 'review', verdict.findings, true, `its review with ${verdict.findings.length} finding${verdict.findings.length === 1 ? '' : 's'}`)
}

// An implementer's slot covers only the implementing, so that implementers
// keep working while stories wait for a review or the lane, and a story that
// comes back for another attempt takes a new one. Reviews have a limit of
// their own, and the lane its lock.
const implSlots = semaphore(implementers)
const reviewSlots = semaphore(reviewers)
// A task in a slot: one the caller holds already, or the next one free.
const inSlot = async (slots, held, task) => {
  if (!held) await slots.acquire()
  try { return await task() } finally { slots.release() }
}

// A story from where it waits, backlog, implemented or reviewed, through its
// attempts until it lands, is parked or waits on a question. `held`: the
// deliver loop has taken an implementer's slot for its first implementing. A
// reviewed story goes to the lane out of its review slot, and waits for its
// turn there.
// claimed: called once the story's implementing claim is made, or has failed.
const deliverStory = async (key, from, held, claimed) => {
  let at = from
  let rework = false
  let wt = null
  for (;;) {
    if (at === 'backlog') {
      const built = await inSlot(implSlots, held, () => implement(key, rework, claimed))
      held = false
      if (built.outcome) return built
      if (built.rework) at = 'rework'
      else {
        wt = built.path
        at = 'implemented'
      }
    }
    if (at === 'implemented') {
      const assessed = await reviewSlots.run(() => assess(key, wt))
      if (assessed.outcome) return assessed
      at = assessed.rework ? 'rework' : 'reviewed'
    }
    if (at === 'reviewed') {
      const tested = await inLane(() => laneStory(key))
      if (tested.outcome) return tested
    }
    // Sent back, the story stays held where it failed, which keeps its files
    // busy, until an implementer's slot is free: rework goes ahead of new
    // claims, and only then does the story go back to the backlog. Unclaimed
    // there while it waited, another story planned on the same files was
    // claimed beside it.
    await implSlots.acquire(true)
    held = true
    rework = true
    at = 'backlog'
  }
}

// Each free implementer's slot goes to the first story the board lists as
// pickable that this run has not taken: listed again for each claim, once that
// claim is made, since a claimed story's planned files keep others off the
// pickable list. A story listed as implemented starts at its review, and one
// listed as reviewed at the lane, unless the lane has stopped. While the
// clarity check of the first such pickable story is still running, the run
// takes no story from the backlog: it waits for that check. When nothing new
// is listed, or the next story's check still runs, the board is listed again
// once a story in flight is done or a clarity check has ended; the run goes on until nothing new is listed and
// nothing is in flight. A new story is taken only while the agent cap leaves
// room for it beside the stories and the clarity checks in flight, up to
// storyLimit, and until a breaker stops the run.
const taken = new Set()
const running = new Set()
// Gives a promise of the story's first implementing claim, made or failed.
const launch = (key, from, held) => {
  taken.add(key)
  let claimed = null
  const claim = new Promise((resolve) => { claimed = resolve })
  const chain = deliverStory(key, from, held, claimed)
    .catch((e) => (e && e.atCap ? stopped(key) : failed(key, e)))
    .then((o) => {
      outcomes.push(o)
      log(`${o.key}: ${o.outcome}${o.detail ? `: ${o.detail}` : ''}${o.thread ? ` (thread ${o.thread})` : ''}${o.question ? ` (question ${o.question})` : ''}`)
    })
    .finally(() => {
      claimed()
      running.delete(chain)
    })
  running.add(chain)
  return claim
}
// Whether the run may take one more story; says why not, once.
const mayTake = () => {
  if (halted) {
    log(`The run takes no new story: ${halted}`)
    return false
  }
  if (taken.size >= storyLimit) {
    log(`The run has taken ${taken.size} of its storyLimit of ${storyLimit}: it takes no new story`)
    return false
  }
  if (!fits(running.size + 1, 0, 0)) {
    capped = true
    log(`The run has made ${agentCalls} agent calls, with ${running.size} stories in flight: it takes no new story, and ends once those are done; the next run carries on`)
    return false
  }
  return true
}
// Whether the calls set aside for the clarity checks and the tests in flight
// leave no room for one more story yet: there is room again once one of them
// has ended.
const crowded = () => !fits(running.size + 1, checking, testsRuns.size)
const deliverAll = async () => {
  let taking = true
  try {
    while (taking) {
      await implSlots.acquire()
      let held = true
      // The stories are taken in the board's order, which is the human's
      // priority, and decides which of two stories planned on the same files
      // goes first: when the next story's clarity check has not ended, the run
      // waits for it, and takes no later story ahead of it. A check that had
      // not ended when the board was listed counts as running for that
      // listing, which may be older than the question the check blocked its
      // story with: a check that ends meanwhile has the board listed again.
      const seen = checksEnded
      const pending = new Set(unchecked)
      try {
        if (!mayTake()) break
        if (!crowded()) {
          const board = await step('list', {})
          const fresh = (key) => !taken.has(key) && !unclear.has(key)
          for (const s of board.waiting.filter((x) => (x.status === 'implemented' || (x.status === 'reviewed' && !stoppedFor(x.key))) && fresh(x.key))) {
            if (!(taking = mayTake()) || crowded()) break
            launch(s.key, s.status, false)
          }
          const next = board.pickable.find(fresh)
          if (taking && next && !pending.has(next) && (taking = mayTake()) && !crowded()) {
            const claim = launch(next, 'backlog', true)
            held = false
            // Listed before the claim is made, a story planned on the same
            // files is still pickable, and was built beside it.
            await claim
            continue
          }
        }
      } finally {
        if (held) implSlots.release()
      }
      if (seen !== checksEnded) continue
      // Nothing new is listed: the run goes on while a story or a clarity
      // check is in flight, and lists the board again once one has ended.
      // The tests in flight keep it going only while the calls set aside for
      // them leave no room for a story.
      const waits = [...running, ...clarityRuns, ...(crowded() ? [...testsRuns, ...docsRuns] : [])]
      if (!waits.length) break
      if (taking) await Promise.race(waits)
    }
  } finally {
    // The stories in flight finish, also when the board could not be listed.
    await Promise.all(running)
  }
}

// ---- 5. the lane ---------------------------------------------------------------
// One story at a time is tested in the lane worktree, and lands on
// deliver/<slug>. The lane's lock is a promise chain: a story's turn starts
// once the turn before it has ended, however that ended.
let laneTurn = Promise.resolve()
const inLane = (task) => {
  const turn = laneTurn.then(task)
  laneTurn = turn.catch(() => {})
  return turn
}
// Why the lane stopped, once it has: it stays stopped for the rest of the run.
// Implementers and reviewers finish what they hold, and a story that reaches
// the lane after it waits in reviewed for the next run. A run across parts
// stops the lane of one repository only: a check that fails on one
// repository's delivery branch says nothing of another's, whose stories go
// on landing; a story that waits on one held back waits on, as the board
// holds it back. laneStopped: the first stop's reason, which the run returns.
const laneStops = new Map()
let laneStopped = null
const stoppedFor = (key) => laneStops.get(unitOf(key).root) || null
const LANE_CHECKS = ['fast', 'stack_up', 'stack']
// The repositories whose stack this run has reset before its first stack_up
// there: a run that stopped can have left a story's state on the stack, which
// the first story of the next run would pay an attempt for. Each repository's
// checks start a stack of their own.
const stackReset = new Set()
// The lane's last check, in whichever repository, on a story or on the base,
// with its command, for the journeys check, which runs none itself: an
// agent's Bash call stops after 10 minutes.
let lastCheck = null

// A command run as a job in the lane worktree, to its end: one courier starts
// it and waits for it within its Bash call, and each one after waits again
// while it runs. before: steps that go ahead of the start in the same call,
// whose bodies come back as before. A start or a wait
// that throws, on a courier that failed or at the hard cap, stops the job
// first, past the cap: the job would run on beside the lane's next pass. A
// start whose answer never came back may have started its job all the same,
// which job-kill finds by the start's opId. It runs in the lane of the
// story's repository.
const job = async (key, name, cmd, past = false, before = [], cwd = unitOf(key).laneDir) => {
  const call = opIdOf(`job-start-${key}`)
  // The start's own opId: in a batch, the call's with its place in it.
  const start = before.length ? `${call}.${before.length + 1}` : call
  let id = null
  try {
    const bodies = await steps([...before, ['job-start', { name, key, cmd, cwd, waitSeconds: JOB_WAIT }]], { key, past, opId: call })
    const started = bodies[bodies.length - 1]
    id = started.id
    let w = started
    while (!w.done) w = await step('job-wait', { id, maxSeconds: JOB_WAIT }, { key, past })
    return { ok: w.result.ok === true, timedOut: w.result.timedOut === true, id, log: started.log, before: bodies.slice(0, -1) }
  } catch (e) {
    try {
      await step('job-kill', id ? { id } : { start }, { key, past: true })
    } catch (k) {
      log(`${key}: the job ${id || `of ${start}`} could not be stopped: ${(k && k.message) || k}`)
    }
    throw e
  }
}
// How a job ended, and where its log is: no courier carries its output. A
// finding or a note names the job, and the helper quotes the log's end.
const failedHow = (r) => (r.timedOut ? 'ran past its limit' : 'failed')
const ended = (r) => `${failedHow(r)}: its output is in ${r.log}`

// Trouble that is not the story's stops the lane for the rest of the run,
// with a note in the report, and the story goes back to reviewed with no
// attempt used.
const stopLane = async (key, why, more = '', job = undefined) => {
  laneStops.set(unitOf(key).root, why)
  laneStopped = laneStopped || why
  // A release that fails leaves the story held in testing, which the next
  // run's start releases: the lane stops all the same.
  try {
    await step('release', { key })
  } catch (e) {
    notes.push(`${key} could not be released when the lane stopped, and stays in testing until the next run's start releases it: ${(e && e.message) || e}`)
  }
  notes.push(`The lane stopped on ${key}: ${why}.${more ? ` ${more}` : ''}`)
  log(`${key}: the lane stopped for the rest of the run: ${why}`)
  return { key, outcome: 'lane_stopped', detail: why }
}

// A verifier that could not exercise its task for a cause outside the task's
// code, such as a browser session that is gone or a stack that does not serve
// an API the task needs, says so with blocked: the task goes back to reviewed
// with no attempt used and no finding, as when a failed check fails on the
// base too, and the lane goes on with the next task. The report's notes name
// the task and the verifier's reason. A second task blocked so in the lane of
// one repository stops that lane for the rest of the run, as the same error
// stopping a second story stops new claims: the environment is not coming back
// in this run. envBlocked: the first such task, by repository.
const envBlocked = new Map()
const blockedByEnv = async (key, v) => {
  const repo = unitOf(key).root
  const first = envBlocked.get(repo)
  if (!first) envBlocked.set(repo, key)
  const reason = part(v, ['blocked', 'reason'], 'the verifier gave no reason')
  const text = typeof reason === 'string' ? reason : reason.value.trim()
  notes.push(words(`${key} went back to reviewed with no try used: its verifier could not exercise it, for a cause outside its code: `, reason, /[.!?]$/.test(text) ? '' : '.'))
  log(`${key}: the verifier could not exercise it, for a cause outside its code: ${text}`)
  if (first) return stopLane(key, `the verifiers of ${first} and ${key} could not exercise them, for a cause outside their code`)
  try {
    await step('release', { key })
  } catch (e) {
    notes.push(`${key} could not be released after its verifier was blocked, and stays in testing until the next run's start releases it: ${(e && e.message) || e}`)
  }
  return { key, outcome: 'env_blocked', detail: 'its verifier could not exercise it, for a cause outside its code; back to reviewed with no try used' }
}

// Rebase conflicts that sent each story back in this run.
const conflicts = new Map()

// A story's turn in the lane: lane-prepare rebases it onto the tip and checks
// it out, detached, in the lane worktree; its checks run there as jobs, the
// run's first stack_up after stack_reset, and a failed one once more on the
// base, after stack_reset for a stack check; the verifier runs it; lane-clean,
// for what the verifier left, and lane-land, which keeps the story's worktree
// for its test author. A failure sends the story back for the next attempt,
// as a failed review does, and puts the lane back at the tip, with the stack
// reset and rebuilt there when it holds the story's build. The story's tests
// are written once it has landed, outside this turn (writeTests).
// The boards of a task the verifier that landed it did not compare, with the
// distinct reasons, or null when it compared them all. A reason is a part of
// the verifier's result file, joined by the helper, which cuts it.
const uncompared = []
const uncomparedOf = (ctx, v) => {
  const entries = Array.isArray(v.boards) ? v.boards : []
  const boards = []
  const reasons = []
  const seen = []
  for (const x of ctx.boards || []) {
    const i = entries.findIndex((y) => y && y.board === x.board)
    if (i !== -1 && entries[i].compared === true) continue
    boards.push(x.board)
    const why = i === -1 ? 'the verifier did not report on this board' : part(v, ['boards', i, 'reason'], 'the verifier gave no reason')
    const text = typeof why === 'string' ? why : why.value.trim()
    if (seen.includes(text)) continue
    seen.push(text)
    reasons.push(why)
  }
  return boards.length ? { boards, reason: words(reasons.flatMap((r, n) => (n ? ['; ', r] : [r]))) } : null
}
const laneStory = async (key) => {
  if (stoppedFor(key)) return { key, outcome: 'reviewed', detail: 'the lane stopped earlier in this run, so the story waits in reviewed for the next run' }
  // The lane, the branch and the checks of the story's repository: the
  // start's, but for a task of another part built in a repository of its own.
  const { root: repo, branch, checks } = unitOf(key)
  const where = repo === root ? '' : ` in ${repo}`
  // The claim, the rebase into the lane and the story's context, for the
  // verifier, come in one call.
  const [, prep, ctx] = await steps([['claim', { key, stage: 'testing' }], ['lane-prepare', { key }], ['context', { key }]], { key })
  // An outcome but ready leaves the lane as it was.
  if (prep.outcome === 'infra') return stopLane(key, `lane-prepare found trouble that is not the story's: ${prep.reason}`)
  if (prep.outcome === 'conflict') {
    const n = (conflicts.get(key) || 0) + 1
    conflicts.set(key, n)
    // lane-prepare names the first 20 files, and counts them all.
    const files = `${prep.files.join(', ')}${prep.count > prep.files.length ? ` and ${prep.count - prep.files.length} more` : ''}`
    return sendBack(key, 'testing', [{ text: `rebase conflict in ${files}: story/${key} no longer rebases onto ${branch}; rebase it onto ${branch} in its worktree and resolve the conflicts`, files: prep.files }], n > CONFLICTS, `a rebase conflict in ${files}${n > CONFLICTS ? `, conflict ${n} of this run, past the ${CONFLICTS} that use no attempt` : ''}`)
  }
  if (prep.outcome === 'missing') return sendBack(key, 'testing', [{ text: `${prep.reason}: nothing to land on ${branch}; start again from ${branch}`, files: [] }], false, prep.reason)
  if (prep.outcome !== 'ready') return sendBack(key, 'testing', [{ text: prep.reason, files: prep.files || [] }], true, `in the lane: ${prep.reason}`)
  const base = prep.base
  // Whether the stack holds the story's build: from its stack_up on, until a
  // stack_up on the base or the rebuild.
  let stack = false
  let reset = false
  // stack_reset, when the project sets one, clears what a story left in the
  // stack, such as a migration in its database, before the stack is built
  // from a tree without the story, whose stack_up would fail on it.
  const toTip = async (past = false) => {
    if (reset) return
    await step('lane-reset', {}, { key, past })
    reset = true
    if (!stack) return
    stack = false
    if (checks.stack_reset) {
      const cleared = await job(key, 'stack_reset', checks.stack_reset, past)
      if (!cleared.ok) log(`${key}: the stack did not reset: \`${checks.stack_reset}\` ${ended(cleared)}`)
    }
    const r = await job(key, 'rebuild', checks.stack_up, past)
    log(r.ok ? `${key}: the stack is rebuilt from ${branch}` : `${key}: the stack did not rebuild from ${branch}: \`${checks.stack_up}\` ${ended(r)}`)
  }
  const fail = async (findings, what) => {
    await toTip()
    return sendBack(key, 'testing', findings, true, what)
  }
  try {
    for (const name of LANE_CHECKS.filter((n) => checks[n])) {
      if (name === 'stack_up') {
        stack = true
        if (checks.stack_reset && !stackReset.has(repo)) {
          const cleared = await job(key, 'stack_reset', checks.stack_reset)
          stackReset.add(repo)
          if (!cleared.ok) log(`${key}: the stack did not reset before the run's first stack_up: \`${checks.stack_reset}\` ${ended(cleared)}`)
        }
      }
      const run = await job(key, name, checks[name])
      lastCheck = { name, cmd: checks[name], on: `${key} rebased onto ${branch}${where}`, run }
      if (run.ok) continue
      // Once more on the base, the tip without the story: a stack check after
      // stack_reset, and the stack check after a stack_up there, since until
      // then the stack holds the story's build and what it left.
      await step('lane-base', {}, { key })
      let which = null
      let again = null
      for (const n of [...(name !== 'fast' && checks.stack_reset ? ['stack_reset'] : []), ...(name === 'stack' && checks.stack_up ? ['stack_up', 'stack'] : [name])]) {
        which = n
        if (n === 'stack_up') stack = false
        again = await job(key, n, checks[n])
        if (n !== 'stack_reset') lastCheck = { name: n, cmd: checks[n], on: `${branch} without ${key}${where}`, run: again }
        if (!again.ok) break
      }
      if (!again.ok) {
        await toTip()
        const state = which === 'fast' ? '' : '\n\nIf a story left state on the stack, make stack_reset (or stack_up) reset it: a migration of a story the lane sent back, for one, stays in the stack\'s database, and fails every stack_up of a tree without it.'
        return stopLane(key, `the ${name} check failed on it, and the ${which} check on ${branch} without it`, `On ${branch} at ${base.slice(0, 7)}, \`${checks[which]}\` ${failedHow(again)}.${state}`, again.id)
      }
      return fail([{ text: `The ${name} check (\`${checks[name]}\`) ${failedHow(run)}. It passes on ${branch} without the story.`, files: [], job: run.id }], `its ${name} check, which passes on ${branch} without it`)
    }

    const design = await designFor(ctx)
    const v = await persist(key, 'the verifier', () => act('verify', (file) => verifyPrompt(ctx, file, design), { label: `verify:${key}`, phase: 'Lane', schema: verifySchema(ctx) }))
    if (!v) {
      await toTip()
      return noResult(key, `the verifier returned nothing, ${AGAIN_AFTER.length + 1} times`)
    }
    // A verifier the environment kept from the task judges nothing: no
    // finding, no attempt.
    if (v.blocked && typeof v.blocked === 'object') {
      await toTip()
      return blockedByEnv(key, v)
    }
    // A test obligation is the test author's, and the write-back the docs
    // agent's, whatever the verifier says of them.
    const owed = unjudged(ctx)
    // Each criterion's result, by where it is in the verifier's criteria,
    // whose file the findings' text comes from.
    const ran = new Map()
    for (const [pos, c] of (v.criteria || []).entries()) if (c && Number.isInteger(c.index) && !ran.has(c.index)) ran.set(c.index, pos)
    const evidence = (pos) => part(v, ['criteria', pos, 'evidence'], String(v.criteria[pos].evidence ?? ''))
    const unmet = range(ctx.criteria).flatMap((i) => (owed.has(i) || (ran.has(i) && v.criteria[ran.get(i)].ok === true) ? [] : [{ text: words('Criterion not met when run: ', ...named(i, v, ran.get(i)), '. ', ran.has(i) ? evidence(ran.get(i)) : 'The verifier did not exercise it.'), files: [] }]))
    // Every difference from a board is a finding, whatever its entry says of
    // compared, and uses the same try as the criteria not met.
    const entries = ctx.boards && ctx.boards.length && Array.isArray(v.boards) ? v.boards : []
    const differs = entries.flatMap((x, i) => (x && Array.isArray(x.differences) ? x.differences : []).flatMap((d, j) => (d ? [{
      text: words('Differs from the board ', part(v, ['boards', i, 'board'], String(x.board ?? '')), ': ', KINDS[d.kind] || part(v, ['boards', i, 'differences', j, 'kind'], 'a difference'), ': ', part(v, ['boards', i, 'differences', j, 'what'], String(d.what ?? ''))),
      files: [],
    }] : [])))
    if (unmet.length || differs.length) {
      const what = [...(unmet.length ? [`${unmet.length} criteri${unmet.length === 1 ? 'on' : 'a'} not met`] : []), ...(differs.length ? [plural(differs.length, 'difference', 'differences') + ' from the boards'] : [])].join(' and ')
      return fail([...unmet, ...differs], `its verification with ${what}`)
    }

    // The story lands as its checks and its verifier found it: lane-clean
    // for what the verifier left, and lane-land, in one call. A lane that
    // lane-land refuses for its state, such as a branch an agent checked out
    // there, goes back to the candidate, and the story lands from that.
    let [cleaned, landed] = await steps([['lane-clean', {}], ['lane-land', { key, base, keep: testsMode === 'task' }]], { key })
    if (cleaned.count) log(`${key}: lane-clean threw away ${cleaned.count} file${cleaned.count === 1 ? '' : 's'} the verifier left uncommitted: ${cleaned.discarded.join(', ')}`)
    if (!landed.landed && landed.inLane) {
      log(`${key}: lane-land refused the lane as the verifier left it: ${landed.reason}; the lane goes back to the story as it was checked`)
      ;[, landed] = await steps([['lane-candidate', { candidate: prep.candidate }], ['lane-land', { key, base, keep: testsMode === 'task' }]], { key })
    }
    if (!landed.landed) return fail([{ text: `It did not land: ${landed.reason}`, files: [] }], `its landing: ${landed.reason}`)
    // tip is the start repository's: a landing in another moves that
    // repository's branch and its tip worktree.
    if (repo === root) tip = landed.final
    log(`${key}: landed on ${branch}${where} at ${landed.final.slice(0, 7)}`)
    const missed = uncomparedOf(ctx, v)
    if (missed) uncompared.push({ key, ...missed })
    // With args.tests task, its tests are written from here on, outside the
    // lane's lock: the story is done, and the lane is free for the next one.
    if (testsMode === 'task') queueTests(key, { base, final: landed.final, confirmed: range(ctx.criteria).filter((i) => !owed.has(i)) })
    if (how.operations || how.tables) queueDocs(key, ctx, base, landed.final)
    return { key, outcome: 'done' }
  } catch (e) {
    // The lane goes back to the tip whatever stopped the story, past the agent
    // cap too; the error goes on to the story's chain.
    try {
      await toTip(true)
    } catch (r) {
      log(`${key}: the lane could not be put back at the tip: ${(r && r.message) || r}`)
    }
    throw e
  }
}

// ---- 6. the tests ---------------------------------------------------------------
// A story's regression tests are written once it has landed, outside the
// lane's lock: their author took 2 to 25 minutes a story in the lane, with the
// stack held, and found no defect in 8 stories of 8. One author works at a
// time, in the story's own worktree, which tests-prepare brings to the tip of
// deliver/<slug>, so that it starts from every test landed before; the queue
// is a promise chain, as the lane's is, and a story's turn in it lasts until
// its tests have landed or are dropped. The author holds neither the lane nor
// an implementer's or a reviewer's slot, and never uses the stack. Its
// commits take a short turn in the lane: lane-prepare rebases story/<key>
// onto the tip and checks it out there, the author's check runs as a job,
// lane-clean throws away what the check left, and lane-land lands them by the
// same compare-and-swap and removes the worktree; no fast, stack_up or stack
// check runs, and the lane is at the tip afterwards. A turn that fails, on a
// rebase conflict, a red check or a refused landing, gets the author once
// more, with the reason; a second failure drops the tests. So does every
// other ending: a defect, which the note names with every failing test,
// what was observed and what was expected, and uses no attempt, since the story has
// landed; a question the council does not settle; an author
// that is blocked or returns nothing; a lane that has stopped; the hard cap.
// Dropped tests cost the story nothing: its worktree goes, and the report
// notes that it landed without regression tests, and why. A question of this
// chain blocks nothing; a thread, in a track without a tree, names its story
// in its title and is not linked from it: the board lets nothing be linked
// from a story that is done.
const TESTS = 'Tests'
let testsTurn = Promise.resolve()
const inTests = (task) => {
  const turn = testsTurn.then(task)
  testsTurn = turn.catch(() => {})
  return turn
}
// The chains queued or at work, which the agent cap sets calls aside for and
// the run waits for before its report, and how each ended: landed, none (its
// author added no test) or dropped, with why.
const testsRuns = new Set()
const testsOutcomes = []
// why: a text, or words(...) with parts of the author's result, which the
// report's note carries from its file; the log and the outcome read them as
// text.
const plainOf = (why) => (why && why[WORDS] ? why[WORDS].map((p) => (typeof p === 'string' ? p : p.value)).join('') : why)
const dropTests = async (key, why) => {
  try {
    await step('tests-drop', { key }, { past: true })
  } catch (e) {
    log(`${key}: the worktree its test author worked in could not be removed: ${(e && e.message) || e}`)
  }
  notes.push(words(`${key} landed without regression tests: `, why && why[WORDS] ? why[WORDS] : why, /[.!?]$/.test(plainOf(why).trim()) ? '' : '.'))
  log(`${key}: landed without regression tests: ${plainOf(why)}`)
  return { key, outcome: 'dropped', detail: plainOf(why) }
}
// base and final: the tip the story was rebased onto and the commit it landed
// as; confirmed: the criteria its verifier confirmed.
const writeTests = async (key, { base, final, confirmed }) => {
  if (stoppedFor(key)) return dropTests(key, 'the lane stopped earlier in this run')
  // The branch of the story's repository, where its tests land.
  const { root: repo, branch } = unitOf(key)
  const [own, first] = await steps([['tests-prepare', { key }], ['context', { key }]], { key })
  const wt = own.path
  let tctx = first
  let asked = 0
  // The author, run again after each question the council settles: its
  // result, or why its tests are dropped.
  const author = async (task) => {
    for (;;) {
      const r = await persist(key, 'the test author', () => act('tests', (file) => authorPrompt(tctx, wt, base, final, confirmed, task, file), { label: `tests:${key}`, phase: TESTS, schema: TESTS_SCHEMA }))
      if (!r) return { drop: `the test author returned nothing, ${AGAIN_AFTER.length + 1} times` }
      if (r.status === 'needs_decision') {
        const answer = await question(tctx, r, 'the test author', wt, 'tests-q', asked++, { link: false })
        if (!answer.settled) return { drop: `the test author asked a question the council did not settle (${answer.question ? `question ${answer.question}` : `thread ${answer.thread}`})` }
        tctx = await step('context', { key })
        task = RESUME_TESTS
        continue
      }
      if (r.status === 'found_defect') {
        const found = Array.isArray(r.defects) && r.defects.length ? r.defects.map((_, i) => i) : [null]
        const d = (i, name, none) => (i === null ? none : part(r, ['defects', i, name], none))
        const each = found.flatMap((i, n) => [n ? '; the test ' : 'the test ', d(i, 'test', '(unnamed)'), ', observed: ', d(i, 'observed', '(not given)'), ', expected: ', d(i, 'expected', '(not given)')])
        log(`${key}: its tests found ${found.length === 1 ? 'a defect' : `${found.length} defects`} after it landed`)
        return { drop: words(`its tests found ${found.length === 1 ? 'a defect' : `${found.length} defects`} in it: `, each) }
      }
      if (r.status !== 'done') {
        return { drop: words('the test author is blocked: ', part(r, ['blockers'], String(r.status))) }
      }
      return { tests: r }
    }
  }
  // The tests' turn in the lane. Gives landed; nothing, when the author
  // committed none; stopped, when the lane has stopped; or failed, why, with
  // the check they ran with, and final when asking the author again cannot
  // help. A turn that fails or throws leaves the lane at the tip.
  const land = (tests, before) => inLane(async () => {
    if (stoppedFor(key)) return { stopped: true }
    try {
      // What the author left uncommitted in its worktree is thrown away: its
      // commits are what lands.
      const prep = await step('lane-prepare', { key, clean: true })
      if (prep.outcome === 'conflict') {
        const files = `${prep.files.join(', ')}${prep.count > prep.files.length ? ` and ${prep.count - prep.files.length} more` : ''}`
        return { failed: `story/${key}, with the tests, no longer rebases onto ${branch}: a rebase conflict in ${files}` }
      }
      if (prep.outcome !== 'ready') return { failed: prep.reason, final: prep.outcome === 'infra' || prep.outcome === 'missing' }
      if (prep.cleaned) log(`${key}: threw away ${prep.cleaned.count} file${prep.cleaned.count === 1 ? '' : 's'} the test author left uncommitted in its worktree: ${prep.cleaned.discarded.join(', ')}`)
      if (prep.candidate === prep.base) return { nothing: true }
      const check = String(tests.check || before).trim()
      const run = check ? await job(key, 'tests', check) : null
      if (run && !run.ok) {
        await step('lane-reset', {}, { key })
        return { failed: `their check \`${check}\` ${ended(run)}`, check }
      }
      const [cleaned, landing] = await steps([['lane-clean', {}], ['lane-land', { key, base: prep.base, tests: true }]], { key })
      if (cleaned.count) log(`${key}: lane-clean threw away ${cleaned.count} file${cleaned.count === 1 ? '' : 's'} the test author's check left: ${cleaned.discarded.join(', ')}`)
      if (!landing.landed) {
        await step('lane-reset', {}, { key })
        return { failed: `they did not land: ${landing.reason}`, check }
      }
      if (repo === root) tip = landing.final
      return { landed: true, final: landing.final }
    } catch (e) {
      try {
        await step('lane-reset', {}, { key, past: true })
      } catch (r) {
        log(`${key}: the lane could not be put back at the tip: ${(r && r.message) || r}`)
      }
      throw e
    }
  })
  let written = await author(WRITE_TESTS)
  if (written.drop) return dropTests(key, written.drop)
  let turn = await land(written.tests, '')
  if (turn.failed && !turn.final) {
    log(`${key}: its tests did not land: ${turn.failed}; the author is asked once more`)
    written = await author(fixTests(key, turn.failed))
    if (written.drop) return dropTests(key, written.drop)
    const again = await land(written.tests, turn.check || '')
    turn = again.failed ? { failed: `${again.failed}, after the author was asked once more` } : again
  }
  if (turn.stopped) return dropTests(key, 'the lane stopped earlier in this run')
  if (turn.failed) return dropTests(key, turn.failed)
  if (turn.nothing) {
    await step('tests-drop', { key })
    log(`${key}: its test author added no test`)
    return { key, outcome: 'none' }
  }
  for (const a of written.tests.added || []) if (a && a.test) testsAdded.push(`[${key}] ${a.test}${a.file ? ` (${a.file})` : ''}`)
  log(`${key}: its regression tests landed on ${branch}${repo === root ? '' : ` in ${repo}`} at ${turn.final.slice(0, 7)}`)
  return { key, outcome: 'landed' }
}
// A landed story's tests, in the queue: a chain that throws drops them, at
// the hard cap too.
const queueTests = (key, story) => {
  const run = inTests(() => writeTests(key, story))
    .catch((e) => {
      if (e && e.atCap) capped = true
      return dropTests(key, e && e.atCap ? `the run reached its agent cap of ${HARD_CAP}` : `their writing stopped on an error: ${(e && e.message) || e}`)
    })
    .then((o) => { testsOutcomes.push(o) })
    .finally(() => testsRuns.delete(run))
  testsRuns.add(run)
}

// ---- 6b. the track's tests -----------------------------------------------------
// With args.tests end, the default, or now, the regression tests are written
// once for the whole track, by one author, after every task, write-back and
// clarity check of the run has ended: with end only when tests-due finds no
// task of the track open, with now whatever is open. The lane is idle then and
// at the tip, so the author works there and commits on its detached HEAD;
// lane-clean throws away what it left uncommitted, such as a mutant, the
// author's check runs as a job, and tests-land lands the commits by the
// compare-and-swap and records where the track's tests are up to, so that a
// later run writes them only for what landed after. A red check or a refused
// landing gets the author once more, with the reason; a second failure, a
// defect, a question, a blocked author and one that returns nothing drop the
// tests: the lane goes back to the tip and the report's notes say why. The
// tasks are done whatever happens here. A run whose lane stopped writes none.
let trackTestsOutcome = null
const TRACK_KEY = 'track-tests'
const trackAuthorPrompt = (due, base, task, file, u = unitOf(null)) => `You write the lasting regression tests for the track "${u.track}", once, for all of its tasks that have landed, with a fresh context.

## Your worktree
${laneDir}, the lane worktree, detached at ${base.slice(0, 7)}, the tip of ${u.branch}, where every task below has landed: the lane ran its checks on each, and a verifier confirmed each against its criteria by hand. Work only there: cd into it first, and run every command there. Commit your tests there, on the detached HEAD, and create, switch or check out no branch: the workflow lands your commits on ${u.branch}. You own tests; you never change production code.

## The track
What the track changed is \`git diff ${due.from || base}..${base}\`${due.from ? '' : ' (no earlier commit is known: read the log of the branch to find where the track starts)'}. Its tasks that are done: ${due.done.join(', ')}. Read each with \`${omniAs('tests', null)} story read <key> --json\`: its title and text, its criteria (numbered from 0), its decisions (settled: test against them as if the spec said so) and its links. A decision whose choice reads "${TEST_OBLIGATION_TEXT}" names a criterion that is a test obligation: the verifier skipped it, and it is yours. Ignore the findings: they say what earlier attempts got wrong, not what a task requires. A task's criterion that a later task changed is settled by the later task: test what the code must do now.
${BOARD}
${CONVENTIONS}${TEST_POLICY}
- Here the spec is every task above, and the tests cover the track as a whole: pick the few tests that would catch the track breaking later, across its tasks, never one test per task or per criterion. A behaviour several tasks touch is tested once.

## Rules
- Record \`git rev-parse HEAD\` first. You may change only ${TEST_ASSETS}.
- ORACLE FIRST: write the oracle table from the tasks BEFORE you open any production file or run the code. Return it in oracle. Every expected value in your tests comes from a row. If the code disagrees with a row and a task clearly supports the row, that is a defect (status found_defect, with every failing test in defects, not only the first). A row the tasks do not settle gets no test: put it in notAdmitted, with "not settled" as what catches it. Never return needs_decision.
- INVENTORY, before writing any test: search by the names in the diff and the tasks' files, and run the existing tests you find. Record each in existingCoverage, and for each new test the closest existing ones in overlapCheck.
- PROVE IT GOES RED for every new test: record in sensitivity each mutant you applied, that the new test went red, and which existing tests you ran against it that stayed green. Production files must be unchanged when you finish (git status shows no production changes).
- A test that only searches a source file's text for a string pins how the code is written, not what it does: write one only when no seam can run the behaviour, and say so in its risk.
- Never start the stack or run the stack tests${u.checks.stack ? ` (\`${u.checks.stack}\`)` : ''}, and never run \`docker compose up\` or \`docker compose run\`. A risk that only a test against the stack would catch gets no test from you: list it in notAdmitted, with "needs the stack" as what catches it.
- Before you commit, run the test files you touched and the typecheck of their package, not the full suite: the workflow runs the command you return in check once more before it lands your tests. Leave the working tree clean: no mutant left in a production file, no uncommitted test file. Commit only test files, in one or a few commits: "test: <summary>". If you add nothing, commit nothing and return an empty commit and an empty check.
- If you genuinely cannot continue, status blocked with the reason in blockers.

${resultFile(file)}
## Your task now
${task}
Return raw structured data only.`
const WRITE_TRACK_TESTS = 'Write the track\'s regression tests by the policy above, commit them, and return the result.'
const fixTrackTests = (why, u = unitOf(null)) => `An earlier session committed tests in the lane worktree, and they did not land on ${u.branch}: ${why}.
Every task has landed. Fix the tests, never the production code, so that they land: for a check that failed, read the end of its output and make the check pass. Commit the fix on the same detached HEAD, and return the result with the check.`
const trackTests = async () => {
  if (laneStopped) {
    notes.push('The track\'s regression tests were not written: the lane stopped earlier in this run.')
    return { outcome: 'dropped', detail: 'the lane stopped earlier in this run' }
  }
  const due = await step('tests-due', testsMode === 'now' ? { now: true } : {})
  if (!due.due) {
    notes.push(`The track's regression tests were not written in this run: ${due.why}${testsMode === 'end' && due.open.length ? '; they are written at the end of the first run after which none is open, or of a run with args.tests now' : ''}.`)
    log(`The track's tests are not due: ${due.why}`)
    return { outcome: 'not_due', detail: due.why }
  }
  enter(TESTS)
  const { tip: base } = await step('lane-reset', {}, { key: TRACK_KEY })
  const drop = async (why) => {
    try {
      await step('lane-reset', {}, { key: TRACK_KEY, past: true })
    } catch (e) {
      log(`The lane could not be put back at the tip after the track's tests: ${(e && e.message) || e}`)
    }
    notes.push(words('The track\'s regression tests were not written: ', why && why[WORDS] ? why[WORDS] : why, /[.!?]$/.test(plainOf(why).trim()) ? '' : '.'))
    log(`The track's tests are dropped: ${plainOf(why)}`)
    return { outcome: 'dropped', detail: plainOf(why) }
  }
  const author = async (task) => {
    const r = await persist(TRACK_KEY, 'the test author', () => act('tests', (file) => trackAuthorPrompt(due, base, task, file), { label: 'tests:track', phase: TESTS, schema: TESTS_SCHEMA }))
    if (!r) return { drop: `the test author returned nothing, ${AGAIN_AFTER.length + 1} times` }
    if (r.status === 'found_defect') {
      const found = Array.isArray(r.defects) && r.defects.length ? r.defects.map((_, i) => i) : [null]
      const d = (i, name, none) => (i === null ? none : part(r, ['defects', i, name], none))
      const each = found.flatMap((i, n) => [n ? '; the test ' : 'the test ', d(i, 'test', '(unnamed)'), ', observed: ', d(i, 'observed', '(not given)'), ', expected: ', d(i, 'expected', '(not given)')])
      return { drop: words(`they found ${found.length === 1 ? 'a defect' : `${found.length} defects`} in the track: `, each) }
    }
    if (r.status === 'needs_decision') return { drop: words('the test author asked a question: ', part(r, ['question'], 'no question given')) }
    if (r.status !== 'done') return { drop: words('the test author is blocked: ', part(r, ['blockers'], String(r.status))) }
    return { tests: r }
  }
  // The tests' landing: lane-clean, the author's check as a job, lane-clean
  // again for what the check left, and tests-land. Gives landed, nothing, or
  // failed with why and the check.
  const land = async (tests, before) => {
    await step('lane-clean', {}, { key: TRACK_KEY })
    const check = String(tests.check || before).trim()
    const run = check ? await job(TRACK_KEY, 'tests', check) : null
    if (run && !run.ok) return { failed: `their check \`${check}\` ${ended(run)}`, check }
    const [, landing] = await steps([['lane-clean', {}], ['tests-land', { base }]], { key: TRACK_KEY })
    if (landing.nothing) return { nothing: true }
    if (!landing.landed) return { failed: `they did not land: ${landing.reason}`, check }
    tip = landing.final
    return { landed: true, final: landing.final }
  }
  let written = await author(WRITE_TRACK_TESTS)
  if (written.drop) return drop(written.drop)
  let turn = await land(written.tests, '')
  if (turn.failed) {
    log(`The track's tests did not land: ${turn.failed}; the author is asked once more`)
    written = await author(fixTrackTests(turn.failed))
    if (written.drop) return drop(written.drop)
    const again = await land(written.tests, turn.check || '')
    turn = again.failed ? { failed: `${again.failed}, after the author was asked once more` } : again
  }
  if (turn.failed) return drop(turn.failed)
  if (turn.nothing) {
    notes.push('The track\'s test author added no test: the existing tests already catch what it ranked.')
    return { outcome: 'none' }
  }
  log(`The track's regression tests landed on ${branch} at ${turn.final.slice(0, 7)}`)
  return { outcome: 'landed', tests: (written.tests.added || []).length }
}

// ---- the write-back ------------------------------------------------------------
// A landed task's changes go into the track's Operations and Tables, by a
// docs agent of its own, once lane-land has answered landed: outside the
// lane's lock, one write-back at a time, as a promise chain, as the tests'
// queue is. A track with neither doc gets none. The task stays done
// whatever the agent returns: blocked, or nothing at all, adds a note.
let docsTurn = Promise.resolve()
// The write-backs queued or at work, which the agent cap sets calls aside for
// and the run waits for before its report, and how each ended: the agent's
// status, or none.
const docsRuns = new Set()
const docsOutcomes = []
const writeBack = async (key, ctx, base, final) => {
  const r = await persist(key, 'the docs agent', () => act('docs', (file) => docsPrompt(ctx, base, final, file), { label: `docs:${key}`, phase: 'Lane', schema: DOCS_SCHEMA }))
  if (!r) {
    notes.push(`${key} landed without its write-back: the docs agent returned nothing`)
    log(`${key}: landed without its write-back: the docs agent returned nothing`)
    return { key, outcome: 'none' }
  }
  if (r.status === 'blocked') {
    notes.push(words(`${key} landed without its write-back: `, part(r, ['reason'], 'no reason given')))
    log(`${key}: landed without its write-back: ${r.reason || 'no reason given'}`)
  } else log(`${key}: the docs agent's write-back: ${r.status}`)
  return { key, outcome: r.status }
}
const queueDocs = (key, ctx, base, final) => {
  const turn = docsTurn.then(() => writeBack(key, ctx, base, final))
  docsTurn = turn.catch(() => {})
  const run = turn
    .catch((e) => {
      if (e && e.atCap) capped = true
      const why = e && e.atCap ? `the run reached its agent cap of ${HARD_CAP}` : `it stopped on an error: ${(e && e.message) || e}`
      notes.push(`${key} landed without its write-back: ${why}`)
      log(`${key}: landed without its write-back: ${why}`)
      return { key, outcome: 'none' }
    })
    .then((o) => { docsOutcomes.push(o) })
    .finally(() => docsRuns.delete(run))
  docsRuns.add(run)
}

// ---- 7. report -----------------------------------------------------------------
// The journeys check of the stories this run landed, then finish, which posts
// the report on the Run thread and gives the lock up. The run does not wait
// for answers: the next run's unblock pass takes them.
const journeys = async () => {
  const landed = outcomes.filter((o) => o.outcome === 'done').map((o) => o.key)
  if (!landed.length) return ['no story landed in this run, so no journeys were run']
  // The journeys need the lane at the tip; without it the run still finishes,
  // and its report says why they did not run.
  try {
    await step('lane-reset', {})
  } catch (e) {
    if (e && e.atCap) return [`not run: the run reached its agent cap of ${HARD_CAP}`]
    log(`The lane worktree could not be put back at the tip for the journeys check: ${(e && e.message) || e}`)
    return [`not run: the lane worktree could not be put back at the tip of ${branch}: ${(e && e.message) || e}`]
  }
  try {
    const r = await act('final', (file) => finalPrompt(landed, file), { label: 'final', phase: 'Report', schema: FINAL_SCHEMA })
    if (!r) return ['the journeys check returned nothing']
    // The report's journeys come from the check's file.
    const health = r.healthy ? 'healthy' : 'NOT healthy'
    return [part(r, ['report']) ? words(`${health}: `, part(r, ['report'])) : `${health}:`, ...(r.journeys || []).map((j, i) => part(r, ['journeys', i], String(j)))]
  } catch (e) {
    if (e && e.atCap) return [`not run: the run reached its agent cap of ${HARD_CAP}`]
    throw e
  }
}
let finished = null
const finish = async (journeyLines) => {
  if (current !== 'Report') enter('Report')
  if (capped) notes.push(`The run stopped taking stories at its agent cap, after ${agentCalls} agent calls; the next run carries on.`)
  if (taken.size >= storyLimit) notes.push(`The run took its storyLimit of ${storyLimit} stories.`)
  const report = {
    outcomes: outcomes.map((o) => ({ key: o.key, outcome: o.outcome, ...(o.detail ? { detail: o.detail } : {}) })),
    council: tally,
    tries: MAX_ATTEMPTS,
    ...(journeyLines ? { journeys: journeyLines } : {}),
    ...(uncompared.length ? { uncompared } : {}),
    notes,
  }
  // A journeys check whose file the helper cannot take has its journeys
  // carried another way, by step().
  finished = await step('finish', { report }, { past: true })
  log(`The report of ${runId} is on the Run thread ${finished.thread}, and in ${finished.report}`)
  // A run across repositories has one pull request, or why there is none,
  // per repository, the start's first.
  if (Array.isArray(finished.prs)) for (const p of finished.prs) log(p.pr ? `Pull request in ${p.root}: ${p.pr.url}` : `No pull request in ${p.root}: ${p.why}`)
  else log(finished.pr ? `Pull request: ${finished.pr.url}` : `No pull request: ${finished.why}`)
}

// ---- 2b. setup -------------------------------------------------------------------
// In a setup run the task "Set up the project" goes first and alone, straight
// in the root, before any other task is claimed or any clarity check starts.
// A try: the implementer, setup-check, the fast command as a job in the root
// and one verifier there; it stops at its first failing check, which leaves
// a finding and uses the try, and after the third the task is parked. Once
// checked, setup-land makes it done and repo-open does what start does with
// git in another run: the other tasks then run the normal way. A setup task
// that is blocked is not claimed. No clarity check, docs agent or test
// author for it.
const SETUP = 'Setup'
const runSetup = async (key, round) => {
  // No docs agent runs for the setup task, so none of its criteria is the
  // write-back: each is judged here, like any other.
  const facts = async (calls) => ({ ...(calls ? (await steps(calls, { key }))[calls.length - 1] : await step('context', { key })), writeBack: [] })
  let ctx = await facts()
  if (ctx.blocked) return { key, outcome: 'waiting', detail: 'the setup task is blocked on a question, so nothing else was built' }
  ctx = await facts([['claim', { key, stage: 'implementing' }], ['context', { key }]])
  let task = round ? SETUP_ROUND : ctx.attempt ? SETUP_CONTINUE : SETUP_FRESH
  let asked = 0
  // A failed try: its findings, then the next try, else the task's outcome.
  const failTry = async (stage, findings, what) => {
    const back = await sendBack(key, stage, findings, true, what)
    if (back.outcome) return back
    ctx = await facts()
    task = SETUP_CONTINUE
    asked = 0
    return null
  }
  for (;;) {
    if (ctx.attempt >= MAX_ATTEMPTS) return park(key)
    const attempt = ctx.attempt + 1
    const r = await persist(key, 'the implementer', () => act(attempt >= 2 ? 'implRetry' : 'impl', (file) => setupPrompt(ctx, attempt, task, file), { label: `impl:${key}`, phase: SETUP, schema: IMPL_SCHEMA }))
    if (!r) return noResult(key, `the implementer returned nothing, ${AGAIN_AFTER.length + 1} times`)
    await steps(decisionSteps(key, r), { key })
    if (r.status === 'needs_decision') {
      const answer = await question(ctx, r, 'the implementer', root, 'impl-q', asked++)
      if (!answer.settled) return { key, outcome: 'waiting', ...(answer.question ? { question: answer.question } : { thread: answer.thread }) }
      ctx = await facts()
      task = RESUME
      continue
    }
    let out = null
    if (r.status !== 'ready') {
      out = await failTry('implementing', [{ text: part(r, ['summary'], String(r.summary)), files: [] }], 'the implementer was blocked')
      if (out) return out
      continue
    }
    const checked = await step('setup-check', { key })
    if (checked.outcome !== 'ready') {
      out = await failTry('testing', [{ text: `The setup is not ready: ${checked.reason}`, files: [] }], `its setup check: ${checked.reason}`)
      if (out) return out
      continue
    }
    checks = checked.checks
    const fast = await job(key, 'fast', checks.fast, false, [], root)
    if (!fast.ok) {
      out = await failTry('testing', [{ text: `The fast check (\`${checks.fast}\`) ${failedHow(fast)}.`, files: [], job: fast.id }], 'its fast check')
      if (out) return out
      continue
    }
    const v = await persist(key, 'the verifier', () => act('verify', (file) => setupVerifyPrompt(ctx, file), { label: `verify:${key}`, phase: SETUP, schema: VERIFY_SCHEMA }))
    if (!v) return noResult(key, `the verifier returned nothing, ${AGAIN_AFTER.length + 1} times`)
    const owed = new Set(ctx.obligations)
    const ran = new Map()
    for (const [pos, c] of (v.criteria || []).entries()) if (c && Number.isInteger(c.index) && !ran.has(c.index)) ran.set(c.index, pos)
    const evidence = (pos) => part(v, ['criteria', pos, 'evidence'], String(v.criteria[pos].evidence ?? ''))
    const unmet = range(ctx.criteria).flatMap((i) => (owed.has(i) || (ran.has(i) && v.criteria[ran.get(i)].ok === true) ? [] : [{ text: words('Criterion not met when run: ', ...named(i, v, ran.get(i)), '. ', ran.has(i) ? evidence(ran.get(i)) : 'The verifier did not exercise it.'), files: [] }]))
    if (unmet.length) {
      out = await failTry('testing', unmet, `its verification with ${unmet.length} criteri${unmet.length === 1 ? 'on' : 'a'} not met`)
      if (out) return out
      continue
    }
    const [, opened] = await steps([['setup-land', { key }], ['repo-open', {}]], { key })
    branch = opened.branch
    laneDir = opened.lane
    tip = opened.tip
    checks = opened.checks
    setupDoc = opened.setup
    for (const line of opened.log || []) log(line)
    log(`${key}: the project is set up; tasks land on ${branch}, now at ${String(tip).slice(0, 7)}`)
    return { key, outcome: 'done' }
  }
}
// The setup task's outcome; whether it landed.
const setUpFirst = async () => {
  enter(SETUP)
  const o = await runSetup(setupKey, retried.includes(setupKey)).catch((e) => (e && e.atCap ? stopped(setupKey) : failed(setupKey, e)))
  outcomes.push(o)
  log(`${o.key}: ${o.outcome}${o.detail ? `: ${o.detail}` : ''}${o.thread ? ` (thread ${o.thread})` : ''}${o.question ? ` (question ${o.question})` : ''}`)
  if (o.outcome !== 'done') {
    notes.push(`The setup task ${setupKey} did not land, so no other task was built in this run.`)
    return false
  }
  takeSettings(await steps(settings()))
  return true
}

// ---- the run -------------------------------------------------------------------
// Every step after start runs here, and finish runs whenever start succeeded,
// after a throw too, so that the lock is given up. A finish that fails after
// a throw is only logged: the run ends with the throw.
let journeyLines = null
let threw = true
try {
  enter('Unblock')
  await unblock()
  if (!setupKey || await setUpFirst()) {
    enter('Clarity')
    clarityPass()
    enter('Deliver')
    await deliverAll()
  }
  await Promise.all([...clarityRuns, ...testsRuns, ...docsRuns])
  if (testsMode === 'end' || testsMode === 'now') trackTestsOutcome = await trackTests()
  else if (testsMode === 'off') notes.push('No regression tests were written in this run (args.tests off).')
  enter('Report')
  journeyLines = await journeys()
  threw = false
} catch (e) {
  notes.push(`The run stopped on an error: ${(e && e.message) || e}`)
  throw e
} finally {
  // Nothing writes to the board once finish has given the lock up: the
  // clarity checks, the tests and the write-backs still in flight end first,
  // after a throw too.
  await Promise.all([...clarityRuns, ...testsRuns, ...docsRuns])
  try {
    await finish(journeyLines)
  } catch (e) {
    if (!threw) throw e
    log(`The run could not finish: ${(e && e.message) || e}`)
  }
}

return {
  run: runId,
  track,
  root,
  branch,
  thread: started.thread,
  checks,
  released: started.released,
  unblocked: unblocked.unblocked,
  clarity,
  outcomes,
  // How the tests of each story landed in this run ended: landed, none or dropped.
  tests: testsOutcomes,
  // How the track's tests ended, with args.tests end or now: landed, none,
  // not_due or dropped, with why; null in the other modes.
  trackTests: trackTestsOutcome,
  // How the write-back of each story landed in this run ended: the docs
  // agent's status, or none.
  docs: docsOutcomes,
  council: tally,
  agents: agentCalls,
  capped,
  halted,
  lane: laneStopped,
  notes: notes.map(plainOf),
  storyLimit: storyLimit === Infinity ? null : storyLimit,
  // The landed state: the stories this run landed, and the tip of the branch.
  landed: outcomes.filter((o) => o.outcome === 'done').map((o) => o.key),
  tip,
  report: finished.report,
  posted: finished.posted,
  // The track's pull request, or null with why there is none.
  pr: finished.pr ? finished.pr.url : null,
  why: finished.why ?? null,
  // In a run across repositories, each one's pull request, or null with why
  // there is none, the start repository's first.
  ...(Array.isArray(finished.prs) ? { prs: finished.prs.map((p) => ({ root: p.root, pr: p.pr ? p.pr.url : null, why: p.why ?? null })) } : {}),
  // The tasks parked after their third try, and those waiting on a question.
  parked: outcomes.filter((o) => o.outcome === 'parked').map((o) => o.key),
  waiting: outcomes.filter((o) => o.outcome === 'waiting').map((o) => o.key),
}
