#!/usr/bin/env node
// The host side of the native omni-deliver workflow: one subcommand per host
// step. The workflow script has no files, no clock and no processes, so every
// git and omni command runs here, along with the run's lock and its waits.
// The script reaches this helper through a courier agent, which writes the
// step's payload to a file with the Write tool and runs one of:
//
//   node ~/.claude/omni/deliver-step.mjs start --op <opId> --track <name> [--force] --hash <hash>
//   node ~/.claude/omni/deliver-step.mjs <step> --run <runId> --payload <root>/.omni/runs/<runId>/in/<opId>.json --hash <hash>
//   node ~/.claude/omni/deliver-step.mjs batch --run <runId> --payload <root>/.omni/runs/<runId>/in/<opId>.json --hash <hash>
//
// The courier protocol (tasks/omni-deliver-native-design.md):
// - The payload file holds JSON.stringify(obj) of the script's object, which
//   carries its opId. The helper reads it as UTF-8, removes one trailing
//   newline if there is one, parses it and deletes the file. start has no run
//   or root yet, so its object, {opId, track, force} in that order, comes as
//   flags.
// - --hash is fnv1a of that payload text, as the script computed it. The
//   helper compares it with the payload it got before anything else, even
//   before it looks in the record of applied ops: a payload the courier copied
//   wrong is refused, and nothing is written or recorded.
// - Every call prints exactly one line, JSON.stringify({ body, hash }) with
//   hash = fnv1a(JSON.stringify(body)), and exits 0. body.ok says whether the
//   step worked, body.error why not, and body.received is fnv1a of the payload
//   text, so the script can tell when a courier changed either side. Any other
//   exit code means the helper itself crashed.
// - A body with ok false says whether to try the same command again: retry
//   true when that can work, after a payload that came wrong or a command that
//   failed, such as a write cut short, which the repeat carries on; retry
//   false when the repeat would be refused the same way: the board refused
//   the write (a claim of a story that is not waiting, or that another run
//   holds), another run holds the lock, checks that omni cannot read, a
//   story worktree with no story/<key> to go back on, a payload the step
//   cannot take.
// - A step that writes records its body under its step name and opId in
//   .omni/runs/<runId>/applied.json once it worked, and a repeat of that opId
//   gets the recorded body back without running again: a retried courier
//   never writes twice. Before it writes, the step records a pending marker
//   there. A repeat that finds the marker, after a helper that was killed or a
//   write that failed, checks the board for what the first try did and does
//   only the rest. A repeat of an opId with another payload is an error.
// - .omni/run.lock names the run that holds the checkout. Every call of that
//   run refreshes its heartbeat, and a call of a run that no longer holds it
//   fails; only a repeat is answered without it, and a repeat of a finish
//   that gave the lock up goes on without it.
// - A start repeated by the same session within 5 minutes, before its run
//   made any call, gets the first start's body back, with --force too.
// - batch runs several steps in one call, for steps that always follow each
//   other with nothing to decide in between: its payload is {opId, steps:
//   [{name, fields}, ...]}, and each sub-step runs in order as a step of its
//   own under the opId <opId>.<n>, n from 1, with its own record and timing.
//   The first sub-step that fails stops the batch: the body is ok false with
//   at (its index), step (its name), its error and retry, and results, the
//   bodies of those before it; a repeat with the same opId answers the applied
//   sub-steps from the record and carries on. When all pass the body is ok
//   true with results, each sub-step's body without ok and received. Every
//   result file the batch names (outs, at its top) is read and checked before
//   the first sub-step runs, so a batch refused for a file has written
//   nothing. finish and batch do not go in a batch, nor does start.
// - No payload carries an agent's text: a role agent writes its result, the
//   object it returns, to <root>/.omni/runs/<runId>/out/<label>.json, and the
//   payload names its parts. outs, [{file, hash}], lists the files; a value
//   {"$out": i, "at": [key or index, ...]} stands for the part at that path in
//   the file outs[i] names, and {"$join": [part, ...]} for the text of its
//   parts, each a literal string or such a value, trimmed. The helper puts
//   them in before the step runs. Each file's hash is fnv1a of
//   JSON.stringify of the parts the payload takes from it, in the order they
//   come, a part the file lacks as null, as the script computed it from the
//   object the agent returned. A file that is missing or not JSON, or whose
//   parts hash otherwise, is refused with retry false and outFile, the file,
//   and nothing is written: the file cannot change once its agent has
//   finished, so the script carries those parts another way.
// - Every step that runs records its start, its end and its payload's key in
//   .omni/runs/<runId>/timings.jsonl, and lane-prepare its rebase; finish
//   reports them.
// - A run can build the tasks of other tracks that the start track's tasks
//   wait on, each track a unit with its part's repository (see start). A
//   payload with track runs the step on that unit's board: its git, its
//   worktrees and lane in that repository, omni in that track. Without track,
//   or with the start track, a step runs as in a run of one track. Every run
//   file stays in the run root, the start track's folder, whatever the
//   track. Each call keeps the lock of every repository of the run alive.
//
// The steps, each with its payload and the fields its body has besides ok and
// received, in the order STEPS gives them after start:
// - start, from flags: run, root, branch, tip, lane, thread (the Run thread),
//   tree (whether the track has a behaviour tree), how ({operations,
//   tables}: the IDs of the track's docs Operations and Tables, or null,
//   which run.json keeps too), checks, base (the branch checked out in the
//   root, or null; run.json keeps it, and the pull request goes into it
//   whatever is checked out when the run ends),
//   setupTask (the key of the task "Set up the project"
//   while it is not done or cancelled, else null), stories ({keys, counts
//   by status, blocked}), released, log and setup (the ID of the
//   project-level architecture doc titled Setup, else null). deliver/<slug> is created at HEAD, moved
//   forward to it, kept ahead of it, or started again at HEAD where the two
//   have diverged and gh lists a merged pull request whose head was its tip;
//   else start refuses. A setup run, one with a setupTask, does nothing with
//   git: branch, tip and lane are null and the checks empty, and the root may
//   be a folder with no repository. A folder without one and no setup task is
//   refused, with the reason. A track whose open tasks wait, also through a
//   chain, on open tasks of other tracks gets those tracks as units: each
//   track's part (omni track list, omni part list) and that part's folder
//   (omni part where), whose git checkout is the unit's repository. A part
//   with no folder linked here, or one outside a git checkout, stops the
//   start with the omni link command to run. A blocker on another track that
//   is done keeps that track as a unit with nothing to build (needs empty)
//   while its repository, one other than the root's, has commits on
//   deliver/<slug> that the branch checked out there lacks, the work an
//   earlier run landed there and nobody merged yet: the run's checks still
//   get that landed code, and finish its pull request. That goes for the
//   done blockers of every task of the track, its done ones too, while one
//   of its tasks is open, and for those a done blocker had itself, on a
//   third track. Such a unit whose part's repository cannot be found here is
//   left out, and stops no start. A track none of whose tasks has a blocker
//   on another track asks omni nothing more.
//   Each repository other than the
//   root's gets what the root's does: its lock under the run's id, .omni/
//   excluded, its stories folder, deliver/<slug of the start track>, its
//   lane and its checks; and a tip worktree, <stories dir>/_tip, detached at
//   that branch's tip. The body then has units ([{track, part, root, laneDir,
//   branch, checks, tip, tipDir, tree}], tree whether that track has a
//   behaviour tree of its own), and run.json slug and units ({[track]:
//   {part, root, partDir, needs, checks, tip, base}}, needs the keys of the
//   tasks the run builds there, base the branch checked out in that
//   repository); a run of one track has neither
// - list {}: waiting (the implemented and reviewed stories not blocked,
//   each with key and status), pickable (those with a worktree from an
//   earlier attempt first, then in the board's order: priority, then how
//   many stories each one unblocks, then number). With units, both cover
//   the tasks the run builds on their tracks too, the foreign ones first in
//   each, and trackOf gives the track of each foreign key
// - context {key}: key, status, blocked, attempt, clarified (whether the
//   clarity cache has a hash of the story; a story version the old runner
//   kept there is not a check of this workflow's), criteria (how many),
//   obligations (the indexes of the criteria that are test obligations),
//   writeBack (the indexes of those that are the write-back), findings
//   ({open, uncounted, earlier}: how many open findings count an attempt,
//   how many used none, how many came before the human's latest answer),
//   nodes (the node IDs of the story's Covers lines), boards ([{doc, board}],
//   the design boards the story links, at most 20) and questions (the fnv1a
//   of each decision's question). No text of the story: every agent reads it
//   with omni story read
// - design-export {}: dir, boards (how many PNG files). Runs omni export once
//   per run, into <root>/.omni/runs/<run>/design, whose manifest.json gives
//   each board's files; a failure is not remembered, and is refused with
//   retry false
// - setup-check {key}: key, outcome: ready with head and checks (stored in
//   run.json under those checks-set gave), or not_ready with reason; whether
//   the setup task left a repository with a commit, nothing uncommitted
//   outside .omni/ and a fast check
// - setup-land {key}: key, head, files (how many paths of git ls-files it
//   recorded, at most 200); the setup task's criteria ticked, its findings
//   resolved, and done
// - repo-open {}: branch, tip, lane, checks, base, setup (the ID of the
//   project-level Setup doc, or null), log; what start does with git in a
//   run without a setup task, once the setup task has landed. run.json keeps
//   the tip and the base
// - claim {key, stage}, rework {key}, release {key}, move {key, to}, block
//   {key} and unblock {key}: key, status, blocked, holder. rework moves a
//   story sent back to the backlog and claims it for implementing, in one
//   call, so that no story planned on its files is claimed in between
// - finding {key, stage, findings: [{text, files, job?}], counts}: key,
//   attempt. A finding that names a job gets the end of its log
// - decision {key, question, choice, by}: key, recorded (false when the
//   story has that question with that choice already)
// - obligations {key, indexes, kind?}: key, recorded (how many it wrote); the
//   test obligation decision of each criterion by index from 0, or with kind
//   write-back (test when left out) its write-back decision, written with the
//   criterion's text from the board. An index the story has no criterion for
//   is refused, and nothing is written
// - files {key}: key, files (how many)
// - thread-open {title, body, key?, job?}: thread, and key when given. A
//   body that names a job gets the end of its log. Only a question in a
//   track without a behaviour tree opens one
// - question-ask {key, question, node?, recommendation?, options?, asker,
//   block?}: key, question (the question's ID), node (its node_id); asks on
//   the payload's node, else the task's first Covers node, else `.`,
//   whichever the tree has first, records the decision "Asked on the
//   behaviour tree: question <id> on node <node>. The task waits for the
//   answer.", and blocks the task when block is true
// - park {key}: key, attempt, removed; the task that failed its last try
//   goes to the backlog, not blocked, its findings open, and its worktree is
//   removed while its branch story/<key> stays, with the commits of its tries,
//   for the next round to continue from (removed: true when the worktree is
//   gone, also when it never had one); no thread
// - unblock-pass {}, retry-pass {} and clarity-pending {} cover the tasks the
//   run builds on its units' tracks too, and give trackOf for the foreign
//   keys among theirs
// - unblock-pass {}: unblocked, log (at most 20 lines, then a count). A
//   blocked task whose tree questions are all answered and whose linked
//   threads all have a conclusion gets each answer as a decision, its open
//   findings resolved, and is unblocked
// - retry-pass {tries}: retried (the keys of the tasks in the backlog, not
//   blocked, with an open finding marked [attempt <n>], n at least tries (the
//   round's limit, 5 when left out), whose open findings it resolved)
// - worktree {key}: key, path, branch, created (true when the story starts on
//   a branch of its own just cut, false when its branch has earlier work, such
//   as the branch a parked task kept); moved (the folder it moved the
//   worktree of story/<key> from, when that was not the story's folder);
//   for a worktree found with another branch or a detached HEAD checked out,
//   also head (that branch, null when detached), commits (those not on
//   story/<key>, oldest first), back (true when it checked story/<key> out
//   again, false when it left a worktree with work in progress as it was)
//   and reason, what the implementer has to do about it
// - sleep {seconds}: seconds
// - clarity-pending {}: keys
// - clarity-record {key}: key, hash. The hash leaves out what the run itself
//   writes: the links to the track's Operations and Tables docs (run.json's
//   how), and the decisions by agent
// - checks-set {checks: {name: command}}: checks, all six
// - job-start {name, key?, cmd, cwd, limitMinutes?, waitSeconds?}: id, log.
//   The command runs with OMNI_RUN set to the run, and OMNI_STORY to the key
//   when given; in a run with units in repositories of their own, also with
//   OMNI_PART_<PART>_ROOT, that repository's tip worktree, and
//   OMNI_PART_<PART>_DIR, the part's folder in it, for each such unit's part
//   (<PART> upper cased, every character but A-Z and 0-9 as _). With waitSeconds it then waits for the job as job-wait does,
//   and its body has done too, and once done result
// - job-wait {id, maxSeconds}: id, done, and once done result
// - job-kill {id}, or {start}, the opId of a job-start whose answer never
//   came back: id (null when that start made no job), killed, done, and once
//   done result
// - lane-prepare {key}: key, outcome: ready with base and candidate;
//   conflict with files and count; dirty with files and count (uncommitted
//   changes, a rebase in progress or an index.lock in the story's worktree);
//   wrong_branch with head (the branch checked out, null when detached) and
//   commits (those not on story/<key>); missing or infra. Every outcome but
//   ready and conflict has a reason. dirty and wrong_branch are the story's
//   to fix, and count as an attempt; conflict does not; infra is not the
//   story's.
// - lane-clean {}: discarded and count: what it threw away
// - lane-base {} and lane-reset {}: tip
// - lane-candidate {candidate}: head; the lane worktree back at the candidate
//   lane-prepare gave, without what an agent left there
// - lane-land {key, base}: key, landed, with base, final, files
//   (how many) and removed when landed, reason when refused, and inLane true
//   when the lane worktree's state refused it (a branch checked out,
//   uncommitted changes, a HEAD that does not descend from the base or hold
//   the story); refused for deliver/<slug> checked out in the lane, it puts
//   the branch back at the base and detaches the lane.
//   In a repository other than the run root's, the tip worktree moves to the
//   landed commit, and run.json's landing names the track and the repository
// - task-open {key}: dir (the delivery worktree, <stories dir>/_deliver, with
//   deliver/<slug> checked out, made when it is missing), base (the landed
//   commit the task starts from, which .omni/task-<slug>.json keeps with its
//   key) and restored (true when the commits a shelved task kept on
//   story/<key> are on the branch again); also conflict true with files and
//   count when those commits conflict with what landed since: the folder is
//   then clean at base, and they stay on story/<key>. A task the record
//   names already is resumed as the folder stands. Refused unless the folder
//   is on deliver/<slug>, clean and at the landed commit, which
//   refs/omni/landed/<slug> keeps: put at the branch's tip when it is missing
// - task-ready {key}: key, outcome: ready with head (the commit to judge and
//   land); dirty with files and count (uncommitted changes, a rebase or a
//   cherry-pick in progress or an index.lock); wrong_branch with head (the
//   branch checked out, null when detached) and commits (those not on
//   deliver/<slug>); rewound (HEAD does not come after the task's base, or
//   after the landed commit); empty (no commit since the base). Every
//   outcome but ready has a reason, and is the task's to fix. A clean folder
//   with a detached HEAD at a commit of deliver/<slug> goes back on the
//   branch first. Refused for a key that is not the task open in the folder
// - work-base {}: base; the delivery folder detached at the landed commit,
//   for a check on the code without the task; refused with uncommitted
//   changes
// - work-back {}: head; the delivery folder on deliver/<slug> again, without
//   what the check left in it
// - work-clean {to}: discarded and count, what it threw away, and commits,
//   how many it took off the branch: the delivery folder at to, which must
//   descend from the landed commit, on deliver/<slug>
// - task-land {key, head}: landed, with base and final when landed, reason
//   when refused: unless the delivery folder is clean, on deliver/<slug> and
//   at head, which descends from the landed commit.
//   refs/omni/landed/<slug> moves to head, the task is done on the board and
//   in run.json as lane-land does it, and story/<key> and
//   refs/omni/base/<key> go
// - task-shelve {key}: shelved (how many commits story/<key> keeps),
//   discarded and count (what was uncommitted, thrown away), and nothing
//   true with reason for a key that is not the task open in the folder. The
//   task's commits leave deliver/<slug> for story/<key>, with the commit
//   they were made on in refs/omni/base/<key>, and the folder is back at
//   that commit, on the branch and clean
// - tests-due {now?}: due, from, tip, done, open, why; whether the track's
//   tests, written once at its end, are due: no task of the track open (or
//   now), and deliver/<slug> moved since refs/omni/tests/<slug>. With a
//   unit's track, the tasks are that track's, and the branch and the ref
//   those of its repository
// - tests-land {base}: landed, base, final, files, or landed false with
//   reason, or nothing; the commits the track's test author made in the lane
//   worktree land by the compare-and-swap from base, and
//   refs/omni/tests/<slug> moves to what landed (to base, with nothing).
//   In a repository other than the run root's, the tip worktree moves to
//   what landed, and run.json's landing names the repository
// - finish {report: {outcomes: [{key, outcome, detail?}], council: {settled,
//   majority, asked}, journeys?: [line], notes?: [line], uncompared?: [{key,
//   boards, reason}]}}: thread, posted, report, stopped, pr ({url, created}
//   or null), pushed and why (why there is no pull request, else null). The
//   only step that pushes: it pushes deliver/<slug> to the remote of the base
//   branch, the one run.json keeps from the start, and opens the pull request
//   into the base, or updates the open
//   one, with the report as its text, whose second line names it or says why
//   there is none; it merges nothing. The tasks that wait, failed or were
//   not started, and the questions and threads they wait on, come from the
//   board. With units in repositories of their own, it does the same in
//   each of them, every pull request titled with the start track; the
//   report's second line lists every repository's pull request or why it has
//   none, the body has prs ([{root, pr, pushed, why}]), and every
//   repository's lock is given up
// Outputs stay small, since a courier repeats every byte: whatever a story
// holds, no output the script reads passes about 2,000 characters. No output
// carries story content (text, criteria, decisions, findings), doc text or a
// job's output: the agents read the story with omni story read, docs with
// omni doc read and a job's log by the path job-start gives, and the helper
// writes from the board, or from the log, what quotes them (a finding, a
// thread, the report). Of a list of files or log lines an output gives at
// most 20.
//
// The lane, story by story: lane-prepare; the checks as jobs in the lane
// worktree; the verifier; lane-clean, for what it left behind; lane-land,
// which refuses a lane worktree with uncommitted changes, and removes the
// story's worktree and its branch once it has landed. When
// lane-land refuses the lane for its state, lane-candidate puts it back at
// the story as its checks and verifier found it, and the story lands from
// that.
//
// The delivery folder, task by task, which no run uses yet: task-open; the
// task's agents commit on deliver/<slug> there; task-ready; the checks as
// jobs in the folder, with work-base and work-back around a check that runs
// once more without the task; work-clean, for what they left behind;
// task-land, or task-shelve for a task that ends any other way.
//
// Left as they are:
// - A job's command can leave members of its group running in the background
//   after its leader exited: the job ends with its leader, and nothing stops
//   them.
// - A thread whose `thread create` was cut off after the board made it stays
//   without a post: the repeat cannot know its id, and creates another.
//
// Jobs are commands that take longer than a courier's Bash call. job-start
// starts a detached supervisor (this file's hidden __supervise) and returns.
// The supervisor runs the command in a process group of its own with no
// stdin, with OMNI_RUN and OMNI_STORY in its environment, so that a project's
// check can tell runs and stories apart (a seed that makes a user per story),
// its output going straight to .omni/runs/<runId>/jobs/<id>.log, and
// writes the result, {ok, code, signal, timedOut, durationMs, started, ended},
// to <id>.json when it ends; <id>.job.json holds the job and its pids. At its
// limit the group gets SIGTERM, then SIGKILL 10 s later. A job whose
// supervisor died without a result is lost: job-wait, job-kill and start stop
// its group the same way when ps shows that the group's leader is still the
// process the job started. A stopped job can leave behind what it started
// outside its group, such as containers in a VM: cleaning those up is the
// project's job, in its stack_up or a preflight.
// OMNI_DELIVER_KILL_GRACE_MS and OMNI_DELIVER_REBASE_MS set that grace and the
// lane's rebase limit, for tests.

import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 32-bit FNV-1a over the string's UTF-16 code units, as 8 lowercase hex digits. The workflow script carries its own copy, which must agree. */
export function fnv1a(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

// ---- time limits -----------------------------------------------------------
// Every git and omni call has a time limit: a synchronous `omni post` once held
// a run for 76 minutes. Past it the call is killed, and the error says it
// timed out.
const CALL_MS = 60000
// A lock whose heartbeat is older than this belongs to a run that stopped calling.
const STALE_MS = 2 * 3600000
// The longest sleep: a courier's Bash command stops after 10 minutes.
const MAX_SLEEP_S = 480
// A limit as the errors show it: minutes, or seconds below a minute.
const span = (ms) => (ms >= 60000 ? `${+(ms / 60000).toFixed(1)} min` : `${+(ms / 1000).toFixed(1)}s`)
// Every timer delay in whole milliseconds, at most 2^31 - 1: setTimeout fires
// after 1 ms for anything larger, and execFileSync throws on a fraction.
const MAX_DELAY_MS = 2 ** 31 - 1
const delay = (ms) => (ms > 0 ? Math.min(Math.round(ms), MAX_DELAY_MS) : 0)
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, delay(ms)))
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay(ms))
// A wait in seconds, at most 480 so that it fits a courier's Bash call; 480
// when the payload gives none. Exported for its test: a wait of 480 s is
// too long for one.
export const waitSeconds = (s) => (typeof s === 'number' ? Math.min(Math.max(s, 0), MAX_SLEEP_S) : MAX_SLEEP_S)

// A long story list or doc read passes the 1 MB that execFileSync takes by default.
const MAX_BUFFER = 64 * 1024 * 1024

const run = (cmd, argv, opts = {}) => {
  const timeout = opts.timeout || CALL_MS
  try {
    return execFileSync(cmd, argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_BUFFER, ...opts, timeout })
  } catch (e) {
    if (e && e.code === 'ETIMEDOUT') throw Object.assign(new Error(`\`${[cmd, ...argv].join(' ')}\` timed out after ${span(timeout)}`), { timedOut: true })
    throw e
  }
}
const tryRun = (cmd, argv, opts) => { try { return run(cmd, argv, opts) } catch { return null } }
// A failed call as a body's error: what omni and git print on standard error
// says what went wrong.
const failure = (e) => (String((e && e.stderr) || '').trim() || String((e && e.message) || e)).slice(0, 500)
// Whether the same command again may work: not when the board refused the
// write for a rule a repeat meets again (a claim of a story that is not
// waiting for the stage or that another run holds, a write to a story that is
// closed); yes for any other failure, such as a timeout or a server that
// could not be reached.
const REFUSALS = /\b(not_waiting|held|not_holder|not_open|criteria_open)\b/
const retryable = (e) => !REFUSALS.test(failure(e))

const pad = (n) => String(n).padStart(2, '0')
const stamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}
const short = (sha) => sha.slice(0, 7)
const real = (p) => { try { return fs.realpathSync(p) } catch { return p } }
// True when git in dir works in dir itself. A worktree folder that lost its
// .git file is not: git there finds a repository around it, and a reset or
// clean would hit that one.
const ownTree = (dir) => {
  const top = (tryRun('git', ['-C', dir, 'rev-parse', '--show-toplevel']) || '').trim()
  return top !== '' && real(top) === real(dir)
}

// ---- files under .omni/ ----------------------------------------------------
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return null } }
// Written whole or not at all: parallel calls of one run read these files
// while another one replaces them.
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n')
  fs.renameSync(tmp, file)
}
// A read-modify-write of a file that parallel calls of one run share (the
// record of applied ops, the clarity cache) holds this lock, a file created
// exclusively that names its holder's pid. One left by a call that was killed
// while it held it is taken over: at once when its holder has ended, else
// once it is older than holdMs (a holder that wrote no pid yet, or a pid that
// was reused). A takeover holds the lock's takeover file, created exclusively,
// and looks at the lock again under it: of two waiters that found the same
// stale lock, the second finds the lock the first has just taken, and leaves
// it. A holder gives up only its own lock.
const readText = (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return null } }
const staleLock = (lock, holdMs) => {
  let age
  try { age = Date.now() - fs.statSync(lock).mtimeMs } catch { return false }
  const pid = Number((readText(lock) || '').split(' ')[0])
  return (Number.isInteger(pid) && pid > 0 && !alive(pid)) || age > holdMs
}
// Whether it removed the stale lock; false while another waiter takes it over.
const takeOver = (lock, holdMs) => {
  const guard = `${lock}.takeover`
  try {
    fs.closeSync(fs.openSync(guard, 'wx'))
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    // A takeover lasts milliseconds: a guard this old was left by a call
    // that was killed during one.
    try { if (Date.now() - fs.statSync(guard).mtimeMs > 10000) fs.rmSync(guard, { force: true }) } catch {}
    return false
  }
  try {
    if (!staleLock(lock, holdMs)) return false
    fs.rmSync(lock, { force: true })
    return true
  } finally {
    fs.rmSync(guard, { force: true })
  }
}
const withLock = (file, fn, { holdMs = 10000, waitMs = 30000 } = {}) => {
  const lock = `${file}.lock`
  const mine = `${process.pid} ${process.hrtime.bigint()}`
  fs.mkdirSync(path.dirname(lock), { recursive: true })
  const until = Date.now() + waitMs
  for (;;) {
    try {
      fs.writeFileSync(lock, mine, { flag: 'wx' })
      break
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      if (staleLock(lock, holdMs) && takeOver(lock, holdMs)) continue
      if (Date.now() > until) throw new Error(`${lock} stayed taken for ${Math.round(waitMs / 1000)} s`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try { return fn() } finally { if (readText(lock) === mine) fs.rmSync(lock, { force: true }) }
}
const lockPathOf = (root) => path.join(root, '.omni', 'run.lock')
const runDirOf = (root, runId) => path.join(root, '.omni', 'runs', runId)
const appliedPathOf = (root, runId) => path.join(runDirOf(root, runId), 'applied.json')
const clarityPathOf = (root) => path.join(root, '.omni', 'clarity.json')
// Applied ops by step and opId: an opId of one step never answers another.
const recordOp = (root, runId, step, opId, body) => withLock(appliedPathOf(root, runId), () => {
  const applied = readJson(appliedPathOf(root, runId)) || {}
  applied[step] = { ...applied[step], [opId]: body }
  writeJson(appliedPathOf(root, runId), applied)
})
const recordedOp = (root, runId, step, opId) => {
  const ops = (readJson(appliedPathOf(root, runId)) || {})[step] || {}
  return Object.hasOwn(ops, opId) ? ops[opId] : null
}
// run.json holds the run: its track, root, thread, checks, the tip of
// deliver/<slug> and the branch checked out (base) at its start, the track's
// how, and the stories it landed.
const runPathOf = (root, runId) => path.join(runDirOf(root, runId), 'run.json')
// .omni/restarted-<slug> holds the old tip of a deliver/<slug> whose pull
// request was merged and that a run started again at HEAD. finish's push takes
// it as its lease, in whichever run pushes next, and removes it once a push of
// the branch went through: until then the remote still has that tip. Each
// repository of a run has its own, under the slug of the run's start track.
const restartedPathOf = (root, slug) => path.join(root, '.omni', `restarted-${slug}`)
// .omni/replaced-<slug> lists every tip of deliver/<slug> that a restart
// replaced, one per line, and is never emptied: a story branch cut before a
// restart still holds commits that the merged pull request brought into the
// new tip as other commits, in any later run.
const replacedPathOf = (root, slug) => path.join(root, '.omni', `replaced-${slug}`)
const updateRun = (root, runId, change) => withLock(runPathOf(root, runId), () => {
  const info = change(readJson(runPathOf(root, runId)) || {})
  writeJson(runPathOf(root, runId), info)
  return info
})
// One line per step that ran: appends of whole short lines from parallel calls
// do not mix.
const timingsPathOf = (root, runId) => path.join(runDirOf(root, runId), 'timings.jsonl')
const recordTiming = (root, runId, entry) => { try { fs.appendFileSync(timingsPathOf(root, runId), `${JSON.stringify(entry)}\n`) } catch {} }
const timingsOf = (root, runId) => {
  let text = ''
  try { text = fs.readFileSync(timingsPathOf(root, runId), 'utf8') } catch {}
  return text.split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)] } catch { return [] } })
}

// ---- the lock --------------------------------------------------------------
// The lock holds the pid of the Claude Code process that runs the couriers.
// On macOS the chain is claude, then the courier's shell (/bin/zsh), then this
// node; a shell that runs its last command with exec leaves claude as the
// parent. So it is the nearest ancestor that is not a shell.
// That walk is checked on macOS only. OMNI_DELIVER_SESSION_PID sets the pid
// instead, for tests and for a machine where the walk finds the wrong
// process. null when ps cannot tell: such a lock goes stale only by its
// heartbeat.
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'fish', 'tcsh', 'csh', 'ash'])
const sessionPid = () => {
  const given = process.env.OMNI_DELIVER_SESSION_PID
  if (given) return Number.isInteger(Number(given)) && Number(given) > 0 ? Number(given) : null
  let pid = process.ppid
  for (let depth = 0; depth < 10 && pid > 1; depth++) {
    const row = (tryRun('ps', ['-o', 'ppid=,comm=', '-p', String(pid)]) || '').trim().match(/^(\d+)\s+(.+)$/)
    if (!row) return null
    if (!SHELLS.has(path.basename(row[2].trim()).replace(/^-/, ''))) return pid
    pid = Number(row[1])
  }
  return null
}
// Why a lock is stale, or null while its run may still be alive: its session
// has ended, or it has made no call for 2 hours. A lock without a heartbeat
// (one written before heartbeats) is judged by its pid alone.
const staleness = (held) => {
  if (Number.isInteger(held.pid) && held.pid > 0 && !alive(held.pid)) return `its session (pid ${held.pid}) has ended`
  const beat = Date.parse(held.heartbeat)
  if (Number.isFinite(beat) && Date.now() - beat > STALE_MS) return `its last heartbeat, ${held.heartbeat}, is more than 2 hours old`
  return null
}
// The lock is read and written under withLock, so that two starts at once
// cannot both take it, and a heartbeat never lands on a lock another run has
// just taken.
// Every call of the run says it is alive. false when the run no longer holds
// the lock: another run took it over, or the run finished.
const holdLock = (root, runId) => withLock(lockPathOf(root), () => {
  const held = readJson(lockPathOf(root))
  if (!held || held.run !== runId) return false
  writeJson(lockPathOf(root), { ...held, heartbeat: new Date().toISOString() })
  return true
})
const dropLock = (root, runId) => withLock(lockPathOf(root), () => {
  const held = readJson(lockPathOf(root))
  if (held && held.run === runId) fs.rmSync(lockPathOf(root), { force: true })
})

// ---- jobs: commands that take longer than a courier's Bash call ------------
const SELF = fileURLToPath(import.meta.url)
const SUPERVISE = '__supervise'
// A job's limit, from limitMinutes rounded to whole milliseconds; 45 minutes,
// the default limit of a command, when it is not a number above 0.
const JOB_MS = 45 * 60000
const jobLimitMs = (minutes) => (typeof minutes === 'number' && minutes > 0 ? Math.max(delay(minutes * 60000), 1) : JOB_MS)
// A stopped job's group gets SIGKILL this long after its SIGTERM.
const KILL_GRACE_MS = 10000
const graceMs = () => delay(Number(process.env.OMNI_DELIVER_KILL_GRACE_MS) || KILL_GRACE_MS)
// What a finding or a thread that names a job quotes of its log: its last
// 2 KB, from the first whole character.
const TAIL_BYTES = 2048
const jobsDirOf = (root, runId) => path.join(runDirOf(root, runId), 'jobs')
const jobFiles = (dir, id) => ({ job: path.join(dir, `${id}.job.json`), log: path.join(dir, `${id}.log`), result: path.join(dir, `${id}.json`) })
// A job's id: its key and name, and a number that makes it new in the run. The
// log is created with it, exclusively, so two job-starts at once never share one.
const newJobId = (dir, label) => {
  fs.mkdirSync(dir, { recursive: true })
  const base = label.replace(/[^A-Za-z0-9._-]+/g, '-')
  for (let n = 1; ; n++) {
    try {
      fs.closeSync(fs.openSync(jobFiles(dir, `${base}-${n}`).log, 'wx'))
      return `${base}-${n}`
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
}
const jobAt = (dir, id) => {
  const files = jobFiles(dir, id)
  const job = readJson(files.job)
  return job ? { ...job, files } : null
}
const jobsOf = (root, runId) => {
  const dir = jobsDirOf(root, runId)
  let names = []
  try { names = fs.readdirSync(dir) } catch {}
  return names.filter((n) => n.endsWith('.job.json')).map((n) => jobAt(dir, n.slice(0, -'.job.json'.length))).filter(Boolean)
}
const runsIn = (root) => { try { return fs.readdirSync(path.join(root, '.omni', 'runs')) } catch { return [] } }
// Whether the job's supervisor runs: true when its pid runs this file's
// __supervise on the job, false when it runs nothing or something else (a
// pid is reused once its process ended), null when ps cannot tell.
const supervising = (runId, job) => {
  if (!Number.isInteger(job.supervisor) || !alive(job.supervisor)) return false
  const args = tryRun('ps', ['-ww', '-o', 'args=', '-p', String(job.supervisor)])
  if (args === null) return null
  return args.includes(SUPERVISE) && args.includes(path.join(runId, 'jobs', `${job.id}.job.json`))
}
// Whether the leader of a job's group, pid = pgid, still runs the job's
// command: whether it is the process the supervisor started for it, which
// ps shows running since the job started. Its arguments cannot tell: a shell
// runs a simple command by exec, without the variables set in front of it
// and its redirections. A pid that was reused started later, and is never
// signalled.
const leading = (job) => {
  if (!Number.isInteger(job.pgid) || job.pgid <= 0 || !alive(job.pgid)) return false
  // ps's etime: [[dd-]hh:]mm:ss.
  const m = (tryRun('ps', ['-o', 'etime=', '-p', String(job.pgid)]) || '').trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/)
  const started = Date.parse(job.started)
  if (!m || !Number.isFinite(started)) return false
  const age = ((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3])) * 60 + Number(m[4])
  return Math.abs((Date.now() - started) / 1000 - age) <= 2
}
const groupGone = (pgid) => { try { process.kill(-pgid, 0); return false } catch (e) { return e.code === 'ESRCH' } }
// A job whose supervisor is gone without its result is lost: its supervisor
// was killed itself.
const lose = (job) => {
  const lost = { ok: false, code: null, signal: null, timedOut: false, durationMs: null, started: job.started || null, ended: null, error: `the supervisor of the job ${job.id} ended without its result` }
  writeJson(job.files.result, lost)
  return lost
}
// A job's result once it has ended. One whose supervisor is gone is stopped,
// if its command still runs, and lost.
const endOf = (runId, job, ask = false) => {
  const result = readJson(job.files.result)
  if (result) return result
  if (alive(job.supervisor) && !(ask && supervising(runId, job) === false)) return null
  const late = readJson(job.files.result)
  if (late) return late
  stopJobs([{ run: runId, job }])
  return readJson(job.files.result) || lose(job)
}
const tailOf = (file) => {
  let fd
  try { fd = fs.openSync(file, 'r') } catch { return '' }
  try {
    const size = fs.fstatSync(fd).size
    const n = Math.min(size, TAIL_BYTES)
    const bytes = Buffer.alloc(n)
    fs.readSync(fd, bytes, 0, n, size - n)
    // A cut inside a character drops its continuation bytes.
    let from = 0
    if (size > n) while (from < n && (bytes[from] & 0xc0) === 0x80) from++
    return bytes.subarray(from).toString('utf8')
  } finally {
    fs.closeSync(fd)
  }
}
// The end of a job's log as a finding or a thread the helper writes quotes
// it: the script names the job by its id, and no courier carries its output.
// null for a job the run does not have.
const jobTail = (root, runId, id) => {
  const job = typeof id === 'string' && /^[\w.-]+$/.test(id) ? jobAt(jobsDirOf(root, runId), id) : null
  return job ? `The end of its output:\n\`\`\`\n${tailOf(job.files.log).replace(/\n+$/, '')}\n\`\`\`` : null
}
// The jobs of these runs that have not ended, as {run, job}.
const runningJobs = (root, runIds) => runIds.flatMap((run) => jobsOf(root, run).filter((job) => !fs.existsSync(job.files.result)).map((job) => ({ run, job })))
// Stops jobs that have not ended: SIGTERM to each one's supervisor, which
// stops the job's group as at its limit. A job whose supervisor is gone gets
// what the supervisor would have done: SIGTERM to its group when its leader
// still runs the job's command, SIGKILL after the grace unless the group is
// gone, and the result that says it is lost. A wait, the grace and 2 s at
// most, until they have ended. Only a supervisor that ps shows to be one is
// signalled, and ps that cannot tell signals nothing. Gives those stopped.
const stopJobs = (list) => {
  const supervised = []
  const orphans = []
  for (const entry of list) {
    if (fs.existsSync(entry.job.files.result)) continue
    const supervisor = supervising(entry.run, entry.job)
    if (supervisor === true) {
      try { process.kill(entry.job.supervisor, 'SIGTERM'); supervised.push(entry) } catch {}
    } else if (supervisor === false) {
      if (leading(entry.job)) { try { process.kill(-entry.job.pgid, 'SIGTERM'); orphans.push(entry) } catch {} }
      if (!orphans.includes(entry)) lose(entry.job)
    }
  }
  const killAt = Date.now() + graceMs()
  const until = killAt + 2000
  let killed = false
  const running = () => supervised.some(({ job }) => !fs.existsSync(job.files.result) && alive(job.supervisor)) || orphans.some(({ job }) => !groupGone(job.pgid))
  while (running() && Date.now() < until) {
    if (!killed && Date.now() >= killAt) {
      killed = true
      for (const { job } of orphans) { try { process.kill(-job.pgid, 'SIGKILL') } catch {} }
    }
    nap(50)
  }
  for (const { job } of orphans) lose(job)
  return [...supervised, ...orphans]
}

// The supervisor of one job, detached from the job-start that spawned it.
// It runs the command in a group of its own and writes the result when the
// command ends. At the limit, or on SIGTERM, the group gets SIGTERM, and
// SIGKILL after the grace, armed whatever the leader does: a member that
// ignores SIGTERM outlives its leader. The result comes once the group is gone
// (ESRCH) or has had its SIGKILL. Messages name the job, never its command.
const supervise = async (jobFile) => {
  const job = readJson(jobFile)
  if (!job) return
  const files = jobFiles(path.dirname(jobFile), job.id)
  const note = (text) => { try { fs.appendFileSync(files.log, text) } catch {} }
  const started = new Date()
  let child = null
  let stopping = null
  let signalled = false
  let killed = false
  let killer = null
  const toGroup = (signal) => { try { process.kill(-child.pid, signal) } catch {} }
  // The first reason stays. A stop asked for before the command started
  // reaches it once it has.
  const stop = (why) => {
    if (!stopping) stopping = why
    if (signalled || !child || !child.pid) return
    signalled = true
    toGroup('SIGTERM')
    killer = setTimeout(() => {
      killed = true
      toGroup('SIGKILL')
    }, graceMs())
  }
  process.on('SIGTERM', () => stop('request'))
  // One supervisor to a job: one started by a repeated job-start finds the job
  // started, and leaves. So does one that finds the job ended already: a
  // job-kill found it before it started, and recorded it lost.
  const mine = withLock(jobFile, () => {
    const now = readJson(jobFile)
    if (!now || now.started || fs.existsSync(files.result)) return false
    const out = fs.openSync(files.log, 'a')
    const env = { ...process.env, ...(now.env || {}), OMNI_RUN: now.run }
    if (now.key) env.OMNI_STORY = now.key
    else delete env.OMNI_STORY
    try {
      // Straight to the log's descriptor: nothing is decoded on the way.
      child = spawn(now.cmd, { cwd: now.cwd, shell: true, detached: true, stdio: ['ignore', out, out], env })
    } finally {
      fs.closeSync(out)
    }
    writeJson(jobFile, { ...now, supervisor: process.pid, pgid: child.pid ?? null, started: started.toISOString() })
    return true
  })
  if (!mine) return
  const exit = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
    child.once('error', (error) => resolve({ error }))
  })
  if (stopping) stop(stopping)
  const limit = setTimeout(() => stop('limit'), delay(job.limitMs))
  const { code = null, signal = null, error } = await exit
  clearTimeout(limit)
  const why = stopping
  if (why && child.pid) {
    const gone = () => { try { process.kill(-child.pid, 0); return false } catch (e) { return e.code === 'ESRCH' } }
    while (!killed && !gone()) await pause(50)
    clearTimeout(killer)
  }
  if (error) note(`The job ${job.id} could not start: ${error.message}\n`)
  else if (why === 'limit') note(`\nTimed out: the job ${job.id} ran past its limit of ${span(job.limitMs)} and was stopped.\n`)
  else if (why === 'request') note(`\nStopped: the job ${job.id} was stopped before it ended.\n`)
  const ended = new Date()
  writeJson(files.result, {
    ok: !why && !error && code === 0,
    code,
    signal,
    timedOut: why === 'limit',
    durationMs: ended - started,
    started: started.toISOString(),
    ended: ended.toISOString(),
    ...(error ? { error: `the job ${job.id} could not start: ${error.message}` } : {}),
  })
  process.exit(0)
}

// ---- the board and the checkout of one run ---------------------------------
const WORKING = ['implementing', 'review', 'testing']
const CHECKS = ['fast', 'stack_up', 'stack', 'stack_reset', 'stack_down', 'seed', 'lint']
const slugOf = (track) => track.toLowerCase().replace(/[^a-z0-9]/g, '-')
// omni refuses a command without an agent identity: the helper acts as the
// run's deliver agent.
const identityOf = (runId) => ({ ...process.env, OMNI_RUN: runId, OMNI_ROLE: 'deliver' })
// The story worktrees, the lane and the tip worktree of a repository live beside it.
const storiesDirOf = (root) => path.join(root, '..', `${path.basename(root)}-stories`)
// The board of one track in one repository. root is the repository the
// track's part lives in: git, the worktrees, the lane and omni's folder.
// runRoot is the run's root, the start track's folder, which holds every run
// file: the run's folder, its posts, the stories' link locks, clarity.json.
// slug is the start track's, so that one run has one branch name in every
// repository. A board of the start track has both by default.
const boardOf = (root, runId, track, { runRoot = root, slug = slugOf(track) } = {}) => {
  const git = (argv, opts) => run('git', ['-C', root, ...argv], opts)
  const storiesDir = storiesDirOf(root)
  const branch = `deliver/${slug}`
  const identity = identityOf(runId)
  // Every omni call acts as this run's agent, in the track.
  const omni = (argv, opts = {}) => run('omni', [...argv, '--track', track], { cwd: root, ...opts, env: identity })
  const omniJson = (argv) => {
    const parsed = JSON.parse(omni([...argv, '--json']))
    return parsed.story || parsed
  }
  const listStories = () => JSON.parse(omni(['story', 'list', '--json'])).stories
  const readStory = (key) => omniJson(['story', 'read', key])
  const write = (verb, key, extra = []) => omniJson(['story', verb, key, '--run', runId, ...extra])
  // A post's body goes through a file in the run's folder: fed through stdin,
  // the synchronous spawn once left `omni post` waiting on its stdin for over
  // an hour, and the run with it.
  const post = (id, summary, body) => {
    const file = path.join(runDirOf(runRoot, runId), `post-${id}-${process.pid}.md`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, body)
    try {
      omni(['post', id, '--summary', summary, '--body-file', file])
    } finally {
      try { fs.unlinkSync(file) } catch {}
    }
  }
  // A question for the human is a thread on the track named after the story,
  // linked from the story, and the story is blocked until it concludes. An
  // edit sets all of a story's links, so one story's link writes go one at a
  // time, under a lock of the story: two thread-opens at once each linked the
  // story from what they read, and the second dropped the first's thread. A
  // link write is two calls, a minute each at most, so the lock is held for
  // minutes where the others are held for milliseconds.
  const linkAndBlock = (key, threadIds) => {
    withLock(path.join(runRoot, '.omni', 'stories', key), () => {
      const fresh = readStory(key)
      const links = [...(fresh.links || []).map((l) => (l.thread_id ? `thread:${l.thread_id}:${l.label}` : `${l.doc_id}:${l.node_id}:${l.label}`)), ...threadIds.map((id) => `thread:${id}:question`)]
      omni(['story', 'edit', key, ...links.flatMap((l) => ['--link', l])])
    }, { holdMs: 10 * 60000, waitMs: 5 * 60000 })
    return write('block', key)
  }
  // A doc as `omni doc read` prints it, read once per call.
  const docs = new Map()
  const docText = (id) => {
    if (!docs.has(id)) docs.set(id, tryRun('omni', ['doc', 'read', id], { cwd: root, env: identity }) ?? `(the doc ${id} could not be read)`)
    return docs.get(id)
  }
  // foreign: a repository other than the run root's, which has a tip worktree.
  const foreign = real(root) !== real(runRoot)
  return { root, runRoot, slug, foreign, runId, track, identity, git, storiesDir, lane: path.join(storiesDir, '_lane'), tipDir: path.join(storiesDir, '_tip'), branch, omni, listStories, readStory, write, post, linkAndBlock, docText, worktreeOf: (key) => path.join(storiesDir, key) }
}

// ---- the units of a run: the tracks it builds, each in its part's repository
// A run starts on one track, but a task of it can wait on a task of another
// track, of another part: a slice cut into one task per part. The run builds
// those too, each in its part's repository. A unit is a track the run builds
// besides the start track: its part, the repository the part lives in (root),
// the part's folder in it (partDir), and the keys of its tasks the run
// builds (needs), those the start track's tasks wait on, also through a
// chain. run.json keeps them under units, by track; a run without them is a
// run of one track, as every run was before.
const openStatus = (status) => status !== 'done' && status !== 'cancelled'
const foreignUnits = (info) => Object.entries((info && info.units) || {}).filter(([track]) => track !== info.track).map(([track, unit]) => ({ ...unit, track }))
// The board of a unit, from any board of the run.
const unitBoard = (b, unit) => boardOf(unit.root, b.runId, unit.track, { runRoot: b.runRoot, slug: b.slug })
const foreignBoards = (b, info) => foreignUnits(info).map((unit) => ({ unit, board: unitBoard(b, unit) }))
const needed = (unit) => (s) => (unit.needs || []).includes(s.key)
// The repositories of the run other than the run root's, each once, with
// the board of its first unit, and the tip of its deliver/<slug> and its base
// branch at the start.
const foreignRepos = (b, info) => {
  const repos = []
  for (const unit of foreignUnits(info)) {
    if (real(unit.root) === real(b.runRoot) || repos.some((r) => real(r.root) === real(unit.root))) continue
    repos.push({ root: unit.root, tip: unit.tip, base: unit.base, board: unitBoard(b, unit) })
  }
  return repos
}
// The start track's tasks, then those of each foreign unit that it builds,
// each with the board of its track, and the track for a foreign one.
const unitStories = (b, info) => [
  ...b.listStories().map((story) => ({ board: b, story, track: null })),
  ...foreignBoards(b, info).flatMap(({ unit, board }) => board.listStories().filter(needed(unit)).map((story) => ({ board, story, track: unit.track }))),
]
// The tracks of the foreign keys among keys, for the script, which sends
// every step of such a task with its track.
const trackOfKeys = (entries, keys) => Object.fromEntries(entries.filter((e) => e.track && keys.includes(e.story.key)).map((e) => [e.story.key, e.track]))
// A body's trackOf, only when it names a foreign key: a run of one track
// answers as it always did.
const withTracks = (entries, keys) => {
  const trackOf = trackOfKeys(entries, keys)
  return Object.keys(trackOf).length ? { trackOf } : {}
}
// The variables a check gets for each foreign unit in a repository of its
// own: OMNI_PART_<PART>_ROOT, the tip worktree of that repository, and
// OMNI_PART_<PART>_DIR, the part's folder in it, <PART> the part's name upper
// cased, with every other character than A-Z and 0-9 as _. So a check of the
// start repository, such as its stack_up, runs the other parts' landed code.
const partEnv = (runRoot, info) => {
  const env = {}
  for (const unit of foreignUnits(info)) {
    if (!unit.part || real(unit.root) === real(runRoot)) continue
    const name = String(unit.part).toUpperCase().replace(/[^A-Z0-9]/g, '_')
    const tip = path.join(storiesDirOf(unit.root), '_tip')
    env[`OMNI_PART_${name}_ROOT`] = tip
    env[`OMNI_PART_${name}_DIR`] = path.join(tip, unit.partDir || '')
  }
  return env
}
// The foreign units of a start track: a breadth-first walk over the blockers
// of its tasks, across tracks. An open task's open blockers are built: their
// keys are their unit's needs, and the walk goes on through them. A blocker
// that is done is built already: its track is a unit with nothing more to
// build for it, kept only while what an earlier run landed for it waits to
// be merged (see below), and the walk goes on through it, to the done
// blockers it had on a third track. The start track's done tasks are walked
// for that too: the task that waited on the other part may have landed while
// a later one, which waits on nothing, is still open, and its checks run
// that part's landed code all the same. A start track with no open task
// keeps no unit: its run builds nothing. Then each unit's part (omni track
// list, omni part list) and its folder (omni part where), whose git checkout
// is the unit's root. A part with no folder linked here, or one outside a
// git checkout, stops the start (refused set on the error). None, and no
// omni call besides the list the start has, for a track none of whose tasks
// has a blocker on another track.
const unitsOf = (b, stories) => {
  const lists = new Map([[b.track, stories]])
  const needs = new Map()
  // The done blockers the walk went through, each once.
  const passed = new Set()
  const queue = stories.some((s) => openStatus(s.status)) ? stories.filter((s) => s.status !== 'cancelled') : []
  while (queue.length) {
    const s = queue.shift()
    for (const k of s.blockers || []) {
      if (!k || k.blocker_dropped || k.status === 'cancelled' || !k.track_name || k.track_name === b.track) continue
      const keys = needs.get(k.track_name) || []
      const done = k.status === 'done'
      // An open blocker of a done task is nobody's to wait for.
      if (done ? passed.has(`${k.track_name} ${k.key}`) : !openStatus(s.status) || keys.includes(k.key)) continue
      if (done) passed.add(`${k.track_name} ${k.key}`)
      needs.set(k.track_name, done ? keys : [...keys, k.key])
      if (!lists.has(k.track_name)) lists.set(k.track_name, boardOf(b.root, b.runId, k.track_name).listStories())
      const found = lists.get(k.track_name).find((x) => x.key === k.key)
      if (found) queue.push(found)
    }
  }
  if (needs.size === 0) return []
  const refused = (message) => Object.assign(new Error(message), { refused: true })
  const omniJson = (argv) => JSON.parse(run('omni', [...argv, '--json'], { cwd: b.root, env: b.identity }))
  const tracksOf = omniJson(['track', 'list'])
  const tracks = Array.isArray(tracksOf) ? tracksOf : tracksOf.tracks || []
  const parts = omniJson(['part', 'list']).parts || []
  const partOf = (track) => {
    const t = tracks.find((x) => x && x.name === track)
    const part = t && parts.find((x) => x && x.id === t.part_id)
    return part ? part.name : null
  }
  const link = (part) => `omni link <project> --part ${part}=<path>`
  const unitOf = ([track, keys]) => {
    const part = partOf(track)
    if (!part) throw refused(`the track ${track}, whose ${keys.join(', ')} the track ${b.track} waits on, has no part, so the run cannot tell which repository builds it: give the track its part, then start again`)
    let where
    try {
      where = omniJson(['part', 'where', part])
    } catch (e) {
      if (e && e.timedOut) throw e
      throw refused(`the part ${part} of the track ${track}, whose ${keys.join(', ')} the track ${b.track} waits on, has no folder linked here (${cut(failure(e).split('\n')[0], 200)}): run ${link(part)} in the folder that holds it, then start again`)
    }
    const top = (tryRun('git', ['-C', String(where.path), 'rev-parse', '--show-toplevel']) || '').trim()
    if (!top || !hasRepo(top)) throw refused(`${where.path}, the folder of the part ${part} of the track ${track}, is not in a git checkout with a commit: run ${link(part)} with the part's folder in its checkout, then start again`)
    return { track, part, root: real(top), partDir: path.relative(real(top), real(String(where.path))), needs: keys }
  }
  // A track with nothing to build, reached only through blockers that are
  // done, is a unit while its repository, one of its own, has commits on
  // deliver/<slug> that the branch checked out there lacks: an earlier run
  // landed them, they are not merged yet, and the start track's open tasks
  // are tested against them. Its part needs no folder here: one that cannot
  // be found is left out, and stops no start. So a project in one repository
  // gets no unit from a done blocker, whatever its tracks.
  return [...needs].flatMap((entry) => {
    if (entry[1].length) return [unitOf(entry)]
    try {
      const unit = unitOf(entry)
      const ahead = (tryRun('git', ['-C', unit.root, 'rev-list', '--count', `HEAD..refs/heads/${b.branch}`]) || '0').trim()
      return unit.root === real(b.root) || ahead === '0' ? [] : [unit]
    } catch (e) {
      if (e.refused) return []
      throw e
    }
  })
}

const statusOf = (s) => ({ key: s.key, status: s.status, blocked: !!s.blocked, holder: s.holder ? s.holder.run : null })
const pickableKeys = (b) => b.omni(['story', 'list', '--pickable']).split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean)
const criterionOf = (c) => (typeof c === 'string' ? { text: c, human_check: false } : { text: c.text, human_check: !!c.human_check })
const isWorktree = (root, dir) => (tryRun('git', ['-C', root, 'worktree', 'list', '--porcelain']) || '').split('\n')
  .filter((l) => l.startsWith('worktree ')).some((l) => real(l.slice(9)) === real(dir))
// Undoes every edit in a worktree and removes what is untracked. Never -x:
// ignored build caches stay warm. Checked right before: git must work in the
// folder itself, not in a repository around it.
const cleanTree = (b, dir) => {
  if (!ownTree(dir)) throw new Error(`${dir} is not a worktree of its own: git there works in a repository around it, so it is not cleaned`)
  b.git(['-C', dir, 'reset', '-q', '--hard'])
  b.git(['-C', dir, 'clean', '-fdq'])
}
const isDir = (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } }
const isAncestorIn = (root, a, c) => tryRun('git', ['-C', root, 'merge-base', '--is-ancestor', a, c]) !== null
// The ref a worktree has checked out, '' when its HEAD is detached.
const headRef = (dir) => (tryRun('git', ['-C', dir, 'symbolic-ref', '-q', 'HEAD']) || '').trim()
const hasBranch = (root, name) => tryRun('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`]) !== null
// The paths git status shows in a worktree: changed tracked files, and
// untracked ones it does not ignore. -z gives each path as it is.
const changedFiles = (dir) => {
  const entries = run('git', ['-C', dir, 'status', '--porcelain', '-z']).split('\0')
  const files = []
  for (let i = 0; i < entries.length; i++) {
    if (!entries[i]) continue
    files.push(entries[i].slice(3))
    // A rename or copy is followed by the path it came from.
    if ('RC'.includes(entries[i][0])) i++
  }
  return files
}
// A list in a body: its first 20 entries.
const LISTED = 20
// The branch a rebase in progress in a worktree rebases ('' when it does not
// say), or null when no rebase is in progress there.
const rebasingIn = (dir) => {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const at = (tryRun('git', ['-C', dir, 'rev-parse', '--git-path', name]) || '').trim()
    if (at && isDir(path.resolve(dir, at))) return (readText(path.join(path.resolve(dir, at), 'head-name')) || '').trim()
  }
  return null
}
// The index.lock a git command that was stopped left in a worktree, or null:
// every later command there that writes the index fails on it.
const indexLockIn = (dir) => {
  const at = (tryRun('git', ['-C', dir, 'rev-parse', '--git-path', 'index.lock']) || '').trim()
  return at && fs.existsSync(path.resolve(dir, at)) ? path.resolve(dir, at) : null
}
const listed = (items) => `${items.slice(0, LISTED).join('; ')}${items.length > LISTED ? '; and more' : ''}`
// A story worktree found with another branch or a detached HEAD checked out,
// where only story/<key> lands: that branch, its commits not on story/<key>,
// oldest first, and what the implementer has to do. A clean one goes back on
// story/<key> (back true), and the commits wait for a cherry-pick; one with a
// rebase in progress, an index.lock or uncommitted changes is the
// implementer's to sort out, and stays as it is.
const awayFrom = (b, wt, key) => {
  const branch = `story/${key}`
  const head = headRef(wt).replace(/^refs\/heads\//, '') || null
  const what = head ? `the branch ${head}` : `a detached HEAD at ${short(b.git(['-C', wt, 'rev-parse', 'HEAD']).trim())}`
  const rebasing = rebasingIn(wt)
  // A rebase has HEAD on the commits it replays: those are not the story's to pick.
  const commits = rebasing === null ? (tryRun('git', ['-C', wt, 'log', '--reverse', '--format=%h %s', `refs/heads/${branch}..HEAD`]) || '').split('\n').filter(Boolean) : []
  const these = `${commits.length} commit${commits.length === 1 ? '' : 's'} not on ${branch}`
  const lock = indexLockIn(wt)
  const files = changedFiles(wt)
  const found = { head, commits: commits.slice(0, LISTED) }
  if (rebasing === null && !lock && !files.length) return { ...found, back: true, reason: `${wt} had ${what} checked out, not ${branch}, which is what lands: the workflow checked ${branch} out again.${commits.length ? ` Bring over its ${these} with git cherry-pick, oldest first: ${listed(commits)}.` : ''}` }
  const state = rebasing !== null ? `a rebase${rebasing ? ` of ${rebasing.replace(/^refs\/heads\//, '')}` : ''} in progress` : lock ? `${lock}, which a git command that was stopped left` : `uncommitted changes in ${files.length} file${files.length === 1 ? '' : 's'} (${listed(files)})`
  const first = rebasing !== null ? 'finish the rebase or abort it' : lock ? 'remove the index.lock once no git command runs there' : 'commit or stash the changes'
  return { ...found, back: false, reason: `${wt} has ${what} checked out, not ${branch}, which is what lands, with ${state}, so the workflow left it as it is: ${first}, check ${branch} out${commits.length ? `, bring over the ${these} with git cherry-pick, oldest first (${listed(commits)})` : ''}, and commit the story's work there.` }
}

// The worktrees git has registered, each with its path, the ref it has
// checked out ('' when detached) and whether it is locked.
const worktreesOf = (root) => (tryRun('git', ['-C', root, 'worktree', 'list', '--porcelain']) || '').split('\n\n').map((entry) => {
  const lines = entry.split('\n')
  const at = (name) => lines.find((l) => l === name || l.startsWith(`${name} `))
  const where = at('worktree')
  return where ? { path: where.slice(9), ref: (at('branch') || '').slice(7), locked: Boolean(at('locked')) } : null
}).filter(Boolean)
// What an older run left of a story's worktree, so that git worktree add does
// not stop on it with "is already used by worktree at" or "a missing but
// locked worktree": a registration of the story's folder, or of another one
// with story/<key> checked out, whose folder is gone is unlocked and pruned;
// with the story's folder gone, a worktree of story/<key> in another folder,
// such as the stories folder of a checkout that was moved, is moved to the
// story's folder, with its commits and what it left uncommitted, and gives
// the folder it was in. A registered folder that is there is the worktree
// step's to keep or refuse, as before.
const reconcileWorktree = (b, wt, branch) => {
  const ref = `refs/heads/${branch}`
  const its = worktreesOf(b.root).filter((w) => w.ref === ref || real(w.path) === real(wt))
  const gone = its.filter((w) => !fs.existsSync(w.path))
  for (const w of gone) if (w.locked) tryRun('git', ['-C', b.root, 'worktree', 'unlock', w.path])
  if (gone.length) tryRun('git', ['-C', b.root, 'worktree', 'prune'])
  if (fs.existsSync(wt)) return null
  const elsewhere = its.find((w) => w.ref === ref && fs.existsSync(w.path) && real(w.path) !== real(wt))
  if (!elsewhere) return null
  fs.mkdirSync(b.storiesDir, { recursive: true })
  b.git(['worktree', 'move', elsewhere.path, wt])
  return elsewhere.path
}

// ---- the lane --------------------------------------------------------------
// One story at a time is tested in the lane worktree, detached, and lands on
// deliver/<slug> by a compare-and-swap of the branch.
// A rebase replays each of the story's commits with the checkout's hooks, so
// it gets longer than a call. One that runs past this is the
// infrastructure's trouble, not a conflict.
const REBASE_MS = 5 * 60000
const rebaseMs = () => delay(Number(process.env.OMNI_DELIVER_REBASE_MS) || REBASE_MS)
const tipOf = (b) => b.git(['rev-parse', `refs/heads/${b.branch}`]).trim()
// Where tests-land records the commit the track's tests were written up to,
// and the key a landing of them has in run.json.
const testsRefOf = (b) => `refs/omni/tests/${b.slug}`
const TRACK_TESTS = 'track-tests'
// A worktree of the repository, clean and detached at rev; made when it is
// missing: the lane worktree, or the tip worktree.
const detachedAt = (b, dir, rev, what) => {
  if (!fs.existsSync(dir)) {
    tryRun('git', ['-C', b.root, 'worktree', 'prune'])
    fs.mkdirSync(b.storiesDir, { recursive: true })
    b.git(['worktree', 'add', '-q', '--detach', dir, rev])
    return
  }
  if (!isWorktree(b.root, dir)) throw new Error(`${dir} is not a worktree of ${b.root}, so it cannot be the ${what} worktree; move it away`)
  cleanTree(b, dir)
  b.git(['-C', dir, 'checkout', '-q', '--detach', rev])
}
const laneAt = (b, rev) => detachedAt(b, b.lane, rev, 'lane')
// A repository other than the run root's has a tip worktree, <stories
// dir>/_tip, detached at the tip of its deliver/<slug>: made at the start and
// moved by every landing there. The checks of the run reach the landed code
// of that repository's parts there (partEnv), while its lane holds a story.
const tipAt = (b, rev) => detachedAt(b, b.tipDir, rev, 'tip')
const laneToTip = (b) => {
  const tip = tipOf(b)
  laneAt(b, tip)
  return { tip }
}
// A landed story's worktree leaves git at once, by a rename that takes no
// time, and its files go in the background: a build folder can take minutes
// to delete, past a courier's Bash call. A worktree that cannot be moved
// stays, and says so: the story has landed all the same. So does a folder in
// its place that is not the story's own worktree of this checkout on
// story/<key>, and the branch with it. whatever: the worktree goes whatever
// it has checked out, and branch false keeps story/<key>: both for a parked
// task, whose next round continues on its branch.
const removeWorktree = (b, key, whatever = false, branch = true) => {
  const wt = b.worktreeOf(key)
  if (fs.existsSync(wt)) {
    if (!isWorktree(b.root, wt) || !ownTree(wt) || (!whatever && headRef(wt) !== `refs/heads/story/${key}`)) return false
    try {
      const bin = path.join(b.storiesDir, '_trash')
      fs.mkdirSync(bin, { recursive: true })
      const trash = fs.mkdtempSync(path.join(bin, `${key}-`))
      fs.renameSync(wt, path.join(trash, key))
      const rm = spawn('rm', ['-rf', trash], { detached: true, stdio: 'ignore' })
      rm.on('error', () => {})
      rm.unref()
    } catch {
      return false
    }
  }
  tryRun('git', ['-C', b.root, 'worktree', 'prune'])
  if (branch) tryRun('git', ['-C', b.root, 'branch', '-D', `story/${key}`])
  return !fs.existsSync(wt)
}
// What a landing writes once its commit is in place, for lane-land and
// task-land: run.json's landing, with its base and final commit (a foreign
// unit's names its track and its repository), and the story done on the
// board: its files recorded, its criteria ticked (a human check pending),
// its open findings resolved. A repeat writes only what the first try did
// not. Gives the landing's body, or the failure's when a board write failed.
const recordLanding = (b, key, base, final) => {
  updateRun(b.runRoot, b.runId, (info) => ({ ...info, landed: [...(info.landed || []).filter((l) => l.final !== final), { key, base, final, ...(b.track !== info.track ? { track: b.track, root: b.root } : {}) }] }))
  const files = b.git(['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', base, final]).split('\0').filter(Boolean)
  try {
    if (files.length) b.write('files', key, files)
    const story = b.readStory(key)
    ;(story.criteria || []).forEach((c, i) => { if (!c.ticked) b.write('tick', key, ['--criterion', String(i), ...(criterionOf(c).human_check ? ['--pending'] : [])]) })
    ;(story.findings || []).forEach((f, i) => { if (!f.resolved) b.write('resolve', key, ['--finding', String(i)]) })
    if (story.status !== 'done') b.write('move', key, ['--to', 'done'])
  } catch (e) {
    return { ok: false, key, landed: true, base, final, error: `landed on ${b.branch} at ${short(final)}, but the story is not done: ${failure(e)}`, retry: retryable(e) }
  }
  return { key, landed: true, base, final, files: files.length }
}

// ---- the delivery folder ---------------------------------------------------
// Tasks are built one at a time, so one working folder per repository is
// enough: the delivery worktree <stories dir>/_deliver, with deliver/<slug>
// checked out. A task's work is the next commits on that branch in that
// folder: no worktree per task, no lane, no rebase. While a task is in
// progress the branch's tip is that task's, so what has landed is kept in a
// ref of its own, refs/omni/landed/<slug>, beside refs/omni/tests/<slug>:
// task-land moves it. A branch from before the ref has landed what its tip
// holds, and task-open puts the ref there before the first task moves the tip.
const workOf = (b) => path.join(b.storiesDir, '_deliver')
// The commit a ref or a revision names, '' when the repository has none.
const revOf = (root, rev) => (tryRun('git', ['-C', root, 'rev-parse', '--verify', '--quiet', rev]) || '').trim()
const landedRefOf = (b) => `refs/omni/landed/${b.slug}`
const landedOf = (b) => revOf(b.root, landedRefOf(b)) || tipOf(b)
// The task in progress in the delivery folder, {key, base}, base the landed
// commit it started from: one per repository and branch, under .omni/.
const taskPathOf = (b) => path.join(b.root, '.omni', `task-${b.slug}.json`)
// A task that ended without landing keeps its commits on story/<key>, and
// here the landed commit they were made on: where they come off again.
const baseRefOf = (key) => `refs/omni/base/${key}`
// Why a step cannot act in the delivery folder, as its body, or null. git
// must work in the folder itself: in one that lost its .git file, a reset
// would hit the repository around it.
const noWork = (b) => {
  const dir = workOf(b)
  if (isWorktree(b.root, dir) && ownTree(dir)) return null
  return { ok: false, error: fs.existsSync(dir) ? `${dir} is not a worktree of ${b.root}, so it cannot be the delivery worktree; move it away` : `no delivery worktree ${dir}: task-open makes it` }
}
// The delivery folder at rev, without what was uncommitted in it (cleanTree:
// ignored build caches and installed packages stay).
const workAt = (b, rev) => {
  cleanTree(b, workOf(b))
  b.git(['-C', workOf(b), 'reset', '-q', '--hard', rev])
}
// What a worktree has checked out, and what is uncommitted in it, in words.
const checkedOut = (dir) => {
  const head = headRef(dir)
  return head ? `the branch ${head.replace(/^refs\/heads\//, '')}` : `a detached HEAD at ${short(revOf(dir, 'HEAD'))}`
}
const uncommitted = (files) => `uncommitted changes in ${files.length} file${files.length === 1 ? '' : 's'} (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', and more' : ''})`
// Whether a cherry-pick is in progress in a worktree: stopped on a conflict,
// or with commits left to pick, which git status alone does not show as a
// change.
const pickingIn = (dir) => ['CHERRY_PICK_HEAD', 'sequencer'].some((name) => {
  const at = (tryRun('git', ['-C', dir, 'rev-parse', '--git-path', name]) || '').trim()
  return Boolean(at) && fs.existsSync(path.resolve(dir, at))
})

// A story's linked threads as `omni thread read` gives them, while the story
// is blocked on them; null when it is not. A thread that cannot be read
// throws, naming it.
const threadsOf = (b, story) => {
  if (!story.blocked || story.status === 'done' || story.status === 'cancelled') return null
  const ids = (story.links || []).map((l) => l.thread_id).filter(Boolean)
  if (ids.length === 0) return null
  return ids.map((id) => {
    try {
      return readThread(b, id)
    } catch (e) {
      throw new Error(`the thread ${id} could not be read: ${failure(e)}`)
    }
  })
}

// ---- attempts --------------------------------------------------------------
// The attempts a story has used since the human's latest answer: each failed
// attempt's findings carry its number. The unblock pass resolves every open
// finding when it records the human's answers, so only open findings count,
// and an answer restarts the budget.
const ATTEMPT = /^\[attempt (\d+)\] ?/
// A round's tries: the workflow sends its limit as `tries`, 5 when it does not.
const triesOf = (n) => (Number.isInteger(n) && n > 0 ? n : 5)
const attemptOf = (story) => (story.findings || []).filter((f) => !f.resolved).reduce((n, f) => Math.max(n, Number((String(f.text).match(ATTEMPT) || [])[1] || 0)), 0)
// The open findings by attempt, with their numbers taken off, those that
// used no attempt (a rebase conflict) apart, and the resolved ones of the
// attempts before the human's latest answers, one group per attempt in the
// order they came: an attempt number that comes again after an answer starts
// a new group. The exhaustion thread gives them whole: it is posted from the
// board, and no courier carries it.
const findingsOf = (story) => {
  const byAttempt = new Map()
  const uncounted = []
  const earlier = []
  for (const f of story.findings || []) {
    const m = String(f.text).match(ATTEMPT)
    const item = { stage: f.stage, text: m ? String(f.text).slice(m[0].length) : String(f.text), files: f.files || [] }
    if (f.resolved) {
      if (!m) continue
      const last = earlier[earlier.length - 1]
      if (last && last.attempt === Number(m[1])) last.findings.push(item)
      else earlier.push({ attempt: Number(m[1]), findings: [item] })
    } else if (!m) uncounted.push(item)
    else byAttempt.set(Number(m[1]), [...(byAttempt.get(Number(m[1])) || []), item])
  }
  const findings = [...byAttempt.keys()].sort((a, c) => a - c).map((n) => ({ attempt: n, findings: byAttempt.get(n) }))
  return { findings, uncounted, earlier }
}
// A criterion that names a test is a test obligation, which the lane's test
// author owns. Clarity names it by index, and the obligations step records
// it as a decision with this question and choice, from the criterion's text
// on the board, so that no copy of the text can miss the match below. A
// story clarity has checked has its obligations from those decisions alone.
// A story implemented before clarity ran has none, so for it a test must be
// the thing the criterion delivers.
export const TEST_OBLIGATION = 'treated as a test obligation: the lane\'s test author owns it, and the verifier skips it'
// A criterion that asks that Operations and Tables say what the landed code
// does is the write-back, which the docs agent does once the task has landed:
// recorded and read the same way, with this choice. A story clarity has not
// checked has it where a criterion says so in the words omni-stories gives it.
export const WRITE_BACK = 'treated as the write-back: the workflow\'s docs agent does it once the task has landed, and the reviewer and the verifier skip it'
export const writeBackQuestion = (criterion) => `Is "${criterion}" the write-back?`
const SAYS_WRITE_BACK = 'say what the landed code does'
const ASKED_ID = /^Asked on the behaviour tree: question (\S+) on node /
export const ASKED = (question, node) => `Asked on the behaviour tree: question ${question} on node ${node}. The task waits for the answer.`
// The design boards a story links: its links to a doc of kind design that
// name a board, as {doc, board}, each pair once, the first 20 in link order.
const boardsOf = (b, story) => {
  const designs = new Set((JSON.parse(b.omni(['doc', 'list', '--json'])).docs || []).filter((d) => d.kind === 'design').map((d) => d.id))
  const pairs = []
  for (const l of story.links || []) {
    if (!l.doc_id || !l.node_id || !designs.has(l.doc_id)) continue
    if (!pairs.some((x) => x.doc === l.doc_id && x.board === l.node_id)) pairs.push({ doc: l.doc_id, board: l.node_id })
  }
  return pairs.slice(0, LISTED)
}
// The node IDs of a task's Covers lines, in order: `- <node id> v<version> \`<path>\``.
const nodesOf = (story) => [...String(story.text || '').matchAll(/^\s*- (\S+) v\d+ `/gm)].map((m) => m[1])
export const testQuestion = (criterion) => `Is "${criterion}" behaviour or a test?`
const NAMES_TEST = /^(an?|the)\s+(unit|integration|e2e|regression)\s+tests?\b|^(an?|the)\s+tests?\s+(for|that|of)\b|\b(add|write)s?\b[^.]{0,30}\btests?\b|\btests?\s+(pass|cover)/i
const obligationsOf = (story, clarified) => (story.criteria || []).map(criterionOf).flatMap((c, i) => ((story.decisions || []).some((d) => d.question === testQuestion(c.text) && d.choice === TEST_OBLIGATION) || (!clarified && NAMES_TEST.test(c.text)) ? [i] : []))
const writeBackOf = (story, clarified) => (story.criteria || []).map(criterionOf).flatMap((c, i) => ((story.decisions || []).some((d) => d.question === writeBackQuestion(c.text) && d.choice === WRITE_BACK) || (!clarified && c.text.includes(SAYS_WRITE_BACK)) ? [i] : []))
// A finding's text without the attempt numbers it starts with: an uncounted
// finding must never count as an attempt, and a counted one gets only its own.
const unnumbered = (text) => String(text).replace(/^(?:\[attempt \d+\] ?)+/, '')

// ---- clarity: .omni/clarity.json -------------------------------------------
// A backlog story gets a clarity check when what the check reads changed since
// its last one: its text, its criteria, the text of its linked doc nodes and
// its decisions. The cache holds a hash of those per story key. What the run
// itself writes is left out, else every restart checks again most stories it
// touched: the links to the track's Operations and Tables docs (info.how), into
// whose rows the docs agent writes each landed task, and the decisions by
// agent, which implementers, councils and clarity itself record. A human's
// decision still counts.
const VOID = new Set(['hr', 'br', 'img'])
// The element of the node with this data-omni-id in a doc as `omni doc read`
// prints it, with everything inside it. A doc in which the node is not found
// (another format, or the node is gone) counts whole.
const nodeText = (doc, id) => {
  const at = doc.indexOf(`data-omni-id="${id}"`)
  const start = at === -1 ? -1 : doc.lastIndexOf('<', at)
  const name = start === -1 ? null : (doc.slice(start).match(/^<([a-zA-Z][\w-]*)/) || [])[1]
  if (!name) return doc
  if (VOID.has(name.toLowerCase())) return doc.slice(start, doc.indexOf('>', at) + 1)
  const tags = new RegExp(`<(/?)${name}(?=[\\s/>])[^>]*>`, 'gi')
  tags.lastIndex = start
  let depth = 0
  for (let m = tags.exec(doc); m; m = tags.exec(doc)) {
    depth += m[1] ? -1 : 1
    if (depth === 0) return doc.slice(start, m.index + m[0].length)
  }
  return doc.slice(start)
}
const clarityHash = (b, story, info) => {
  const how = (info && info.how) || {}
  const written = new Set([how.operations, how.tables].filter(Boolean))
  return fnv1a(JSON.stringify({
    text: story.text || '',
    criteria: (story.criteria || []).map((c) => criterionOf(c).text),
    nodes: (story.links || []).filter((l) => l.doc_id && !written.has(l.doc_id)).map((l) => nodeText(b.docText(l.doc_id), l.node_id)),
    decisions: (story.decisions || []).filter((d) => d.by !== 'agent').map((d) => [d.question, d.choice, d.by]),
  }))
}

// Waits for a job to end, for `seconds` at most (480, and by default): done
// with its result, or done false while it still runs.
const waitForJob = async (b, job, seconds) => {
  const until = Date.now() + waitSeconds(seconds) * 1000
  for (;;) {
    // At the end of the wait ps also says whether the pid is still the supervisor's.
    const result = endOf(b.runId, job, Date.now() >= until)
    if (result) return { done: true, result }
    if (Date.now() >= until) return { done: false }
    await pause(Math.min(100, until - Date.now()))
  }
}

// The payload fields a step needs; its error names the missing ones.
const missing = (payload, ...names) => {
  const absent = names.filter((n) => typeof payload[n] !== 'string' || !payload[n])
  return absent.length ? { ok: false, error: `the payload needs ${absent.join(', ')}` } : null
}

// A step that writes gets, besides the board and the payload, its op's
// pending marker as `marker` when an earlier try of the same op was cut off or
// failed. It then checks the board for what that try did, and does only the
// rest. `mark` adds to the marker what such a later try needs to know.
// A write that puts the story in a state: a repeat writes only when the story
// is not in that state yet.
const stateWrite = (verb, names, flags, done) => (b, p, { marker }) => missing(p, 'key', ...names) || (() => {
  const was = marker ? b.readStory(p.key) : null
  if (was && done(was, p, b)) return statusOf(was)
  return statusOf(b.write(verb, p.key, flags(p)))
})()
const readThread = (b, id) => {
  const parsed = JSON.parse(b.omni(['thread', 'read', id, '--json']))
  return parsed.thread || parsed
}

// ---- the run's report ------------------------------------------------------
const took = (ms) => {
  if (ms < 1000) return '<1s'
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}
const STAGES = ['implementing', 'review', 'testing']
// How long each story took: from its first step to its last; in each stage,
// from a claim the board took to the story's last step before its next one,
// which takes in the agents between them; in its rebases, which lane-prepare
// times apart from the lane's checkout; and in its jobs, by name in order. A
// count after a time says how many there were. A rework is the claim of a
// story's next try, for implementing: the script sends it in place of a
// claim, and its payload names no stage.
const timingTable = (records, jobs) => {
  const at = (iso) => Date.parse(iso)
  const keyed = records.filter((r) => r.key).sort((x, y) => at(x.started) - at(y.started))
  const ended = jobs.filter((j) => j.key && j.result && Number.isFinite(j.result.durationMs))
  const keys = [...new Set([...keyed.map((r) => r.key), ...ended.map((j) => j.key)])]
  if (keys.length === 0) return '- none'
  const names = [...new Set(ended.map((j) => j.name))].sort()
  const columns = [...STAGES, 'rebase', ...names.map((n) => `job ${n}`)]
  const add = (times, column, ms) => {
    const [sum, n] = times.get(column) || [0, 0]
    times.set(column, [sum + ms, n + 1])
  }
  const rows = keys.map((key) => {
    const mine = keyed.filter((r) => r.key === key)
    const theirs = ended.filter((j) => j.key === key)
    const spans = [...mine.map((r) => [at(r.started), at(r.ended)]), ...theirs.map((j) => [at(j.result.started), at(j.result.ended)])]
    const times = new Map()
    let open = null
    const close = () => { if (open) add(times, open.stage, open.to - open.from) }
    for (const r of mine) {
      if ((r.step === 'claim' || r.step === 'rework') && r.ok) {
        close()
        open = { stage: r.step === 'rework' ? 'implementing' : r.stage, from: at(r.started), to: at(r.ended) }
      } else if (open) open.to = Math.max(open.to, at(r.ended))
      if (r.step === 'rebase') add(times, 'rebase', r.ms)
    }
    close()
    for (const j of theirs) add(times, `job ${j.name}`, j.result.durationMs)
    const cells = columns.map((c) => {
      const [sum, n] = times.get(c) || [0, 0]
      return n ? `${took(sum)}${n > 1 ? ` (${n})` : ''}` : '-'
    })
    return `| ${key} | ${took(Math.max(...spans.map((s) => s[1])) - Math.min(...spans.map((s) => s[0])))} | ${cells.join(' | ')} |`
  })
  const head = ['Story', 'Total', ...STAGES, 'rebase', ...names]
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows, '', 'A time with (n) after it adds up n of them: claims of the stage, rebases, or runs of the job.'].join('\n')
}
// A text cut to n characters at most, ending in … when it was cut.
const cut = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text)
// What the report says of a blocked task, one line per open question asked
// on the tree and per open linked thread; a task with neither says blocked,
// and why when a question of it could not be read. A thread that cannot be
// read counts as open.
const waitsOf = (b, story) => {
  const lines = []
  let unreadable = null
  for (const d of story.decisions || []) {
    const m = String(d.choice).match(ASKED_ID)
    if (!m) continue
    let q
    try {
      q = JSON.parse(b.omni(['behaviour', 'question', m[1], '--json']))
      q = q.question || q
    } catch (e) {
      unreadable = unreadable || `the question ${m[1]} could not be read: ${cut(failure(e).split('\n')[0], 300)}`
      continue
    }
    if (q.state === 'answered' && q.answer) continue
    lines.push(`"${d.question}" on ${q.node_path ?? q.node_id}${q.recommendation ? ` (recommended: ${q.recommendation})` : ''}`)
  }
  for (const l of story.links || []) {
    if (!l.thread_id) continue
    let open = true
    try { open = !readThread(b, l.thread_id).conclusion } catch {}
    if (open) lines.push(`thread ${l.thread_id}`)
  }
  return lines.length ? lines : [`blocked${unreadable ? `: ${unreadable}` : ''}`]
}
// The report, the text of the track's pull request: what the script knows
// (the outcomes, the council's counts, the journeys, the notes, the boards
// not compared) and what the helper does (the commits landed, the tasks that
// wait or failed, the human checks left, the timings), from the board. Each
// task is in one of Built, Waiting on a question, Failed, Waiting for
// another task and Not started at most, the first that holds. A run with
// foreign units lists their tasks it builds as well, each named with its
// track, and names the repository of each landing.
const reportText = (b, info, report) => {
  const list = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined) : [])
  const lines = (items) => (items.length ? items.map((i) => `- ${i}`).join('\n') : '- none')
  // A board that cannot be read leaves the lists that come from it unknown,
  // which the report says, rather than none.
  let entries = []
  let unread = null
  try { entries = unitStories(b, info) } catch (e) { unread = `- unknown: the board could not be read (${failure(e)})` }
  const stories = entries.map((e) => e.story)
  const boardOfKey = new Map(entries.map((e) => [e.story.key, e.board]))
  const trackOf = new Map(entries.filter((e) => e.track).map((e) => [e.story.key, e.track]))
  const titles = new Map(stories.map((s) => [s.key, s.title]))
  const named = (key) => `${titles.get(key) ? `${key} ${titles.get(key)}` : String(key)}${trackOf.has(key) ? ` (track ${trackOf.get(key)})` : ''}`
  const landed = list(info.landed)
  // The setup task's entry has no base: its commits are those up to its head.
  // A foreign unit's landing names its repository.
  const commitsOf = (l) => (tryRun('git', ['-C', l.root || b.root, 'log', '--reverse', '--format=%h %s', l.base ? `${l.base}..${l.final}` : l.final]) || '').split('\n').filter(Boolean)
  const repos = foreignRepos(b, info).length > 0
  const inRepo = (l) => (repos ? `in ${path.basename(l.root || b.root)}: ` : '')
  const council = report.council && typeof report.council === 'object' ? report.council : {}
  const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0)
  const settled = count(council.settled)
  const checks = stories.flatMap((s) => (s.criteria || []).filter((c) => c && c.pending).map((c) => `${s.key}: ${criterionOf(c).text}`))
  const jobs = jobsOf(b.runRoot, b.runId).map((job) => ({ ...job, result: readJson(job.files.result) }))
  const began = Date.parse(info.started)
  const open = (s) => s.status !== 'done' && s.status !== 'cancelled'
  const listed = new Set(landed.map((l) => l.key))
  const take = (s) => !listed.has(s.key) && listed.add(s.key)
  const asking = stories.filter((s) => s.blocked && open(s) && take(s))
  const waiting = asking.flatMap((s) => waitsOf(boardOfKey.get(s.key) || b, s).map((w) => `${named(s.key)}: ${w}`))
  const tries = triesOf(report.tries)
  const parked = stories.filter((s) => s.status === 'backlog' && !s.blocked && !listed.has(s.key) && (s.findings || []).some((f) => !f.resolved && Number((String(f.text).match(ATTEMPT) || [])[1]) >= tries) && take(s))
  const failedLines = parked.map((s) => {
    const { findings } = findingsOf(s)
    const last = findings.length ? findings[findings.length - 1].findings : []
    // Only the finding's own text, without the end of a failed check's log
    // that jobTail put after it for the next implementer: the report is the
    // pull request's text, and a check can print a password.
    return [`${named(s.key)}: parked after ${tries} tries`, ...last.map((f) => `  - ${cut(f.text.split('\n\nThe end of its output:\n')[0].replace(/\s+/g, ' ').trim(), 300)}`)].join('\n')
  })
  for (const o of list(report.outcomes)) {
    if (!o.key || o.outcome !== 'failed' || listed.has(o.key)) continue
    listed.add(o.key)
    failedLines.push(`${named(o.key)}: failed: ${cut((String(o.detail || '').split('\n').find((l) => l.trim()) || 'no error given').trim(), 300)}`)
  }
  // A backlog task held by one that waits or failed, also through a chain:
  // its line gives every key it waits for that way.
  const stuck = new Set([...asking.map((s) => s.key), ...parked.map((s) => s.key), ...list(report.outcomes).filter((o) => o.outcome === 'failed').map((o) => o.key)])
  const byKey = new Map(stories.map((s) => [s.key, s]))
  const held = []
  for (let grew = true; grew;) {
    grew = false
    for (const s of stories) {
      if (s.status !== 'backlog' || listed.has(s.key) || !(s.blocked_by || []).some((k) => stuck.has(k))) continue
      take(s)
      stuck.add(s.key)
      held.push(s)
      grew = true
    }
  }
  const heldLines = stories.filter((s) => held.includes(s)).map((s) => {
    const keys = []
    const walk = (k) => {
      for (const d of (byKey.get(k) || {}).blocked_by || []) {
        if (!stuck.has(d) || keys.includes(d) || d === s.key) continue
        keys.push(d)
        walk(d)
      }
    }
    walk(s.key)
    return `${named(s.key)}: waits for ${keys.join(', ')}`
  })
  const notStarted = stories.filter((s) => s.status === 'backlog' && take(s)).map((s) => named(s.key))
  const uncompared = list(report.uncompared).filter((u) => u.key).map((u) => `${named(u.key)}: ${list(u.boards).join(', ')}${u.reason ? `: ${String(u.reason).slice(0, 300)}` : ''}`)
  return `${[
    `# ${b.track}: build report of ${b.runId}`,
    ...list(report.notes).map(String),
    `## Built\n${lines(landed.map((l) => `${l.key === TRACK_TESTS ? 'The track\'s tests' : named(l.key)}: ${inRepo(l)}${commitsOf(l).join('; ') || 'no commits'}`))}`,
    `## Waiting on a question\n${unread || `${lines(waiting)}${waiting.length ? '\n\nAnswer on the track\'s Behaviour screen; the next build takes these tasks up.' : ''}`}`,
    `## Failed\n${unread ? [unread, ...failedLines.map((l) => `- ${l}`)].join('\n') : lines(failedLines)}`,
    `## Waiting for another task\n${unread || lines(heldLines)}`,
    `## Not started\n${unread || lines(notStarted)}`,
    `## Not compared with its board\n${lines(uncompared)}`,
    `## Pending human checks\n${unread || lines(checks)}`,
    `## Council\n- ${settled} question${settled === 1 ? '' : 's'} settled by the council, ${count(council.majority)} of them by a majority of 2, ${count(council.asked)} sent to the human`,
    `## Journeys\n${lines(list(report.journeys).map(String))}`,
    `## Timings\n${Number.isFinite(began) ? `The run took ${took(Date.now() - began)}.\n\n` : ''}${timingTable(timingsOf(b.runRoot, b.runId), jobs)}`,
  ].join('\n\n')}\n`
}

// ---- the pull request ------------------------------------------------------
// finish is the only step that pushes: the track's branch to the remote of
// the base branch, the one checked out in the root at the run's start, and
// one pull request from it into the base, with the report as its text. It
// merges nothing.
const PUSH_MS = 5 * 60000
const NO_BRANCH = 'the track has no branch yet'
const PR_MAX = 60000
// The first non-empty line a failed command printed on standard error, else
// the first line of the error's message.
const firstLine = (e) => {
  const said = String((e && e.stderr) || '').split('\n').map((l) => l.trim()).find(Boolean)
  return said || String((e && e.message) || e).split('\n')[0].trim()
}
// Why a push failed: the line in which git says a ref was rejected, else its
// first fatal or error line, else the first line. A rejected push starts with
// "To <remote>", which says nothing.
const pushLine = (e) => {
  const lines = String((e && e.stderr) || '').split('\n').map((l) => l.trim().replace(/\s+/g, ' ')).filter(Boolean)
  return lines.find((l) => l.startsWith('! ')) || lines.find((l) => /^(fatal|error):/.test(l)) || firstLine(e)
}
// The pull request's body: the report, without its Timings when it is too
// long, then cut, with a last line that says where the whole of it is.
export const prBody = (text, runId) => {
  if (text.length <= PR_MAX) return text
  const short = `${text.split('\n\n## Timings\n')[0].replace(/\n*$/, '')}\n`
  if (short.length <= PR_MAX) return short
  const tail = `The full report is on the Run thread of ${runId} in OmniState.\n`
  return `${short.slice(0, PR_MAX - tail.length - 2)}\n\n${tail}`
}
// The repository gh works on: --repo <host>/<owner>/<repo> when the URL of
// the remote names a hosted repository, else nothing, and gh picks one
// itself. In a checkout with more remotes gh could pick another repository
// than the one the branch goes to.
const ghRepo = (url) => {
  const m = /^https:\/\/(?:[^@/]+@)?([^/@]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url) ||
    /^[^@/:]+@([^/:]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url) ||
    /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url)
  return m ? ['--repo', `${m[1]}/${m[2]}/${m[3]}`] : []
}
const ghRepoOf = (root, remote) => ghRepo((tryRun('git', ['-C', root, 'remote', 'get-url', remote]) || '').trim())
// Why there is no pull request to push for, the first reason that holds, or
// the remote and base, with the open pull request when there is one. Only gh
// pr list reaches the network: the other reasons come from local refs. tip
// is the tip of deliver/<slug> at the run's start in that repository, null
// when the run never made the branch. stored is the base branch as run.json
// keeps it, the one checked out there at the start: the human may have
// switched branch since. A run started before run.json kept it has none, and
// takes the branch checked out now.
const prPlan = (b, tip, stored) => {
  if (!tip) return { why: NO_BRANCH }
  const base = stored === undefined ? baseOf(b.root) : stored
  if (!base) return { why: 'the checkout has no branch checked out' }
  const remote = (tryRun('git', ['-C', b.root, 'config', `branch.${base}.remote`]) || '').trim() || 'origin'
  if (!(tryRun('git', ['-C', b.root, 'remote']) || '').split('\n').map((l) => l.trim()).includes(remote)) return { why: 'the checkout has no remote' }
  if (tryRun('git', ['-C', b.root, 'rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${base}`]) === null) return { why: `${base} is not on ${remote}` }
  const repo = ghRepoOf(b.root, remote)
  let open
  try {
    open = JSON.parse(run('gh', ['pr', 'list', '--head', b.branch, '--state', 'open', '--json', 'number,url', ...repo], { cwd: b.root, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }))
  } catch (e) {
    if (e && e.code === 'ENOENT') return { why: 'the gh command is not installed' }
    return { why: `gh cannot list pull requests on ${remote}: ${firstLine(e)}` }
  }
  const ahead = (tryRun('git', ['-C', b.root, 'rev-list', '--count', `refs/heads/${base}..refs/heads/${b.branch}`]) || '0').trim()
  if (ahead === '0') return { why: `${b.branch} holds nothing that ${base} lacks` }
  return { base, remote, repo, open: Array.isArray(open) && open.length ? open[0] : null }
}
// Pushes the track's branch and opens its pull request, titled title, or
// says why not: {pr: {url, created} | null, pushed, why}. A failure is the
// answer's why, never a throw.
const pullRequest = (b, tip, base, body, title) => {
  let plan
  try {
    plan = prPlan(b, tip, base)
  } catch (e) {
    return { pr: null, pushed: false, why: firstLine(e) }
  }
  if (plan.why) return { pr: null, pushed: false, why: plan.why }
  const ref = `refs/heads/${b.branch}`
  // A branch started again after its pull request was merged moves the
  // remote branch only while it is still at the merged tip; when the remote
  // has no such branch any more, git rejects that lease as stale, and the
  // push expects no branch there instead.
  const leaseFile = restartedPathOf(b.root, b.slug)
  const restarted = (readText(leaseFile) || '').trim()
  // Never tags, whatever the user's push.followTags says.
  const push = (lease) => run('git', ['-C', b.root, 'push', '--no-follow-tags', ...(lease === undefined ? [] : [`--force-with-lease=${ref}:${lease}`]), plan.remote, `${ref}:${ref}`], { timeout: PUSH_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  const pushFailed = (e) => ({ pr: null, pushed: false, why: e && e.timedOut ? 'the push ran past 5 minutes' : pushLine(e) })
  try {
    push(restarted || undefined)
  } catch (e) {
    if (!(restarted && !e.timedOut && /\(stale info\)/.test(String(e.stderr || '')))) return pushFailed(e)
    try {
      push('')
    } catch {
      return pushFailed(e)
    }
  }
  fs.rmSync(leaseFile, { force: true })
  const file = path.join(runDirOf(b.runRoot, b.runId), 'pull-request.md')
  fs.writeFileSync(file, prBody(body, b.runId))
  const env = { ...process.env, GH_PROMPT_DISABLED: '1' }
  try {
    if (plan.open) {
      run('gh', ['pr', 'edit', String(plan.open.number), '--body-file', file, ...plan.repo], { cwd: b.root, env })
      return { pr: { url: plan.open.url, created: false }, pushed: true, why: null }
    }
    const out = run('gh', ['pr', 'create', '--base', plan.base, '--head', b.branch, '--title', title, '--body-file', file, ...plan.repo], { cwd: b.root, env })
    const url = out.trim().split('\n').pop().trim()
    return { pr: { url, created: true }, pushed: true, why: null }
  } catch (e) {
    return { pr: null, pushed: true, why: firstLine(e) }
  }
}
// The report's second line: the pull request, or why there is none.
const prLine = (b, { pr, why }) => (pr ? `Pull request: ${pr.url}` : why === NO_BRANCH ? `No pull request: ${why}.` : `No pull request: ${why}. The work is on the branch ${b.branch}.`)
// The second line of a run in several repositories: each one's pull request,
// or why it has none, by the repository's folder name.
const prsLine = (pulls) => `Pull requests: ${pulls.map(({ board, pull }) => `${path.basename(board.root)}: ${pull.pr ? pull.pr.url : `none, ${pull.why}${pull.why === NO_BRANCH ? '' : `; the work is on the branch ${board.branch}`}`}`).join('; ')}`

// A thread on the track with one post, linked from the story and blocking
// it when a key is given. A repeat uses the thread the first try opened, and
// posts, links and blocks only what that try did not.
const openThread = (b, p, marker, mark) => {
  let thread = marker && marker.thread
  const posted = thread ? (readThread(b, thread).posts || []).length > 0 : false
  if (!thread) {
    thread = b.omni(['thread', 'create', p.title]).trim()
    mark({ thread })
  }
  if (!posted) b.post(thread, p.title.slice(0, 200), p.body)
  if (!p.key) return { thread }
  try {
    const story = marker ? b.readStory(p.key) : null
    if (!story || !(story.links || []).some((l) => l.thread_id === thread)) b.linkAndBlock(p.key, [thread])
    else if (!story.blocked) b.write('block', p.key)
  } catch (e) {
    return { ok: false, thread, key: p.key, error: failure(e), retry: retryable(e) }
  }
  return { thread, key: p.key }
}

// ---- the steps of a run ----------------------------------------------------
const STEPS = {
  // The pickable stories that still have a worktree from an earlier attempt
  // come first, so that work begun is finished first; the board gives the
  // order besides: priority, then how many open stories each one unblocks,
  // then number. Of the other stories, only those the script takes up where
  // they wait, implemented or reviewed and not blocked, as key and status: a
  // track's stories only grow. A waiting story has no holder. A run with
  // foreign units lists each of their tracks too, only the tasks it builds
  // there, and gives trackOf, the track of each foreign key: the foreign
  // tasks come first, since the start track's wait on them, each list in the
  // board's order, and those with a worktree before all.
  list: (b, p, { info }) => {
    const one = (board, keep) => {
      const waiting = board.listStories().filter((s) => (s.status === 'implemented' || s.status === 'reviewed') && !s.blocked && keep(s)).map((s) => ({ key: s.key, status: s.status }))
      const keys = pickableKeys(board).filter((key) => keep({ key }))
      const trees = new Set((tryRun('git', ['-C', board.root, 'worktree', 'list', '--porcelain']) || '').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice(9))))
      const kept = keys.filter((key) => trees.has(real(board.worktreeOf(key))))
      return { waiting, kept, rest: keys.filter((key) => !kept.includes(key)) }
    }
    const mine = one(b, () => true)
    const others = foreignBoards(b, info).map(({ unit, board }) => ({ track: unit.track, ...one(board, needed(unit)) }))
    if (!others.length) return { waiting: mine.waiting, pickable: [...mine.kept, ...mine.rest] }
    const trackOf = {}
    for (const o of others) for (const key of [...o.waiting.map((w) => w.key), ...o.kept, ...o.rest]) trackOf[key] = o.track
    return {
      waiting: [...others.flatMap((o) => o.waiting), ...mine.waiting],
      pickable: [...others.flatMap((o) => o.kept), ...mine.kept, ...others.flatMap((o) => o.rest), ...mine.rest],
      trackOf,
    }
  },

  // The facts the script decides by, and no text of the story: a courier
  // repeats every byte, and an agent reads the story itself, with
  // `omni story read`. The attempts used since the human's latest answer;
  // clarified, whether the clarity cache has a hash of the story (a story
  // version the old runner kept there is not a check of this workflow's);
  // how many criteria the story has, and which of them, by index from 0, are
  // test obligations; how many open findings count an attempt, how many used
  // none, and how many came before the human's latest answer; and the fnv1a
  // of each decision's question, so that the script asks no question a
  // decision settles.
  context: (b, p) => missing(p, 'key') || (() => {
    const story = b.listStories().find((s) => s.key === p.key)
    if (!story) return { ok: false, error: `no story ${p.key} in the track` }
    const clarified = typeof (readJson(clarityPathOf(b.runRoot)) || {})[story.key] === 'string'
    const { findings, uncounted, earlier } = findingsOf(story)
    const count = (groups) => groups.reduce((n, g) => n + g.findings.length, 0)
    return {
      key: story.key,
      status: story.status,
      blocked: !!story.blocked,
      attempt: attemptOf(story),
      clarified,
      criteria: (story.criteria || []).length,
      obligations: obligationsOf(story, clarified),
      writeBack: writeBackOf(story, clarified),
      findings: { open: count(findings), uncounted: uncounted.length, earlier: count(earlier) },
      nodes: nodesOf(story),
      boards: boardsOf(b, story),
      questions: [...new Set((story.decisions || []).map((d) => fnv1a(String(d.question))))],
    }
  })(),

  // The track's boards as images, once per run. The files stay where omni
  // export puts them: each board as <dir>/ui/<doc title as a slug>-<last 8
  // characters of the doc ID>/<board name as a slug>-<board ID>.tags, with
  // its .png beside it when the server gave a picture, and every board listed
  // in <dir>/manifest.json, an entry of files with path (the .tags file,
  // relative to <dir>), doc_id, board_id and board. Only a success is
  // remembered; a failure is exported again by the next call.
  'design-export': (b) => {
    const dir = path.join(runDirOf(b.runRoot, b.runId), 'design')
    const done = path.join(runDirOf(b.runRoot, b.runId), 'design-export.json')
    const had = readJson(done)
    if (had && had.dir === dir) return had
    const refuse = (what) => ({ ok: false, error: `the design could not be exported: ${what}`, retry: false })
    const said = (e) => String((e && e.stderr) || '').trim() || String((e && e.stdout) || '').trim() || `omni exited with code ${e && e.status}`
    let linked
    try {
      linked = run('omni', ['link', '--json'], { cwd: b.root, env: b.identity })
    } catch (e) {
      return refuse(said(e).slice(0, 300))
    }
    let project
    try {
      project = JSON.parse(linked).project_id
    } catch {
      return refuse('omni link printed no JSON')
    }
    if (!project) return refuse('omni link gives no project_id for this folder')
    fs.rmSync(dir, { recursive: true, force: true })
    try {
      run('omni', ['export', '--project', String(project), '--track', b.track, '--out', dir], { cwd: b.root, timeout: 5 * 60000, env: b.identity })
    } catch (e) {
      if (e && e.timedOut) return refuse('omni export ran past 5 minutes')
      return refuse(said(e).slice(0, 300))
    }
    let boards = 0
    const walk = (d) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        if (f.isDirectory()) walk(path.join(d, f.name))
        else if (f.name.endsWith('.png')) boards++
      }
    }
    if (isDir(path.join(dir, 'ui'))) walk(path.join(dir, 'ui'))
    const body = { dir, boards }
    writeJson(done, body)
    return body
  },

  // Whether the setup task, built straight in the root, left a repository
  // the other tasks can build on: the first reason that holds, else ready
  // with the HEAD commit and the checks, which go into the run's run.json
  // under those checks-set gave the run. Nothing under .omni/ counts as a
  // change: the run's own files are there.
  'setup-check': (b, p) => missing(p, 'key') || (() => {
    const not = (reason) => ({ key: p.key, outcome: 'not_ready', reason })
    if (!ownTree(b.root)) return not(`${b.root} is not a git repository`)
    const head = (tryRun('git', ['-C', b.root, 'rev-parse', '--verify', '--quiet', 'HEAD']) || '').trim()
    if (!head) return not('the repository has no commit')
    const dirty = changedFiles(b.root).filter((f) => f !== '.omni' && !f.startsWith('.omni/'))
    if (dirty.length) return not(`uncommitted changes in ${dirty.length} files (${dirty.slice(0, 5).join(', ')})`)
    let fresh = null
    try { fresh = JSON.parse(b.omni(['checks', '--json'])) } catch {}
    if (!fresh || typeof fresh.fast !== 'string' || !fresh.fast.trim()) return not('omni checks gives no fast command: add fast to the [checks] table of .omni.toml')
    excludeOmni(b)
    const { checks } = updateRun(b.runRoot, b.runId, (info) => ({ ...info, checks: checksOf(fresh, info.set) }))
    return { key: p.key, outcome: 'ready', head, checks }
  })(),

  // The setup task, checked, is done: what the repository holds becomes its
  // files (the first 200 paths), its criteria are ticked, a human check as
  // pending, and its open findings resolved. A repeat writes only what the
  // first try did not.
  'setup-land': (b, p) => missing(p, 'key') || (() => {
    const head = b.git(['rev-parse', 'HEAD']).trim()
    const files = b.git(['-c', 'core.quotePath=false', 'ls-files', '-z']).split('\0').filter(Boolean).slice(0, 200)
    const story = b.readStory(p.key)
    const had = story.files_changed || []
    if (files.length && (had.length !== files.length || had.some((f, i) => f !== files[i]))) b.write('files', p.key, files)
    ;(story.criteria || []).forEach((c, i) => { if (!c.ticked) b.write('tick', p.key, ['--criterion', String(i), ...(criterionOf(c).human_check ? ['--pending'] : [])]) })
    ;(story.findings || []).forEach((f, i) => { if (!f.resolved) b.write('resolve', p.key, ['--finding', String(i)]) })
    if (story.status !== 'done') b.write('move', p.key, ['--to', 'done'])
    // The report lists it under Built, with the commits up to its head.
    updateRun(b.runRoot, b.runId, (info) => ({ ...info, landed: [...(info.landed || []).filter((l) => l.key !== p.key || l.base !== null), { key: p.key, base: null, final: head }] }))
    return { key: p.key, head, files: files.length }
  })(),

  // What start does with git in a run without a setup task, once the setup
  // task has landed: deliver/<slug> at HEAD, the checks, the lane worktree.
  // The checks go into run.json under those checks-set gave the run, and so
  // does the branch checked out, as the run's base: a setup run's start did
  // nothing with git, and the setup task may have made the repository since.
  'repo-open': (b) => {
    if (!ownTree(b.root)) return { ok: false, error: `${b.root} is not a git repository`, retry: false }
    if (!hasRepo(b.root)) return { ok: false, error: `${b.root} has no commit to start the track's branch from`, retry: false }
    const log = []
    const plan = repoPlan(b)
    if (plan.ok === false) return { ...plan, retry: plan.retry === true }
    let tip
    try {
      tip = branchAt(b, plan, log)
    } catch (e) {
      if (e.refused) return { ok: false, error: e.message, retry: false }
      throw e
    }
    laneAtStart(b, tip)
    const base = baseOf(b.root)
    const { checks } = updateRun(b.runRoot, b.runId, (info) => ({ ...info, tip, base, checks: checksOf(plan.checks, info.set) }))
    return { branch: b.branch, tip, lane: b.lane, checks, base, setup: setupDocOf(b), log }
  },

  claim: stateWrite('claim', ['stage'], (p) => ['--stage', p.stage], (s, p, b) => s.status === p.stage && !!s.holder && s.holder.run === b.runId),
  // A story sent back for its next attempt, held where it failed: to the
  // backlog and claimed for implementing in one call, where two couriers left
  // it unclaimed in between, for a story planned on its files to be claimed.
  // A repeat does only what the first try did not.
  rework: (b, p, { marker }) => missing(p, 'key') || (() => {
    const was = marker ? b.readStory(p.key) : null
    if (was && was.status === 'implementing' && was.holder && was.holder.run === b.runId) return statusOf(was)
    if (!(was && was.status === 'backlog')) b.write('move', p.key, ['--to', 'backlog'])
    return statusOf(b.write('claim', p.key, ['--stage', 'implementing']))
  })(),
  release: stateWrite('release', [], () => [], (s, p, b) => !s.holder || s.holder.run !== b.runId),
  move: stateWrite('move', ['to'], (p) => ['--to', p.to], (s, p) => s.status === p.to),
  block: stateWrite('block', [], () => [], (s) => !!s.blocked),
  unblock: stateWrite('unblock', [], () => [], (s) => !s.blocked),

  // The findings of a failed attempt get its number, one past the attempts the
  // story has used; a failure that uses no attempt (counts false: a rebase
  // conflict, the infrastructure) gets none. An attempt that counts leaves at
  // least one finding, else the budget would not see it. The first try fixes
  // the number, so that a repeat finds what that try wrote and writes only
  // the rest, instead of counting the attempt twice. A finding that names a
  // job of the run gets the end of the job's log after its text: the script
  // never has the output.
  finding: (b, p, { marker, mark }) => missing(p, 'key', 'stage') || (() => {
    const counts = p.counts !== false
    if (!Array.isArray(p.findings) || p.findings.some((f) => !f || typeof f.text !== 'string') || (counts && p.findings.length === 0)) return { ok: false, error: 'the payload needs findings: [{text, files, job?}], at least one when the attempt counts' }
    const tails = p.findings.map((f) => (f.job === undefined ? '' : jobTail(b.runRoot, b.runId, f.job)))
    if (tails.includes(null)) return { ok: false, error: `no job ${p.findings.filter((f, i) => tails[i] === null).map((f) => f.job).join(', ')} in run ${b.runId}` }
    const story = b.readStory(p.key)
    const fixed = marker && Number.isInteger(marker.attempt)
    const attempt = fixed ? marker.attempt : attemptOf(story) + (counts ? 1 : 0)
    if (!fixed) mark({ attempt })
    const prefix = counts ? `[attempt ${attempt}] ` : ''
    const written = marker ? (story.findings || []).filter((f) => !f.resolved && f.stage === p.stage).map((f) => f.text) : []
    for (const [i, f] of p.findings.entries()) {
      const text = `${prefix}${unnumbered(f.text)}${tails[i] ? `\n\n${tails[i]}` : ''}`
      const at = written.indexOf(text)
      if (at !== -1) {
        written.splice(at, 1)
        continue
      }
      b.write('finding', p.key, ['--stage', p.stage, '--text', text, ...(f.files || []).flatMap((file) => ['--file', file])])
    }
    return { key: p.key, attempt }
  })(),

  // A decision the story has already, the same question with the same
  // choice, is not written again (recorded false): the script no longer
  // knows the story's decisions, and an implementer asked again gives its
  // decisions again.
  decision: (b, p) => missing(p, 'key', 'question', 'choice', 'by') || (() => {
    const was = b.readStory(p.key)
    if ((was.decisions || []).some((d) => d.question === p.question && d.choice === p.choice)) return { key: p.key, recorded: false }
    b.write('decision', p.key, ['--question', p.question, '--choice', p.choice, '--by', p.by])
    return { key: p.key, recorded: true }
  })(),

  // Clarity's test obligations, or with kind write-back its write-back
  // criteria, by index: the question carries the criterion's text as the
  // board has it, which obligationsOf and writeBackOf match. Every index is
  // checked before the first write; one the story already has is not written
  // again.
  obligations: (b, p) => missing(p, 'key') || (() => {
    if (!Array.isArray(p.indexes)) return { ok: false, error: 'the payload needs indexes: [criterion index, ...]' }
    const kind = p.kind === undefined ? 'test' : p.kind
    if (kind !== 'test' && kind !== 'write-back') return { ok: false, error: `the payload's kind is test or write-back, not ${JSON.stringify(kind)}`, retry: false }
    const [ask, choice] = kind === 'test' ? [testQuestion, TEST_OBLIGATION] : [writeBackQuestion, WRITE_BACK]
    const story = b.readStory(p.key)
    const criteria = (story.criteria || []).map(criterionOf)
    const wrong = p.indexes.filter((i) => !Number.isInteger(i) || i < 0 || i >= criteria.length)
    if (wrong.length) return { ok: false, error: `${p.key} has ${criteria.length} criteria, numbered from 0, so ${wrong.map((i) => JSON.stringify(i)).join(', ')} names none of them` }
    // Two criteria with the same text have one question: it is written once.
    const asked = new Set((story.decisions || []).filter((d) => d.choice === choice).map((d) => d.question))
    let recorded = 0
    for (const i of [...new Set(p.indexes)]) {
      const question = ask(criteria[i].text)
      if (asked.has(question)) continue
      asked.add(question)
      b.write('decision', p.key, ['--question', question, '--choice', choice, '--by', 'agent'])
      recorded++
    }
    return { key: p.key, recorded }
  })(),

  // What the story's branch changed since it left deliver/<slug> becomes its
  // files_changed, by which the board keeps stories on the same files apart.
  // -z gives each path as it is, where git otherwise quotes one that is not
  // ASCII.
  files: (b, p) => missing(p, 'key') || (() => {
    const wt = b.worktreeOf(p.key)
    if (!fs.existsSync(wt)) return { ok: false, error: `no worktree ${wt}` }
    const paths = b.git(['-C', wt, '-c', 'core.quotePath=false', 'diff', '--name-only', '-z', `refs/heads/${b.branch}...HEAD`]).split('\0').filter(Boolean)
    if (paths.length) b.write('files', p.key, paths)
    return { key: p.key, files: paths.length }
  })(),

  // A thread that names a job of the run gets the end of the job's log after
  // its body: the script never has the output.
  'thread-open': (b, p, { marker, mark }) => missing(p, 'title', 'body') || (() => {
    const tail = p.job === undefined ? '' : jobTail(b.runRoot, b.runId, p.job)
    if (tail === null) return { ok: false, error: `no job ${p.job} in run ${b.runId}` }
    return openThread(b, { key: p.key, title: p.title, body: tail ? `${p.body.replace(/\n+$/, '')}\n\n${tail}\n` : p.body }, marker, mark)
  })(),

  // A question on a behaviour tree node, and the task waits for the answer.
  // The node is the first of the payload's node, the task's first Covers node
  // and `.` that the tree has. The decision records the question's ID, so that
  // the answer is found again. A repeat asks nothing the first try asked: the
  // chosen node is marked before the ask, and a try cut off after the ask
  // left its question on that node, with the same text, asked by this run.
  'question-ask': (b, p, { marker, mark }) => missing(p, 'key', 'question') || (() => {
    let id = marker && marker.question
    if (!id) {
      const asked = `${p.question} ${Array.isArray(p.options) && p.options.length ? `Options: ${p.options.map((o, i) => `${i + 1}. ${o}`).join(' ')} ` : ''}(Asked by the build of ${p.key}, ${p.asker}.)`
      let node = marker && marker.node
      if (node) {
        const read = JSON.parse(b.omni(['behaviour', 'read', node, '--json']))
        const same = (read.questions || []).filter((q) => q.question === asked && (!q.asked_by || !q.asked_by.run || q.asked_by.run === b.runId))
        if (same.length) id = same[same.length - 1].id
      } else {
        let last = null
        for (const c of [p.node, nodesOf(b.readStory(p.key))[0], '.']) {
          if (!c) continue
          try {
            b.omni(['behaviour', 'read', c, '--json'])
            node = c
            break
          } catch (e) { last = e }
        }
        if (!node) return { ok: false, error: `no node of the tree can be read: ${failure(last)}` }
        mark({ node })
      }
      if (!id) id = b.omni(['behaviour', 'ask', node, asked, ...(p.recommendation ? ['--recommend', p.recommendation] : [])]).trim().split(/\s+/).pop()
      mark({ question: id })
    }
    const parsed = JSON.parse(b.omni(['behaviour', 'question', id, '--json']))
    const nodeId = (parsed.question || parsed).node_id
    const choice = ASKED(id, nodeId)
    if (!(b.readStory(p.key).decisions || []).some((d) => d.question === p.question && d.choice === choice)) b.write('decision', p.key, ['--question', p.question, '--choice', choice, '--by', 'agent'])
    if (p.block === true && !b.readStory(p.key).blocked) b.write('block', p.key)
    return { key: p.key, question: id, node: nodeId }
  })(),

  // A task that failed its last try is left in the backlog, not blocked,
  // with its findings open, and its worktree is removed: no thread, the next
  // run retries it. Its branch story/<key> stays, with the commits of its
  // tries, and the next round's worktree is made on it again. A repeat does
  // only what the first try did not.
  park: (b, p) => missing(p, 'key') || (() => {
    const story = b.readStory(p.key)
    const attempt = attemptOf(story)
    if (story.status !== 'backlog') b.write('move', p.key, ['--to', 'backlog'])
    if (story.blocked) b.write('unblock', p.key, [])
    // A root that is no repository of its own, as a setup task can leave it,
    // has no worktree to remove, and git there would work in one around it.
    return { key: p.key, attempt, removed: ownTree(b.root) ? removeWorktree(b, p.key, true, false) : true }
  })(),

  // A blocked story whose linked threads all have a conclusion gets each
  // conclusion as a human decision and is unblocked: a thread's conclusion is
  // the human's answer. The answer restarts the story's attempt budget: its
  // open findings are resolved, and attempts count from there (attemptOf).
  // A thread that cannot be read keeps its story blocked, says so in the log,
  // and the pass goes on. Any other failure stops the pass with the keys it
  // unblocked so far; the stories after it are tried again by the next pass.
  // A repeat runs the pass again: what the first try wrote is not written twice.
  // The log gives its first 20 lines, and counts the rest.
  'unblock-pass': (b, p, { info }) => {
    const unblocked = []
    const lines = []
    const log = () => (lines.length > LISTED ? [...lines.slice(0, LISTED), `and ${lines.length - LISTED} more stories stay blocked on threads that could not be read`] : lines)
    let entries = []
    try {
      entries = unitStories(b, info)
      for (const { board, story } of entries) {
        let threads
        const waits = []
        try {
          threads = threadsOf(board, story)
          if (story.blocked && story.status !== 'done' && story.status !== 'cancelled') {
            for (const d of story.decisions || []) {
              const m = String(d.choice).match(ASKED_ID)
              if (!m) continue
              let q
              try {
                q = JSON.parse(board.omni(['behaviour', 'question', m[1], '--json']))
                q = q.question || q
              } catch (e) {
                throw new Error(`the question ${m[1]} could not be read: ${failure(e)}`)
              }
              waits.push({ id: m[1], asked: d.question, q })
            }
          }
        } catch (e) {
          lines.push(`${story.key} stays blocked: ${e.message}`)
          continue
        }
        if (!threads && waits.length === 0) continue
        if (threads && threads.some((t) => !t.conclusion)) continue
        const openQ = waits.find((w) => w.q.state !== 'answered' || !w.q.answer)
        if (openQ) {
          lines.push(`${story.key} stays blocked: the question ${openQ.id} is open`)
          continue
        }
        const recorded = (story.decisions || []).filter((d) => d.by === 'human')
        for (const t of threads || []) {
          if (recorded.some((d) => d.question === t.question && d.choice === t.conclusion)) continue
          board.write('decision', story.key, ['--question', t.question, '--choice', t.conclusion, '--by', 'human'])
        }
        for (const w of waits) {
          const by = w.q.answered_by === 'human' ? 'human' : 'agent'
          if ((story.decisions || []).some((d) => d.question === w.asked && d.choice === w.q.answer.answer && d.by === by)) continue
          board.write('decision', story.key, ['--question', w.asked, '--choice', w.q.answer.answer, '--by', by])
        }
        ;(story.findings || []).forEach((f, i) => { if (!f.resolved) board.write('resolve', story.key, ['--finding', String(i)]) })
        board.write('unblock', story.key)
        unblocked.push(story.key)
      }
    } catch (e) {
      return { ok: false, unblocked, log: log(), ...withTracks(entries, unblocked), error: failure(e), retry: retryable(e) }
    }
    return { unblocked, log: log(), ...withTracks(entries, unblocked) }
  },

  // A task parked after its last failed try (in the backlog, not blocked,
  // an open finding marked [attempt <n>], n at least the limit `tries`) is
  // taken up again by the next run:
  // its open findings are resolved, so that attempts count from 0 (attemptOf).
  // A repeat finds nothing left open on those it did.
  'retry-pass': (b, p, { info }) => {
    const tries = triesOf(p.tries)
    const retried = []
    let entries = []
    try {
      entries = unitStories(b, info)
      for (const { board, story } of entries) {
        if (story.status !== 'backlog' || story.blocked) continue
        const open = (story.findings || []).map((f, i) => [f, i]).filter(([f]) => !f.resolved)
        if (!open.some(([f]) => Number((String(f.text).match(ATTEMPT) || [])[1]) >= tries)) continue
        for (const [, i] of open) board.write('resolve', story.key, ['--finding', String(i)])
        retried.push(story.key)
      }
    } catch (e) {
      return { ok: false, retried, ...withTracks(entries, retried), error: failure(e), retry: retryable(e) }
    }
    return { retried, ...withTracks(entries, retried) }
  },

  // A new worktree starts at the tip of deliver/<slug>, what the lane last
  // landed, on a new branch story/<key>. A branch story/<key> without its
  // worktree keeps its work: the worktree is made again on it. An existing
  // worktree is kept, with what earlier attempts committed and left in it,
  // when it is a worktree of the checkout on story/<key>. One that an
  // implementer left with another branch or a detached HEAD checked out is
  // the implementer's next attempt to put right: a clean one goes back on
  // story/<key>, and one with work in progress stays as it is, and the body
  // says what to do (awayFrom). Any other folder in its place is an error.
  // The marker says what was there before the first try, so that a repeat
  // answers as the first try would have, and holds the switch back before it
  // is made, so that a repeat carries it on. A worktree the first try was
  // still making counts only when it is clean and on story/<key>, since a
  // checkout that was killed leaves one with most of its files missing; else
  // it is removed and made again. What an older run left registered of the
  // story's worktree is reconciled first (reconcileWorktree), so that a
  // parked task's kept branch gets its worktree again.
  worktree: (b, p, { marker, mark }) => missing(p, 'key') || (() => {
    const wt = b.worktreeOf(p.key)
    const branch = `story/${p.key}`
    const moved = reconcileWorktree(b, wt, branch)
    const known = marker && typeof marker.existed === 'boolean'
    const { existed, fresh } = known ? marker : { existed: fs.existsSync(wt), fresh: !hasBranch(b.root, branch) }
    if (!known) mark({ existed, fresh })
    const onBranch = () => isWorktree(b.root, wt) && ownTree(wt) && headRef(wt) === `refs/heads/${branch}`
    const clean = () => { try { return changedFiles(wt).length === 0 } catch { return false } }
    if (fs.existsSync(wt) && !existed && isWorktree(b.root, wt) && !(onBranch() && clean())) {
      // -f twice: git keeps a worktree it was making locked.
      tryRun('git', ['-C', b.root, 'worktree', 'remove', '--force', '--force', wt])
      if (fs.existsSync(wt)) return { ok: false, error: `${wt}, a worktree the first try was making, could not be removed; move it away` }
    }
    if (fs.existsSync(wt)) {
      const body = { key: p.key, path: wt, branch, created: fresh, ...(moved ? { moved } : {}) }
      // The worktree was clean before the switch, so what is uncommitted
      // after one that was cut off is that switch's own.
      if (marker && marker.away) {
        if (headRef(wt) !== `refs/heads/${branch}`) b.git(['-C', wt, 'checkout', '-q', '-f', branch])
        return { ...body, ...marker.away }
      }
      if (onBranch()) return body
      if (!isWorktree(b.root, wt) || !ownTree(wt) || !hasBranch(b.root, branch)) return { ok: false, error: `${wt} is not a worktree of ${b.root} on ${branch}; move it away` }
      const away = awayFrom(b, wt, p.key)
      if (away.back) {
        mark({ away })
        b.git(['-C', wt, 'checkout', '-q', branch])
      }
      return { ...body, ...away }
    }
    tryRun('git', ['-C', b.root, 'worktree', 'prune'])
    fs.mkdirSync(b.storiesDir, { recursive: true })
    if (hasBranch(b.root, branch)) b.git(['worktree', 'add', wt, branch])
    else b.git(['worktree', 'add', wt, '-b', branch, tipOf(b)])
    return { key: p.key, path: wt, branch, created: fresh }
  })(),

  // The wait between retries: the script has no clock.
  sleep: async (b, p) => {
    const seconds = Math.min(Math.max(Number(p.seconds) || 0, 0), MAX_SLEEP_S)
    await pause(seconds * 1000)
    return { seconds }
  },

  // The foreign units' tasks it builds come first, as list gives them.
  'clarity-pending': (b, p, { info }) => {
    const seen = readJson(clarityPathOf(b.runRoot)) || {}
    const entries = unitStories(b, info)
    const pending = [...entries.filter((e) => e.track), ...entries.filter((e) => !e.track)].filter(({ board, story: s }) => s.status === 'backlog' && !s.blocked && seen[s.key] !== clarityHash(board, s, info))
    const keys = pending.map((e) => e.story.key)
    return { keys, ...withTracks(entries, keys) }
  },
  // Recorded after the clarity check's own writes (its decisions, its
  // threads), so that they do not make the story pending again.
  'clarity-record': (b, p, { info }) => missing(p, 'key') || (() => {
    const hash = clarityHash(b, b.readStory(p.key), info)
    withLock(clarityPathOf(b.runRoot), () => {
      const seen = readJson(clarityPathOf(b.runRoot)) || {}
      seen[p.key] = hash
      writeJson(clarityPathOf(b.runRoot), seen)
    })
    return { key: p.key, hash }
  })(),

  // The run's checks live in its run.json: start writes those omni checks
  // gives, and this merges in others. omni checks gives fast, stack_up and
  // stack, so this is how a run gets seed or lint, or a check its project
  // lacks.
  'checks-set': (b, p) => {
    if (!p.checks || typeof p.checks !== 'object' || Array.isArray(p.checks)) return { ok: false, error: 'the payload needs checks: {name: command}' }
    const unknown = Object.keys(p.checks).filter((name) => !CHECKS.includes(name))
    if (unknown.length) return { ok: false, error: `no check ${unknown.join(', ')}; the checks are ${CHECKS.join(', ')}` }
    const odd = Object.keys(p.checks).filter((name) => typeof p.checks[name] !== 'string')
    if (odd.length) return { ok: false, error: `a check is a command, as a string: ${odd.join(', ')}` }
    return { checks: updateRun(b.runRoot, b.runId, (info) => ({ ...info, checks: { ...info.checks, ...p.checks }, set: { ...info.set, ...p.checks } })).checks }
  },

  // Starts a job and returns once its supervisor has started the command. A
  // repeat after a try that was cut off goes on with the job that try made.
  // The id goes in the marker before the job file is written, so that a job
  // file always has its id recorded, and a repeat writes the file of a job
  // whose id was recorded without one.
  // A run with foreign units gives every job the OMNI_PART_* variables of
  // those in repositories of their own (partEnv).
  'job-start': (b, p, { marker, mark, info }) => missing(p, 'name', 'cmd', 'cwd') || (async () => {
    if (p.key !== undefined && (typeof p.key !== 'string' || !p.key)) return { ok: false, error: 'the payload key, when given, is a story key' }
    const cwd = path.resolve(b.root, p.cwd)
    if (!isDir(cwd)) return { ok: false, error: `the job ${p.name} needs a folder to run in; there is none at ${cwd}` }
    const dir = jobsDirOf(b.runRoot, b.runId)
    let id = marker && marker.id
    if (!id) {
      id = newJobId(dir, p.key ? `${p.key}-${p.name}` : p.name)
      mark({ id })
    }
    const env = partEnv(b.runRoot, info)
    if (!fs.existsSync(jobFiles(dir, id).job)) writeJson(jobFiles(dir, id).job, { id, run: b.runId, name: p.name, key: p.key || null, cmd: p.cmd, cwd, limitMs: jobLimitMs(p.limitMinutes), ...(Object.keys(env).length ? { env } : {}) })
    const files = jobFiles(dir, id)
    const started = () => !!(readJson(files.job) || {}).started
    if (!started()) {
      const supervisor = spawn(process.execPath, [SELF, SUPERVISE, files.job], { cwd: b.root, detached: true, stdio: 'ignore' })
      let gone = false
      supervisor.on('exit', () => { gone = true })
      supervisor.on('error', () => { gone = true })
      supervisor.unref()
      for (const until = Date.now() + 10000; !started(); await pause(20)) {
        if (gone || Date.now() > until) return { ok: false, id, error: `the job ${id} did not start: its supervisor ${gone ? 'ended first' : 'did not start it within 10 s'}`, retry: true }
      }
    }
    // With waitSeconds, the start waits for the job as job-wait does, so that
    // a job that ends within one wait takes one call.
    if (typeof p.waitSeconds !== 'number' || !(p.waitSeconds > 0)) return { id, log: files.log }
    const { done, result } = await waitForJob(b, jobAt(dir, id), p.waitSeconds)
    return { id, log: files.log, done, ...(done ? { result } : {}) }
  })(),

  // The job's result once it has ended, without its output: a finding or a
  // thread quotes the end of its log, which the helper adds when the script
  // names the job, and an agent reads the log by its path, which job-start
  // gave. done false after maxSeconds (480 at most) while it runs.
  'job-wait': (b, p) => missing(p, 'id') || (async () => {
    const job = /^[\w.-]+$/.test(p.id) ? jobAt(jobsDirOf(b.runRoot, b.runId), p.id) : null
    if (!job) return { ok: false, error: `no job ${p.id} in run ${b.runId}` }
    const { done, result } = await waitForJob(b, job, p.maxSeconds)
    return { id: p.id, done, ...(done ? { result } : {}) }
  })(),

  // A job-start that threw in the script gave it no id: start, its opId,
  // finds the job it made in its record, and a start that made none has
  // nothing to stop.
  'job-kill': (b, p) => {
    const dir = jobsDirOf(b.runRoot, b.runId)
    let id = p.id
    if (id === undefined && typeof p.start === 'string' && p.start) {
      id = (recordedOp(b.runRoot, b.runId, 'job-start', p.start) || {}).id
      if (!id || !jobAt(dir, id)) return { id: id || null, killed: false, done: false }
    }
    if (typeof id !== 'string' || !id) return { ok: false, error: 'the payload needs id, or start: the opId of a job-start' }
    const job = /^[\w.-]+$/.test(id) ? jobAt(dir, id) : null
    if (!job) return { ok: false, error: `no job ${id} in run ${b.runId}` }
    // A supervisor looks for a result and starts its job under the job
    // file's lock: a job not started yet is lost under that lock, so that its
    // supervisor leaves it, and one started meanwhile is stopped as it runs.
    const now = job.started ? job : withLock(job.files.job, () => {
      const fresh = jobAt(dir, id) || job
      if (!fresh.started && !fs.existsSync(job.files.result)) lose(fresh)
      return fresh
    })
    const killed = !fs.existsSync(job.files.result) && stopJobs([{ run: b.runId, job: now }]).length > 0
    const result = readJson(job.files.result)
    return { id, killed, done: !!result, ...(result ? { result } : {}) }
  },

  // Rebases story/<key> onto the tip of deliver/<slug> in the story's
  // worktree, then checks the story's tip out, detached, in a clean lane
  // worktree. Git runs only in the story's own worktree of this checkout, on
  // story/<key>: in a folder that lost its .git file, git works in a
  // repository around it, whose rebase an abort would undo. Outcomes, not
  // errors, first those found before the rebase: a story without its
  // worktree or branch, or a folder that is not its worktree (missing); what
  // the implementer left half done in the story's own worktree (dirty), which
  // is the story's to finish: a rebase in progress, but for this op's own,
  // which a try that was cut off left half done and the repeat undoes, an
  // index.lock, or uncommitted changes, on whatever branch, since only a
  // clean worktree goes back on story/<key> by itself (the worktree step);
  // another branch or a detached HEAD checked out (wrong_branch), whose
  // commits would not land. Then the rebase: unmerged paths are a conflict,
  // after which the rebase is undone and their files come back; a rebase past
  // its limit, or one that failed any other way, on a hook or a lock outside
  // the story's worktree, is infra, with git's message.
  'lane-prepare': (b, p, { marker }) => missing(p, 'key') || (() => {
    const wt = b.worktreeOf(p.key)
    const branch = `story/${p.key}`
    const ref = `refs/heads/${branch}`
    const outcome = (name, fields) => ({ key: p.key, outcome: name, ...fields })
    if (!fs.existsSync(wt)) return outcome('missing', { reason: `no worktree ${wt}` })
    if (!hasBranch(b.root, branch)) return outcome('missing', { reason: `no branch ${branch}` })
    if (!isWorktree(b.root, wt) || !ownTree(wt)) return outcome('missing', { reason: `${wt} is not a worktree of ${b.root} of its own, so git does nothing in it` })
    if (marker && rebasingIn(wt) === ref) tryRun('git', ['-C', wt, 'rebase', '--abort'])
    const dirty = changedFiles(wt)
    const left = { files: dirty.slice(0, LISTED), count: dirty.length }
    const rebasing = rebasingIn(wt)
    if (rebasing !== null) return outcome('dirty', { ...left, reason: `a rebase${rebasing ? ` of ${rebasing.replace(/^refs\/heads\//, '')}` : ''} is in progress in ${wt}: finish it or abort it, and commit the story's work on ${branch}` })
    const lock = indexLockIn(wt)
    if (lock) return outcome('dirty', { ...left, reason: `${wt} has ${lock}, which a git command that was stopped left, and every git command there that writes fails on it: remove it once no git command runs there` })
    if (dirty.length) return outcome('dirty', { ...left, reason: `${wt} has uncommitted changes in ${dirty.length} file${dirty.length === 1 ? '' : 's'}, which would not land: commit or discard them` })
    const head = headRef(wt)
    if (head !== ref) {
      const commits = (tryRun('git', ['-C', wt, 'log', '--format=%h %s', `${ref}..HEAD`]) || '').split('\n').filter(Boolean)
      const name = head ? head.replace(/^refs\/heads\//, '') : null
      const what = name ? `the branch ${name} checked out` : `a detached HEAD at ${short(b.git(['-C', wt, 'rev-parse', 'HEAD']).trim())}`
      const lost = commits.length ? `, so its ${commits.length} commit${commits.length === 1 ? '' : 's'} not on ${branch} would be lost (${commits.slice(0, 3).join('; ')}${commits.length > 3 ? '; and more' : ''})` : ''
      return outcome('wrong_branch', { head: name, commits: commits.slice(0, LISTED), reason: `${wt} has ${what}, not ${branch}: only ${branch} lands${lost}. Commit on ${branch}` })
    }
    const base = tipOf(b)
    // A story cut from deliver/<slug> before a restart forked from a line that
    // the merged pull request brought into the tip as other commits: only the
    // story's own commits, after that fork, are moved onto the tip. With
    // several restarts, the newest fork the tip lacks.
    const forks = (readText(replacedPathOf(b.root, b.slug)) || '').split('\n').map((l) => l.trim()).filter(Boolean)
      .map((old) => (tryRun('git', ['-C', b.root, 'merge-base', ref, old]) || '').trim())
      .filter((at) => at && !isAncestorIn(b.root, at, base))
    const fork = forks.find((at) => forks.every((other) => isAncestorIn(b.root, other, at)))
    // The rebase is timed apart from the step, whose lane checkout can take
    // longer than the rebase itself.
    const began = new Date()
    let failed = null
    try {
      b.git(['-C', wt, 'rebase', '-q', ...(fork ? ['--onto', base, fork] : [base])], { timeout: rebaseMs() })
    } catch (e) {
      failed = e
    }
    const ended = new Date()
    recordTiming(b.runRoot, b.runId, { step: 'rebase', op: p.opId, key: p.key, started: began.toISOString(), ended: ended.toISOString(), ms: ended - began, ok: !failed })
    if (failed) {
      const files = failed.timedOut ? [] : (tryRun('git', ['-C', wt, '-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--diff-filter=U']) || '').split('\0').filter(Boolean)
      if (rebasingIn(wt) !== null) tryRun('git', ['-C', wt, 'rebase', '--abort'])
      if (failed.timedOut) return outcome('infra', { reason: `the rebase of ${branch} onto ${b.branch} ran past its limit of ${span(rebaseMs())}` })
      if (files.length) return outcome('conflict', { files: files.slice(0, LISTED), count: files.length })
      return outcome('infra', { reason: `the rebase of ${branch} onto ${b.branch} failed: ${failure(failed)}` })
    }
    const candidate = b.git(['rev-parse', ref]).trim()
    laneAt(b, candidate)
    return outcome('ready', { base, candidate })
  })(),

  // Throws away what is uncommitted in the lane worktree, as start does
  // (reset --hard and clean -fd, never -x: ignored build caches stay warm),
  // and says what: after the test author and before its check, so that the
  // check runs on exactly what lands, and after that check, which can leave
  // files of its own, such as a report.
  'lane-clean': (b) => {
    if (!isWorktree(b.root, b.lane) || !ownTree(b.lane)) return { ok: false, error: `${b.lane} is not a worktree of ${b.root}, so it cannot be the lane worktree; move it away` }
    const files = changedFiles(b.lane)
    cleanTree(b, b.lane)
    return { discarded: files.slice(0, LISTED), count: files.length }
  },

  // The lane worktree at the tip of deliver/<slug>, clean: lane-base for the
  // rerun of a failed check on the base, lane-reset after a failure.
  'lane-base': (b) => laneToTip(b),
  'lane-reset': (b) => laneToTip(b),
  // The lane worktree back at the candidate lane-prepare checked out, clean
  // and detached: the story as its checks and its verifier found it, without
  // what an agent left in the lane.
  'lane-candidate': (b, p) => missing(p, 'candidate') || (() => {
    if (!/^[0-9a-f]{40,64}$/.test(p.candidate)) return { ok: false, error: `the candidate is a commit's full hash, not ${p.candidate}` }
    laneAt(b, p.candidate)
    return { head: b.git(['-C', b.lane, 'rev-parse', 'HEAD']).trim() }
  })(),

  // Lands the lane worktree's HEAD, the tested candidate, by a
  // compare-and-swap of deliver/<slug> from the base. Refused (landed false)
  // unless that HEAD is detached, with nothing uncommitted, descends from the
  // base and holds story/<key>, and unless the
  // branch is still at the base; inLane says that the lane worktree's state
  // refused it, which an agent can leave. A branch at the lane's HEAD
  // proves nothing: a commit made in the lane with deliver/<slug> checked out
  // moves the branch there too. So a lane with deliver/<slug> checked out
  // puts the branch back at the base, by a compare-and-swap from where it is,
  // before it detaches the lane: a repeat cut off between the two finds the
  // branch checked out still, and the branch already back. A lane with
  // another branch checked out moved only that one, and deliver/<slug> stays.
  // Only this op's record of the swap it made lets a repeat, after a try that
  // was cut off, skip it. Then the landed tree must be the tested one, and
  // the story is done: its files recorded, its criteria ticked (a human check
  // pending), its open findings resolved, its worktree and branch gone.
  'lane-land': (b, p, { marker, mark }) => missing(p, 'key', 'base') || (() => {
    const refused = (reason, inLane = false) => ({ key: p.key, landed: false, reason, ...(inLane ? { inLane } : {}) })
    let final = marker && marker.swapped
    if (!final) {
      const head = headRef(b.lane)
      if (head) {
        const tip = tipOf(b)
        const back = head === `refs/heads/${b.branch}` && tip !== p.base
        if (back) b.git(['update-ref', `refs/heads/${b.branch}`, p.base, tip])
        b.git(['-C', b.lane, 'checkout', '-q', '--detach'])
        return refused(`the lane worktree had ${head.replace(/^refs\/heads\//, '')} checked out, not a detached HEAD: a commit there moves that branch without the compare-and-swap. ${back ? `${b.branch} is back at the base ${short(p.base)}, from ${short(tip)}, and the` : 'The'} lane is now detached`, true)
      }
      const dirty = changedFiles(b.lane)
      if (dirty.length) return refused(`the lane worktree has uncommitted changes in ${dirty.length} file${dirty.length === 1 ? '' : 's'} (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', and more' : ''}): what lands must be what was checked, so lane-clean it and check it again`, true)
      final = b.git(['-C', b.lane, 'rev-parse', 'HEAD']).trim()
      if (!isAncestorIn(b.root, p.base, final)) return refused(`the lane's HEAD ${short(final)} does not descend from the base ${short(p.base)}`, true)
      const story = (tryRun('git', ['-C', b.root, 'rev-parse', '--verify', '--quiet', `refs/heads/story/${p.key}`]) || '').trim()
      if (!story) return refused(`there is no branch story/${p.key} to land`)
      if (!isAncestorIn(b.root, story, final)) return refused(`the lane's HEAD ${short(final)} does not hold story/${p.key} at ${short(story)}`, true)
      try {
        b.git(['update-ref', `refs/heads/${b.branch}`, final, p.base])
      } catch (e) {
        const tip = tipOf(b)
        if (tip !== p.base) return refused(`${b.branch} moved to ${short(tip)} since the base ${short(p.base)}`)
        throw e
      }
      mark({ swapped: final })
    }
    const landedTree = b.git(['rev-parse', `refs/heads/${b.branch}^{tree}`]).trim()
    const finalTree = b.git(['rev-parse', `${final}^{tree}`]).trim()
    if (landedTree !== finalTree) return { ok: false, key: p.key, error: `${b.branch} holds the tree ${short(landedTree)} after the landing, not ${short(finalTree)}, the tree of ${short(final)} that was tested` }
    // In a repository other than the run root's, the tip worktree follows
    // the branch, for the checks that run the landed code of its parts.
    if (b.foreign) tipAt(b, final)
    const landing = recordLanding(b, p.key, p.base, final)
    return landing.ok === false ? landing : { ...landing, removed: removeWorktree(b, p.key) }
  })(),

  // The steps of the delivery folder, where a task's work is the next
  // commits on deliver/<slug>. Nothing calls them yet: the workflow script
  // still builds each task in a worktree of its own and lands it through the
  // lane.

  // Opens a task in the delivery folder, which it makes when it is missing.
  // A task the record names already is resumed where it stood: nothing is
  // touched, whatever the folder holds. Any other task starts on the landed
  // commit, so the folder must be on deliver/<slug>, clean and there; else
  // the step is refused, since the folder holds work that is neither landed
  // nor shelved. The commits an earlier run kept on story/<key> (task-shelve)
  // come back first: by a fast-forward when nothing landed since, else by a
  // cherry-pick of each onto what landed. When that conflicts, the pick is
  // undone, the folder is clean at the landed commit again, and the task is
  // open all the same, with conflict true and the files: its commits stay on
  // story/<key> for the implementer to bring over. The marker says that the
  // commits were being brought back, so that a repeat after a try that was
  // cut off in the middle puts the folder back and does it again, and holds
  // the answer before the record is written, so that a repeat that finds the
  // record answers as the first try would have.
  'task-open': (b, p, { marker, mark }) => missing(p, 'key') || (() => {
    const dir = workOf(b)
    if (!fs.existsSync(dir)) {
      tryRun('git', ['-C', b.root, 'worktree', 'prune'])
      fs.mkdirSync(b.storiesDir, { recursive: true })
      b.git(['worktree', 'add', '-q', dir, b.branch])
    }
    const not = noWork(b)
    if (not) return not
    const record = readJson(taskPathOf(b))
    if (record && record.key === p.key) return (marker && marker.opened) || { dir, base: record.base, restored: false }
    const landed = landedOf(b)
    if (marker && marker.restoring) {
      tryRun('git', ['-C', dir, 'cherry-pick', '--abort'])
      workAt(b, landed)
    }
    const files = changedFiles(dir)
    const at = revOf(dir, 'HEAD')
    const why = headRef(dir) !== `refs/heads/${b.branch}` ? `has ${checkedOut(dir)} checked out, not ${b.branch}` : files.length ? `has ${uncommitted(files)}` : at !== landed ? `is at ${short(at)}, not at ${short(landed)}, the landed commit of ${b.branch}` : null
    if (why) return { ok: false, error: `${dir} ${why}, so ${p.key} cannot start in it${record ? `: the task ${record.key} is open there, and ends with task-land or task-shelve` : ''}` }
    // What has landed is pinned before a commit of the task moves the tip.
    if (!revOf(b.root, landedRefOf(b))) b.git(['update-ref', landedRefOf(b), landed, ''])
    const story = `story/${p.key}`
    const from = revOf(b.root, baseRefOf(p.key))
    let opened = { dir, base: landed, restored: false }
    if (from && hasBranch(b.root, story)) {
      mark({ restoring: true })
      try {
        // As long as the lane's rebase may take: each commit is made again.
        b.git(['-C', dir, ...(from === landed ? ['merge', '-q', '--ff-only', `refs/heads/${story}`] : ['cherry-pick', `${from}..refs/heads/${story}`])], { timeout: rebaseMs() })
        opened.restored = true
      } catch (e) {
        const unmerged = (tryRun('git', ['-C', dir, '-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--diff-filter=U']) || '').split('\0').filter(Boolean)
        tryRun('git', ['-C', dir, 'cherry-pick', '--abort'])
        workAt(b, landed)
        if (!unmerged.length) return { ok: false, error: `the commits of ${story} could not be brought back onto ${b.branch}: ${failure(e)}` }
        opened = { ...opened, conflict: true, files: unmerged.slice(0, LISTED), count: unmerged.length }
      }
    }
    mark({ opened })
    writeJson(taskPathOf(b), { key: p.key, base: landed })
    return opened
  })(),

  // Whether the delivery folder holds work of the task that can be judged:
  // ready, with the commit to judge and land, or the first of what stops
  // it, as an outcome with a reason for the task's next try. dirty: what was
  // left half done, a rebase or a cherry-pick in progress, an index.lock or
  // uncommitted changes, none of which would land. wrong_branch: another
  // branch checked out, or a detached HEAD with commits that are not on
  // deliver/<slug>, which would not land either. rewound: a HEAD that does
  // not come after the commit the task started from, or after the landed
  // commit: a landed commit was amended or reset away, and what lands must
  // hold everything that landed before. empty: no commit since the task
  // started. It writes in one case: a clean folder with a detached HEAD at a
  // commit of deliver/<slug>, as work-base leaves it, goes back on the
  // branch, and is judged there.
  'task-ready': (b, p) => missing(p, 'key') || noWork(b) || (() => {
    const dir = workOf(b)
    const ref = `refs/heads/${b.branch}`
    const record = readJson(taskPathOf(b))
    if (!record || record.key !== p.key) return { ok: false, error: `${p.key} is not the task open in ${dir}${record ? `, ${record.key} is` : ''}: task-open opens it` }
    const outcome = (name, fields) => ({ key: p.key, outcome: name, ...fields })
    const dirty = changedFiles(dir)
    const left = { files: dirty.slice(0, LISTED), count: dirty.length }
    const rebasing = rebasingIn(dir)
    if (rebasing !== null) return outcome('dirty', { ...left, reason: `a rebase${rebasing ? ` of ${rebasing.replace(/^refs\/heads\//, '')}` : ''} is in progress in ${dir}: finish it or abort it, and commit the task's work on ${b.branch}` })
    if (pickingIn(dir)) return outcome('dirty', { ...left, reason: `a cherry-pick is in progress in ${dir}: finish it or abort it, and commit the task's work on ${b.branch}` })
    const lock = indexLockIn(dir)
    if (lock) return outcome('dirty', { ...left, reason: `${dir} has ${lock}, which a git command that was stopped left, and every git command there that writes fails on it: remove it once no git command runs there` })
    if (dirty.length) return outcome('dirty', { ...left, reason: `${dir} has uncommitted changes in ${dirty.length} file${dirty.length === 1 ? '' : 's'}, which would not land: commit or discard them` })
    const head = headRef(dir)
    if (head !== ref) {
      const commits = (tryRun('git', ['-C', dir, 'log', '--format=%h %s', `${ref}..HEAD`]) || '').split('\n').filter(Boolean)
      if (head || commits.length) {
        const lost = commits.length ? `, so its ${commits.length} commit${commits.length === 1 ? '' : 's'} not on ${b.branch} would be lost (${commits.slice(0, 3).join('; ')}${commits.length > 3 ? '; and more' : ''})` : ''
        return outcome('wrong_branch', { head: head ? head.replace(/^refs\/heads\//, '') : null, commits: commits.slice(0, LISTED), reason: `${dir} has ${checkedOut(dir)} checked out, not ${b.branch}: only ${b.branch} lands${lost}. Commit on ${b.branch}` })
      }
      b.git(['-C', dir, 'checkout', '-q', b.branch])
    }
    const at = revOf(dir, 'HEAD')
    const landed = landedOf(b)
    const past = !isAncestorIn(b.root, record.base, at) ? `${short(record.base)}, the commit the task started from` : !isAncestorIn(b.root, landed, at) ? `${short(landed)}, the landed commit` : null
    if (past) return outcome('rewound', { reason: `${b.branch} is at ${short(at)} in ${dir}, which does not come after ${past}: a commit that had landed was amended or reset away. Put the task's commits on top of ${short(landed)}, and leave that commit and those before it as they are` })
    if (at === record.base) return outcome('empty', { reason: `${b.branch} is at ${short(at)} in ${dir}, the commit the task started from: the task has no commit` })
    return outcome('ready', { head: at })
  })(),

  // For running a check once more on the code without the task: work-base
  // detaches the delivery folder at the landed commit, and work-back puts it
  // on deliver/<slug> again. work-base refuses uncommitted changes, which a
  // checkout could lose or carry along. So what work-back finds uncommitted
  // in a detached folder is what the check left there, not the task's: it is
  // thrown away first, since a file the check wrote can stop the checkout,
  // and work-clean acts only on the branch. A folder that is on the branch
  // already stays as it is.
  'work-base': (b) => noWork(b) || (() => {
    const dir = workOf(b)
    const files = changedFiles(dir)
    if (files.length) return { ok: false, error: `${dir} has ${uncommitted(files)}, which a checkout of the landed commit would lose or carry along` }
    const base = landedOf(b)
    b.git(['-C', dir, 'checkout', '-q', '--detach', base])
    return { base }
  })(),
  'work-back': (b) => noWork(b) || (() => {
    const dir = workOf(b)
    if (!headRef(dir)) cleanTree(b, dir)
    b.git(['-C', dir, 'checkout', '-q', b.branch])
    return { head: revOf(dir, 'HEAD') }
  })(),

  // Puts deliver/<slug> in the delivery folder at a commit, and throws away
  // what is uncommitted there (reset --hard and clean -fd, never -x), and
  // says what: the task as it was judged, without what a check or an agent
  // left or committed after. Only on the branch, and never to a commit that
  // does not descend from the landed one: that would take landed commits off
  // the branch.
  'work-clean': (b, p) => missing(p, 'to') || noWork(b) || (() => {
    const dir = workOf(b)
    if (headRef(dir) !== `refs/heads/${b.branch}`) return { ok: false, error: `${dir} has ${checkedOut(dir)} checked out, not ${b.branch}, so nothing is reset there` }
    const landed = landedOf(b)
    if (!isAncestorIn(b.root, landed, p.to)) return { ok: false, error: `${p.to} does not descend from ${short(landed)}, the landed commit of ${b.branch}` }
    const files = changedFiles(dir)
    const commits = Number(b.git(['-C', dir, 'rev-list', '--count', `${p.to}..HEAD`]).trim())
    workAt(b, p.to)
    return { discarded: files.slice(0, LISTED), count: files.length, commits }
  })(),

  // Lands the task: refs/omni/landed/<slug> moves to head, the commit that
  // was judged, by a compare-and-swap from what had landed, and the task is
  // done on the board as lane-land does it. Refused (landed false) unless the
  // delivery folder is on deliver/<slug> with nothing uncommitted and its
  // HEAD is head, so that what lands is what was judged, and head descends
  // from the landed commit. The marker keeps the base before the ref moves:
  // a repeat after a try that was cut off finds the ref at head already, and
  // only writes what the first try did not. The commits a shelving kept on
  // story/<key> have landed with it, so that branch and its base ref go.
  'task-land': (b, p, { marker, mark }) => missing(p, 'key', 'head') || noWork(b) || (() => {
    const dir = workOf(b)
    const refused = (reason) => ({ landed: false, reason })
    if (headRef(dir) !== `refs/heads/${b.branch}`) return refused(`the delivery worktree has ${checkedOut(dir)} checked out, not ${b.branch}`)
    const files = changedFiles(dir)
    if (files.length) return refused(`the delivery worktree has ${uncommitted(files)}: what lands must be what was checked, so work-clean it and check it again`)
    const at = revOf(dir, 'HEAD')
    if (at !== p.head) return refused(`the delivery worktree is at ${short(at)}, not at ${short(p.head)}, the commit that was checked`)
    const landed = landedOf(b)
    if (!isAncestorIn(b.root, landed, p.head)) return refused(`${short(p.head)} does not descend from ${short(landed)}, the landed commit of ${b.branch}`)
    const base = landed === p.head ? (marker && marker.base) || landed : landed
    if (landed !== p.head) {
      mark({ base })
      b.git(['update-ref', landedRefOf(b), p.head, revOf(b.root, landedRefOf(b))])
    }
    const landing = recordLanding(b, p.key, base, p.head)
    if (landing.ok === false) return landing
    tryRun('git', ['-C', b.root, 'branch', '-D', `story/${p.key}`])
    tryRun('git', ['-C', b.root, 'update-ref', '-d', baseRefOf(p.key)])
    fs.rmSync(taskPathOf(b), { force: true })
    return { landed: true, base, final: p.head }
  })(),

  // Takes an unfinished task's work off deliver/<slug>, for every way a task
  // ends without landing: its commits go on story/<key>, with the commit they
  // were made on in refs/omni/base/<key>, for task-open to bring back, and
  // only then the folder goes back to that commit, on the branch and clean.
  // What was uncommitted is thrown away, as park throws it away. The commits
  // are those of the folder's HEAD, or of the branch where HEAD has none, as
  // in a folder work-base left detached. What would stop the reset goes
  // first: an index.lock a stopped command left, a rebase in progress, whose
  // abort gives the task's commits back, and a cherry-pick in progress,
  // which keeps what it picked. Safe to repeat: after the reset neither HEAD
  // nor the branch is past the base, so story/<key> stays where the first
  // try put it, and shelved counts what it keeps. A key that is not the task
  // open in the folder has nothing to shelve.
  'task-shelve': (b, p) => missing(p, 'key') || (() => {
    const dir = workOf(b)
    const story = `story/${p.key}`
    const kept = () => {
      const from = revOf(b.root, baseRefOf(p.key))
      return from && hasBranch(b.root, story) ? Number(b.git(['rev-list', '--count', `${from}..refs/heads/${story}`]).trim()) : 0
    }
    const record = readJson(taskPathOf(b))
    if (!record || record.key !== p.key) return { shelved: kept(), discarded: [], count: 0, nothing: true, reason: record ? `the task open in ${dir} is ${record.key}, not ${p.key}` : `no task is open in ${dir}` }
    const not = noWork(b)
    if (not) return not
    const lock = indexLockIn(dir)
    if (lock) fs.rmSync(lock, { force: true })
    tryRun('git', ['-C', dir, 'rebase', '--abort'])
    tryRun('git', ['-C', dir, 'cherry-pick', '--quit'])
    const files = changedFiles(dir)
    const keep = [revOf(dir, 'HEAD'), tipOf(b)].find((c) => c !== record.base && isAncestorIn(b.root, record.base, c))
    if (keep) {
      b.git(['branch', '-f', story, keep])
      b.git(['update-ref', baseRefOf(p.key), record.base])
    }
    if (headRef(dir) !== `refs/heads/${b.branch}`) b.git(['-C', dir, 'checkout', '-q', '-f', b.branch])
    workAt(b, record.base)
    fs.rmSync(taskPathOf(b), { force: true })
    return { shelved: kept(), discarded: files.slice(0, LISTED), count: files.length }
  })(),

  // Whether the track's tests are due, written once at its end: when no task
  // of the track is open (each is done or cancelled), or with now, and
  // deliver/<slug> moved since they last landed, which tests-land records in
  // refs/omni/tests/<slug>. from: the commit they were written up to, else
  // the merge-base of the base branch and the tip, else null; done: the
  // keys of the done tasks; open: the keys of the others. The base branch is
  // the one the start found checked out in the step's repository, as
  // run.json keeps it; a run started before run.json kept it takes the one
  // checked out now.
  'tests-due': (b, p, { info }) => {
    const tip = tipOf(b)
    const stories = b.listStories()
    const done = stories.filter((s) => s.status === 'done').map((s) => s.key)
    const open = stories.filter((s) => s.status !== 'done' && s.status !== 'cancelled').map((s) => s.key)
    const last = (tryRun('git', ['-C', b.root, 'rev-parse', '--verify', '--quiet', testsRefOf(b)]) || '').trim()
    const stored = b.foreign ? ((info.units || {})[b.track] || {}).base : info.base
    const base = stored === undefined ? baseOf(b.root) : stored
    const from = last && isAncestorIn(b.root, last, tip) ? last : base ? (tryRun('git', ['-C', b.root, 'merge-base', base, tip]) || '').trim() || null : null
    const why = from === tip ? `the track's tests are up to date at ${short(tip)}` : open.length && p.now !== true ? `${open.length} task${open.length === 1 ? '' : 's'} of the track ${open.length === 1 ? 'is' : 'are'} open` : done.length === 0 ? 'no task of the track is done' : null
    return { due: why === null, from, tip, done: done.slice(0, 200), open: open.slice(0, LISTED), why }
  },

  // The commits the track's test author made in the lane worktree land on
  // deliver/<slug> by the compare-and-swap from base, and
  // refs/omni/tests/<slug> moves to them. Refused when the lane has a branch
  // checked out, has uncommitted changes, or does not descend from base. With
  // no commit (the lane at base), nothing lands, and the ref moves to base:
  // the track's tests are up to date there.
  'tests-land': (b, p, { marker, mark }) => missing(p, 'base') || (() => {
    const refused = (reason) => ({ landed: false, reason })
    let final = marker && marker.swapped
    if (!final) {
      if (headRef(b.lane)) return refused(`the lane worktree has ${headRef(b.lane).replace(/^refs\/heads\//, '')} checked out, not a detached HEAD`)
      const dirty = changedFiles(b.lane)
      if (dirty.length) return refused(`the lane worktree has uncommitted changes in ${dirty.length} file${dirty.length === 1 ? '' : 's'} (${dirty.slice(0, 5).join(', ')}${dirty.length > 5 ? ', and more' : ''})`)
      final = b.git(['-C', b.lane, 'rev-parse', 'HEAD']).trim()
      if (final === p.base) {
        b.git(['update-ref', testsRefOf(b), p.base])
        return { landed: false, nothing: true, base: p.base }
      }
      if (!isAncestorIn(b.root, p.base, final)) return refused(`the lane's HEAD ${short(final)} does not descend from the base ${short(p.base)}`)
      try {
        b.git(['update-ref', `refs/heads/${b.branch}`, final, p.base])
      } catch (e) {
        const tip = tipOf(b)
        if (tip !== p.base) return refused(`${b.branch} moved to ${short(tip)} since the base ${short(p.base)}`)
        throw e
      }
      mark({ swapped: final })
    }
    b.git(['update-ref', testsRefOf(b), final])
    if (b.foreign) tipAt(b, final)
    updateRun(b.runRoot, b.runId, (info) => ({ ...info, landed: [...(info.landed || []).filter((l) => l.final !== final), { key: TRACK_TESTS, base: p.base, final, tests: true, ...(b.foreign ? { root: b.root } : {}) }] }))
    const files = b.git(['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', p.base, final]).split('\0').filter(Boolean)
    return { landed: true, base: p.base, final, files: files.length }
  })(),

  // Posts the run's report on its thread, from a body file, after stopping
  // the run's jobs that still run and pushing for the pull request
  // (pullRequest), and gives the lock up. The marker keeps what the push and
  // the pull request gave, so that a repeat does neither again. The report is also
  // kept at .omni/runs/<run>/report.md, which is all there is of it when the
  // post fails: the run ends and gives its lock up all the same, as
  // omni-deliver.js does, and a repeat of this finish goes on without the
  // lock, to post it then. A repeat posts only when the first try did not:
  // its marker says so, or the Run thread holds the report already, as after
  // a try that was cut off right after its post. A run with foreign units
  // pushes and opens a pull request in each repository of its own as well,
  // each titled with the start track and with the report as its text, the
  // report's second line lists them all, and the lock of every repository is
  // given up; the Run thread gets one report.
  finish: (b, p, { info, marker, mark }) => {
    if (!p.report || typeof p.report !== 'object' || Array.isArray(p.report)) return { ok: false, error: 'the payload needs report: {outcomes, council}' }
    const others = foreignRepos(b, info)
    try {
      const stopped = stopJobs(runningJobs(b.runRoot, [b.runId])).map(({ job }) => job.id)
      const body = reportText(b, info, p.report)
      // The pull requests first, so that the report on the Run thread names
      // them; a repeat goes on with what the first try did.
      let pull = marker && marker.pull
      if (!pull) {
        pull = pullRequest(b, info.tip, info.base, body, info.track)
        mark({ pull })
      }
      const pulls = { ...(marker && marker.pulls) }
      for (const o of others) {
        if (pulls[o.root]) continue
        pulls[o.root] = pullRequest(o.board, o.tip, o.base, body, info.track)
        mark({ pulls: { ...pulls } })
      }
      const all = [{ board: b, pull }, ...others.map((o) => ({ board: o.board, pull: pulls[o.root] }))]
      const [title, ...rest] = body.split('\n')
      const text = [title, others.length ? prsLine(all) : prLine(b, pull), ...rest].join('\n')
      const prs = others.length ? { prs: all.map(({ board, pull: one }) => ({ root: board.root, ...one })) } : {}
      const report = path.join(runDirOf(b.runRoot, b.runId), 'report.md')
      fs.writeFileSync(report, text)
      const summary = `Report of ${b.runId}`
      if (!(marker && (marker.posted || (readThread(b, info.thread).posts || []).some((post) => post.summary === summary)))) {
        try {
          b.post(info.thread, summary, text)
        } catch (e) {
          return { ok: false, thread: info.thread || null, posted: false, report, stopped, ...pull, ...prs, error: `the report could not be posted: ${failure(e)}`, retry: retryable(e) }
        }
        mark({ posted: true })
      }
      return { thread: info.thread, posted: true, report, stopped, ...pull, ...prs }
    } finally {
      // Marked first, so that a repeat that finds no lock knows this finish
      // gave it up.
      mark({ released: true })
      dropLock(b.root, b.runId)
      for (const o of others) dropLock(o.root, b.runId)
    }
  },
}
// The steps whose bodies are recorded under their opId, so that a repeat does
// not write twice. The others only read, or wait: a repeat runs them again.
const WRITES = new Set(['claim', 'rework', 'release', 'move', 'block', 'unblock', 'finding', 'decision', 'obligations', 'files', 'thread-open', 'question-ask', 'park', 'unblock-pass', 'retry-pass', 'worktree', 'clarity-record', 'checks-set', 'job-start', 'job-kill', 'lane-prepare', 'lane-clean', 'lane-base', 'lane-reset', 'lane-candidate', 'lane-land', 'task-open', 'task-ready', 'work-base', 'work-back', 'work-clean', 'task-land', 'task-shelve', 'tests-land', 'design-export', 'setup-check', 'setup-land', 'repo-open', 'finish'])

// ---- start: the lock, reconcile, the deliver branch, the checks ------------
// A start repeated by a retried courier comes within minutes of the first.
// The same op from the same session later is a new run the human started.
const REPLAY_MS = 5 * 60000
const start = (flags) => {
  const { op: opId, track } = flags
  const force = flags.force === true
  const received = fnv1a(JSON.stringify({ opId, track, force }))
  // Flags that do not hash to --hash came wrong from the courier.
  if (!opId || !track || !flags.hash) return { ok: false, received, error: 'start needs --op <opId>, --track <name> and --hash <fnv1a of {opId, track, force}>', retry: true }
  if (flags.hash !== received) return { ok: false, received, error: `the flags hash to ${received}, not ${flags.hash}: run the command again exactly`, retry: true }
  const now = new Date()
  const runId = `run-${stamp(now)}-${process.pid}`
  // The root is the top folder of the checkout the current folder is in, or
  // the current folder where it is in none. The board decides the mode: a
  // task "Set up the project" that is not done makes a setup run, which
  // touches no git. Every refusal comes before the lock, so it leaves
  // nothing behind.
  const here = process.cwd()
  const top = (tryRun('git', ['rev-parse', '--show-toplevel']) || '').trim() || null
  let root = top || here
  let setupTask
  let listed
  try {
    listed = boardOf(root, runId, track).listStories()
    setupTask = setupTaskOf(listed)
  } catch (e) {
    return { ok: false, received, error: `the track's tasks could not be listed: ${failure(e)}`, retry: retryable(e) }
  }
  // A setup run in a folder that lies inside another checkout works in the
  // folder linked to the project, which has no repository of its own yet.
  if (setupTask && top) {
    let matched = null
    try { matched = JSON.parse(tryRun('omni', ['link', '--json'], { cwd: here, env: identityOf(runId) })).matched } catch {}
    if (typeof matched === 'string' && matched && real(matched).startsWith(`${real(top)}${path.sep}`)) {
      if (real(here) !== real(matched)) return { ok: false, received, error: `start the build from ${matched}, the folder linked to the project`, retry: false }
      root = here
    }
  }
  if (!setupTask && !hasRepo(root)) return { ok: false, received, error: `${root} has no git repository, and the track has no task "Set up the project" to make one: split the track with omni-stories first`, retry: false }
  const session = sessionPid()
  const lockPath = lockPathOf(root)
  const log = []
  // The lock is read and taken in one step: of two starts at once, one waits
  // for the other and then finds its lock.
  const taken = withLock(lockPath, () => {
    let raw = null
    try { raw = fs.readFileSync(lockPath, 'utf8') } catch {}
    const held = raw === null ? null : readJson(lockPath)
    if (raw !== null && !held) log.push('The lock file could not be read; taking it over')
    if (held) {
      // The same start again, from this session, soon after and before its
      // run made any call: its courier failed after the helper ran. Its
      // record answers while its run holds the lock, a forced start's too:
      // the retry of a start with force would take over the lock of the run
      // its first try started.
      const retried = session !== null && held.pid === session && held.op === opId && held.track === track && held.heartbeat === held.started && Date.now() - Date.parse(held.started) < REPLAY_MS
      const recorded = retried ? recordedOp(root, held.run, 'start', opId) : null
      if (recorded && recorded.received === received) return { replay: recorded }
      const stale = retried ? 'its start, from this session, ended before it finished' : staleness(held)
      if (!stale && !force) return { refused: `the tree is held by run ${held.run} for track ${held.track}, last heard from at ${held.heartbeat || held.started}; start with force if that run is dead` }
      log.push(`Took over the lock of run ${held.run} for track ${held.track}: ${stale || 'start with force'}`)
    }
    writeJson(lockPath, { run: runId, track, pid: session, op: opId, started: now.toISOString(), heartbeat: now.toISOString() })
    return {}
  })
  if (taken.replay) return taken.replay
  if (taken.refused) return { ok: false, received, error: taken.refused, retry: false }
  let body
  // What startRun hands back besides its body: the repositories whose lock
  // it took, and the units as run.json keeps them.
  const ctx = { listed, track, force, session, opId, now, locked: [], units: null }
  try {
    body = startRun(boardOf(root, runId, track), log, setupTask, ctx)
  } catch (e) {
    body = { ok: false, error: failure(e), retry: retryable(e) }
  }
  // A start that stops gives the locks up, and says what it did before.
  if (body.ok === false) {
    dropLock(root, runId)
    for (const other of ctx.locked) dropLock(other, runId)
    return { ok: false, received, error: body.error, retry: body.retry === true, log }
  }
  body = { ok: true, received, ...body }
  fs.mkdirSync(path.join(runDirOf(root, runId), 'in'), { recursive: true })
  writeJson(runPathOf(root, runId), { run: runId, track, root, thread: body.thread, started: now.toISOString(), tip: body.tip, base: body.base, checks: body.checks, how: body.how, landed: [], ...(ctx.units ? { slug: slugOf(track), units: ctx.units } : {}) })
  recordOp(root, runId, 'start', opId, body)
  return body
}

// Everything that can stop the run comes before anything that changes the
// board or the branch. A setup run does nothing with git in the run root:
// repo-open does it once the setup task has landed.
const startRun = (b, log, setupTask = null, ctx = {}) => {
  const { root } = b
  const repo = setupTask ? null : repoPlan(b)
  if (repo && repo.ok === false) return repo
  // The foreign units, and in each repository of their own what the start
  // repository gets: the lock, the stories folder, the plan of its
  // deliver/<slug> and its checks, and a tip worktree that can be made. A
  // unit in the run root's repository shares its branch, lane and checks.
  let units
  try {
    units = unitsOf(b, ctx.listed || b.listStories())
  } catch (e) {
    if (e.refused) return { ok: false, error: e.message, retry: false }
    throw e
  }
  const repos = []
  for (const unit of units) {
    if (real(unit.root) === real(root)) continue
    let repoOf = repos.find((r) => real(r.root) === real(unit.root))
    if (!repoOf) {
      const board = unitBoard(b, unit)
      const held = lockRepo(board, ctx, log)
      if (held) return { ok: false, error: held, retry: false }
      const unwritable = probeStories(board)
      if (unwritable) return unwritable
      const plan = repoPlan(board)
      if (plan.ok === false) return { ...plan, error: `${board.root}: ${plan.error}` }
      if (fs.existsSync(board.tipDir) && (!isWorktree(board.root, board.tipDir) || !ownTree(board.tipDir))) return { ok: false, error: `${board.tipDir} is not a worktree of ${board.root}, so it cannot be the tip worktree; move it away` }
      repoOf = { root: unit.root, board, plan, units: [] }
      repos.push(repoOf)
    }
    repoOf.units.push(unit)
  }
  // Whether a track has a behaviour tree, which decides where a question for
  // the human about one of its tasks goes: the start track's, and below each
  // unit's own, since another part's track often has none. A list that fails
  // counts as no tree, with the error in the log.
  const treeOf = (board) => {
    try {
      const listed = JSON.parse(board.omni(['behaviour', 'list', '--json']))
      return Array.isArray(listed && listed.nodes) && listed.nodes.length > 0
    } catch (e) {
      log.push(`The behaviour tree${board === b ? '' : ` of the track ${board.track}`} could not be listed, so ${board === b ? '' : 'its '}questions go to threads: ${failure(e)}`)
      return false
    }
  }
  const tree = treeOf(b)
  // The track's how, which a landed task's docs agent writes back to: the
  // IDs of its docs Operations (pillar architecture) and Tables (pillar db),
  // or null. A list that fails counts as neither, with the error in the log.
  const how = { operations: null, tables: null }
  // The track's test rig, which omni-proof writes: its ID, or null.
  let rig = null
  try {
    const docs = JSON.parse(b.omni(['doc', 'list', '--json'])).docs || []
    const idOf = (title, pillar) => (docs.find((d) => d.title === title && d.pillar === pillar) || {}).id || null
    how.operations = idOf('Operations', 'architecture')
    how.tables = idOf('Tables', 'db')
    rig = idOf('Test rig', 'architecture')
  } catch (e) {
    log.push(`The docs could not be listed, so no task writes back to Operations and Tables: ${failure(e)}`)
  }
  const unwritable = probeStories(b)
  if (unwritable) return unwritable

  // The run's thread, named as omni-deliver.js names it: finish posts the
  // report there.
  const thread = b.omni(['thread', 'create', `Run ${b.runId}`]).trim()
  let tip = null
  try {
    if (repo) tip = branchAt(b, repo, log)
    for (const r of repos) r.tip = branchAt(r.board, r.plan, log)
  } catch (e) {
    if (e.refused) return { ok: false, error: e.message, retry: false }
    throw e
  }

  // The jobs of earlier runs that still run, such as a check in the lane
  // worktree: their supervisors are detached, so a workflow that stopped left
  // them going. This run holds the lock, so those runs are over.
  for (const { run, job } of stopJobs(runningJobs(root, runsIn(root)))) log.push(`Stopped the job ${job.id} of run ${run}, which had ended`)

  if (repo) laneAtStart(b, tip)
  for (const r of repos) {
    laneAtStart(r.board, r.tip)
    tipAt(r.board, r.tip)
  }

  // A story another run holds is released: this run holds the lock, so no
  // other run of this checkout is alive. A working story nobody holds (a claim
  // whose run died before it could be released) is released as well: no run
  // can move or claim it otherwise. So are the foreign units' tasks the run
  // builds, each with its track.
  const released = []
  const releasable = (story) => !(story.holder ? story.holder.run === b.runId : !WORKING.includes(story.status))
  for (const story of b.listStories()) {
    if (!releasable(story)) continue
    released.push({ key: story.key, status: b.write('release', story.key).status })
  }
  for (const unit of units) {
    const board = unitBoard(b, unit)
    for (const story of board.listStories().filter(needed(unit))) {
      if (releasable(story)) released.push({ key: story.key, track: unit.track, status: board.write('release', story.key).status })
    }
  }
  // The track's stories as keys and counts: the script lists them itself
  // when it needs more.
  const stories = b.listStories()
  // The units for the script, and for run.json, by track.
  const unitBody = units.map((unit) => {
    const r = repos.find((x) => real(x.root) === real(unit.root))
    const board = r ? r.board : b
    // A unit in the run root's repository shares its lane and branch, which a setup run has not made yet.
    const shared = !r && !repo
    return { track: unit.track, part: unit.part, root: unit.root, laneDir: shared ? null : board.lane, branch: shared ? null : board.branch, checks: r ? r.plan.checks : repo ? repo.checks : checksOf({}), tip: r ? r.tip : tip, tipDir: r ? board.tipDir : null, tree: treeOf(unitBoard(b, unit)) }
  })
  if (units.length) ctx.units = Object.fromEntries(units.map((unit, i) => [unit.track, { part: unit.part, root: unit.root, partDir: unit.partDir, needs: unit.needs, checks: unitBody[i].checks, tip: unitBody[i].tip, base: baseOf(unit.root) }]))
  const counts = {}
  for (const s of stories) counts[s.status] = (counts[s.status] || 0) + 1
  return {
    run: b.runId,
    root,
    branch: repo ? b.branch : null,
    tip,
    lane: repo ? b.lane : null,
    thread,
    tree,
    how,
    rig,
    checks: repo ? repo.checks : checksOf({}),
    base: baseOf(root),
    setupTask,
    stories: { keys: stories.map((s) => s.key), counts, blocked: stories.filter((s) => s.blocked).length },
    released,
    log,
    setup: setupDocOf(b),
    ...(units.length ? { units: unitBody } : {}),
  }
}

// The stories folder lies beside the checkout, where a session's sandbox
// lets nothing write unless the human added it: found at the start, not at
// the first worktree. null when it can be written.
const probeStories = (b) => {
  try {
    fs.mkdirSync(b.storiesDir, { recursive: true })
    const probe = path.join(b.storiesDir, `.omni-write-${process.pid}`)
    fs.writeFileSync(probe, '')
    fs.rmSync(probe, { force: true })
    return null
  } catch (e) {
    return { ok: false, error: `${b.storiesDir} cannot be written (${e.code || e.message}): add ${b.storiesDir} to this session's working directories, then start again` }
  }
}
// The lock of a foreign unit's repository, under the run's id, as the run
// root's: refused while a run that is alive holds it, unless the start has
// force; a stale lock is taken over, and the log says so. null once taken.
const lockRepo = (board, ctx, log) => withLock(lockPathOf(board.root), () => {
  const held = readJson(lockPathOf(board.root))
  if (held && held.run !== board.runId) {
    const stale = staleness(held)
    if (!stale && !ctx.force) return `${board.root} is held by run ${held.run} for track ${held.track}, last heard from at ${held.heartbeat || held.started}; start with force if that run is dead`
    log.push(`Took over the lock of ${board.root} from run ${held.run} for track ${held.track}: ${stale || 'start with force'}`)
  }
  const at = (ctx.now || new Date()).toISOString()
  writeJson(lockPathOf(board.root), { run: board.runId, track: ctx.track || null, pid: ctx.session ?? null, op: ctx.opId || null, started: at, heartbeat: at })
  if (ctx.locked) ctx.locked.push(board.root)
  return null
})

// ---- the repository: the deliver branch, the checks, the lane --------------
// The track's task that sets the project up, by its title in any case,
// while it is not done or cancelled; else null.
const setupTaskOf = (stories) => (stories.find((s) => String(s.title || '').trim().toLowerCase() === 'set up the project' && s.status !== 'done' && s.status !== 'cancelled') || {}).key || null
// A folder has a repository when it is itself the top folder of one with a
// commit.
const hasRepo = (dir) => ownTree(dir) && tryRun('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', 'HEAD']) !== null
// The branch checked out in the root, or null where the root is not itself
// the top folder of a repository or has a detached HEAD.
const baseOf = (root) => (ownTree(root) ? (tryRun('git', ['-C', root, 'symbolic-ref', '-q', '--short', 'HEAD']) || '').trim() || null : null)
// The six checks as omni checks gives them, an empty string for each it
// lacks, under those checks-set gave the run.
const checksOf = (fresh, set = {}) => ({ ...Object.fromEntries(CHECKS.map((name) => [name, String((fresh && fresh[name]) || '')])), ...set })

// .omni/, which holds the lock, the runs and the clarity cache, is never
// committed: added to .git/info/exclude when git does not ignore it.
const excludeOmni = (b) => {
  if (tryRun('git', ['-C', b.root, 'check-ignore', '-q', '.omni/']) !== null) return
  const exclude = path.resolve(b.root, b.git(['rev-parse', '--git-path', 'info/exclude']).trim())
  let text = ''
  try { text = fs.readFileSync(exclude, 'utf8') } catch {}
  fs.mkdirSync(path.dirname(exclude), { recursive: true })
  fs.writeFileSync(exclude, `${text}${text && !text.endsWith('\n') ? '\n' : ''}.omni/\n`)
}
// The app-level doc (on no track, feature or part) of pillar architecture
// titled Setup, in any letter case: the first omni doc list gives, or null
// when none is, or the list fails.
const setupDocOf = (b) => {
  try {
    const docs = JSON.parse(run('omni', ['doc', 'list', '--global', '--json'], { cwd: b.root, env: b.identity })).docs || []
    const doc = docs.find((d) => d && !d.track_id && !d.feature_id && !d.part_id && d.pillar === 'architecture' && String(d.title).toLowerCase() === 'setup')
    return doc ? doc.id : null
  } catch {
    return null
  }
}
// What the repository work needs, checked before anything changes the board
// or the branch: how deliver/<slug> moves to HEAD, and the checks.
const repoPlan = (b) => {
  const { root, git } = b
  excludeOmni(b)
  // The integration branch, checked out nowhere: stories land on it, and the
  // run never moves the checkout's own branch.
  const head = git(['rev-parse', 'HEAD']).trim()
  const was = (tryRun('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `refs/heads/${b.branch}`]) || '').trim()
  const isAncestor = (a, c) => tryRun('git', ['-C', root, 'merge-base', '--is-ancestor', a, c]) !== null
  let move = !was ? 'create' : was === head ? 'same' : isAncestor(was, head) ? 'fast-forward' : isAncestor(head, was) ? 'ahead' : 'diverged'
  // A branch whose pull request was merged at its tip starts again at HEAD.
  if (move === 'diverged' && mergedAt(b, was)) move = 'restart'
  if (move === 'diverged') return { ok: false, error: diverged(b) }
  let checks
  // Not tried again: omni checks reads the project's .omni.toml, so what
  // fails here is the project's configuration, which a repeat meets again.
  try {
    checks = JSON.parse(b.omni(['checks', '--json']))
  } catch (e) {
    return { ok: false, error: `the checks could not be read: ${failure(e)}`, retry: false }
  }
  // Pruned first: a lane folder that lost its .git file is still listed until
  // the prune, and would pass for the lane worktree. git there would work in
  // whatever repository is around the folder, and the clean below would hit
  // that one.
  tryRun('git', ['-C', root, 'worktree', 'prune'])
  if (fs.existsSync(b.lane) && (!isWorktree(root, b.lane) || !ownTree(b.lane))) return { ok: false, error: `${b.lane} is not a worktree of ${root}, so it cannot be the lane worktree; move it away` }
  return { head, was, move, checks: checksOf(checks) }
}
// deliver/<slug> moved as the plan says, and its tip. A restart that finds
// the branch moved since the plan is refused (refused set on the error).
const branchAt = (b, { head, was, move }, log) => {
  if (move === 'create') b.git(['update-ref', `refs/heads/${b.branch}`, head, ''])
  if (move === 'fast-forward') b.git(['update-ref', `refs/heads/${b.branch}`, head, was])
  if (move === 'restart') {
    try {
      b.git(['update-ref', `refs/heads/${b.branch}`, head, was])
    } catch {
      throw Object.assign(new Error(diverged(b)), { refused: true })
    }
    // The oldest tip not pushed over yet is the one the remote still has.
    const file = restartedPathOf(b.root, b.slug)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (!(readText(file) || '').trim()) fs.writeFileSync(file, `${was}\n`)
    fs.appendFileSync(replacedPathOf(b.root, b.slug), `${was}\n`)
  }
  log.push({
    create: `${b.branch} created at ${short(head)}, the checkout's HEAD`,
    same: `${b.branch} is at ${short(was)}, the checkout's HEAD`,
    'fast-forward': `${b.branch} fast-forwarded from ${short(was)} to ${short(head)}, the checkout's HEAD`,
    ahead: `${b.branch} kept at ${short(was)}, ahead of the checkout's HEAD ${short(head)}`,
    restart: `${b.branch} starts again at ${short(head)}: its pull request was merged`,
  }[move])
  return move === 'ahead' || move === 'same' ? was : head
}
const diverged = (b) => `${b.branch} and HEAD have diverged: merge first (git merge ${b.branch}), then start again`
// Whether gh lists a merged pull request of deliver/<slug> whose head was
// this tip. No when the base branch's remote is missing, gh is, or its list
// fails.
const mergedAt = (b, tip) => {
  const base = baseOf(b.root)
  const remote = (base && (tryRun('git', ['-C', b.root, 'config', `branch.${base}.remote`]) || '').trim()) || 'origin'
  if (!(tryRun('git', ['-C', b.root, 'remote']) || '').split('\n').map((l) => l.trim()).includes(remote)) return false
  try {
    const merged = JSON.parse(run('gh', ['pr', 'list', '--head', b.branch, '--state', 'merged', '--json', 'headRefOid', ...ghRepoOf(b.root, remote)], { cwd: b.root, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }))
    return Array.isArray(merged) && merged.some((pr) => pr && pr.headRefOid === tip)
  } catch {
    return false
  }
}
// The lane worktree stays from run to run, detached.
const laneAtStart = (b, tip) => {
  if (fs.existsSync(b.lane)) {
    cleanTree(b, b.lane)
  } else {
    fs.mkdirSync(b.storiesDir, { recursive: true })
    b.git(['worktree', 'add', '-q', '--detach', b.lane, tip])
  }
}

// ---- what agents wrote -----------------------------------------------------
// A role agent writes its result to the run's out folder, and a payload names
// the parts of it a step writes, by path, so that no courier copies an
// agent's text: its findings, decisions, questions or reports. The payload
// with those parts put in, or why it cannot have them: lost, with the file,
// for a file that is missing or holds other parts than the agent returned,
// which the script carries another way, and refused for a payload that names
// them wrong. One file's parts are hashed in the order they come, depth first,
// keys in their order in the payload, as the script hashes them.
const outsOf = (root, runId, payload) => {
  if (payload.outs === undefined) return { payload }
  const { outs, ...rest } = payload
  const dir = path.join(runDirOf(root, runId), 'out')
  if (!Array.isArray(outs) || outs.some((o) => !o || typeof o.file !== 'string' || typeof o.hash !== 'string' || path.dirname(path.resolve(o.file)) !== dir || !o.file.endsWith('.json'))) {
    return { refused: `outs must be [{file, hash}], each file a .json in ${dir}` }
  }
  const results = []
  for (const o of outs) {
    const text = readText(o.file)
    if (text === null) return { lost: `the agent's result file ${o.file} is missing: the agent did not write it`, file: o.file }
    try { results.push(JSON.parse(text)) } catch { return { lost: `the agent's result file ${o.file} is not JSON`, file: o.file } }
  }
  const parts = outs.map(() => [])
  let wrong = null
  const at = (value, keys) => keys.reduce((v, k) => (v !== null && typeof v === 'object' && Object.hasOwn(v, k) ? v[k] : undefined), value)
  const fill = (v) => {
    if (Array.isArray(v)) return v.map(fill)
    if (v === null || typeof v !== 'object') return v
    if (Object.hasOwn(v, '$out')) {
      if (!Number.isInteger(v.$out) || v.$out < 0 || v.$out >= outs.length || !Array.isArray(v.at)) {
        wrong = wrong || `${JSON.stringify(v)} names no part of a file in outs`
        return null
      }
      const value = at(results[v.$out], v.at)
      parts[v.$out].push(value === undefined ? null : value)
      return value
    }
    if (Object.hasOwn(v, '$join')) {
      if (!Array.isArray(v.$join)) {
        wrong = wrong || '$join needs an array of parts'
        return ''
      }
      return v.$join.map((part) => {
        if (typeof part === 'string') return part
        const value = fill(part)
        return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value)
      }).join('')
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
  }
  const filled = fill(rest)
  if (wrong) return { refused: wrong }
  for (const [i, o] of outs.entries()) {
    const hash = fnv1a(JSON.stringify(parts[i]))
    if (hash !== o.hash) return { lost: `the agent's result in ${o.file} is not what the agent returned: the parts the payload takes from it hash to ${hash}, not ${o.hash}`, file: o.file }
  }
  return { payload: filled }
}

// ---- a step of a run -------------------------------------------------------
// The courier writes the payload at <root>/.omni/runs/<runId>/in/<opId>.json,
// so the root comes from its path.
const PAYLOAD_PATH = /^(.+)\/\.omni\/runs\/([^/]+)\/in\/[^/]+\.json$/
// One step, once its payload is the script's own: the record of applied ops,
// the lock, the step, its timing. `received` is the hash the op is recorded
// under, and `fill` puts in the parts of the agents' results the payload
// names; a batch has filled its sub-steps' payloads already.
const applyStep = async (root, runId, info, name, payload, received, fill = (p) => ({ payload: p })) => {
  const step = STEPS[name]
  const refuse = (error) => ({ ok: false, received, error, retry: false })
  // A step of a foreign unit's task carries its track and runs on that
  // unit's board; one without a track, or with the start track, runs on the
  // start track's board, as in a run of one track.
  const units = foreignUnits(info)
  const routed = payload.track === undefined || payload.track === info.track ? null : units.find((u) => u.track === payload.track)
  if (payload.track !== undefined && payload.track !== info.track && !routed) return refuse(`no track ${JSON.stringify(payload.track)} in run ${runId}, which builds ${[info.track, ...units.map((u) => u.track)].join(', ')}`)
  const writes = WRITES.has(name)
  let marker = null
  if (writes) {
    if (typeof payload.opId !== 'string' || !payload.opId) return refuse(`${name} writes, so its payload needs an opId`)
    const recorded = recordedOp(root, runId, name, payload.opId)
    if (recorded && recorded.received !== received) return refuse(`the op ${payload.opId} was applied with another payload, which hashed to ${recorded.received}; a new payload needs a new opId`)
    if (recorded && !recorded.pending) return recorded
    marker = recorded
  }
  // finish gives the lock up even when its post failed: its repeat goes on
  // without the lock, unless another run has taken it since.
  const released = name === 'finish' && marker && marker.released === true && !fs.existsSync(lockPathOf(root))
  if (!released && !holdLock(root, runId)) return refuse(`run ${runId} no longer holds the lock`)
  // Every call keeps the locks of the run's other repositories alive too; a
  // step in one whose lock another run has taken is refused.
  if (!released) {
    const others = [...new Set(units.map((u) => real(u.root)).filter((r) => r !== real(root)))]
    for (const other of others) if (!holdLock(other, runId) && routed && real(routed.root) === other) return refuse(`run ${runId} no longer holds the lock of ${other}`)
  }
  // The parts of the agents' results the payload names, before any write.
  const filled = fill(payload)
  if (filled.refused) return refuse(filled.refused)
  if (filled.lost) return { ok: false, received, error: filled.lost, retry: false, outFile: filled.file }
  payload = filled.payload
  // The marker goes down before the first write, and the body replaces it
  // once the step worked. A step that failed leaves it: the script tries a
  // failed write again with the same opId, and the repeat carries it on.
  let pending = marker || { pending: true, received }
  const mark = (fields) => {
    if (!writes) return
    pending = { ...pending, ...fields }
    recordOp(root, runId, name, payload.opId, pending)
  }
  if (writes && !marker) recordOp(root, runId, name, payload.opId, pending)
  const began = new Date()
  let body
  try {
    const board = routed ? boardOf(routed.root, runId, routed.track, { runRoot: root, slug: info.slug || slugOf(info.track) }) : boardOf(root, runId, info.track)
    body = { ok: true, received, ...(await step(board, payload, { info, marker, mark })) }
  } catch (e) {
    body = { ok: false, received, error: failure(e), retry: retryable(e) }
  }
  // A step's own refusal, of a payload or of what it found, is final.
  if (body.ok === false && typeof body.retry !== 'boolean') body.retry = false
  const ended = new Date()
  recordTiming(root, runId, {
    step: name,
    op: payload.opId,
    ...(typeof payload.key === 'string' ? { key: payload.key } : {}),
    ...(typeof payload.stage === 'string' ? { stage: payload.stage } : {}),
    started: began.toISOString(),
    ended: ended.toISOString(),
    ms: ended - began,
    ok: body.ok,
  })
  if (writes && body.ok) recordOp(root, runId, name, payload.opId, body)
  return body
}

// Several steps in one call, in order, for steps that always follow each
// other: each runs as a step of its own, under the opId <opId>.<n>, n from 1,
// with its own record, lock check and timing, so a repeat of the batch
// answers the sub-steps that were applied from the record and carries on with
// the rest. The first that fails stops the batch. Every agent's result file
// the batch names is read and checked before its first sub-step runs: a batch
// refused for a file has written nothing. A sub-step is recorded under the
// hash of its own payload as the script sent it.
const BATCH = 'batch'
const UNBATCHED = ['finish', BATCH]
const runBatch = async (root, runId, info, payload, received) => {
  const refuse = (error) => ({ ok: false, received, error, retry: false })
  if (typeof payload.opId !== 'string' || !payload.opId) return refuse('a batch needs an opId')
  const subs = payload.steps
  if (!Array.isArray(subs) || !subs.length) return refuse('a batch needs steps: [{name, fields}, ...]')
  for (const sub of subs) {
    if (!sub || typeof sub !== 'object' || typeof sub.name !== 'string' || (sub.fields !== undefined && (!sub.fields || typeof sub.fields !== 'object' || Array.isArray(sub.fields)))) return refuse('each step of a batch is {name, fields}, fields an object')
    if (UNBATCHED.includes(sub.name) || !Object.hasOwn(STEPS, sub.name)) return refuse(`no step ${sub.name} in a batch; a batch takes ${Object.keys(STEPS).filter((n) => !UNBATCHED.includes(n)).join(', ')}`)
  }
  const filled = outsOf(root, runId, payload)
  if (filled.refused) return refuse(filled.refused)
  if (filled.lost) return { ok: false, received, error: filled.lost, retry: false, outFile: filled.file }
  const results = []
  for (const [i, sub] of subs.entries()) {
    const opId = `${payload.opId}.${i + 1}`
    const body = await applyStep(root, runId, info, sub.name, { ...filled.payload.steps[i].fields, opId }, fnv1a(JSON.stringify({ ...sub.fields, opId })))
    const { ok, received: _, ...rest } = body
    if (ok !== true) return { ok: false, received, at: i, step: sub.name, error: body.error, retry: body.retry, ...(body.outFile ? { outFile: body.outFile } : {}), results }
    results.push(rest)
  }
  return { ok: true, received, results }
}

const runStep = async (flags) => {
  // What the courier ran or wrote came wrong: the same command, as the
  // script gave it, can work.
  if (flags.step !== BATCH && !Object.hasOwn(STEPS, String(flags.step))) return { ok: false, received: null, error: `no step ${flags.step}; the steps are start, ${BATCH}, ${Object.keys(STEPS).join(', ')}`, retry: true }
  if (!flags.run || !flags.payload || !flags.hash) return { ok: false, received: null, error: `${flags.step} needs --run <runId> --payload <file> --hash <fnv1a of the payload>`, retry: true }
  const file = path.resolve(flags.payload)
  const where = file.match(PAYLOAD_PATH)
  if (!where || where[2] !== flags.run) return { ok: false, received: null, error: `the payload goes in <root>/.omni/runs/${flags.run}/in/<opId>.json, not ${file}`, retry: true }
  const root = where[1]
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return { ok: false, received: null, error: `no payload at ${file}`, retry: true } }
  fs.rmSync(file, { force: true })
  if (text.endsWith('\n')) text = text.slice(0, -1)
  const received = fnv1a(text)
  // Before anything else: a payload the courier copied wrong is neither acted
  // on nor looked up.
  if (received !== flags.hash) return { ok: false, received, error: `the payload hashes to ${received}, not ${flags.hash}: write it again exactly`, retry: true }
  // The payload is the script's own from here on: what is refused now is
  // refused again.
  const refuse = (error) => ({ ok: false, received, error, retry: false })
  let payload
  try { payload = JSON.parse(text) } catch { return refuse('the payload is not JSON') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return refuse('the payload is not a JSON object')
  const info = readJson(runPathOf(root, flags.run))
  if (!info) return refuse(`no run ${flags.run} in ${root}`)
  if (flags.step === BATCH) return runBatch(root, flags.run, info, payload, received)
  return applyStep(root, flags.run, info, flags.step, payload, received, (p) => outsOf(root, flags.run, p))
}

const flagsOf = (argv) => {
  const flags = { step: argv[0] }
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--force') flags.force = true
    else if (['--run', '--payload', '--op', '--track', '--hash'].includes(argv[i])) flags[argv[i].slice(2)] = argv[++i]
    else flags.unknown = argv[i]
  }
  return flags
}

export async function main(argv = process.argv.slice(2)) {
  // A job's supervisor, which job-start spawns detached: it prints nothing,
  // and the job's files say what happened.
  if (argv[0] === SUPERVISE) return supervise(argv[1])
  const flags = flagsOf(argv)
  let body
  try {
    if (flags.unknown !== undefined) body = { ok: false, received: null, error: `unknown argument ${flags.unknown}; see the header of workflows/deliver-step.mjs`, retry: true }
    else body = flags.step === 'start' ? start(flags) : await runStep(flags)
  } catch (e) {
    body = { ok: false, received: null, error: failure(e), retry: retryable(e) }
  }
  process.stdout.write(`${JSON.stringify({ body, hash: fnv1a(JSON.stringify(body)) })}\n`)
}

// Run as a command, also through the link at ~/.claude/omni/deliver-step.mjs:
// process.argv[1] is then the link, and import.meta.url the file it points to.
const invoked = (() => { try { return fs.realpathSync(process.argv[1]) } catch { return null } })()
if (invoked === fileURLToPath(import.meta.url)) main()
