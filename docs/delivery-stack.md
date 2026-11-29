# The delivery stack

A delivery run is the `omni-deliver` workflow (`workflows/omni-deliver.js`),
which Claude Code runs with its Workflow tool. It takes a feature's stories
from the OmniState board, implements, reviews and tests them, and lands them on
the branch `deliver/<feature slug>`; the regression tests are written once for
the whole feature, at its end (`args.tests`, below), and each story's changes are written back into the feature's
`Operations` and `Tables`. It also builds the tasks on other parts' tracks
that its stories wait on, each in its part's repository (see A slice across
parts). The run ends with that branch pushed and one pull request per
repository, whose text is the report. Only the human starts it, never another
skill or workflow. Here a task is a story record on the board: the commands
(`omni story ...`), the keys and the helper's steps still say story. The
script holds the flow, but it can run no command itself: every git, omni and
gh command runs in its host helper, `workflows/deliver-step.mjs`,
which a cheap courier agent runs for each step. The helper's header describes
that protocol and every step; the script's `meta` sums up a run.

A courier call takes about ten seconds, of which the helper works a fraction
of one, so steps that always follow each other with nothing to decide in
between go in one call: the helper's `batch` step runs them in order, each as
a step of its own, recorded and timed as one, and stops at the first that
fails; a repeat of the batch carries on after those that were applied. A
story's claim comes with its context and its opening in the delivery folder
(`task-open`), an implementer's decisions with `task-ready`, the story's files
with its move to implemented, the claim for testing with `task-ready` and the
context, and `work-back` and `work-clean` with `task-land`.
A clean story takes 7 courier calls from its claim to its landing; with a
call for every step, and its tests written per story, a story took 23.

A courier copies the helper's whole answer back, and a long answer does not
come back exactly: in the first real run, the courier of a story's context
failed four times on the hash check. So no courier carries story content, and
no answer the script reads passes about 2,000 characters, whatever a story
holds:

- The helper gives the script small facts, such as a story's attempt, how many
  criteria it has and which of them are test obligations, by index, and how
  many findings it has of each kind.
- Every agent reads its story itself, with
  `OMNI_RUN=<run> OMNI_ROLE=<role> OMNI_FEATURE=<feature> omni story read <key> --json`:
  its text, criteria, decisions, findings and linked doc nodes. Its prompt
  says how to tell the findings of this attempt budget, marked
  `[attempt N]` and open, from those that used no attempt and from those
  before the human's latest answer, and it reads the nodes the story links
  with `omni doc read <doc> --node <id>`, not the whole docs, which can be
  hundreds of KB. The clarity check reads the spec, architecture and db docs
  whole.
- The workflow runs no check command of its own, so no check's output goes
  through a courier: the verifier runs the code's checks and returns each
  with its evidence, which a finding takes from the verifier's result file.
- The helper writes the report's lists of the tasks that wait, failed or were
  not started, and the questions they wait on, from the board.

A courier copies the payload it writes for the helper the same way, so no
payload carries an agent's text either: no string in one passes about 500
characters, however long a reviewer's evidence or a council member's quote.
Every role agent writes its result, the object it returns, to
`.omni/runs/<run>/out/<label>.json` as well. A payload names the parts of that
file a step writes, such as a finding's evidence or a decision's choice, with
the fnv1a of those parts as the script got them back from the agent, and the
helper reads them from the file. The script keeps the file's path on the
result itself, so a runtime that hands it a copy changes nothing.

A file that is missing, or whose parts hash otherwise, is the agent's slip,
and it cannot change once the agent has finished: the helper refuses it for
good, naming the file, and the script sends the step again with that file's
parts carried another way. Parts of 500 characters or less in all go in the
payload, as text. Longer ones come from a file that the same role writes once
more from the result. When that file is wrong too, they go in the payload cut
to 500 characters, with a note that the agent's full result could not be
carried. This holds for each council member's file on its own, and for the
report's journeys. A missing file never blocks a story, and an error about one
never counts toward the stop on a repeated error.

## Starting a run

Once per machine, `make install-agent-tools` links the workflow at
`~/.claude/workflows/omni-deliver.js`, its agent types at
`~/.claude/agents/omni-*.md`, and its helper at
`~/.claude/omni/deliver-step.mjs`, the path the workflow runs it from. The
links point into this checkout.

The agent types are not required: the runtime refuses an agent type that is
not installed, and the workflow then runs that role without it, as the default
agent with every tool, for the rest of the run. It tries each type once per
run, and the log and the report's notes say once per type: "agent type X is
not installed (make install-agent-tools); running role Y without it". Any
other error from the runtime is rethrown unchanged.

### The agent types

Every tool definition an agent has is in its starting context: a haiku
`claude -p` with every default tool starts at 44,200 tokens, and agents in
real runs started at about 65k. So each role runs as an agent type of its own,
in `workflows/agents/`, whose `tools:` lists only what the role uses, and whose
body says no more than that the prompt defines the task:

| Role | Agent type | Tools |
| --- | --- | --- |
| `courier` | `omni-courier` | Bash, Write, Read |
| `clarity`, `council`, `review`, `docs` | `omni-clarity`, `omni-council`, `omni-review`, `omni-docs` | Read, Grep, Glob, Bash, Write |
| `impl`, `implRetry` | `omni-impl` | Read, Edit, Write, Bash, Grep, Glob, Monitor, ToolSearch |
| `tests` | `omni-tests` | Read, Edit, Write, Bash, Grep, Glob, Monitor, ToolSearch |
| `verify`, `final` | `omni-verify`, `omni-final` | Read, Grep, Glob, Bash, Write, Monitor, ToolSearch, `mcp__Claude_Browser` |

Write is for the result file every role writes, and Read for the file the
Write tool refuses because it exists. Monitor goes with ToolSearch: with
ToolSearch, Monitor is a deferred tool and costs a line, without it its whole
definition. The test author reads the writing-tests skill by its path, so it
has no Skill tool, whose list of every skill is about 11k tokens.

A `tools:` entry names an MCP tool as `mcp__<server>__<tool>`, and every tool of
a server as `mcp__<server>`: `mcp__Claude_Browser` is the desktop app's
browser, preview included. A name the machine lacks is left out without an
error, so the verifier on a CLI without that browser runs without one.

`make measure-agents` prints each type's starting context: a haiku `claude -p`
with the type's tools and body, asked for one word. It spends real tokens, so
no test runs it. A tool the CLI lacks is not counted.

A run starts from a Claude Code session in the project's main checkout, or,
for a new project, in its folder (see A new project):

- The checkout's folder is linked to its OmniState project (`omni link`, or
  `OMNI_PROJECT`).
- Add the stories folder beside the checkout, `../<repo>-stories`
  (`../omnistate-stories` here), as a working directory of the session that
  runs the workflow: `claude --add-dir ../<repo>-stories`, or `/add-dir` in
  the session. The delivery worktree lives there, and the run stops at its
  start when it cannot write there.
- A project with a heavy setup per worktree, such as dependencies to install
  or a long first build, warms the delivery worktree, `<stories dir>/_deliver`,
  before its first run: the first verifier's checks there start cold
  otherwise. Make the worktree with
  `git worktree add --detach ../<repo>-stories/_deliver`, then run the setup
  and the code's checks in it once by hand. A run's start keeps that
  worktree, checks `deliver/<slug>` out in it, and its clean leaves ignored
  build caches in place.

Then ask Claude to run the workflow `omni-deliver` with the Workflow tool, with
args such as `{"feature": "Rename a project", "storyLimit": 3}`:

| Arg | Default | What it sets |
| --- | --- | --- |
| `feature` | required | the feature whose stories the run delivers |
| `implementers`, `reviewers` | none | no effect: stories are built one at a time, and the report's notes say so when either is passed |
| `storyLimit` | none | the most stories the run takes, for a first run on a feature |
| `force` | false | takes over the lock of a run the human knows is dead |
| `clarity` | true | `false` skips the clarity phase: no clarity check runs in that run, the stories go straight to delivery, and the report's notes say that clarity was skipped |
| `checks` | none | no effect: the workflow runs no check command of its own (see The checks), and the report's notes say so when it is passed |
| `models` | see below | the model of a role: `clarity`, `council`, `impl`, `implRetry`, `review`, `verify`, `tests`, `final`, `docs` or `courier` |
| `agentTypes` | `omni-<role>` | the agent type of a role (see The agent types); `implRetry` is set apart from `impl` |
| `helper` | `~/.claude/omni/deliver-step.mjs` | another path to the helper |

Every role runs on opus, except `impl`, a story's first attempt, and `docs` on
sonnet, and `courier` on haiku. A courier that miscopied its payload or
changed the helper's output tends to make the same slip again, so every try
after one runs on `courierRetry`, opus.

The run pushes once, at its end: what has landed on the feature's branch, for
its pull request (see The pull request). It merges nothing, and never moves
the checkout's branch. Outside a setup run it never changes the checkout's
files either: every task is built in the delivery worktree beside it. It
reads the checkout's HEAD at its start, and keeps its own state in `.omni/`,
which git ignores.

## What a run does

- **Start.** The helper takes the lock, sets `deliver/<slug>` and its delivery
  worktree (see Landing on deliver/<slug>) and opens the run's thread,
  `Run <run id>`. It releases the stories a dead run still holds, and puts
  the delivery worktree in order with `reset --hard` and `clean -fd`, never
  `-x`, so that ignored build caches stay warm, unless a task is in progress
  there (see A run that died). In a setup run the start does nothing with
  git (see A new project).
- **Unblock.** A blocked task whose questions are all answered gets each
  answer as a decision, its open findings resolved, and is unblocked, with a
  new round of tries (see Questions). Then each task parked after its last try is
  taken up again (see Parking).
- **Setup.** In a setup run only: the task `Set up the project`, first and
  alone, straight in the folder (see A new project).
- **Clarity.** One check for a story the run is about to take from the
  backlog, right before it is built, when its text, criteria, linked
  nodes or decisions changed since its last check. What the run itself writes
  does not count as a change, or every restart would check again most of the
  stories it touched: the story's links to the feature's `Operations` and
  `Tables` docs, into whose rows the docs agent writes each landed story, and
  the decisions by agent, which implementers, councils and clarity itself
  record. A human's decision does count, and so does any other linked node,
  such as a Spec row or a design board. With `clarity: false` no check runs
  in the run at all, and the report's notes say so. A criterion that names a
  test becomes a test obligation, which the track's test author owns and the
  verifier skips. The check names it by its number, and the helper records
  the decision with the criterion's text from the board; a number the story
  has no criterion for fails the check, and the story waits for the next
  run; the omni-stories skill writes test obligations under
  `Tests:` in the story's text instead. Once clarity has checked a story, its
  obligations are those it recorded, and nothing else: "The Test connection
  button shows Connected" is behaviour. A story clarity never checked, such
  as one implemented before it ran, is read for a test as the thing
  delivered: "A regression test covers ...", "Add a test ...", "Tests cover
  ...". The story versions that the old runner kept in `clarity.json` are not
  checks of this kind, since it recorded no test obligation. A criterion that
  asks that `Operations` and `Tables` say what the landed code does is
  recorded the same way, as the write-back (see The write-back). A minor gap
  takes its recommendation.
  The 3 blocking gaps of most impact go to the council, and the rest take
  their recommendation.
  No check runs ahead or beside the delivery: the run checks one story, waits
  for the check, its councils and its questions, and then builds that story.
  A story the check leaves waiting on a question for the human, or whose
  check returned nothing or failed, is not built in that run: the run goes on
  to the next story on the board, and that story does not count against
  `storyLimit`, which counts the stories the run starts to build. A story
  whose check an earlier run recorded is not checked again while those are
  unchanged, and one that starts at its review or its test turn gets no
  check. So a run's result lists only the stories whose check ran in that
  run.
- **The council** answers a question before the human is asked: clarity's
  blocking gaps, and the questions of the implementer and the reviewer.
  Three members each read one thing: the spec docs and decisions,
  the code, or what the user would expect. When all three pick the same
  option, and a member quotes its source or all three call the gap minor, the
  answer becomes an agent decision and the story goes on. So it does when two
  of the three pick the same option and one of the two quotes its source:
  the decision then says it was 2 of 3 and names the third member's pick, so
  the human can see the split. Otherwise, with no majority or a majority
  without a quote, the question goes to the human on a
  node of the feature's behaviour tree, with each member's pick and evidence
  and a recommendation, and that task waits for the answer (see Questions).
- **Deliver,** in the three stages below.
- **Tests.** By `args.tests` (see The track's tests): with `end`, the
  default, the feature's regression tests once, after the run's stories,
  when none of its stories is open; with `now`, that step at
  the end of this run, whatever is open; with `off`, none. `task`, the mode
  that wrote each story's tests once it had landed, is still accepted and
  runs as `end`, which the report's notes say.
- **Report.** Once the track's tests have ended, a
  check of the user journeys across the stories landed, in the delivery
  worktree at the landed commit, then `finish`: the report, the push and the
  pull request (see The pull request). The journeys check runs the code's
  checks itself, as the verifiers do (see The checks), and says in its
  report what it ran and how each ended, or that it ran none.

The run does not wait for answers: the next run's Unblock takes them.

## The three stages, in one folder

A story goes through the board's three working stages: implementing, review
and testing. The run builds one story at a time: it takes the first story
the board lists, in the board's order, and carries it through the stages,
with its rework, until it is done, parked, waiting on a question or failed.
Only then does it list the board for the next one.

Since only one story is built at a time, a repository has one working folder
for the whole run: the delivery worktree, `<stories dir>/_deliver`, with
`deliver/<slug>` checked out. A story's work is the next commit or commits on
that branch in that folder. There is no worktree per story, no branch per
story while it is built, and no rebase. While a story is in progress the
branch's tip is ahead of what has landed, so what has landed is kept in a ref
of its own, `refs/omni/landed/<slug>`, which only a landing moves; the
record of the task in progress, `.omni/task-<slug>.json`, holds its key and
its base, the landed commit it started from.

1. **Implementing.** `task-open` opens the story in the delivery folder, in
   one call with its claim and its context: the folder must be on
   `deliver/<slug>`, clean and at the landed commit, which is the story's
   base. The implementer works there, on the branch, and is told the base. It
   stays on the branch: it checks out or creates no branch, and neither amends
   nor resets a commit that was there when it started. From the second attempt
   on, the implementer runs on `implRetry`, in the same folder, on top of what
   it built, and reads every earlier finding, by attempt, on the board.
   Implementers write no tests. One may start the app from the folder to look
   at what it built, since no other story is built or tested at the same
   time: with the commands the track's `Test rig` gives, else the project's
   `Setup` doc, else its own files. For a story that
   builds or changes a screen it opens that screen, in a headless browser
   when the machine has one, and compares it with the design boards. It stops
   everything it started before it returns, and runs neither the stack tests
   nor the full checks, which the story's verifier runs after the review.
   An implementer of a task that
   covers nodes of the behaviour tree reads them before it writes code, and
   returns `nodes`: each answered question and rule on them, with where the
   code does it. One that returns ready with a covered node missing from
   `nodes` is asked once more in the same attempt, which uses no try; the
   task goes on whatever that second session returns. Then `task-ready` says
   whether the folder holds work that can be judged: uncommitted changes, a
   rebase or a cherry-pick left in progress or an `index.lock` (`dirty`),
   another branch or a detached HEAD with commits of its own
   (`wrong_branch`), a landed commit amended or reset away (`rewound`) and no
   commit at all (`empty`) go back to the implementer as a finding, and use a
   try.
2. **Review.** A read-only reviewer reads `git diff <base>..HEAD` in the
   delivery folder, the whole change of the story since the last landed
   commit, over all its tries, gives a verdict on every criterion and lists
   every defect, and the script decides the review from those. Test
   obligations are not judged. For a story that links design boards, it
   compares the code with each board, and every difference is a defect (see
   The design check).
3. **Testing,** in the same folder.
   - `task-ready` gives the head to judge.
   - A verifier runs the code's checks there itself, lint, typecheck and
     the tests, and returns each with how it ended (see The checks).
   - It exercises every criterion but the test obligations and the
     write-back, starting what the story needs running as the track's
     `Test rig` says, else with the start command of the project's `Setup`
     doc or its own files, and compares the built
     screen with each design board the story links (see The design check).
     It stops everything it started before it returns, so nothing runs
     between two stories.
   - `work-back` and `work-clean` put the folder back on the branch at the
     head that was judged, without what the verifier left or
     committed there, and `task-land` lands that head: the landed ref moves
     to it and the story is done. A folder that `task-land` refuses all the
     same, such as one a process an agent left running wrote to in between,
     is put back once more, and the story lands from that.
   - Once the story has landed and its turn has ended, a docs agent writes
     its changes into `Operations` and `Tables` (see The write-back), before
     the next story is taken.

**A story that ends without landing** has its work taken off the branch, in
every case: a question for the human, parking, an agent that returned
nothing, an error, the agent cap, a verifier blocked by its environment, a
repository where testing stopped. `task-shelve` moves its commits to
`story/<key>`, keeps the commit they were made on in `refs/omni/base/<key>`,
throws away what was uncommitted, and puts the folder back at the landed
commit. So the next story is never built on unfinished commits, and nothing
unfinished is pushed. When the story is taken again, in this run or a later
one, `task-open` brings its commits back: by a fast-forward when nothing
landed since, else by a cherry-pick of each onto what landed, where a commit
that became empty is kept as an empty commit. Commits that conflict with what
landed since are not brought back: the story gets a finding with the files,
no try is used, and its implementer starts from the landed commit, with
`story/<key>` to read. A shelve that fails stops the run from taking stories.

**A run that died** in the middle of a story leaves that story's record and
the folder as they were. The next start leaves the folder alone, moves
neither the branch nor the landed ref, and says which story is open; `list`
gives it first and as `open`, and the run takes it before any other, at the
status the board has it, in place, with what its implementer left
uncommitted. One the run cannot take, such as a story blocked since, is
shelved before another story starts.

**The track's tests** (`args.tests` `end`, the default, or `now`). Every story
is tried by hand by its verifier before it lands, in every mode; what the mode
decides is when the lasting tests are written. Per story, their author took 4
to 25 minutes a story and, over 7 runs of one feature, its tests caught no
defect that the verifiers had not found, while a test written for one story
pinned behaviour a later story changed on purpose. That mode, `args.tests`
`task`, is gone: a run that passes it runs as `end`. The tests are written
once, for the whole feature:

- `tests-due` says whether they are due: no story of the track is open (each
  is done or cancelled), or `now`, and something landed on `deliver/<slug>`
  since they last landed, which `refs/omni/tests/<slug>` records. A run that
  finds them not due says why in its notes.
- One author, on the `tests` model, works in the delivery worktree, where no
  story is open by then and which is on the branch at the landed commit, and
  commits on the branch. It is told every
  done story, the diff the track made since its tests last landed (else since
  the merge-base with the branch the checkout had checked out at the start),
  the test obligations by their
  decisions, and the regression-test policy, with the
  tests covering the track as a whole. It never asks a question: a row the
  stories do not settle gets no test.
- The author runs the check of its tests itself, once it has committed, and
  returns how it ended. When it passed: `work-clean`, which throws away what
  the author left uncommitted and keeps its commits, and
  `tests-land`, which moves the landed ref and `refs/omni/tests/<slug>` to
  the folder's HEAD, with no write to the board; with no commit, nothing
  lands and the tests ref moves to the landed commit. The report's Built list
  names them as the track's tests.
- A red check, one the author does not say the end of, or a refused landing
  gets the author once more, with the reason. A second failure, a defect, a question, a blocked author and one
  that returns nothing drop the tests: `work-clean` takes their commits off
  the branch, back to the landed commit, the stories stay done, and the notes
  say why.
- A repository where testing stopped earlier in the run gets none, which the
  notes say. In a run across parts all of this happens once per repository
  (see A slice across parts).

What sends a story back:

- A failed review or verification, a criterion not met, a check of the code
  that failed or a difference from a design board, uses one of the story's
  tries in its round. One helper
  step, `rework`, moves it from where it failed to the backlog and
  claims it again, and its next implementer goes on in the same folder, on
  top of what it built. After the last, the story is parked (see Parking).
- A check of the code that the verifier ran and that failed is a finding,
  ``The check `<command>` failed: <evidence>``, in the same try as the
  criteria not met and the board differences of that turn. The workflow does
  not run it again on the code without the story: a check that is red on the
  landed code costs each story a try until it is fixed. A verifier that
  returns no check at all lands nothing: its story goes back to reviewed
  with no attempt used, which the report's notes say.
- A verifier that could not exercise the story for a cause outside its diff,
  such as a browser session that is gone (a redirect to `/login`) or a stack
  that does not serve an API the criteria need, returns `blocked` with the
  reason. Its criteria and boards are not read: the story goes back to
  reviewed with no attempt used and no finding, and the run goes on with the
  next story. The
  report's notes name the story and the reason. A second story blocked so in
  the run stops testing for the rest of the run, as the same error stopping a
  second story stops new claims: a story taken after that is still
  implemented and reviewed, and waits in reviewed for the next run. A check
  of the code that cannot run for such a cause, such as a database that is
  down, is `blocked` too. A defect of the story itself, such as a page
  or an endpoint its diff adds that fails, is never `blocked`: it is a
  criterion not met.
- Work that `task-ready` cannot give to a judge, after the implementer or at
  the start of the test turn, uses an attempt: uncommitted changes, a rebase
  or a cherry-pick left in progress, an `index.lock`, another branch checked
  out, a landed commit amended or reset away, or no commit at all.
- Kept commits that conflict with what landed since send the story to its
  implementer with a finding and no attempt used (see A story that ends
  without landing).
- An agent that returns nothing is asked again after 30 s and after 2 minutes,
  and then its story goes back to where it waited, with no attempt used. When
  agents return nothing for 3 stories in a row, the run takes no new story,
  which the report's notes say.
- A story whose delivery stops on an error is released, and the report lists
  it under Failed with the error. When the same error stops a second story,
  the run takes no new story, which the notes say.

None of these opens a thread: the run's trouble is a line in its report.

After a failure in the test turn, the folder goes back to the story as it
was judged.

## Landing on deliver/<slug>

The slug is the feature's name in lowercase, with every character other than
a-z and 0-9 turned into `-`: the feature "Rename a project" lands on
`deliver/rename-a-project`. The branch is checked out in the delivery
worktree, `<stories dir>/_deliver`, and nowhere else: a start that finds it
checked out in the checkout itself or in another worktree is refused, naming
that folder. What has landed on it is `refs/omni/landed/<slug>`, which is
what the start compares with the checkout's HEAD:

- when the branch is missing, it is created at the checkout's HEAD;
- when HEAD is ahead of what has landed, the branch is fast-forwarded to
  HEAD, in the delivery worktree (`git merge --ff-only`);
- when what has landed is ahead of HEAD, with the stories of an earlier run,
  it is kept;
- when the two have diverged and `gh` lists a merged pull request of the
  branch whose head was the landed commit, the branch starts again at HEAD,
  in the delivery worktree (`git reset --hard`);
- when the two have diverged otherwise, the run stops before any work and
  says to merge first.

The landed ref moves with the branch. Commits on the branch that never
landed, such as those of a test author whose run died, go at the start. A
start that finds a task in progress in the folder moves nothing (see A run
that died).

One delivery worktree serves every track of the repository: a start on
another track takes a task that a run left open there off that run's branch,
as `task-shelve` does, and checks its own branch out.

`task-land` lands a story: refused unless the folder is on the branch, with
nothing uncommitted, at the head that was judged, which descends from the
landed commit; then `refs/omni/landed/<slug>` moves to that head.

The first start after a run from before the delivery worktree clears what
that run left, once per repository: the lane worktree `<stories dir>/_lane`
becomes the delivery worktree, by `git worktree move`, so that its build
caches and installed packages stay; the tip worktree `<stories dir>/_tip` is
removed; a story's worktree with nothing uncommitted is removed, and one with
uncommitted changes refuses the start, with its path; and each branch
`story/<key>` kept for a task of the track gets `refs/omni/base/<key>`, its
merge-base with `deliver/<slug>`, so that `task-open` brings its commits back
when the task is taken.

The report lists the stories landed, with their commits. They reach the
checkout's branch through the feature's pull request, which the human merges
(see The pull request); the run merges nothing.

## A slice across parts

A track is the work of one part of the project. A slice that crosses parts is
cut into one task per part, each on a track of its part, chained by
`blocked_by`: an endpoint task on a service's track blocks the app task that
calls it. The human starts one run, on the last track; the run builds the
tasks of the other tracks that its tasks wait on as well, each in its own
part's repository.

- **Units.** `start` follows the `blockers` of the start track's open tasks,
  across tracks and through chains, but only to tasks that are not done or
  cancelled. Each other track it reaches is a unit: its part, from
  `omni track list` and `omni part list`; the repository the part lives in,
  the git checkout of `omni part where <part>`; and the keys of the tasks the
  run builds there. A part with no folder linked on this machine, or one
  outside a git checkout, stops the start before any work, with the command
  to run: `omni link <project> --part <part>=<path>`. A track whose tasks wait
  on no other track has no units, and its run is as described above.
- **A unit with nothing to build.** A blocker that is done is not built
  again, but its track stays a unit, with no task to build, while its
  repository, one other than the start's, has commits on `deliver/<slug>`
  that the branch checked out there lacks: what an earlier run landed there
  and nobody has merged yet. So when one run lands the other part's task and
  leaves the start track's task parked or waiting on a question, the next
  run still takes that repository's lock, puts its delivery worktree at the
  landed code, tells its verifier where that code is, and updates that
  repository's pull request. While a task of the
  start track is open, `start` looks for such blockers on every task of the
  track that is not cancelled, its done ones too, and on through the done
  blockers a done blocker had itself: the task that waited on the other part
  may have landed too, and a later task, which waits on nothing, is still
  tested against that part's landed code, as is one whose blocker was built
  on a third part's. Once that work is merged into the checked-out branch,
  the track is no unit any more. Nothing is built for such a unit, so a part
  of one with no folder linked here is left out, and the start goes on. A
  track none of whose tasks has a blocker on another track asks the board
  nothing more.
- **Repositories.** Each repository of a unit other than the start's gets what
  the start's gets: the lock, under the same run, `.omni/` excluded, its
  stories folder beside it, `deliver/<slug>` with the slug of the start track,
  so that one run has one branch name everywhere, and its delivery worktree.
  Several units can share a repository, the start's too.
- **The other parts' landed code.** The delivery worktree of each such
  unit's repository is at its landed commit whenever a task of another
  repository runs: a task that lands leaves it there, and one that ends any
  other way is shelved. The verifier of a task in the start repository is
  told each of those folders, and runs the other part's landed code from
  there where the task needs that part running.
- **Steps.** A helper step of a task on a unit's track carries that track, and
  runs in its repository. The run's own files stay in the start's folder.
  `list` gives the units' tasks first, since the start track's wait on them;
  the board holds a task back until its blockers on any track are done, so a
  slice lands in its order by itself.
- **The script** sends every step of a unit's task with its track, as `list`
  and the passes name it (`trackOf`). The task's agents work in its
  repository's delivery worktree, read it with
  `OMNI_TRACK` set to its track, and its verifier runs the checks of its
  repository's code. The
  run still builds one task at a time across repositories,
  but testing that stops in one repository stops in that
  repository only. The verifier of a task in the start repository is told
  where the other repositories' landed code is, in their delivery
  worktrees. The write-back of a unit's task goes into the start track's
  `Operations` and `Tables`, whose how covers the whole change, from the diff
  in the task's repository.
- **Questions.** `start` lists the behaviour tree of each unit's track as
  well as the start track's. A question about a unit's task goes on its own
  track's tree, and opens a thread when that track has none, whatever the
  start track has (see Questions).
- **The track's tests** are written once per repository of the run: the
  start's, then each other one's, by an author of its own in that
  repository's delivery worktree. `tests-due` and `tests-land` go with the
  unit's track, the first one's where several share the repository: they are
  due by that track's tasks and by what landed on that repository's
  `deliver/<slug>` since `refs/omni/tests/<slug>` there, the author is told
  that track's done tasks and reads them with `OMNI_TRACK` set to it, and a
  landing moves that repository's landed ref. So the test obligations of a
  task that landed in another repository reach an author there. Testing that
  stopped in one repository keeps the tests from that one only. The notes name the
  repository of each one whose tests were not written, the report's Built
  list has a line of tests per repository, and the run's result has
  `trackTestsIn`, each repository's outcome with its root, the start's
  first, beside `trackTests`, the start repository's.
- **Finish** pushes and opens a pull request in each repository where
  something landed on `deliver/<slug>` that its base lacks, each titled with the start
  track and with the report as its text. The report's second line lists them
  all, or why a repository has none, and names the track of each unit's task
  and the repository of each landing. Every repository's lock is given up.

## A new project

A feature of a project with no code yet has a task titled
`Set up the project`, which the omni-stories skill writes. While that task is
not done or cancelled, a run on the feature is a setup run, whether the folder
has a repository or not:

- `start` takes the lock, opens the Run thread and probes the stories folder,
  and does nothing with git: `branch`, `tip` and `dir` are null.
  The root is the top folder of the checkout the current folder
  is in, else the current folder. A setup run started inside another checkout
  works in the folder `omni link` matches for the project, and is refused,
  naming that folder, when it is started anywhere else.
- The setup task runs first and alone, straight in the folder: no delivery
  worktree, no branch of its own, no reviewer, no test author, no clarity
  check and no docs agent, and no other task is claimed before it has
  landed. One implementer runs `git init` unless the folder is the top of a
  repository already, sets up the stack the Project spec names, gives the
  project a command for its lint or typecheck and one for its tests, adds
  `.omni/` to `.gitignore`, commits,
  and last writes the project-level `Setup` doc (pillar `architecture`): the
  folders, the libraries, and the commands to start the app and to check the
  code.
- `setup-check` then wants a repository with a commit and nothing uncommitted
  outside `.omni/`; one verifier runs the code's checks in the folder, as
  the `Setup` doc or the project's own files give them,
  and exercises the task's criteria there. Each failing step is
  a finding and uses a try; after the third the task is parked.
- Once checked, `setup-land` records the repository's files on the task,
  ticks its criteria and makes it done; the report lists it under Built with
  the commits up to its head. `repo-open` does what `start` does with git in
  any other run: `deliver/<slug>` at HEAD and the delivery
  worktree.
  The other tasks then run the normal way, in the same run.
- A setup task that does not land, or is blocked on a question, ends the run
  with nothing else built, which the report notes.

A folder without a repository whose feature has no such task is refused,
with the reason and a pointer to split the feature with omni-stories first.

Every later implementer and verifier is told to read the `Setup` doc, whose
ID `start` and `repo-open` give. A verifier on a track with no `Test rig`
starts the app itself, with the start command the `Setup` doc gives, and
takes the code's checks from that doc too.

## Questions

The council sits first, as above. A question it does not settle goes to the
human, and only its own task waits:

- In a feature with a behaviour tree, which `start` finds with
  `omni behaviour list`, the helper's `question-ask` runs
  `omni behaviour ask <node> "<question>" --recommend "<answer>"` on the node
  the asking agent names, else the task's first Covers node, else the root
  `.`, whichever the tree has first. The question carries its options and who
  asked. A decision on the task records the question's ID, as
  `Asked on the behaviour tree: question <id> on node <node>. The task waits for the answer.`,
  and the task is blocked; the other tasks go on.
- The report lists the task under Waiting on a question, with the node and
  the recommendation, and says to answer on the feature's Behaviour screen.
- The next run's `unblock-pass` reads each such question with
  `omni behaviour question <id> --json`. When every question of a blocked
  task is answered, and every thread linked from it has a conclusion, each
  answer becomes a decision of the task (by `human`, or `agent` when an agent
  answered it), its open findings are resolved, which starts a new round of
  tries, and it is unblocked. A question that cannot be read keeps its task
  blocked and says so in the log.
- A feature without a behaviour tree has no node to ask on: there the
  question opens a thread linked from the task, which blocks it, and the
  thread's conclusion is the answer.
- In a run across parts the tree is that of the task's own track, which
  `start` lists for each unit: a task of another part's track that has no
  tree gets a thread, also when the start track has one.

A clarity check sends at most 3 blocking questions; an implementer or a
reviewer gets at most 3 questions settled by the council in
one try, and the next goes to the human directly.

## The design check

A task points at a design board with a link whose doc is a design doc
(`omni doc list` gives `kind: "design"`) and whose node is the board's ID, as
omni-stories saves it. `context` gives those links as `boards`, at most 20.

- Before the first implementer, reviewer or verifier of a task with boards,
  the helper's `design-export` runs `omni export` once per run, into
  `.omni/runs/<run>/design`. Its `manifest.json` gives each board's tags file,
  with the board's PNG beside it. An export that fails stops no task: the
  report notes it, and the agents read each board's tags with
  `omni design read` instead.
- The implementer is told to build to the boards.
- The reviewer, which reads the diff and runs nothing, compares the code with
  each board's tags: for every layer of the part the task builds, it holds
  the board's text, colour token and type style, and the parts and their
  order, against the code's strings, translation values, class names and
  tokens. Every difference is a defect of the review, whose text starts
  `Differs from the board <board ID>: ` and gives the board's value, the
  code's value and the file, and sends the task back as any other defect
  does, before any test turn. Size and position are not compared, nor what
  only a running page can show, such as the computed layout or a state the
  code does not decide: the test turn compares those. It goes through each
  board whole, since each difference left out costs the task another try.
- The verifier opens the built screen, compares it with each board's image and
  tags, and returns for each board whether it compared it, why not, and its
  differences. A difference is one of: a part missing, a part extra, another
  order or place, other text, a missing state, a colour that is not the
  board's, a type style that is not the board's. Size and position are not
  compared. It goes through each board whole before it returns: for every
  layer of the part the task builds, it holds the text, the colour and the
  type style in the board's tags against the built element, and it lists
  every difference in the one turn, since each one left out costs the task
  another try.
- Every difference the verifier returns is a finding,
  `Differs from the board ...`, and sends the
  task back, using the same try as the criteria not met.
- A board the verifier did not compare, for one because it found no way to
  start the app, does not stop the landing: the report lists it under Not
  compared with its board, with the reason.

A task without a board is checked on its criteria only.

## Parking

A task gets 5 tries per round, or `args.tries`. A round starts on its first run, after an
answer to its question, and when a later run takes it up after parking. A
task parked under a lower limit goes on with its remaining tries when the
limit is raised, instead of starting a new round.

- After the last failed try in a round, the helper's `park` leaves the task
  in the backlog, not blocked, with its findings open, and `task-shelve`
  takes the commits of its tries off `deliver/<slug>` and keeps them on
  `story/<key>` (see A story that ends without landing). No thread opens.
- The report lists it under Failed, `parked after 5 tries` (the round's limit), with the last
  try's findings. A task whose `blocked_by` names it is not pickable on the
  board, and the report lists it under Waiting for another task.
- The next run's `retry-pass`, after the unblock pass, finds every task in
  the backlog, not blocked, with an open finding marked `[attempt 3]`, and
  resolves its open findings: its tries count from 0 again, with fresh
  agents. `task-open` brings the commits kept on `story/<key>` back into the
  delivery worktree, on top of what landed since, and the task's first
  implementer of the round is told to continue from them, not to start over,
  with the findings of the earlier round, resolved by then, saying what
  failed and what was still left.

No failure of a task or of a run opens a thread. The Run thread, with the
report, stays.

## The pull request

`finish` is the only step that pushes. In order, it writes the report, pushes the landed commit, `refs/omni/landed/<slug>`,
as `deliver/<slug>` to the remote of the base
branch (its `branch.<base>.remote`, else `origin`), and opens one pull request
into the base with `gh pr create`, titled with the feature's name, or updates
the open one with `gh pr edit`. The base is the branch the checkout had
checked out when the run started, which `start` keeps in `run.json` (`repo-open`
in a setup run): a branch the human switches to during the run changes
nothing. The pull request's text is the report; past 60,000 characters it
loses its Timings, and then is cut with a line that points at the Run thread.
Then the report, with the pull request's address as its second line, goes on
the Run thread and into `.omni/runs/<run>/report.md`, and the lock is given
up. The helper never runs `gh pr merge` and never moves the base branch.
What is pushed is what has landed, never the branch's tip: the commits of a
task that is open or shelved stay on this machine.

Where no pull request can be opened, nothing is pushed and the report's second
line says why and names the branch:
`No pull request: <why>. The work is on the branch deliver/<slug>.` The
cases, the first that holds:

- the feature has no branch yet, as after a setup run whose task did not land;
- the checkout had no branch checked out at the start;
- the checkout has no remote;
- the base branch is not on the remote;
- `gh` is not installed, or cannot list pull requests there;
- nothing has landed on `deliver/<slug>` that the base lacks.

A push that fails, or runs past 5 minutes, gives git's reason the same way;
a `gh` that fails after the push gives its own.

Once the human has merged the pull request, the next run finds what landed on
`deliver/<slug>` diverged from HEAD with a merged pull request at that commit,
and starts the branch again at HEAD. Its push then moves the remote branch only
while it is still at the merged tip, or expects none there when the forge
deleted it.

## The write-back

A feature whose how has the docs `Operations` (pillar `architecture`) or
`Tables` (pillar `db`) gets the changes of each landed task written into them.
`start` gives their IDs.

- The criterion that asks for the write-back is recorded by the clarity check
  as a write-back obligation, as test obligations are, so neither the reviewer
  nor the verifier judges it before landing. The implementer leaves those docs
  alone and names in its decisions each operation and table it built or
  changed.
- Once `task-land` has answered landed and the task's test turn has ended, a
  docs agent (role `docs`, agent type `omni-docs`) reads the landed diff and
  edits the two docs by the rules of `agent-skills/omni-how/write-back.md`,
  which its prompt carries in full. It runs inline: the run waits for it
  before it takes the next task, whose agents then read docs that say what
  landed. It returns written, nothing or blocked.
- The task stays done whatever the agent returns. Blocked, nothing returned
  after its retries, an error or the hard cap add a note:
  `<key> landed without its write-back`.
- The `Map` doc is not touched, and the setup task gets no write-back.

## The checks

The workflow runs no check command of its own, and reads no `[checks]` table
from `.omni.toml`: the commands that check a project belong to its
repository and to the track's `Test rig`, and the agents run them.

- **The code's checks** are the commands that check the code with nothing
  running: lint, typecheck and the tests. The verifier of each story runs
  them itself, in the delivery worktree: as the track's `Test rig` doc
  (pillar architecture, which the `omni-proof` skill writes) lists them
  under `The code's checks`, or, on a track without a rig, as the project's
  `Setup` doc or its own files give them. It runs each to its end, a long
  one in the background while it waits for it, and returns each in `checks`
  as `{command, ok, evidence}`: the summary line of one that passed, the
  failing lines of one that did not.
- A check that failed is a finding, ``The check `<command>` failed:
  <evidence>``, whose text the helper reads from the verifier's result file.
  It sends the story back with a try used, together with the criteria not
  met and the board differences of the same turn. A verifier that returns no
  check at all lands nothing: its story goes back to reviewed with no try
  used, and the report's notes name it.
- A check that cannot run for a cause outside the story's code, such as a
  database that is down, is no failed check: the verifier returns `blocked`
  (see What sends a story back).
- **What a story needs running**, the verifier starts itself and stops again
  before it returns, so nothing runs between two stories: on a track with a
  `Test rig`, what the story's probes need, with the repository's own
  scripts; else with the start command of the `Setup` doc, the Project spec
  or the project's own files. The implementer follows the same sources when
  it starts the app to look at what it built.
- **The others.** The setup task's verifier runs the code's checks of the
  new project the same way. The track's test author runs the check of its
  tests itself and returns how it ended, in `checked`. The journeys check
  runs the code's checks on the landed commit, and its report says what it
  ran and how each ended, or that it ran none; a check it ran that failed
  makes the run not healthy.

`args.checks` is still accepted and has no effect, which the report's notes
say. The CLI's `omni checks` is not part of a run.

## The lock

`.omni/run.lock` keeps one run to a checkout. It names the run, the feature,
and by its pid the Claude Code session that runs the couriers, and every
helper call of the run refreshes its heartbeat. A start while that run is alive
is refused. The lock is stale once its session has ended, or once the run has
made no call for 2 hours, and the next start takes it over and says so; `force`
takes over a lock whose run the human knows is dead. A run stopped from
outside, by stopping the workflow in its session, keeps its lock: the session
lives on and the heartbeat is recent, so a start is refused until 2 hours
after the run's last call. Start the next run with `force: true`. The helper finds the session as the
nearest process above it that is not a shell, which has been checked on macOS
only.

`.omni/` also holds the clarity cache, `clarity.json`, and a folder for each
run, `.omni/runs/<run>/`: the payloads in flight, the agents' results, the
record of applied steps, the timings and the report.
A run's start adds `.omni/` to `.git/info/exclude` when git does not ignore it
already; this repo's `.gitignore` does.

## The report and the timings

The helper records the start and the end of every step in
`.omni/runs/<run>/timings.jsonl`. Every run that started ends with `finish`,
after an error too: it writes the report,
pushes and opens or updates the pull request (see The pull request), writes
the report to `.omni/runs/<run>/report.md`, posts it on the run's thread, and
gives the lock up. When the post fails, the file still holds the report.

The report is the pull request's text. Each task is in one of Built, Waiting
on a question, Failed, Waiting for another task and Not started at most, the
first that holds; a board that cannot be read leaves the lists that come
from it as unknown, which the report says. It has, in order:

- its title, then the pull request's address, or why there is none, naming
  the branch;
- the run's notes, such as why it stopped taking stories, why testing
  stopped, the stories whose verifier was blocked by its environment, with
  its reason, that clarity was skipped, the stories that landed without
  their write-back, with the reason, and why the track's tests were not
  written;
- Built: the tasks landed on `deliver/<slug>`, with their commits, and the
  track's tests on a line of their own;
- Waiting on a question: each open question, with its node and its
  recommendation, or the open thread, from the board;
- Failed: the tasks parked after their last try, with the last try's findings, and
  those stopped on an error, with the error;
- Waiting for another task: the backlog tasks held through `blocked_by` by a
  task that waits or failed, with the keys they wait for;
- Not started: the rest of the backlog;
- Not compared with its board: the boards a verifier did not compare, with
  the reason;
- the human checks still pending;
- how many questions the council settled, how many of those by a majority of
  2, and how many it sent to the human;
- the journeys check;
- the timings: for each story its total time and its time in each stage. A
  time with (n) after it adds up n claims of the stage.

## Limits

- **The agent cap.** The runtime stops a workflow at 1000 agent calls,
  couriers included. A story that fails its test turn three times makes about
  40; one took 89 when every step had a call of its own, which is where the 90
  set aside for a story comes from. A run takes a new story, its clarity
  check first, only while its calls leave room under 900 for it, at 90. It
  stops a story that reaches 960 all the same, released with no attempt used. A
  long feature takes more than one run: the report says when a run stopped
  for the cap, and the next run carries on.
- **Small machines.** The runtime runs at most min(16, CPUs - 2) agents at
  once, couriers included. With 4 CPUs that is 2. The run still finishes,
  just slowly.

## The test stack

A run reads its board from the OmniState instance on this machine, and
builds and tests each story on a second one. Those are two compose
projects of the same `docker-compose.yml`:

| Project | Address | Holds | Started by |
| --- | --- | --- | --- |
| `omnistate` | http://omnistate.localhost | the board the run claims stories from, and the human's data | `docker compose up` (never a run) |
| `omnistate-test` | http://omnistate-test.localhost | the build of the story in the delivery worktree, or of what landed on `deliver/<slug>`, and whatever the stack tests wrote | a story's verifier, with `make test-stack-up` |

Both route through the edge (`docker/edge/README.md`); without it they are
http://localhost:8420 and http://localhost:8421. Each project has volumes of its
own (`omnistate-test_postgres-data`, `omnistate-test_rustfs-data`,
`omnistate-test_test-target`, `omnistate-test_test-cargo-registry`), so nothing
a run builds, migrates or writes reaches the board.

The workflow starts neither. A story's verifier starts the test stack, with
the commands the track's `Test rig` or the project's `Setup` doc gives. In
this repo they are:

- `make test-stack-up`: `OMNI_PORT=8421 docker compose -p omnistate-test up --build --wait --detach proxy`
- `make test-stack`: `OMNI_PORT=8421 docker compose -p omnistate-test run --rm test`, the tests that need the stack

The verifier runs them in the delivery worktree, so the images are built from
the tree there. The code's checks with nothing running are lint, the
WebAssembly renderer's build, and the Rust, web and workflow tests. They come
before the stack is built: the web image copies `web/public/render`,
which `make render-wasm` rebuilds, so a stack built at the
same time served a stale renderer and the verifier checked the wrong build.
This repo's `.omni.toml` still lists these commands under `[checks]`, for
`omni checks`; a delivery run does not read it.

### A credential on the test stack

The test stack starts with no users, and the permission classifier refuses an
agent that writes into its database by hand. The verifier gets a credential
from the project's seed command, which the `Test rig` or the `Setup` doc
gives and which it runs in the delivery worktree. In this repo
that command is

```bash
make test-stack-seed NAME=us26
```

which inserts a workspace, a user `<NAME>@example.com` with a live session and
a membership, mints an API key for that user through the API (it reaches every
workspace the user is a member of), and prints three lines:
`workspace=<id>`, `session=<token>` and `api_key=<secret>`. A human route takes
the cookie `omni_session=<token>`; an agent route, and the omni CLI with
`OMNI_SERVER=http://localhost:8421`, take `Authorization: Bearer <secret>`. The
rows live in the test database until `make test-stack-down` removes its
volumes, and a NAME used before fails, since a user's email is unique.

Without a seed, the verifier has no credential on the test stack. A story can
run it more than once in a run, so the verifier gives it a new NAME each
time, such as the story's key with the time.

### Bringing the test stack down

```bash
make test-stack-down
```

which is `docker compose -p omnistate-test down --volumes`. The next
`make test-stack-up` creates it again from scratch; the first
build after that compiles the test binaries into a fresh `test-target` volume,
which takes a while.

The API applies its migrations on start, and refuses to start on a database
that holds a migration it does not carry, or one that changed after it was
applied. So a story that is sent back after its build ran on the test stack
leaves its migrations in the test database, which `deliver/<slug>` never
got, and from then on the stack does not start for any tree without them.
`docker compose -p omnistate-test logs api` shows it: `migration <n> was
previously applied but is missing in the resolved migrations`. The workflow
resets nothing itself. A verifier that meets this for a migration its own
story does not carry returns `blocked`, since the cause is outside the
story's diff, and the story uses no try. Run `make test-stack-down` before
the next run.

## The next stack

The build of the projects, parts and tracks branch runs as a third compose
project, `omnistate-next`, with an empty database, so that the human's
`omnistate` keeps its data and keeps working. It is http://omnistate-next.localhost
through the edge (http://localhost:8422 without it). Its router and service
names in the edge follow the project name, so `http://omnistate.localhost` still
serves `omnistate` only. Its images are `omnistate-next-*` and its volumes
`omnistate-next_postgres-data` and `omnistate-next_rustfs-data`.

```bash
make next-up     # builds from the current tree, starts the edge if needed, seeds nothing
make next-down   # removes the containers and network, keeps the volumes
```

To sign in, create the first member with the API's own setup command, which
works on an empty database and gives the first member the highest role (admin):

```bash
docker compose -p omnistate-next exec api omni-api setup --email <you>@example.com --workspace <name> --password-stdin
```

It reads the password from stdin (at least 8 characters; end the line with
Enter). Then sign in at http://omnistate-next.localhost with that email and
password. The database has no projects until you create them. To start over,
`docker compose -p omnistate-next down --volumes`.
