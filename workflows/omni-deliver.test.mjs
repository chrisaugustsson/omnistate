// omni-deliver.js, the native workflow script, run under a fake of the
// Workflow runtime: agent, parallel, pipeline, phase and log with the
// runtime's semantics (parallel is a barrier, pipeline has none, and a thunk
// or a stage that throws gives null), with Date, Date.now and Math.random
// throwing as they do there. The fake agent carries out couriers for real:
// it writes the payload where the prompt says and runs the command, which runs
// workflows/deliver-step.mjs in a temp git repository with a fake omni first
// on PATH (fixtures/fake-omni.mjs) whose state is a JSON file, but for the
// sleep courier, which it answers at once. It answers the role agents from
// canned results by label, and writes each result to the file its prompt
// names, as the agent does, unless `written` says what to write instead:
// null for no file. An agent asked to write its result again writes the
// result its prompt gives, through `written` too. The runtime hands the
// script a copy of what an agent returned, and parallel a copy of what its
// thunks gave, as a runtime that serializes results would. With `installed`,
// the agent types it knows, it refuses any other agentType at once, as the
// runtime does, and `broken` gives an error it throws for an agentType; each
// refused call goes in `refused`, not in `calls`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fnv1a } from "./deliver-step.mjs";
import { readAgents } from "./measure-agents.mjs";

const SOURCE = readFileSync(fileURLToPath(new URL("./omni-deliver.js", import.meta.url)), "utf8");
const helper = fileURLToPath(new URL("./deliver-step.mjs", import.meta.url));
const fakeOmni = fileURLToPath(new URL("./fixtures/fake-omni.mjs", import.meta.url));
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
// The runtime runs the script as the body of an async function, where meta is a constant.
const compile = (source) => new AsyncFunction("args", "agent", "parallel", "pipeline", "phase", "log", "Date", "Math", source.replace(/^export const meta = /m, "const meta = "));

// The runtime has no clock and no randomness: they would break resume.
const unavailable = (what) => () => {
  throw new Error(`${what} is not available in a workflow`);
};
const NoDate = new Proxy(Date, {
  apply: unavailable("Date()"),
  construct: unavailable("new Date()"),
  get: (target, name) => (name === "now" ? unavailable("Date.now()") : Reflect.get(target, name)),
});
const NoRandom = Object.create(Math, { random: { value: unavailable("Math.random()") } });

// Only ever in a scratch folder: without one, git would run in the folder the
// tests were started from, the real checkout.
const git = (cwd, ...argv) => {
  assert.equal(typeof cwd, "string", `git ${argv.join(" ")} needs a folder to run in`);
  return execFileSync("git", argv, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function liveProcess(t) {
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  t.after(() => child.kill());
  return child.pid;
}

// A checkout `app` with one commit, the fake omni, and a live process standing
// in for the Claude Code session whose pid the lock holds. With options.svc, a
// second checkout `svc` beside it, with a commit of its own, whose folder `api`
// is the part svc of the track svc; app is the part app of the track board.
function scratch(t, stories = [], threads = [], extra = {}, options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omni-deliver-")));
  const repo = join(root, "app");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  writeFileSync(join(repo, ".gitignore"), ".omni/\n");
  writeFileSync(join(repo, "README"), "app\n");
  git(repo, "add", ".gitignore", "README");
  git(repo, "commit", "-q", "-m", "init");
  const svc = join(root, "svc");
  if (options.svc) {
    mkdirSync(join(svc, "api"), { recursive: true });
    git(svc, "init", "-q", "-b", "main");
    git(svc, "config", "user.email", "test@example.com");
    git(svc, "config", "user.name", "Test");
    writeFileSync(join(svc, "api", "README"), "svc\n");
    git(svc, "add", "api/README");
    git(svc, "commit", "-q", "-m", "init svc");
  }
  const linked = options.svc ? { tracks: [{ name: "board", part: "app" }, { name: "svc", part: "svc" }], parts: { app: repo, svc: join(svc, "api") } } : {};

  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "omni"), `#!/bin/sh\nexec "${process.execPath}" "${fakeOmni}" "$@"\n`);
  chmodSync(join(bin, "omni"), 0o755);
  const statePath = join(root, "omni-state.json");
  writeFileSync(statePath, JSON.stringify({ stories, threads, calls: [], ...linked, ...extra }));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const env = { ...process.env, PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}`, FAKE_OMNI_STATE: statePath, OMNI_DELIVER_SESSION_PID: String(liveProcess(t)) };
  for (const name of ["FAKE_OMNI_FAIL", "FAKE_OMNI_DOWN", "FAKE_OMNI_HANG", "FAKE_OMNI_HANG_AFTER"]) delete env[name];
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  return {
    root,
    repo,
    svc,
    bin,
    env,
    state,
    story: (key) => state().stories.find((s) => s.key === key),
    // The delivery folders: the worktrees where deliver/board is checked out.
    work: join(root, "app-stories", "_deliver"),
    svcWork: join(root, "svc-stories", "_deliver"),
  };
}

function story(key, fields = {}) {
  return { key, title: `Story ${key}`, text: "", criteria: [], status: "backlog", blocked: false, holder: null, version: 1, decisions: [], links: [], blocked_by: [], files_planned: [], ...fields };
}

// ---- the fake runtime --------------------------------------------------------------

const lineAfter = (text, marker) => {
  const at = text.indexOf(marker);
  return at === -1 ? null : text.slice(at + marker.length).split("\n")[0];
};
const between = (text, open, close) => {
  const at = text.indexOf(open);
  if (at === -1) return null;
  const from = at + open.length;
  return text.slice(from, text.indexOf(close, from));
};
// What a courier prompt asks for: the file to write, its line, and the command.
const fileIn = (prompt) => lineAfter(prompt, "Use the Write tool to create this file:\n");
const payloadIn = (prompt) => between(prompt, "\n<<<PAYLOAD\n", "\nPAYLOAD>>>\n");
const commandIn = (prompt) => lineAfter(prompt, "run this command exactly as written, once:\n");
// The file a role agent writes its result to, as its prompt names it.
const resultFileIn = (prompt) => lineAfter(prompt, "Before you return, use the Write tool to create this file:\n");

const sh = (command, dirs) => new Promise((resolve) => {
  execFile("/bin/sh", ["-c", command], { cwd: dirs.repo, env: dirs.env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
    resolve({ code: error ? (Number.isInteger(error.code) ? error.code : 1) : 0, stdout: String(stdout) });
  });
});

// A courier as the agent carries it out: the Write tool, then the command in
// the checkout. `fault` makes it return nothing, write a payload one space
// off, change the output's body after the helper ran, or bring back lines a
// noisy shell printed around the helper's answer.
async function carryOut(dirs, prompt, fault) {
  if (fault === "nothing") return null;
  const file = fileIn(prompt);
  if (file !== null) {
    const payload = payloadIn(prompt);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, fault === "payload" ? payload.replace('{"opId":', '{ "opId":') : payload);
  }
  const { code, stdout } = await sh(commandIn(prompt), dirs);
  if (fault === "noisy") return { exitCode: code, output: `{"body": "a stray line printed before the answer"}\n(node:4242) Warning: a warning on standard output\n${stdout}a line printed after the answer\n` };
  if (fault !== "output") return { exitCode: code, output: stdout };
  const out = JSON.parse(stdout);
  return { exitCode: code, output: JSON.stringify({ body: { ...out.body, changed: true }, hash: out.hash }) };
}

let edits = 0;
function commit(cwd, file) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), `${file} ${++edits}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `feat: ${file}`);
}

const worktreeIn = (prompt) => lineAfter(prompt, "## Your worktree\n").split(" (branch ")[0];
// What an earlier run kept of a task that did not land, as task-shelve leaves
// it: a commit per file on story/<key>, and the commit they were made on, the
// checkout's HEAD, in refs/omni/base/<key>.
function shelved(dirs, key, ...files) {
  const wt = join(dirs.root, `shelved-${key}`);
  git(dirs.repo, "worktree", "add", "-q", "-b", `story/${key}`, wt);
  for (const file of files) commit(wt, file);
  git(dirs.repo, "worktree", "remove", "--force", wt);
  git(dirs.repo, "update-ref", `refs/omni/base/${key}`, "HEAD");
}
const landedOf = (dirs) => git(dirs.repo, "rev-parse", "refs/omni/landed/board").trim();
// Where a folder stands: its commit, what it has checked out (HEAD when detached) and what git status shows.
const where = (dir) => [git(dir, "rev-parse", "HEAD").trim(), git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(dir, "status", "--porcelain")];
// The criteria of the story an agent's label names, numbered from 0, as the
// agent reads them from the board: no prompt carries them.
const criteriaIn = (call, dirs) => (dirs.story(call.label.split(":")[1]).criteria || []).map((c, index) => ({ index, criterion: typeof c === "string" ? c : c.text }));
const questionIn = (prompt) => lineAfter(prompt, "## The question\n");
// What a prompt says of the test obligations, which it names by number.
const owedIn = (prompt) => lineAfter(prompt, "## Acceptance criteria\n").split(" in the order the story gives them. ")[1];

// An implementer that commits a file in its worktree and is ready.
const built = (file, fields = {}) => async (call, serial) => {
  await serial(() => commit(worktreeIn(call.prompt), file));
  return { status: "ready", summary: `Built ${file}.`, decisions: [], commits: [], ...fields };
};
// A reviewer's verdict on every criterion of its prompt: met, but for those
// unmet names with their evidence and the test obligations it names.
const reviewed = (verdict, { unmet = {}, defects = [], obligations = [] } = {}) => (call, serial, dirs) => ({
  verdict,
  criteria: criteriaIn(call, dirs).map((c) => ({ ...c, obligation: obligations.includes(c.index), met: !(c.index in unmet), evidence: unmet[c.index] || "Seen in the diff" })),
  defects,
});
const vote = (pick, fields = {}) => ({ pick, quote: "", source: "", minor: false, ...fields });
// The answers of a story's council members, by reading: spec, code and user.
const councilOf = (key, spec, code, user) => ({ [`council:${key}:spec`]: spec, [`council:${key}:code`]: code, [`council:${key}:user`]: user });
const gap = (question, impact, fields = {}) => ({ criterion: "The badge has a colour", question, options: ["Red", "Blue"], recommendation: "Blue", reason: "\"warning colour\"", blocking: true, impact, ...fields });

// The code's checks as a verifier returns them when they passed.
const GREEN = [{ command: "make check", ok: true, evidence: "42 tests passed" }];
// A verifier that ran every criterion of its prompt: ok, but for those failed
// names with what it saw. `checks`: the code's checks it ran, green when left out.
const verified = (failed = {}, checks = GREEN) => (call, serial, dirs) => ({ checks, criteria: criteriaIn(call, dirs).map((c) => ({ ...c, ok: !(c.index in failed), evidence: failed[c.index] || "Ran it" })) });
// A test author that is done; `fields` gives its commit, check, how the check ended and added tests.
const authored = (fields = {}) => ({ status: "done", commit: "", check: "", oracle: [], existingCoverage: [], added: [], reused: [], changedOrRemoved: [], notAdmitted: [], ...fields });
// How a test author's check ended when it passed.
const PASSED = { ok: true, evidence: "1 test passed" };

// What a role agent answers when its test gives it nothing: a clarity check
// with no gap, an implementer that commits a file, a reviewer that passes
// every criterion, a council member with no pick, a verifier that finds every
// criterion met, a test author that adds no test, and a final check that
// finds the run healthy.
const byDefault = (call, serial, dirs) => {
  const [role, key] = call.label.split(":");
  if (role === "clarity") return { testObligations: [], gaps: [] };
  if (role === "impl") return built(`${key}.txt`)(call, serial);
  if (role === "review") return reviewed("pass")(call, serial, dirs);
  if (role === "council") return vote(0);
  if (role === "verify") return verified()(call, serial, dirs);
  if (role === "tests") return authored();
  if (role === "final") return { healthy: true, journeys: [], report: "Nothing spans the stories." };
  if (role === "docs") return { status: "nothing", changed: [], reason: "The docs already say it." };
  throw new Error(`no answer for the agent ${call.label}`);
};

// A sleep courier answered at once, as the helper answers it, since a test
// cannot wait minutes: the seconds it asked for go in `sleeps`.
function slept(prompt, sleeps) {
  const payload = payloadIn(prompt);
  const { seconds } = JSON.parse(payload);
  sleeps.push(seconds);
  const body = { ok: true, received: fnv1a(payload), seconds };
  return { exitCode: 0, output: `${JSON.stringify({ body, hash: fnv1a(JSON.stringify(body)) })}\n` };
}

// The runtime's calls, with the agent fake behind them. Couriers run at once,
// as the runtime's agents do, or with `serial`, one at a time. The fake
// agents' own git commands go one at a time (serial), and in that line with
// the couriers when those are too.
function runtime(dirs, roles, fault, concurrent, written, installed, broken) {
  const calls = [];
  const refused = [];
  const logs = [];
  const phases = [];
  const sleeps = [];
  const queues = new Map(Object.entries(roles).map(([label, answers]) => [label, [...answers]]));
  let line = Promise.resolve();
  const serial = (fn) => {
    const next = line.then(fn);
    line = next.catch(() => {});
    return next;
  };
  const agent = async (prompt, opts = {}) => {
    const call = { prompt, ...opts };
    if (opts.agentType && broken[opts.agentType]) {
      refused.push(call);
      throw broken[opts.agentType];
    }
    if (opts.agentType && installed && !installed.includes(opts.agentType)) {
      refused.push(call);
      throw new Error(`agent({agentType}): agent type '${opts.agentType}' not found. Available agents: claude, ${installed.join(", ")}`);
    }
    calls.push(call);
    await pause(0);
    if (String(opts.label).startsWith("courier:sleep")) return slept(prompt, sleeps);
    if (String(opts.label).startsWith("courier:")) {
      const r = await (concurrent ? carryOut(dirs, prompt, fault(call)) : serial(() => carryOut(dirs, prompt, fault(call))));
      call.output = r && r.output;
      return r;
    }
    if (String(opts.label).startsWith("again:")) {
      const file = lineAfter(prompt, "Use the Write tool to create this file:\n");
      const text = written(call, JSON.parse(between(prompt, "\n<<<RESULT\n", "\nRESULT>>>\n")));
      if (text !== null) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
      return { written: true };
    }
    const queue = queues.get(opts.label);
    const answer = queue && queue.length ? queue.shift() : byDefault;
    const r = await (typeof answer === "function" ? answer(call, serial, dirs) : answer);
    const file = resultFileIn(prompt);
    const text = r && file ? written(call, r) : null;
    if (text !== null) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    return r === null || r === undefined ? r : structuredClone(r);
  };
  // A barrier: every thunk runs, and one that throws gives null.
  const parallel = (thunks) => Promise.all(thunks.map((thunk) => Promise.resolve().then(thunk).then((r) => (r === null || r === undefined ? r : structuredClone(r))).catch(() => null)));
  // No barrier: each item goes through the stages on its own, and a stage that
  // throws drops it to null.
  const pipeline = (items, ...stages) => Promise.all(items.map((item, index) =>
    stages.reduce((prev, stage) => prev.then((value) => stage(value, item, index)), Promise.resolve(item)).catch(() => null)));
  return { calls, refused, logs, phases, sleeps, agent, parallel, pipeline, phase: (title) => phases.push(title), log: (message) => logs.push(message) };
}

// Runs the workflow to its end under the fake runtime, with the worktree's
// helper; gives what it returned or threw, and the runtime's record. No
// regression tests are written unless args.tests says otherwise, which the
// run's notes say (NO_TESTS): the tests of the track's tests pass tests
// themselves.
const NO_TESTS = "No regression tests were written in this run (args.tests off).";
async function deliver(dirs, args = {}, roles = {}, { fault = () => null, source = SOURCE, concurrent = true, written = (call, r) => JSON.stringify(r), installed = null, broken = {} } = {}) {
  const rt = runtime(dirs, roles, fault, concurrent, written, installed, broken);
  let result = null;
  let error = null;
  try {
    result = await compile(source)({ track: "board", helper, tests: "off", tries: 3, ...args }, rt.agent, rt.parallel, rt.pipeline, rt.phase, rt.log, NoDate, NoRandom);
  } catch (e) {
    error = e;
  }
  return { result, error, calls: rt.calls, refused: rt.refused, logs: rt.logs, phases: rt.phases, sleeps: rt.sleeps };
}

let testOps = 0;
// A step of the run as a courier runs it, from the test: the payload file,
// then the helper with the payload's hash.
async function helperStep(dirs, run, name, fields = {}) {
  const payload = JSON.stringify({ opId: `test-${name}-${++testOps}`, ...fields });
  const file = join(dirs.repo, ".omni", "runs", run, "in", `test-${name}-${testOps}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, payload);
  return JSON.parse((await sh(`node ${helper} ${name} --run ${run} --payload ${file} --hash ${fnv1a(payload)}`, dirs)).stdout).body;
}
// The next run's start, once a run has finished and given the lock up.
async function nextRun(dirs) {
  const op = `test-start-${++testOps}`;
  return JSON.parse((await sh(`node ${helper} start --op ${op} --track board --hash ${fnv1a(JSON.stringify({ opId: op, track: "board", force: false }))}`, dirs)).stdout).body.run;
}

// A run that died in the middle of a task: the task claimed for implementing
// and open in the delivery folder, with one commit, and the lock gone with the
// run's session. Gives the folder, the commit the task started from and its
// commit.
async function died(dirs, key, file) {
  const run = await nextRun(dirs);
  await helperStep(dirs, run, "claim", { key, stage: "implementing" });
  const { dir, base } = await helperStep(dirs, run, "task-open", { key });
  commit(dir, file);
  rmSync(join(dirs.repo, ".omni", "run.lock"));
  return { dir, base, head: git(dir, "rev-parse", "HEAD").trim() };
}

const couriersOf = (calls) => calls.filter((c) => c.label.startsWith("courier:"));
const agentsOf = (calls, label) => calls.filter((c) => c.label === label);
// The helper steps the run's couriers carried, in the order they were sent, a
// batch as each of its steps: the step's name, its fields, its opId and its
// courier's label. A courier sent again counts again.
const stepsOf = (calls) => couriersOf(calls).filter((c) => fileIn(c.prompt) !== null).flatMap((c) => {
  const name = commandIn(c.prompt).split(" --run ")[0].split(" ").pop();
  const { opId, ...payload } = JSON.parse(payloadIn(c.prompt));
  if (name !== "batch") return [{ name, fields: payload, opId, label: c.label }];
  return payload.steps.map((s, i) => ({ name: s.name, fields: s.fields, opId: `${opId}.${i + 1}`, label: c.label }));
});
// Those of one step, and of one story when a key is given.
const stepsNamed = (calls, name, key) => stepsOf(calls).filter((s) => s.name === name && (key === undefined || s.fields.key === key));
// The stages the board was asked to claim the story for, in order.
const claimsOf = (dirs, key) => dirs.state().calls.filter((c) => c.argv[0] === "story" && c.argv[1] === "claim" && c.argv[2] === key).map((c) => c.argv[c.argv.indexOf("--stage") + 1]);
// The claims and moves the run sent for the story, in order: "claim <stage>" or "move <status>".
const timeline = (dirs, key) => dirs.state().calls
  .filter((c) => c.argv[0] === "story" && (c.argv[1] === "claim" || c.argv[1] === "move") && c.argv[2] === key)
  .map((c) => (c.argv[1] === "claim" ? `claim ${c.argv[c.argv.indexOf("--stage") + 1]}` : `move ${c.argv[c.argv.indexOf("--to") + 1]}`));
// The run's claims and moves in the order the board got them: "claim <key> <stage>" or "move <key> <status>".
const boardLog = (dirs) => dirs.state().calls
  .filter((c) => c.argv[0] === "story" && (c.argv[1] === "claim" || c.argv[1] === "move"))
  .map((c) => `${c.argv[1]} ${c.argv[2]} ${c.argv[c.argv.indexOf(c.argv[1] === "claim" ? "--stage" : "--to") + 1]}`);
// The threads on the board besides the Run thread that start opens.
const questions = (dirs) => dirs.state().threads.filter((th) => !/^Run run-\d{8}-\d{6}-\d+$/.test(th.title));
const findingsOf = (dirs, key) => (dirs.story(key).findings || []).map((f) => [f.stage, f.text, f.files, f.resolved]);

// ---- the fake omni's phase rules ----------------------------------------------------

// A direct call acts as an agent, which always has an identity.
const omni = (dirs, ...argv) => spawnSync(join(dirs.bin, "omni"), argv, { cwd: dirs.repo, env: { ...dirs.env, OMNI_RUN: "r", OMNI_ROLE: "test" }, encoding: "utf8" });

test("the fake refuses a claim from a status that is not its stage's waiting state, changing nothing, and claims from the waiting state", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { status: "implemented" })]);

  const refused = omni(dirs, "story", "claim", "US-1", "--run", "r", "--stage", "review");
  const claimed = omni(dirs, "story", "claim", "US-2", "--run", "r", "--stage", "review");

  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /not_waiting/);
  assert.deepEqual(dirs.story("US-1"), story("US-1"));
  assert.equal(claimed.status, 0);
  assert.equal(dirs.story("US-2").status, "review");
  assert.deepEqual(dirs.story("US-2").holder, { run: "r", stage: "review" });
});

test("the fake's holder moving an implementing story to implemented clears the holder", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "implementing", holder: { run: "r", stage: "implementing" } })]);

  const moved = omni(dirs, "story", "move", "US-1", "--run", "r", "--to", "implemented");

  assert.equal(moved.status, 0);
  assert.equal(dirs.story("US-1").status, "implemented");
  assert.equal(dirs.story("US-1").holder, null);
});

test("the fake's release returns each working story to its stage's waiting state with no holder", (t) => {
  const dirs = scratch(t, [
    story("US-1", { status: "implementing", holder: { run: "r", stage: "implementing" } }),
    story("US-2", { status: "review", holder: { run: "r", stage: "review" } }),
    story("US-3", { status: "testing", holder: { run: "r", stage: "testing" } }),
  ]);

  omni(dirs, "story", "release", "US-1", "--run", "r");
  omni(dirs, "story", "release", "US-2", "--run", "r");
  omni(dirs, "story", "release", "US-3", "--run", "r");

  assert.deepEqual(dirs.state().stories.map((s) => [s.key, s.status, s.holder, s.blocked]), [["US-1", "backlog", null, false], ["US-2", "implemented", null, false], ["US-3", "reviewed", null, false]]);
});

test("the fake's block on a story held in testing returns it to reviewed with no holder and blocked", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "testing", holder: { run: "r", stage: "testing" } })]);

  omni(dirs, "story", "block", "US-1", "--run", "r");

  assert.equal(dirs.story("US-1").status, "reviewed");
  assert.equal(dirs.story("US-1").holder, null);
  assert.equal(dirs.story("US-1").blocked, true);
});

test("the fake leaves out of pickable a backlog story whose planned file a reviewed story changed, and lists it once that story is done", (t) => {
  const dirs = scratch(t, [
    story("US-1", { status: "reviewed", files_planned: ["src/other.rs"], files_changed: ["src/board.rs"] }),
    story("US-2", { files_planned: ["src/board.rs"] }),
  ]);

  const whileReviewed = omni(dirs, "story", "list", "--pickable").stdout;
  omni(dirs, "story", "move", "US-1", "--run", "r", "--to", "done");
  const onceDone = omni(dirs, "story", "list", "--pickable").stdout;

  assert.equal(whileReviewed, "");
  assert.equal(onceDone, "US-2\n");
});

// ---- the courier --------------------------------------------------------------------

test("the script's own fnv1a agrees with the helper's on ASCII, Unicode, emoji and CRLF strings", () => {
  const declared = SOURCE.match(/^function fnv1a\(text\) \{\n[\s\S]*?\n\}$/m);
  assert.ok(declared, "the script declares function fnv1a(text)");
  const scriptFnv1a = new Function(`${declared[0]}\nreturn fnv1a`)();

  for (const s of ["", "a", "foobar", '{"opId":"claim-US-1-1","key":"US-1"}', "naïve café", "日本語のテキスト", "😀 grinning 🎉", "line one\r\nline two\r\n"]) {
    assert.equal(scriptFnv1a(s), fnv1a(s), JSON.stringify(s));
  }
});

test("a courier is a haiku agent at low effort with the schema {exitCode, output}: it writes the payload to <root>/.omni/runs/<run>/in/<opId>.json and runs node <helper> <step> --run --payload --hash in a Bash call with the timeout at 600000, steps that always follow each other as one batch, named after them; start goes by flags, its track quoted and --force from args.force", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t);

  const { result, error, calls, phases } = await deliver(dirs, { track: "Bob's board", force: true });

  assert.equal(error, null);
  const couriers = couriersOf(calls);
  assert.deepEqual(couriers.map((c) => c.label), ["courier:start", "courier:unblock-pass+retry-pass+clarity-pending", "courier:list", "courier:finish"]);
  for (const c of couriers) {
    assert.deepEqual([c.model, c.effort, c.agentType, c.schema.required], ["haiku", "low", "omni-courier", ["exitCode", "output"]]);
    assert.match(c.prompt, /\. Run the helper\. Use the Bash tool, with its timeout set to 600000, to run this command exactly as written, once:\n/);
  }
  const startHash = fnv1a(JSON.stringify({ opId: "start-1", track: "Bob's board", force: true }));
  assert.deepEqual([fileIn(couriers[0].prompt), commandIn(couriers[0].prompt)], [null, `node ${helper} start --op start-1 --track 'Bob'\\''s board' --force --hash ${startHash}`]);
  const file = join(dirs.repo, ".omni", "runs", result.run, "in", "unblock-pass-retry-pass-clarity-pending-1.json");
  const payload = JSON.stringify({ opId: "unblock-pass-retry-pass-clarity-pending-1", steps: [{ name: "unblock-pass", fields: {} }, { name: "retry-pass", fields: { tries: 3 } }, { name: "clarity-pending", fields: {} }] });
  assert.deepEqual([fileIn(couriers[1].prompt), payloadIn(couriers[1].prompt), commandIn(couriers[1].prompt)], [file, payload, `node ${helper} batch --run ${result.run} --payload ${file} --hash ${fnv1a(payload)}`]);
  const list = join(dirs.repo, ".omni", "runs", result.run, "in", "list-1.json");
  assert.deepEqual([fileIn(couriers[2].prompt), payloadIn(couriers[2].prompt), commandIn(couriers[2].prompt)], [list, '{"opId":"list-1"}', `node ${helper} list --run ${result.run} --payload ${list} --hash ${fnv1a('{"opId":"list-1"}')}`]);
  assert.deepEqual([result.track, result.branch, JSON.parse(readFileSync(join(dirs.repo, ".omni", "runs", result.run, "run.json"), "utf8")).track], ["Bob's board", "deliver/bob-s-board", "Bob's board"]);
  assert.deepEqual(phases, ["Start", "Unblock", "Deliver", "Report"]);
});

test("without args.helper a courier runs ~/.claude/omni/deliver-step.mjs, for its shell to expand; a courier that returns nothing is sent 3 times more with the same prompt, and then the run stops, naming the step", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t);

  const { error, calls, logs } = await deliver(dirs, { helper: undefined }, {}, { fault: () => "nothing" });

  const couriers = couriersOf(calls);
  assert.equal(couriers.length, 4);
  assert.equal(new Set(couriers.map((c) => c.prompt)).size, 1);
  assert.match(commandIn(couriers[0].prompt), /^node ~\/\.claude\/omni\/deliver-step\.mjs start --op start-1 --track 'board' --hash [0-9a-f]{8}$/);
  assert.equal(error.message, "courier:start: the courier returned nothing, after 3 retries");
  assert.deepEqual(logs, [1, 2, 3].map((i) => `courier:start: the courier returned nothing; trying again (${i} of 3)`));
});

test("an arg that is no option, or a value its option does not take, stops the run before its first agent, with an error that names the arg and what it takes; implementers, reviewers and checks take any value, and checks, which the workflow no longer runs, leaves a note", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t);
  const options = "track, storyLimit, force, clarity, tests, tries, models, agentTypes, helper, implementers, reviewers, checks";
  const refused = [
    [{ storylimit: 3 }, `args has no option storylimit: the options are ${options}`],
    [{ storyLimit: "3" }, 'args.storyLimit takes a whole number above 0, not "3"'],
    [{ storyLimit: 0 }, "args.storyLimit takes a whole number above 0, not 0"],
    [{ tries: "3" }, 'args.tries takes a whole number above 0, not "3"'],
    [{ tries: 2.5 }, "args.tries takes a whole number above 0, not 2.5"],
    [{ force: "yes" }, 'args.force takes true or false, not "yes"'],
    [{ clarity: 0 }, "args.clarity takes true or false, not 0"],
    [{ tests: false }, "args.tests takes end, now, off or task, not false"],
    [{ tests: "never" }, 'args.tests takes end, now, off or task, not "never"'],
    [{ models: ["opus"] }, 'args.models takes an object, not ["opus"]'],
    [{ agentTypes: null }, "args.agentTypes takes an object, not null"],
    [{ helper: 3 }, "args.helper takes a string, not 3"],
  ];
  for (const [args, message] of refused) {
    const { error, calls } = await deliver(dirs, args);

    assert.deepEqual([error && error.message, calls], [message, []], JSON.stringify(args));
  }

  const { result, error } = await deliver(dirs, { implementers: "3", reviewers: null, checks: "make lint" });

  assert.equal(error, null);
  assert.ok(result.notes.includes("The workflow runs no check command of its own: args.checks has no effect. Each task's verifier runs the code's checks itself."), result.notes.join("\n"));
});

test("a courier that returns nothing, miscopies the payload or changes the output is sent again with the same opId, on courierRetry from the first miscopy on: the helper refuses the miscopy and answers the repeat from its record, so the claim is made once and the story goes on", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const faults = ["nothing", "payload", "output"];
  let tries = 0;
  // The claim for implementing goes in one call with the context and the task's opening in the delivery folder.
  const first = "courier:claim+context+task-open:US-1";
  const fault = (call) => (call.label === first && tries < faults.length ? faults[tries++] : null);

  const { result, error, calls, logs } = await deliver(dirs, {}, {}, { fault });

  assert.equal(error, null);
  const claims = agentsOf(calls, first);
  assert.equal(claims.length, 4, "four tries of the first claim");
  assert.equal(new Set(claims.map((c) => c.prompt)).size, 1);
  // After the first miscopy every try goes to courierRetry.
  assert.deepEqual(claims.map((c) => c.model), ["haiku", "haiku", "opus", "opus"]);
  assert.equal(fileIn(claims[0].prompt), join(dirs.repo, ".omni", "runs", result.run, "in", "claim-context-task-open-US-1-1.json"));
  assert.deepEqual(claimsOf(dirs, "US-1"), ["implementing", "review", "testing"]);
  const retries = logs.filter((l) => l.startsWith(`${first}: `));
  assert.equal(retries.length, 3);
  assert.equal(retries[0], `${first}: the courier returned nothing; trying again (1 of 3)`);
  assert.match(retries[1], /^courier:claim\+context\+task-open:US-1: the helper received another payload than the script sent: the payload hashes to [0-9a-f]{8}, not [0-9a-f]{8}: write it again exactly; trying again \(2 of 3\)$/);
  assert.equal(retries[2], `${first}: its output does not match its hash: the courier changed it; trying again (3 of 3)`);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "done" }]);
});

test("a clean story takes 7 courier calls from its claim to its landing: steps that always follow each other go in one call, and none of them is a job", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] })]);
  const roles = {
    "impl:US-1": [built("src/badge.rs", { decisions: [{ question: "Which red?", choice: "#c00" }] })],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "done" }]);
  const own = (label) => label.endsWith(":US-1");
  const labels = couriersOf(calls).map((c) => c.label).filter(own);
  assert.deepEqual(labels.slice(labels.indexOf("courier:claim+context+task-open:US-1")), [
    "courier:claim+context+task-open:US-1",
    "courier:decision+task-ready:US-1",
    "courier:files+move:US-1",
    "courier:claim+context:US-1",
    "courier:move:US-1",
    "courier:claim+task-ready+context:US-1",
    "courier:work-back+work-clean+task-land:US-1",
  ]);
  // The steps, in their order.
  const sent = stepsOf(calls).filter((s) => own(s.label)).map((s) => s.name);
  assert.deepEqual(sent.slice(sent.indexOf("claim")), ["claim", "context", "task-open", "decision", "task-ready", "files", "move", "claim", "context", "move", "claim", "task-ready", "context", "work-back", "work-clean", "task-land"]);
  assert.deepEqual(stepsOf(calls).filter((s) => s.name.startsWith("job-")), []);
  assert.deepEqual(timeline(dirs, "US-1"), ["claim implementing", "move implemented", "claim review", "move reviewed", "claim testing", "move done"]);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: "#c00", by: "agent" }]);
});

test("a step that fails is sent again with the same opId, which carries the failed write on: a question whose thread create failed opens one thread", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  let tries = 0;
  const fault = (call) => {
    if (call.label === "courier:thread-open:US-1") {
      if (tries++ === 0) dirs.env.FAKE_OMNI_FAIL = "thread";
      else delete dirs.env.FAKE_OMNI_FAIL;
    }
    return null;
  };
  const roles = { "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }] };

  const { error, calls, logs } = await deliver(dirs, {}, roles, { fault });

  assert.equal(error, null);
  const opens = agentsOf(calls, "courier:thread-open:US-1");
  assert.deepEqual([opens.length, opens[0].prompt === opens[1].prompt], [2, true]);
  assert.ok(logs.includes("courier:thread-open:US-1: thread-open failed: thread create failed; trying again (1 of 3)"), logs.join("\n"));
  const [question] = questions(dirs);
  assert.deepEqual([questions(dirs).length, question.title, question.posts.length], [1, "US-1: Which colour is the badge?", 1]);
  assert.deepEqual([dirs.story("US-1").blocked, dirs.story("US-1").links], [true, [{ thread_id: question.id, label: "question" }]]);
});

test("a courier's output may carry other lines around the helper's answer, as a shell or node prints them: the last line that starts as the answer does, with {\"body\":, is read", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t);

  const { result, error, logs } = await deliver(dirs, {}, {}, { fault: () => "noisy" });

  assert.equal(error, null);
  assert.match(result.run, /^run-\d{8}-\d{6}-\d+$/);
  assert.deepEqual(logs.filter((l) => l.includes("trying again")), []);
});

test("a step the helper refuses for good, with retry false, is not sent again: a start against the lock of a live run stops the run at once, after one courier", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t);
  const now = new Date().toISOString();
  mkdirSync(join(dirs.repo, ".omni"), { recursive: true });
  writeFileSync(join(dirs.repo, ".omni", "run.lock"), JSON.stringify({ run: "run-20261107-090000-1", track: "billing", pid: liveProcess(t), op: "start-1", started: now, heartbeat: now }));

  const { error, calls, logs } = await deliver(dirs);

  assert.equal(couriersOf(calls).length, 1);
  assert.match(error.message, /^courier:start: start failed: the tree is held by run run-20261107-090000-1 for track billing, .*start with force if that run is dead$/);
  assert.deepEqual(logs, []);
});

// ---- clarity ------------------------------------------------------------------------

test("clarity records a criterion that names a test as a test obligation and a minor gap's recommendation as agent decisions, sends the 3 blocking gaps of most impact to the council, scope first, then data and security, UX and technical, and defers the rest by the cap", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge has a colour", human_check: false }, { text: "A regression test covers the badge", human_check: false }] }), story("US-2")]);
  const gaps = [
    gap("Which font is the badge in?", "technical"),
    gap("Who may see the badge?", "data_security"),
    gap("Does the badge show on phones?", "ux"),
    gap("Is the badge in this story at all?", "scope"),
    gap("What does the badge count?", "scope"),
    gap("Which shade of red?", "ux", { blocking: false, recommendation: "Crimson" }),
  ];
  const quoted = vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" });
  const roles = {
    "clarity:US-1": [{ testObligations: [1], gaps }],
    "clarity:US-2": [null],
    ...councilOf("US-1", [quoted, quoted, quoted], [vote(1), vote(1), vote(1)], [vote(1), vote(1), vote(1)]),
  };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const decisions = dirs.story("US-1").decisions;
  const deferred = "Blue (deferred by the cap: a story asks at most 3 blocking questions)";
  assert.deepEqual(decisions.slice(0, 4), [
    { question: 'Is "A regression test covers the badge" behaviour or a test?', choice: "treated as a test obligation: the lane's test author owns it, and the verifier skips it", by: "agent" },
    { question: "Which shade of red?", choice: "Crimson", by: "agent" },
    { question: "Does the badge show on phones?", choice: deferred, by: "agent" },
    { question: "Which font is the badge in?", choice: deferred, by: "agent" },
  ]);
  const asked = ["Is the badge in this story at all?", "What does the badge count?", "Who may see the badge?"];
  assert.deepEqual(agentsOf(calls, "council:US-1:spec").map((c) => questionIn(c.prompt)).sort(), asked.sort());
  assert.deepEqual(decisions.slice(4).map((d) => d.question).sort(), asked.sort());
  for (const d of decisions.slice(4)) assert.deepEqual([d.choice, d.by], ['Red (council: "Badges are red" (doc doc-spec node n1))', "agent"]);
  assert.deepEqual([questions(dirs), dirs.story("US-1").blocked], [[], false]);
  assert.deepEqual(result.clarity, [{ key: "US-1", obligations: 1, minor: 1, deferred: 2, settled: 3, threads: [] }]);
  assert.deepEqual(result.council, { settled: 3, majority: 0, asked: 0 });
  // A check that returned nothing records nothing, and keeps its story out of delivery.
  const seen = JSON.parse(readFileSync(join(dirs.repo, ".omni", "clarity.json"), "utf8"));
  assert.deepEqual([Object.keys(seen), claimsOf(dirs, "US-2")], [["US-1"], []]);
  assert.ok(logs.includes("US-2: the clarity check returned nothing; the story is not delivered in this run, and is checked again at the next start"), logs.join("\n"));
});

test("the council settles a question all three members pick the same option for when a quote supports it, or all three call it minor, as an agent decision with no thread; a split question, or an unquoted one not all call minor, opens a thread with each member's pick and evidence, and the majority's pick or else the asker's as the recommendation", { timeout: 60000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3", "US-4", "US-5"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  const quoted = vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" });
  const roles = {
    ...Object.fromEntries(keys.map((key) => [`clarity:${key}`, [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }]])),
    ...councilOf("US-1", [quoted], [vote(1)], [vote(1)]),
    ...councilOf("US-2", [vote(2, { minor: true })], [vote(2, { minor: true })], [vote(2, { minor: true })]),
    ...councilOf("US-3", [quoted], [vote(2)], [vote(2)]),
    ...councilOf("US-4", [vote(1)], [vote(2)], [vote(0)]),
    ...councilOf("US-5", [vote(1)], [vote(1)], [vote(1, { minor: true })]),
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which colour is the badge?", choice: 'Red (council: "Badges are red" (doc doc-spec node n1))', by: "agent" }]);
  assert.deepEqual(dirs.story("US-2").decisions, [{ question: "Which colour is the badge?", choice: "Blue (council: all three members call the gap minor)", by: "agent" }]);
  assert.deepEqual(keys.map((key) => dirs.story(key).blocked), [false, false, true, true, true]);
  const threads = new Map(questions(dirs).map((th) => [th.id, th]));
  const bodyOf = (key) => threads.get(dirs.story(key).links[0].thread_id).posts[0].body;
  assert.deepEqual(["US-3", "US-4", "US-5"].map((key) => threads.get(dirs.story(key).links[0].thread_id).title), ["US-3: Which colour is the badge?", "US-4: Which colour is the badge?", "US-5: Which colour is the badge?"]);
  assert.equal(bodyOf("US-3"), `Which colour is the badge?

Criterion: The badge has a colour

Asked by the clarity check.

Options:
1. Red
2. Blue

The council: it did not settle this, in one round with each member on its own:
- The spec docs and decisions: option 1, Red; evidence: "Badges are red" (doc doc-spec node n1); minor: no
- The code: option 2, Blue; evidence: no evidence; minor: no
- What the user would expect: option 2, Blue; evidence: no evidence; minor: no

Recommendation: Blue (the council's majority)

Why: "warning colour"
`);
  assert.match(bodyOf("US-4"), /\nRecommendation: Blue \(the recommendation of the clarity check\)\n/);
  assert.match(bodyOf("US-5"), /- What the user would expect: option 1, Red; evidence: no evidence; minor: yes\n\nRecommendation: Red \(the council's majority\)\n/);
  assert.deepEqual(["US-3", "US-4", "US-5"].map((key) => dirs.story(key).decisions), [[], [], []]);
  assert.deepEqual(result.council, { settled: 2, majority: 0, asked: 3 });
});

test("the council settles a question two of the three members pick the same option for when the two quote their sources, as an agent decision that says 2 of 3 and names the third member's pick, and counts it as settled by a majority", { timeout: 60000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  const spec = vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" });
  const code = vote(1, { quote: "const BADGE = RED", source: "src/badge.rs:4" });
  const roles = {
    ...Object.fromEntries(keys.map((key) => [`clarity:${key}`, [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }]])),
    ...councilOf("US-1", [spec], [code], [vote(2, { quote: "Blue is calm", source: "doc doc-ux node n2" })]),
    ...councilOf("US-2", [spec], [vote(0)], [vote(1, { quote: "Users expect red", source: "doc doc-ux node n3" })]),
    ...councilOf("US-3", [null], [code], [vote(1, { quote: "Users expect red", source: "doc doc-ux node n3" })]),
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(keys.map((key) => dirs.story(key).decisions), [
    [{ question: "Which colour is the badge?", choice: 'Red (council, 2 of 3: "Badges are red" (doc doc-spec node n1); "const BADGE = RED" (src/badge.rs:4); dissent: What the user would expect: option 2, Blue)', by: "agent" }],
    [{ question: "Which colour is the badge?", choice: 'Red (council, 2 of 3: "Badges are red" (doc doc-spec node n1); "Users expect red" (doc doc-ux node n3); dissent: The code: no option)', by: "agent" }],
    [{ question: "Which colour is the badge?", choice: 'Red (council, 2 of 3: "const BADGE = RED" (src/badge.rs:4); "Users expect red" (doc doc-ux node n3); dissent: The spec docs and decisions: returned nothing)', by: "agent" }],
  ]);
  assert.deepEqual([questions(dirs), keys.map((key) => dirs.story(key).blocked)], [[], [false, false, false]]);
  assert.deepEqual(result.council, { settled: 3, majority: 3, asked: 0 });
});

test("a question two members pick the same option for, only one of them with a quote, is settled as an agent decision that says 2 of 3, quotes that one and names the third member's pick", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
    ...councilOf("US-1", [vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" })], [vote(1, { quote: "", source: "src/badge.rs:4" })], [vote(2, { quote: "Blue is calm", source: "doc doc-ux node n2" })]),
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([dirs.story("US-1").decisions, dirs.story("US-1").blocked], [[{ question: "Which colour is the badge?", choice: 'Red (council, 2 of 3: "Badges are red" (doc doc-spec node n1); dissent: What the user would expect: option 2, Blue)', by: "agent" }], false]);
  assert.deepEqual(questions(dirs), []);
  assert.deepEqual(result.council, { settled: 1, majority: 1, asked: 0 });
});

test("a question two members pick the same option for, neither of them with a quote, goes to the human, with the majority's pick as the recommendation, and counts as asked, not settled by a majority", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
    ...councilOf("US-1", [vote(1, { quote: "", source: "" })], [vote(1, { quote: "", source: "src/badge.rs:4" })], [vote(2, { quote: "Blue is calm", source: "doc doc-ux node n2" })]),
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([dirs.story("US-1").decisions, dirs.story("US-1").blocked], [[], true]);
  const [thread] = questions(dirs);
  assert.match(thread.posts[0].body, /\n- The code: option 1, Red; evidence: no evidence; minor: no\n[\s\S]*\nRecommendation: Red \(the council's majority\)\n/);
  assert.deepEqual(result.council, { settled: 0, majority: 0, asked: 1 });
});
test("a question each member picks a different option for goes to the human, though every member quotes its source, and counts as asked, not settled by a majority", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux", { options: ["Red", "Blue", "Green"] })] }],
    ...councilOf("US-1", [vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" })], [vote(2, { quote: "const BADGE = BLUE", source: "src/badge.rs:4" })], [vote(3, { quote: "Green means go", source: "doc doc-ux node n2" })]),
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([dirs.story("US-1").decisions, dirs.story("US-1").blocked], [[], true]);
  const [thread] = questions(dirs);
  assert.match(thread.posts[0].body, /\nRecommendation: Blue \(the recommendation of the clarity check\)\n/);
  assert.deepEqual(result.council, { settled: 0, majority: 0, asked: 1 });
});

test("a story's clarity councils write their answers one at a time: two questions sent to the human leave two threads linked from the story, though its reads are slow", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  // Each read of the story takes 300 ms: thread-opens at once would each link
  // the story from what they read, and the second would drop the first's.
  Object.assign(dirs.env, { FAKE_OMNI_HANG_AFTER: "story read US-1", FAKE_OMNI_HANG_MS: "300" });
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "scope"), gap("Which size is the badge?", "ux")] }],
    ...councilOf("US-1", [vote(1), vote(1)], [vote(2), vote(2)], [vote(0), vote(0)]),
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const threads = questions(dirs);
  assert.deepEqual(threads.map((th) => th.title).sort(), ["US-1: Which colour is the badge?", "US-1: Which size is the badge?"]);
  assert.deepEqual(dirs.story("US-1").links.map((l) => l.thread_id).sort(), threads.map((th) => th.id).sort());
  assert.deepEqual([dirs.story("US-1").blocked, result.clarity[0].threads.length], [true, 2]);
});

test("every clarity council of a story is waited for, even when another one's answer cannot be written: what was settled stays, and the story is not recorded, so the next start checks it again", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  let sitting = 0;
  // The first question's members take a second; the second's are at once, and its thread cannot be created.
  const slow = (answer) => async () => {
    sitting++;
    await pause(1000);
    sitting--;
    return answer;
  };
  const quoted = vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" });
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "scope"), gap("Which size is the badge?", "ux")] }],
    ...councilOf("US-1", [slow(quoted), vote(1)], [slow(vote(1)), vote(2)], [slow(vote(1)), vote(0)]),
  };
  const fault = (call) => {
    if (call.label === "courier:thread-open:US-1") dirs.env.FAKE_OMNI_FAIL = "thread";
    return null;
  };

  const { result, error, logs } = await deliver(dirs, {}, roles, { fault });

  assert.equal(error, null);
  assert.equal(sitting, 0, "no council sits on after the run");
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which colour is the badge?", choice: 'Red (council: "Badges are red" (doc doc-spec node n1))', by: "agent" }]);
  assert.deepEqual([questions(dirs), result.clarity], [[], []]);
  assert.ok(logs.some((l) => l.startsWith('US-1: the clarity check failed: a question was neither settled nor asked: "Which size is the badge?": ')), logs.join("\n"));
  delete dirs.env.FAKE_OMNI_FAIL;
  assert.deepEqual((await helperStep(dirs, await nextRun(dirs), "clarity-pending")).keys, ["US-1"]);
});

test("at most 2 councils run at once: of the three questions of one clarity check, the third council sits once one of the first two has ended, and the three members of a council run together", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const members = new Map();
  let peak = 0;
  let together = 0;
  // Each member takes a second; a council, that of one question, runs while one of its members does.
  const slow = (answer) => async (call) => {
    const question = questionIn(call.prompt);
    members.set(question, (members.get(question) || 0) + 1);
    peak = Math.max(peak, [...members.values()].filter((n) => n > 0).length);
    together = Math.max(together, members.get(question));
    await pause(1000);
    members.set(question, members.get(question) - 1);
    return answer;
  };
  const quoted = vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" });
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux"), gap("Which size is the badge?", "ux"), gap("Which font is the badge in?", "ux")] }],
    ...councilOf("US-1", [slow(quoted), slow(quoted), slow(quoted)], [slow(vote(1)), slow(vote(1)), slow(vote(1))], [slow(vote(1)), slow(vote(1)), slow(vote(1))]),
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([peak, together], [2, 3]);
  assert.equal(calls.filter((c) => c.label.startsWith("council:")).length, 9);
  assert.equal(dirs.story("US-1").decisions.length, 3);
  assert.deepEqual(result.council, { settled: 3, majority: 0, asked: 0 });
});

// ---- deliver: implement and review ---------------------------------------------------------

test("a story is claimed, opened in the delivery folder for an implementer on sonnet, records its files, moves to implemented, is claimed for review, and a reviewer on opus meeting every criterion moves it to reviewed, from where its test turn lands it on deliver/<slug>", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }, { text: "It looks right", human_check: true }] })]);
  const roles = { "impl:US-1": [built("src/badge.rs")] };
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(timeline(dirs, "US-1"), ["claim implementing", "move implemented", "claim review", "move reviewed", "claim testing", "move done"]);
  const done = dirs.story("US-1");
  assert.deepEqual([done.status, done.holder, done.blocked, done.files_changed], ["done", null, false, ["src/badge.rs"]]);
  assert.deepEqual([agentsOf(calls, "impl:US-1").map((c) => c.model), agentsOf(calls, "review:US-1").map((c) => c.model)], [["sonnet"], ["opus"]]);
  assert.ok(agentsOf(calls, "impl:US-1")[0].prompt.includes(`\n## Your worktree\n${dirs.work} (branch deliver/board), the delivery folder: this story starts from the commit ${head}, its base, the last one that landed, and its commits come after it. Work only there: cd into it first, and run every command there. Stay on deliver/board: never check out or create a branch, and never amend or reset a commit that was there when you started.\n`), agentsOf(calls, "impl:US-1")[0].prompt);
  assert.ok(agentsOf(calls, "review:US-1")[0].prompt.includes(`\n## The change\nThe delivery folder ${dirs.work}, on the branch deliver/board: the story's commits come after ${head}, its base, the last commit that landed. See the diff with \`git -C ${dirs.work} diff ${head}..HEAD\` and read the changed files there. Stay on deliver/board: never check out or create a branch, and never amend or reset a commit that was there when you started.\n`), agentsOf(calls, "review:US-1")[0].prompt);
  const tip = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();
  assert.deepEqual([git(dirs.repo, "log", "--format=%s", `${head}..${tip}`).trim(), landedOf(dirs), where(dirs.work), git(dirs.repo, "branch", "--list", "story/*")], ["feat: src/badge.rs", tip, [tip, "deliver/board", ""], ""]);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "done" }]);
  assert.equal(git(dirs.repo, "rev-parse", "--abbrev-ref", "HEAD").trim(), "main");
});

test("an implementer that returns nothing is asked again after 30 s and after 2 minutes, and then has its story released with no attempt used; one that is blocked gives the story a finding of the stage implementing with its summary, which uses a try, and the story goes on to its next try with no thread; one that is ready has its decisions recorded as the agent's", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2"), story("US-3")]);
  const roles = {
    "impl:US-1": [null, null, null],
    "impl:US-2": [{ status: "blocked", summary: "The badge API is missing from the spec." }],
    "impl:US-3": [built("src/badge.rs", { decisions: [{ question: "Which file holds the badge?", choice: "src/badge.rs" }] })],
  };

  const { result, error, calls, logs, sleeps } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const outcome = (key) => result.outcomes.find((o) => o.key === key);
  assert.deepEqual(outcome("US-1"), { key: "US-1", outcome: "no_result", detail: "the implementer returned nothing, 3 times; the story is released without using an attempt" });
  assert.deepEqual([agentsOf(calls, "impl:US-1").length, sleeps], [3, [30, 120]]);
  assert.ok(logs.includes("US-1: the implementer returned nothing; asking again in 30 s, with no attempt used"), logs.join("\n"));
  assert.deepEqual([dirs.story("US-1").status, dirs.story("US-1").holder, dirs.story("US-1").blocked, dirs.story("US-1").findings || []], ["backlog", null, false, []]);
  assert.deepEqual(questions(dirs), []);
  assert.deepEqual(findingsOf(dirs, "US-2"), [["implementing", "[attempt 1] The badge API is missing from the spec.", [], true]]);
  assert.match(agentsOf(calls, "impl:US-2")[1].prompt, /attempt 2 of 3/);
  assert.deepEqual([outcome("US-2"), dirs.story("US-2").status, dirs.story("US-2").blocked, dirs.story("US-2").links], [{ key: "US-2", outcome: "done" }, "done", false, []]);
  assert.deepEqual(dirs.story("US-3").decisions, [{ question: "Which file holds the badge?", choice: "src/badge.rs", by: "agent" }]);
  assert.equal(dirs.story("US-3").status, "done");
});

test("a story whose delivery throws is released to its waiting state with no thread, not blocked, with no new finding and no try used, its outcome failed with the error, and the run does not claim it again: here the task's record is gone while its commit is in the delivery folder, which the helper refuses for good, so its courier is not sent again", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] })]);
  const roles = {
    "impl:US-1": [async (call, serial) => {
      await serial(() => commit(worktreeIn(call.prompt), "src/badge.rs"));
      return { status: "ready", summary: "Built.", decisions: [], commits: [] };
    }],
    "review:US-1": [async (call, serial, d) => {
      await serial(() => rmSync(join(d.repo, ".omni", "task-board.json")));
      return reviewed("fail", { unmet: { 0: "Pink" } })(call, serial, d);
    }],
  };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(questions(dirs), []);
  assert.equal(stepsNamed(calls, "task-open", "US-1").length, 2, "one for each attempt, and no retry of the refusal");
  assert.deepEqual(logs.filter((l) => l.startsWith("courier:rework+context+task-open:US-1: ")), []);
  const done = dirs.story("US-1");
  assert.deepEqual([done.status, done.holder, done.blocked, done.links], ["backlog", null, false, []]);
  // The review's finding of attempt 1 stays as it was: the error adds none, and uses no try.
  assert.deepEqual(findingsOf(dirs, "US-1").map(([stage, text, , resolved]) => [stage, text.startsWith("[attempt 1] "), resolved]), [["review", true, false]]);
  assert.deepEqual(stepsNamed(calls, "finding", "US-1").map((s) => s.fields.counts), [true]);
  assert.deepEqual(claimsOf(dirs, "US-1"), ["implementing", "review", "implementing"]);
  assert.equal(result.outcomes.length, 1);
  assert.deepEqual([result.outcomes[0].key, result.outcomes[0].outcome, "thread" in result.outcomes[0]], ["US-1", "failed", false]);
  assert.match(result.outcomes[0].detail, /^courier:rework\+context\+task-open:US-1: task-open failed: \S+ is at [0-9a-f]{7}, not at [0-9a-f]{7}, the landed commit of deliver\/board, so US-1 cannot start in it$/);
});

test("a second story stopped by the same error, its key aside, stops the run taking stories with no thread and one note that names both stories and the error: every story is only released, not blocked, with no finding", { timeout: 60000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3", "US-4", "US-5"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  // A lasting cause: the deliver branch is deleted before any story is delivered.
  const roles = { "clarity:US-1": [async (call, serial) => {
    await serial(() => git(dirs.repo, "update-ref", "-d", "refs/heads/deliver/board"));
    return { testObligations: [], gaps: [] };
  }] };

  const { result, error, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(questions(dirs), []);
  const [, first, second] = result.halted.match(/^(US-\d) and (US-\d) stopped on the same error$/);
  const stops = result.notes.filter((n) => n.includes("stopped on the same error"));
  assert.equal(stops.length, 1, result.notes.join("\n"));
  assert.match(stops[0], new RegExp(`^The run took no new story once ${first} and ${second} stopped on the same error: courier:claim\\+context\\+task-open:US-\\d: task-open failed: `));
  assert.ok(logs.includes(`The run takes no new story: ${first} and ${second} stopped on the same error`), logs.join("\n"));
  for (const key of keys) assert.deepEqual([dirs.story(key).status, dirs.story(key).holder, dirs.story(key).blocked, dirs.story(key).links, dirs.story(key).findings || []], ["backlog", null, false, [], []], key);
  assert.deepEqual(claimsOf(dirs, "US-5"), []);
  assert.ok(result.outcomes.length >= 2 && result.outcomes.every((o) => o.outcome === "failed" && /task-open failed: /.test(o.detail) && !("thread" in o)), JSON.stringify(result.outcomes));
});

test("the breaker takes a story's key out of an error only where it stands as a word of its own: two stories stopped by an error that names the branch deliver/us-10, one of them us-1, trip it", { timeout: 60000 }, async (t) => {
  const keys = ["us-1", "us-2"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  // A lasting cause whose error holds us-1 inside a longer word: the deliver branch of the track us-10 is deleted.
  const roles = { "clarity:us-1": [async (call, serial) => {
    await serial(() => git(dirs.repo, "update-ref", "-d", "refs/heads/deliver/us-10"));
    return { testObligations: [], gaps: [] };
  }] };

  const { result, error } = await deliver(dirs, { track: "us-10" }, roles);

  assert.equal(error, null);
  assert.match(result.halted, /^(us-1 and us-2|us-2 and us-1) stopped on the same error$/);
  assert.deepEqual(questions(dirs), []);
});

test("a story whose implementer committed on another branch reaches an implementer again: task-ready's wrong_branch uses an attempt, its finding names the branch and the commits that would not land, and the next implementer, in the same folder, brings them onto deliver/<slug>, where they land; no story stops on an error", { timeout: 120000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  const side = async (call, serial) => {
    const key = call.label.split(":")[1];
    await serial(() => {
      const wt = worktreeIn(call.prompt);
      git(wt, "checkout", "-q", "-b", `side-${key}`);
      commit(wt, `${key}.txt`);
    });
    return { status: "ready", summary: "Built.", decisions: [], commits: [] };
  };
  // Does what the finding on the board says: back on deliver/board, with the commit it names brought over.
  const picks = async (call, serial, d) => {
    const [, named] = d.story(call.label.split(":")[1]).findings.at(-1).text.match(/would be lost \(([0-9a-f]{7}) /);
    await serial(() => {
      git(worktreeIn(call.prompt), "checkout", "-q", "deliver/board");
      git(worktreeIn(call.prompt), "cherry-pick", named);
    });
    return { status: "ready", summary: "Picked.", decisions: [], commits: [] };
  };
  const roles = { "impl:US-1": [side, picks], "impl:US-2": [side, picks] };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  for (const key of ["US-1", "US-2"]) {
    const sideCommit = git(dirs.repo, "log", "-1", "--format=%h %s", `side-${key}`).trim();
    assert.deepEqual(findingsOf(dirs, key), [["implementing", `[attempt 1] ${dirs.work} has the branch side-${key} checked out, not deliver/board: only deliver/board lands, so its 1 commit not on deliver/board would be lost (${sideCommit}). Commit on deliver/board`, [], true]], key);
    const impls = agentsOf(calls, `impl:${key}`);
    assert.equal(impls.length, 2, key);
    assert.deepEqual(impls.map((c) => worktreeIn(c.prompt)), [dirs.work, dirs.work], key);
    assert.equal(git(dirs.repo, "show", `refs/heads/deliver/board:${key}.txt`), git(dirs.repo, "show", `side-${key}:${key}.txt`), key);
  }
  assert.deepEqual([result.halted, questions(dirs), result.outcomes.map((o) => o.outcome)], [null, [], ["done", "done", "done"]]);
});

test("a story waiting in implemented starts at its review; a criterion that names a test is a test obligation, marked so, that the review never judges, whether clarity recorded it or not", { timeout: 60000 }, async (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "A regression test covers the badge", human_check: false }];
  const dirs = scratch(t, [story("US-1", { status: "implemented", criteria }), story("US-2", { criteria })]);
  shelved(dirs, "US-1", "src/badge.rs");
  const roles = {
    // US-1 came before clarity, so no decision: the criterion names a test all the same.
    "review:US-1": [reviewed("pass", { unmet: { 1: "No test in the diff" } })],
    "clarity:US-2": [{ testObligations: [1], gaps: [] }],
    // US-2's reviewer judges the obligation clarity recorded; the judgement is not read.
    "review:US-2": [reviewed("pass", { unmet: { 1: "No test in the diff" } })],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([timeline(dirs, "US-1"), dirs.story("US-1").status], [["claim review", "move reviewed", "claim testing", "move done"], "done"]);
  assert.deepEqual(agentsOf(calls, "impl:US-1"), []);
  assert.equal(dirs.story("US-2").status, "done");
  for (const key of ["US-1", "US-2"]) assert.equal(owedIn(agentsOf(calls, `review:${key}`)[0].prompt), "Criterion 1 is a test obligation.");
  assert.deepEqual([dirs.story("US-1").findings || [], dirs.story("US-2").findings || []], [[], []]);
  assert.deepEqual(result.outcomes.map((o) => o.outcome), ["done", "done"]);
});

test("criteria are numbered from 0 in the review's schema, which wants an entry for each; a review that leaves one without a verdict is malformed and asked again, never taken as met, and a story whose reviewer stays malformed is released with no attempt used", { timeout: 60000 }, async (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "The badge counts", human_check: false }];
  const dirs = scratch(t, [story("US-1", { criteria }), story("US-2", { criteria })]);
  // Numbered from 1: the entry for 0 is missing, and the one for 2 is past the end.
  const fromOne = (call, serial, dirs) => ({ verdict: "pass", criteria: criteriaIn(call, dirs).map((c) => ({ ...c, index: c.index + 1, obligation: false, met: true, evidence: "Seen" })), defects: [] });
  const roles = { "review:US-1": [fromOne, reviewed("pass")], "review:US-2": [fromOne, fromOne, fromOne] };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const schema = agentsOf(calls, "review:US-1")[0].schema.properties.criteria;
  assert.deepEqual([schema.minItems, schema.maxItems, schema.items.properties.index.minimum, schema.items.properties.index.maximum], [2, 2, 0, 1]);
  assert.match(schema.items.properties.index.description, /counting from 0/);
  assert.deepEqual([agentsOf(calls, "review:US-1").length, dirs.story("US-1").status], [2, "done"]);
  assert.ok(logs.includes("US-1: the review gave no verdict on criteria 0; asking again"), logs.join("\n"));
  assert.equal(agentsOf(calls, "review:US-2").length, 3);
  assert.deepEqual(result.outcomes.find((o) => o.key === "US-2"), { key: "US-2", outcome: "no_result", detail: "the reviewer gave no verdict on criteria 0, 3 times; the story is released without using an attempt" });
  assert.deepEqual([dirs.story("US-2").status, dirs.story("US-2").holder, dirs.story("US-2").findings || []], ["implemented", null, []]);
});

test("the run takes the task an earlier run left open in the delivery folder before one of higher priority, and its implementer goes on with what the folder holds", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { priority: 1 }), story("US-2")]);
  const left = await died(dirs, "US-2", "src/half.rs");

  const { error, calls, logs } = await deliver(dirs);

  assert.equal(error, null);
  assert.deepEqual(boardLog(dirs).filter((e) => e.endsWith(" implementing")).slice(1), ["claim US-2 implementing", "claim US-1 implementing"]);
  assert.ok(logs.includes(`US-2 is open in ${dirs.work}, as an earlier run left it: deliver/board stays as it is, and the run takes US-2 up first`), logs.join("\n"));
  const [impl] = agentsOf(calls, "impl:US-2");
  assert.ok(impl.prompt.includes(`this story starts from the commit ${left.base}, its base`), impl.prompt);
  assert.match(lineAfter(impl.prompt, "## Your task now\n"), /The delivery folder holds the work of an earlier attempt, its commits after the base and what it left uncommitted: continue from it/);
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", `${left.base}..refs/heads/deliver/board`).trim().split("\n").slice(-2), ["feat: US-2.txt", "feat: src/half.rs"]);
});

test("with storyLimit, the run takes at most that many distinct stories", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const roles = { "review:US-1": [reviewed("fail", { defects: [{ text: "Pink", files: [], criterion: "" }] }), reviewed("pass")] };

  const { result, error, logs } = await deliver(dirs, { storyLimit: 1 }, roles);

  assert.equal(error, null);
  assert.deepEqual([timeline(dirs, "US-1").filter((e) => e === "claim implementing").length, claimsOf(dirs, "US-2")], [2, []]);
  assert.ok(logs.includes("The run has taken 1 of its storyLimit of 1: it takes no new story"), logs.join("\n"));
  assert.deepEqual([result.storyLimit, result.outcomes.map((o) => o.key)], [1, ["US-1"]]);
});

test("a review fails on a criterion not met, even with the verdict pass, and on every defect it lists: each becomes a review finding of the attempt, and the story goes back for the next attempt, to the backlog and claimed again by one rework step, until a review meets every criterion with no defect", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }, { text: "The badge counts", human_check: false }] })]);
  const roles = {
    "review:US-1": [
      reviewed("pass", { unmet: { 1: "No count at src/badge.rs:3" } }),
      reviewed("fail", { defects: [{ text: "A new test file in the diff", files: ["badge.test.rs"], criterion: "" }, { text: "The count is off by one", files: ["src/badge.rs"], criterion: "The badge counts" }] }),
      reviewed("pass"),
    ],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  // Each send-back goes back to the backlog and is claimed again in one courier.
  const reworks = stepsNamed(calls, "rework", "US-1");
  assert.deepEqual([reworks.length, stepsNamed(calls, "move", "US-1").filter((m) => m.fields.to === "backlog")], [2, []]);
  assert.deepEqual(findingsOf(dirs, "US-1"), [
    ["review", '[attempt 1] Criterion not met: "The badge counts". No count at src/badge.rs:3', [], true],
    ["review", "[attempt 2] A new test file in the diff", ["badge.test.rs"], true],
    ["review", '[attempt 2] The count is off by one (criterion: "The badge counts")', ["src/badge.rs"], true],
  ]);
  assert.deepEqual(timeline(dirs, "US-1"), [
    "claim implementing", "move implemented", "claim review", "move backlog",
    "claim implementing", "move implemented", "claim review", "move backlog",
    "claim implementing", "move implemented", "claim review", "move reviewed", "claim testing", "move done",
  ]);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "done" }]);
});

test("the script decides a review from its verdicts on the criteria and its defects, not from the reviewer's verdict: a test obligation's verdict and a defect that names only an obligation are not read, and a reviewer's obligation true counts for no other criterion", { timeout: 60000 }, async (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "A regression test covers the badge", human_check: false }];
  const dirs = scratch(t, [story("US-1", { criteria }), story("US-2", { criteria }), story("US-3", { criteria })]);
  const obligation = { testObligations: [1], gaps: [] };
  const roles = {
    "clarity:US-1": [obligation],
    "clarity:US-2": [obligation],
    // Judges the obligation clarity recorded, and fails the story for it.
    "review:US-1": [reviewed("fail", { unmet: { 1: "No test in the diff" } })],
    // Leaves the obligation unjudged, and files a defect that names it.
    "review:US-2": [reviewed("fail", { obligations: [1], defects: [{ text: "No regression test for the badge", files: [], criterion: "A regression test covers the badge" }] })],
    // Calls a behaviour an obligation, which leaves it unjudged.
    "review:US-3": [reviewed("pass", { unmet: { 0: "Not judged: a test obligation" }, obligations: [0] })],
  };

  const { error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const once = ["claim implementing", "move implemented", "claim review", "move reviewed", "claim testing", "move done"];
  assert.deepEqual(["US-1", "US-2"].map((key) => [timeline(dirs, key), findingsOf(dirs, key)]), [[once, []], [once, []]]);
  assert.deepEqual(findingsOf(dirs, "US-3"), [["review", '[attempt 1] Criterion not met: "The badge is red". Not judged: a test obligation', [], true]]);
  assert.deepEqual(timeline(dirs, "US-3"), ["claim implementing", "move implemented", "claim review", "move backlog", ...once]);
});

test("the write-back criterion clarity names is recorded as the write-back and judged by nobody before landing: a review that says it is not met and a verifier that says it is not ok send nothing back, and the task lands", { timeout: 60000 }, async (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "`Operations` and `Tables` say what the landed code does for every operation and table this task touched", human_check: false }];
  const dirs = scratch(t, [story("US-1", { criteria })]);
  const roles = {
    "clarity:US-1": [{ testObligations: [], writeBack: [1], gaps: [] }],
    "review:US-1": [reviewed("fail", { unmet: { 1: "Operations does not say it" }, defects: [{ text: "Tables is not written", files: [], criterion: criteria[1].text }] })],
    "verify:US-1": [verified({ 1: "The docs are as they were" })],
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(dirs.story("US-1").decisions.map((d) => d.choice), ["treated as the write-back: the workflow's docs agent does it once the task has landed, and the reviewer and the verifier skip it"]);
  assert.deepEqual(timeline(dirs, "US-1"), ["claim implementing", "move implemented", "claim review", "move reviewed", "claim testing", "move done"]);
  assert.deepEqual([result.outcomes, findingsOf(dirs, "US-1")], [[{ key: "US-1", outcome: "done" }], []]);
});

test("a story clarity has checked has its test obligations from clarity's decisions alone: a behaviour criterion with the word test in it is judged by the reviewer and the verifier; a story clarity never checked is read for a test as the thing delivered, never for a bare test or suite", { timeout: 120000 }, async (t) => {
  const button = { text: "The Test connection button shows Connected", human_check: false };
  // Behaviour that reads as a test to add, which clarity, having checked the story, did not record as one.
  const drive = { text: "A user can add a test drive to the booking", human_check: false };
  const criteria = [button, { text: "The suite of badges loads", human_check: false }, { text: "Tests cover the badge count", human_check: false }];
  const dirs = scratch(t, [story("US-1", { criteria: [button, drive] }), story("US-2", { status: "implemented", criteria })]);
  shelved(dirs, "US-2", "src/badge.rs");
  const roles = { "review:US-1": [reviewed("fail", { unmet: { 0: "It shows nothing" } })], "verify:US-1": [verified({ 0: "The button shows an error" })] };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(findingsOf(dirs, "US-1"), [
    ["review", '[attempt 1] Criterion not met: "The Test connection button shows Connected". It shows nothing', [], true],
    ["testing", '[attempt 2] Criterion not met when run: "The Test connection button shows Connected". The button shows an error', [], true],
  ]);
  assert.equal(owedIn(agentsOf(calls, "review:US-1")[0].prompt), "No criterion is a test obligation.");
  assert.equal(owedIn(agentsOf(calls, "review:US-2")[0].prompt), "Criterion 2 is a test obligation.");
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]).sort(), [["US-1", "done"], ["US-2", "done"]]);
});

test("a story version the old runner kept in the clarity cache is not a clarity check of this workflow's, which records test obligations: a story implemented before this run is read for a test as the thing delivered, with that cache as without one", { timeout: 120000 }, async (t) => {
  const criteria = [{ text: "A regression test covers the badge colour", human_check: false }, { text: "The badge is red", human_check: false }];
  for (const cache of [null, { "US-1": 7 }]) {
    const dirs = scratch(t, [story("US-1", { status: "implemented", criteria })]);
    if (cache) {
      mkdirSync(join(dirs.repo, ".omni"), { recursive: true });
      writeFileSync(join(dirs.repo, ".omni", "clarity.json"), JSON.stringify(cache));
    }

    const { error, calls } = await deliver(dirs);

    assert.equal(error, null);
    for (const role of ["review", "verify"]) assert.equal(owedIn(agentsOf(calls, `${role}:US-1`)[0].prompt), "Criterion 0 is a test obligation.", `${role} with ${JSON.stringify(cache)}`);
  }
});

test("from attempt 2 the implementer runs on implRetry, in the same folder, on top of what it built; it reads the story with omni story read as this run's impl, and its prompt counts the open findings by kind, those of this round, those that used no attempt and those of an earlier round, never quoting one", { timeout: 60000 }, async (t) => {
  const answered = { stage: "testing", text: "[attempt 1] The badge was blue", files: [], resolved: true };
  const conflict = { stage: "implementing", text: "The commits of the earlier attempts, kept on story/US-1, conflict with what landed on deliver/board since, in README", files: ["README"], resolved: false };
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }], findings: [answered, conflict] })]);
  const defect = (text, file) => reviewed("fail", { defects: [{ text, files: [file], criterion: "" }] });
  const roles = { "review:US-1": [defect("The badge is pink", "src/badge.rs"), defect("The badge has no border", "src/border.rs"), reviewed("pass")] };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const impls = agentsOf(calls, "impl:US-1");
  assert.deepEqual(impls.map((c) => c.model), ["sonnet", "opus", "opus"]);
  assert.deepEqual(impls.map((c) => worktreeIn(c.prompt)), [1, 2, 3].map(() => dirs.work));
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", "main..refs/heads/deliver/board").trim().split("\n"), ["feat: US-1.txt", "feat: US-1.txt", "feat: US-1.txt"]);
  assert.deepEqual(impls.map((c) => lineAfter(c.prompt, "## Your task now\n")), [
    "This is attempt 1 of 3 of this round. Implement the story: build what its criteria require, commit it, and return the result.",
    "This is attempt 2 of 3 of this round. The delivery folder holds the work of an earlier attempt, its commits after the base and what it left uncommitted: continue from it, do not start over, and fix every open finding of the story.",
    "This is attempt 3 of 3 of this round. The delivery folder holds the work of an earlier attempt, its commits after the base and what it left uncommitted: continue from it, do not start over, and fix every open finding of the story.",
  ]);
  const counts = (open) => `The story has ${open} of earlier attempts, 1 open finding that used no attempt, and 1 finding from an earlier round. Fix every open one.`;
  assert.deepEqual(impls.map((c) => c.prompt.split("[attempt N] is from an earlier round, and says what failed then. ")[1].split("\n")[0]), [counts("0 open findings"), counts("1 open finding"), counts("2 open findings")]);
  for (const c of impls) {
    assert.ok(c.prompt.includes(`\nRead the story US-1 first, from OmniState, with \`OMNI_RUN=${result.run} OMNI_ROLE=impl OMNI_TRACK='board' omni story read US-1 --json\`.`), c.prompt);
    assert.doesNotMatch(c.prompt, /pink|border|README|was blue|The badge is red/);
    assert.doesNotMatch(c.prompt, /since the human's latest answer/);
  }
  assert.deepEqual(findingsOf(dirs, "US-1").slice(2, 4), [["review", "[attempt 1] The badge is pink", ["src/badge.rs"], true], ["review", "[attempt 2] The badge has no border", ["src/border.rs"], true]]);
});

test("after 3 failed tries the task is parked: back in the backlog, not blocked, with no holder, its [attempt 3] findings open and no thread; a task parked by an earlier run is tried again, logged once, and the build goes on", { timeout: 60000 }, async (t) => {
  const open = [1, 2, 3].map((n) => ({ stage: "review", text: `[attempt ${n}] Still pink`, files: [], resolved: false }));
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] }), story("US-2", { findings: open }), story("US-3")]);
  const unmet = (evidence) => reviewed("fail", { unmet: { 0: evidence } });
  const roles = { "review:US-1": [unmet("Pink at src/badge.rs:1"), unmet("Still pink at src/badge.rs:1"), unmet("Pink again at src/badge.rs:2")] };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.equal(agentsOf(calls, "impl:US-1").length, 3);
  const parked = dirs.story("US-1");
  assert.deepEqual([parked.status, parked.blocked, parked.holder], ["backlog", false, null]);
  assert.deepEqual(findingsOf(dirs, "US-1").slice(-1), [["review", '[attempt 3] Criterion not met: "The badge is red". Pink again at src/badge.rs:2', [], false]]);
  assert.deepEqual(questions(dirs), []);
  assert.deepEqual(logs.filter((l) => l.startsWith("Parked tasks tried again")), ["Parked tasks tried again: US-2"]);
  assert.equal(agentsOf(calls, "impl:US-2").length, 1);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome, o.detail]).sort(), [["US-1", "parked", "failed 3 tries"], ["US-2", "done", undefined], ["US-3", "done", undefined]]);
  assert.deepEqual([result.parked, result.waiting], [["US-1"], []]);
  // The three tries' commits are off deliver/board, kept on the task's branch from the commit they were made on, and the tasks after it were built without them.
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", "refs/heads/deliver/board..refs/heads/story/US-1").trim().split("\n"), ["feat: US-1.txt", "feat: US-1.txt", "feat: US-1.txt"]);
  assert.deepEqual([git(dirs.repo, "rev-parse", "refs/omni/base/US-1").trim(), git(dirs.repo, "log", "--format=%s", "main..refs/heads/deliver/board").trim().split("\n")], [git(dirs.repo, "rev-parse", "main").trim(), ["feat: US-3.txt", "feat: US-2.txt"]]);
});

test("without args.tries a round has 5 tries: the task is parked after its fifth and the report says so, and a task an earlier run parked after 3 is not taken up again but goes on with tries 4 and 5", { timeout: 60000 }, async (t) => {
  const open = [1, 2, 3].map((n) => ({ stage: "review", text: `[attempt ${n}] Still pink`, files: [], resolved: false }));
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] }), story("US-2", { findings: open })]);
  const unmet = (evidence) => reviewed("fail", { unmet: { 0: evidence } });
  const roles = { "review:US-1": [1, 2, 3, 4, 5].map((n) => unmet(`Pink ${n} at src/badge.rs:1`)) };

  const { result, error, calls, logs } = await deliver(dirs, { tries: undefined }, roles);

  assert.equal(error, null);
  assert.equal(agentsOf(calls, "impl:US-1").length, 5);
  assert.deepEqual(findingsOf(dirs, "US-1").slice(-1), [["review", '[attempt 5] Criterion not met: "The badge is red". Pink 5 at src/badge.rs:1', [], false]]);
  assert.deepEqual(logs.filter((l) => l.startsWith("Parked tasks tried again")), []);
  assert.deepEqual(agentsOf(calls, "impl:US-2").map((c) => lineAfter(c.prompt, "## Your task now\n").slice(0, 22)), ["This is attempt 4 of 5"]);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome, o.detail]).sort(), [["US-1", "parked", "failed 5 tries"], ["US-2", "done", undefined]]);
  assert.ok(readFileSync(result.report, "utf8").includes("\n- US-1 Story US-1: parked after 5 tries\n"), readFileSync(result.report, "utf8"));
});

test("a parked task's next round continues from the commits kept on story/<key>: they are in the delivery folder again, past a registration an older run left locked with its folder gone, its first implementer is told to continue from them, and the task lands with them", { timeout: 60000 }, async (t) => {
  const open = [1, 2, 3].map((n) => ({ stage: "review", text: `[attempt ${n}] Still pink`, files: [], resolved: false }));
  const dirs = scratch(t, [story("US-1", { findings: open })]);
  const wt = join(dirs.root, "app-stories", "US-1");
  git(dirs.repo, "worktree", "add", "-q", "-b", "story/US-1", wt);
  commit(wt, "earlier.txt");
  git(dirs.repo, "worktree", "lock", wt);
  rmSync(wt, { recursive: true, force: true });

  const { error, calls } = await deliver(dirs);

  assert.equal(error, null);
  const [impl] = agentsOf(calls, "impl:US-1");
  assert.equal(worktreeIn(impl.prompt), dirs.work);
  assert.equal(lineAfter(impl.prompt, "## Your task now\n"), "This is attempt 1 of 3 of this round. The story was parked after the failed attempts of its earlier round, and its commits kept: they are in the delivery folder again, after the base. Continue from those commits, do not start over. The findings of that round, resolved now that this round has started, say what failed then, and those of its last attempt what was still left to fix: fix each of those that still holds.");
  assert.equal(dirs.story("US-1").status, "done");
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", "main..refs/heads/deliver/board").trim().split("\n").slice(-2), ["feat: US-1.txt", "feat: earlier.txt"]);
  assert.deepEqual([git(dirs.repo, "branch", "--list", "story/*"), git(dirs.repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree "))], ["", [`worktree ${dirs.repo}`, `worktree ${dirs.work}`]]);
});

test("no courier carries story content: however long a story's text, criteria, decisions and findings, no prompt quotes them and every courier's answer stays within 2,000 characters; every agent is told how to read the story itself", { timeout: 120000 }, async (t) => {
  const long = (label) => `${label}-LONG ${"x".repeat(3000)}`;
  const many = (attempt, n) => Array.from({ length: n }, (_, i) => ({ stage: "review", text: `[attempt ${attempt}] ${long(`a${attempt}-${i + 1}`)}`, files: [], resolved: false }));
  const fields = (findings) => ({
    text: long("text"),
    criteria: [{ text: long("criterion"), human_check: false }, { text: "A regression test covers the badge", human_check: false }],
    decisions: Array.from({ length: 10 }, (_, i) => ({ question: long(`question-${i}`), choice: long(`choice-${i}`), by: "human" })),
    findings,
  });
  const dirs = scratch(t, [story("US-1", fields([...many(1, 8), ...many(2, 8)])), story("US-2", fields([...many(1, 5), ...many(2, 5), ...many(3, 5)]))]);

  const { result, error, calls } = await deliver(dirs, { tests: "end" });

  assert.equal(error, null);
  // The track's test author reads each done story, by its key.
  const roles = [["clarity", "US-1", "US-1"], ["impl", "US-1", "US-1"], ["review", "US-1", "US-1"], ["verify", "US-1", "US-1"], ["tests", "track", "<key>"]];
  for (const [role, of, key] of roles) {
    const [c] = agentsOf(calls, `${role}:${of}`);
    assert.ok(c.prompt.includes(`\`OMNI_RUN=${result.run} OMNI_ROLE=${role} OMNI_TRACK='board' omni story read ${key} --json\``), `${role}: ${c.prompt}`);
    assert.doesNotMatch(c.prompt, /LONG|regression test covers/, role);
  }
  const outputs = couriersOf(calls).map((c) => [c.label, String(c.output || "").length]);
  assert.deepEqual(outputs.filter(([, n]) => n > 2000), [], JSON.stringify([...outputs].sort((a, b) => b[1] - a[1]).slice(0, 3)));
  assert.doesNotMatch(couriersOf(calls).map((c) => c.output).join("\n"), /LONG/);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]).sort(), [["US-1", "done"], ["US-2", "done"]]);
});

// Every string in a payload, however deep.
const stringsIn = (v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(stringsIn) : v && typeof v === "object" ? Object.values(v).flatMap(stringsIn) : []);

test("no payload carries an agent's long text: whatever clarity, the council, the implementer, the reviewer, the verifier, the test author and the journeys check return, no string a courier copies passes 500 characters, and the board gets their text whole, from the files the agents wrote", { timeout: 300000 }, async (t) => {
  const long = (label) => `${label}-LONG "quoted" \\ ${"x".repeat(3000)}`;
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "A regression test covers the badge", human_check: false }];
  const dirs = scratch(t, ["US-1", "US-2", "US-3", "US-4", "US-5"].map((key) => story(key, { criteria })));
  const asked = (label, impact, fields = {}) => gap(long(label), impact, { criterion: long(`${label}-criterion`), options: [long(`${label}-a`), long(`${label}-b`)], recommendation: long(`${label}-rec`), reason: long(`${label}-reason`), ...fields });
  // A member settles one gap with a long quote, splits on another, where the
  // user's member gives no quote, and has no pick for the third.
  const member = (reading) => (call) => {
    const q = questionIn(call.prompt);
    if (q.startsWith("settled")) return vote(1, { quote: long(`settled-${reading}-quote`), source: long("settled-source") });
    if (q.startsWith("split")) return vote(reading === "code" ? 2 : 1, { quote: reading === "code" ? long(`split-${reading}-quote`) : "", source: reading === "code" ? "doc d1 node n1" : "", why: long(`split-${reading}-why`) });
    if (q.startsWith("impl")) return vote(1, { quote: long(`impl-${reading}-quote`), source: "src/badge.rs:1" });
    return vote(0);
  };
  const council = (key) => councilOf(key, ...["spec", "code", "user"].map((reading) => Array.from({ length: 3 }, () => member(reading))));
  const roles = {
    "clarity:US-1": [{ testObligations: [1], gaps: [asked("minor", "ux", { blocking: false }), asked("settled", "scope"), asked("split", "scope"), asked("third", "ux"), asked("deferred", "technical")] }],
    ...council("US-1"),
    ...council("US-2"),
    "impl:US-2": [
      { status: "needs_decision", summary: "", question: long("impl-q"), options: [long("impl-a"), long("impl-b")], recommendation: long("impl-rec") },
      built("US-2.txt", { decisions: [{ question: long("decision-q"), choice: long("decision-c") }] }),
    ],
    "review:US-2": [reviewed("fail", { unmet: { 0: long("evidence") }, defects: [{ text: long("defect"), files: ["src/badge.rs"], criterion: long("defect-criterion") }] })],
    "verify:US-2": [verified({ 0: long("observed") })],
    "tests:track": [authored({ status: "found_defect", defects: [{ test: long("test"), observed: long("test-observed"), expected: long("test-expected") }] })],
    "impl:US-3": [{ status: "blocked", summary: long("summary") }],
    final: [{ healthy: true, journeys: [long("journey")], report: long("report") }],
  };

  const { result, error, calls: first } = await deliver(dirs, { tests: "now" }, roles);
  // A run has one test author, the track's: a second run has it blocked.
  const second = await deliver(dirs, { tests: "now" }, { "tests:track": [authored({ status: "blocked", blockers: long("blockers") })] });
  const calls = [...first, ...second.calls];

  assert.deepEqual([error, second.error], [null, null]);
  const longest = couriersOf(calls).filter((c) => fileIn(c.prompt) !== null).map((c) => [c.label, Math.max(0, ...stringsIn(payloadOf(c)).map((x) => x.length))]);
  assert.deepEqual(longest.filter(([, n]) => n > 500), [], JSON.stringify([...longest].sort((a, b) => b[1] - a[1]).slice(0, 3)));
  assert.doesNotMatch(couriersOf(calls).map((c) => payloadIn(c.prompt) || "").join("\n"), /LONG/);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]).sort(), [["US-2", "done"], ["US-3", "done"], ["US-4", "done"], ["US-5", "done"]]);
  const board = JSON.stringify(dirs.state().stories) + JSON.stringify(dirs.state().threads);
  for (const label of [
    "minor", "minor-rec", "deferred", "deferred-rec", "settled", "settled-a", "settled-spec-quote", "settled-source", "split", "split-criterion", "split-a", "split-b", "split-code-quote", "split-user-why", "split-reason", "third",
    "impl-q", "impl-a", "impl-user-quote", "decision-q", "decision-c", "evidence", "defect", "defect-criterion", "observed", "test", "test-observed", "test-expected",
    "summary", "blockers", "journey", "report",
  ]) assert.ok(board.includes(JSON.stringify(long(label)).slice(1, -1)), label);
});

test("the test author ignores the tasks' findings, which say what earlier attempts got wrong, not what a task requires; the implementer and the reviewer still read them", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }], findings: [{ stage: "testing", text: "rebase conflict in README", files: ["README"], resolved: false }] })]);

  const { error, calls } = await deliver(dirs, { tests: "end" });

  assert.equal(error, null);
  const [tests] = agentsOf(calls, "tests:track");
  assert.ok(tests.prompt.includes(" Ignore the findings: they say what earlier attempts got wrong, not what a task requires. "), tests.prompt);
  for (const role of ["impl", "review"]) {
    const [c] = agentsOf(calls, `${role}:US-1`);
    assert.match(c.prompt, /\n- findings: each with its stage, text, files and resolved\./, role);
    assert.doesNotMatch(c.prompt, /ignore them/, role);
  }
});

test("clarity names a test obligation by the criterion's number, and the helper writes its decision from the criterion's text on the board, so that no copy can miss it: the review is told it is an obligation; a number past the story's criteria fails the check, and the story is not delivered in this run", { timeout: 120000 }, async (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "A regression test covers the \"red\" badge in `src/badge.rs`", human_check: false }];
  const dirs = scratch(t, [story("US-1", { criteria }), story("US-2", { criteria })]);
  const roles = { "clarity:US-1": [{ testObligations: [1], gaps: [] }], "clarity:US-2": [{ testObligations: [2], gaps: [] }] };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: `Is "${criteria[1].text}" behaviour or a test?`, choice: "treated as a test obligation: the lane's test author owns it, and the verifier skips it", by: "agent" }]);
  assert.equal(owedIn(agentsOf(calls, "review:US-1")[0].prompt), "Criterion 1 is a test obligation.");
  assert.deepEqual(dirs.story("US-2").decisions, []);
  assert.equal(stepsNamed(calls, "obligations", "US-2").length, 1);
  assert.ok(logs.some((l) => l.startsWith("US-2: the clarity check failed: ") && l.includes("US-2 has 2 criteria, numbered from 0, so 2 names none of them")), logs.join("\n"));
  assert.deepEqual([agentsOf(calls, "impl:US-2"), result.outcomes.map((o) => [o.key, o.outcome])], [[], [["US-1", "done"]]]);
});

test("a journeys check that writes no result file keeps neither its journeys off the report nor the lock: short, they go in the finish payload, which the helper takes", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const roles = { final: [{ healthy: true, journeys: ["Badge: works"], report: "Fine." }] };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles, { written: (call, r) => (call.label === "final" ? null : JSON.stringify(r)) });

  assert.equal(error, null);
  assert.deepEqual([agentsOf(calls, "courier:finish").length, agentsOf(calls, "again:final").length], [2, 0]);
  const posted = dirs.state().threads.find((th) => th.id === result.thread).posts;
  assert.deepEqual([posted.length, result.posted, existsSync(join(dirs.repo, ".omni", "run.lock"))], [1, true, false]);
  assert.ok(posted[0].body.includes("\n## Journeys\n- healthy: Fine.\n- Badge: works\n"), posted[0].body);
  assert.ok(logs.some((l) => l.startsWith("courier:finish: ") && l.includes("cannot be read as its agent returned it; its 17 characters go in the payload")), logs.join("\n"));
});

test("an agent that writes no result file costs no story: an implementer's question and decision, and a council member's vote, reach the board from the payload when short, from the file the same role writes once more when long, and cut to 500 characters with a note when that file is wrong too; no story is blocked or stops on an error", { timeout: 300000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  // US-1's texts are short; US-2's and US-3's long.
  const text = (key, what) => (key === "US-1" ? `${what}?` : `${key}-${what}-LONG ${"x".repeat(1000)}`);
  const roles = Object.fromEntries(keys.flatMap((key) => [
    [`impl:${key}`, [
      { status: "needs_decision", summary: "Stopped.", question: text(key, "q"), options: ["Red", "Blue"], recommendation: "Red" },
      built(`${key}.txt`, { decisions: [{ question: text(key, "decision"), choice: "None" }] }),
    ]],
    ...Object.entries(councilOf(key, [vote(1, { quote: text(key, "quote"), source: "doc d1 node n1" })], [vote(1, { quote: "red", source: "src/a.rs:1" })], [vote(1, { quote: "red", source: "src/b.rs:1" })])),
  ]));
  // The implementers and the spec members write no file; asked again, US-3's write none either.
  const written = (call, r) => {
    const label = call.label.replace(/^again:/, "");
    const slips = label.startsWith("impl:") || label.endsWith(":spec");
    return slips && (!call.label.startsWith("again:") || label.includes("US-3")) ? null : JSON.stringify(r);
  };

  const { result, error, calls } = await deliver(dirs, {}, roles, { written });

  assert.equal(error, null);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]).sort(), keys.map((key) => [key, "done"]));
  assert.deepEqual([questions(dirs), keys.map((key) => dirs.story(key).blocked), result.halted], [[], [false, false, false], null]);
  const choice = (quote) => `Red (council: "${quote}" (doc d1 node n1); "red" (src/a.rs:1); "red" (src/b.rs:1))`;
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "q?", choice: choice("quote?"), by: "agent" }, { question: "decision?", choice: "None", by: "agent" }]);
  assert.deepEqual(dirs.story("US-2").decisions, [{ question: text("US-2", "q"), choice: choice(text("US-2", "quote")), by: "agent" }, { question: text("US-2", "decision"), choice: "None", by: "agent" }]);
  // Cut, a part shares the 500 characters with the other parts of its file: "Red", "None" and the source.
  const cut = (s, n) => `${s.slice(0, n).trimEnd()}… [cut: the agent's full result could not be carried]`;
  assert.deepEqual(dirs.story("US-3").decisions, [{ question: cut(text("US-3", "q"), 497), choice: choice(cut(text("US-3", "quote"), 486)), by: "agent" }, { question: cut(text("US-3", "decision"), 496), choice: "None", by: "agent" }]);
  const again = calls.filter((c) => c.label.startsWith("again:"));
  assert.deepEqual(again.map((c) => c.label).sort(), ["again:council:US-2:spec", "again:council:US-3:spec", "again:impl:US-2", "again:impl:US-2", "again:impl:US-3", "again:impl:US-3"]);
  assert.deepEqual([...new Set(again.map((c) => c.model))].sort(), ["opus", "sonnet"]);
});

test("an error over an agent's result file never counts toward the stop on a repeated error, nor blocks its story: two stories that stop on one, with errors alike once their keys are taken out, are only released", { timeout: 120000 }, async (t) => {
  const keys = ["US-1", "US-2"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  // Without the fallback, a refused result file reaches the breaker.
  const carriedOn = "const next = e && e.outFile ? await recover(sent, e.outFile, courier, past, phase) : null";
  assert.ok(SOURCE.includes(carriedOn));
  const roles = Object.fromEntries(keys.map((key) => [`impl:${key}`, [built(`${key}.txt`, { decisions: [{ question: "Which red?", choice: "#c00" }] })]]));

  const { result, error, logs } = await deliver(dirs, {}, roles, { source: SOURCE.replace(carriedOn, "const next = null"), written: (call, r) => (call.label.startsWith("impl:") ? null : JSON.stringify(r)) });

  assert.equal(error, null);
  assert.deepEqual([result.halted, questions(dirs)], [null, []]);
  assert.deepEqual(keys.map((key) => [dirs.story(key).status, dirs.story(key).holder, dirs.story(key).blocked]), [["backlog", null, false], ["backlog", null, false]]);
  assert.deepEqual(result.outcomes.map((o) => o.outcome), ["failed", "failed"]);
  assert.ok(logs.some((l) => l.startsWith("US-1: stopped on an agent's result file, and released without a thread: ")), logs.join("\n"));
});

test("the runtime may hand the script a copy of what an agent returned, and parallel of what its thunks gave: a council member's quote still reaches the board whole", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
    ...councilOf("US-1", [vote(1, { quote: "Badges are red", source: "doc d1 node n1" })], [vote(1)], [vote(1)]),
  };

  const { error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which colour is the badge?", choice: 'Red (council: "Badges are red" (doc d1 node n1))', by: "agent" }]);
});

test("a part of an agent's result whose file the script does not know fails loudly, and nothing is written in its place", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const marked = "return r && typeof r === 'object' && !Array.isArray(r) ? { ...r, [WRITTEN]: { file, role, model, label: opts.label } } : r";
  assert.ok(SOURCE.includes(marked));
  const roles = { "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux", { blocking: false })] }] };

  const { error, logs } = await deliver(dirs, {}, roles, { source: SOURCE.replace(marked, "return r") });

  assert.equal(error, null);
  assert.ok(logs.some((l) => l.startsWith("US-1: the clarity check failed: ") && l.includes("with no result file on it")), logs.join("\n"));
  assert.deepEqual(dirs.story("US-1").decisions, []);
});

test("an implementer's question the council settles becomes an agent decision and the implementer runs again with it; in a track without a behaviour tree, a reviewer's question it cannot settle opens a thread and blocks the story, which waits on that thread", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] })]);
  const asked = { status: "needs_decision", summary: "Stopped.", question: "Which red?", options: ["#c00", "#f00"], recommendation: "#c00" };
  const blink = { verdict: "needs_decision", criteria: [], defects: [], question: "Should the badge blink?", options: ["Yes", "No"], recommendation: "No" };
  const quoted = vote(1, { quote: "const RED = '#c00'", source: "src/colors.rs:3" });
  const roles = {
    "impl:US-1": [asked, built("src/badge.rs")],
    "review:US-1": [blink],
    "council:US-1:spec": [vote(1), vote(2)],
    "council:US-1:code": [quoted, vote(0)],
    "council:US-1:user": [vote(1), vote(2)],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const impls = agentsOf(calls, "impl:US-1");
  assert.equal(impls.length, 2);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: "#c00 (council: \"const RED = '#c00'\" (src/colors.rs:3))", by: "agent" }]);
  assert.match(lineAfter(impls[1].prompt, "## Your task now\n"), /An earlier session of this attempt stopped to ask a question, which the story's decisions now settle\./);
  for (const c of agentsOf(calls, "council:US-1:code")) assert.ok(c.prompt.includes(`You read the code, and nothing else: the delivery folder ${dirs.work}, where the story is being built.`), c.prompt);
  assert.equal(agentsOf(calls, "council:US-1:code").length, 2);
  // Every member reads the story itself; only the spec member reads its linked docs.
  for (const reading of ["spec", "code", "user"]) {
    const [c] = agentsOf(calls, `council:US-1:${reading}`);
    assert.ok(c.prompt.includes(`\`OMNI_RUN=${result.run} OMNI_ROLE=council OMNI_TRACK='board' omni story read US-1 --json\``), c.prompt);
    assert.equal(c.prompt.includes("doc read <doc_id> --node <node_id>"), reading === "spec", reading);
    assert.doesNotMatch(c.prompt, /The badge is red/);
  }
  const [blinking] = questions(dirs);
  assert.deepEqual([questions(dirs).length, blinking.title], [1, "US-1: Should the badge blink?"]);
  assert.match(blinking.posts[0].body, /\nAsked by the reviewer\.\n[\s\S]*\nRecommendation: No \(the council's majority\)\n$/);
  assert.deepEqual([dirs.story("US-1").status, dirs.story("US-1").blocked], ["implemented", true]);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "waiting", thread: blinking.id }]);
  assert.deepEqual(result.council, { settled: 1, majority: 0, asked: 1 });
});

// A track with a behaviour tree: a root and two nodes.
const tree = () => ({ behaviour: { nodes: [{ id: "root", path: "" }, { id: "n1", path: "a" }, { id: "n2", path: "b" }], questions: [] } });

test("in a track with a behaviour tree, a question of clarity, an implementer or a reviewer the council cannot settle is asked on the node it names, with the council's majority pick or else the asker's as the recommendation: its task is blocked and waits on that question, no thread opens, and another task lands", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, ["US-1", "US-2", "US-3", "US-4"].map((key) => story(key)), [], tree());
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux", { node: "n1" })] }],
    ...councilOf("US-1", [vote(1)], [vote(2, { quote: "const BADGE = BLUE", source: "src/badge.rs:4" })], [vote(1)]),
    "impl:US-2": [{ status: "needs_decision", summary: "Stopped.", question: "Which red?", options: ["#c00", "#f00"], recommendation: "#f00", node: "n2" }],
    ...councilOf("US-2", [vote(1)], [vote(2)], [vote(0)]),
    "review:US-3": [{ verdict: "needs_decision", criteria: [], defects: [], question: "Should the badge blink?", options: ["Yes", "No"], recommendation: "No", node: "n1" }],
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const asked = dirs.state().behaviour.questions;
  const on = (text) => asked.find((q) => q.question.startsWith(text));
  assert.deepEqual(asked.map((q) => q.state), ["open", "open", "open"]);
  assert.deepEqual([on("Which colour is the badge?").node_id, on("Which red?").node_id, on("Should the badge blink?").node_id], ["n1", "n2", "n1"]);
  assert.match(on("Which colour is the badge?").recommendation, /^Red\b/);
  assert.match(on("Which red?").recommendation, /^#f00\b/);
  assert.match(on("Should the badge blink?").recommendation, /^No\b/);
  assert.deepEqual(questions(dirs), []);
  assert.deepEqual(["US-1", "US-2", "US-3", "US-4"].map((key) => [dirs.story(key).blocked, dirs.story(key).links]), [[true, []], [true, []], [true, []], [false, []]]);
  assert.deepEqual([dirs.story("US-3").status, dirs.story("US-4").status], ["implemented", "done"]);
  assert.deepEqual([...result.outcomes].sort((a, b) => a.key.localeCompare(b.key)), [
    { key: "US-2", outcome: "waiting", question: on("Which red?").id },
    { key: "US-3", outcome: "waiting", question: on("Should the badge blink?").id },
    { key: "US-4", outcome: "done" },
  ]);
  assert.deepEqual([[...result.waiting].sort(), result.parked], [["US-2", "US-3"], []]);
  assert.deepEqual(result.council, { settled: 0, majority: 0, asked: 3 });
});

test("in a track with a behaviour tree, a question whose ask on the tree fails is an error of its task: the task fails with the error, is not blocked, and no thread opens in its place", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")], [], tree());
  writeFileSync(join(dirs.bin, "omni"), `#!/bin/sh\nif [ "$1" = behaviour ] && [ "$2" = ask ]; then echo "conflict: the tree is being edited" >&2; exit 1; fi\nexec "${process.execPath}" "${fakeOmni}" "$@"\n`);
  const roles = {
    "impl:US-1": [{ status: "needs_decision", summary: "Stopped.", question: "Which red?", options: ["#c00", "#f00"], recommendation: "#f00", node: "n2" }],
    ...councilOf("US-1", [vote(1)], [vote(2)], [vote(0)]),
  };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome, "thread" in o, "question" in o]), [["US-1", "failed", false, false]]);
  assert.match(result.outcomes[0].detail, /conflict: the tree is being edited/);
  assert.deepEqual([questions(dirs), dirs.state().behaviour.questions, dirs.story("US-1").blocked], [[], [], false]);
});

// A task's text with Covers lines for the given node IDs.
const coversNodes = (...ids) => `Show a badge.\nCovers, in the track's behaviour tree (\`omni behaviour read <id> --track "board"\`):\n${ids.map((id, i) => `- ${id} v1 \`badge/${i}\`\n`).join("")}`;

test("an implementer of a task that covers tree nodes is told to read them and list each settled case; one that returns ready with a node left out of its nodes is asked once more in the same attempt, using no try, and the task goes on whatever the second says; a full list, or a task with no nodes, is not asked again", { timeout: 120000 }, async (t) => {
  const covers = coversNodes("node-badge", "node-colour");
  const all = [{ node: "node-badge", case: "A badge shows", where: "src/badge.rs:1" }, { node: "node-colour", case: "It is red", where: "src/badge.rs:2" }];
  const dirs = scratch(t, [story("US-1", { text: covers }), story("US-2", { text: covers }), story("US-3", { text: covers }), story("US-4", { text: "Show a badge." })]);
  const roles = {
    "impl:US-1": [built("US-1.txt", { nodes: all.slice(0, 1) }), built("US-1b.txt", { nodes: all })],
    "impl:US-2": [built("US-2.txt", { nodes: all })],
    "impl:US-3": [built("US-3.txt"), built("US-3b.txt")],
  };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const implsOf = (key) => agentsOf(calls, `impl:${key}`);
  assert.deepEqual(["US-1", "US-2", "US-3", "US-4"].map((key) => implsOf(key).length), [2, 1, 2, 1]);
  assert.match(implsOf("US-2")[0].prompt, /- Read every covered node before you write code\./);
  assert.doesNotMatch(implsOf("US-4")[0].prompt, /Read every covered node/);
  assert.equal(lineAfter(implsOf("US-1")[1].prompt, "## Your task now\n"), `This is attempt 1 of 3 of this round. An earlier session of this attempt returned ready, but its nodes list nothing for node-colour. What it committed or left uncommitted is in the delivery folder: continue from it, do not start over. Read each of those nodes with \`OMNI_RUN=${result.run} OMNI_ROLE=impl OMNI_TRACK='board' omni behaviour read <node id>\`, check the code against each answered question and rule on it, build and commit what the code does not do yet, and return ready again, with nodes filled for every covered node and all your decisions.`);
  assert.match(lineAfter(implsOf("US-3")[1].prompt, "## Your task now\n"), /nodes list nothing for node-badge, node-colour\./);
  assert.ok(logs.includes("US-3: the implementer listed nothing for node-badge, node-colour; asked once more"), logs.join("\n"));
  assert.deepEqual(["US-1", "US-2", "US-3", "US-4"].map((key) => [dirs.story(key).status, findingsOf(dirs, key).length]), [["done", 0], ["done", 0], ["done", 0], ["done", 0]]);
});

test("a task that covers tree nodes has every building agent read them with omni behaviour read, an answered question settled, a binding rule and an open question undecided; a task that covers none has no word of the tree in any prompt", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [
    story("US-1", { text: coversNodes("node-badge", "node-colour") }),
    story("US-2", { text: coversNodes("node-badge", "node-colour") }),
    story("US-3", { text: "Show a badge." }),
    story("US-4", { text: "Show a badge." }),
  ]);
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
    "clarity:US-3": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
  };

  const { error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  // Clarity and the council judge the task with a gap; the others build the one without.
  const promptsOf = (gapKey, buildKey) => [
    `clarity:${gapKey}`, `council:${gapKey}:spec`, `council:${gapKey}:code`, `council:${gapKey}:user`,
    `impl:${buildKey}`, `review:${buildKey}`, `verify:${buildKey}`,
  ].map((label) => [label, agentsOf(calls, label)[0]]);
  for (const [label, c] of promptsOf("US-1", "US-2")) {
    assert.ok(c, label);
    assert.match(c.prompt, /omni behaviour read <node id>/, label);
    assert.match(c.prompt, /node-badge, node-colour/, label);
    assert.match(c.prompt, /An answered question on a node is settled/, label);
    assert.match(c.prompt, /A rule that reaches the node binds/, label);
    assert.match(c.prompt, /An open question is not decided/, label);
  }
  for (const [label, c] of promptsOf("US-3", "US-4")) {
    assert.ok(c, label);
    assert.doesNotMatch(c.prompt, /behaviour read|node-badge|answered question|reaches the node|open question is not decided/, label);
  }
});

test("for every task, clarity and each council member are told the shape of an operation is not a gap unless a covered node or a criterion states it, and no blocking rule or impact names an API contract", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { text: "Show a badge." })]);
  const roles = { "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }] };

  const { error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const judges = ["clarity:US-1", "council:US-1:spec", "council:US-1:code", "council:US-1:user"].map((label) => [label, agentsOf(calls, label)[0]]);
  for (const [label, c] of judges) {
    assert.ok(c, label);
    assert.match(c.prompt.replace(/\s+/g, " "), /the shape of an operation: how it is called, what it returns and how it fails, unless a covered node or a criterion states it/, label);
    assert.doesNotMatch(c.prompt, /API contract/, label);
  }
});

test("an implementer that asks a fourth question in one attempt, after the council settled three, has it sent to the human without a council", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const ask = (n) => ({ status: "needs_decision", summary: "Stopped.", question: `Question ${n}?`, options: ["A", "B"], recommendation: "B" });
  const quoted = vote(1, { quote: "Use A", source: "src/a.rs:1" });
  const roles = { "impl:US-1": [1, 2, 3, 4].map(ask), ...councilOf("US-1", [quoted, quoted, quoted], [vote(1), vote(1), vote(1)], [vote(1), vote(1), vote(1)]) };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.equal(calls.filter((c) => c.label.startsWith("council:")).length, 9);
  assert.deepEqual(dirs.story("US-1").decisions.map((d) => d.question), ["Question 1?", "Question 2?", "Question 3?"]);
  const [fourth] = questions(dirs);
  assert.equal(fourth.title, "US-1: Question 4?");
  assert.match(fourth.posts[0].body, /\nThe council: not asked: it settled 3 questions of the implementer in this attempt already\n\nRecommendation: B \(the recommendation of the implementer\)\n$/);
  assert.deepEqual([dirs.story("US-1").status, dirs.story("US-1").blocked], ["backlog", true]);
  assert.deepEqual(result.council, { settled: 3, majority: 0, asked: 1 });
});

test("the tasks are built one at a time, with implementers and reviewers passed too, which the notes say have no effect: of three independent tasks, every call of the first, from its clarity check to its landing, comes before the first call of the second, and every call of the second before the first call of the third", { timeout: 60000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3"];
  const dirs = scratch(t, keys.map((key) => story(key)));

  const { result, error, calls } = await deliver(dirs, { implementers: 3, reviewers: 3, tests: "off" });

  assert.equal(error, null);
  assert.deepEqual(result.outcomes, keys.map((key) => ({ key, outcome: "done" })));
  // The run's calls, and where each task's are among them, its clarity check's too.
  const delivery = calls.map((c) => c.label);
  const places = keys.map((key) => delivery.flatMap((label, at) => (label.endsWith(`:${key}`) || label.includes(`:${key}:`) ? [at] : [])));
  assert.deepEqual(delivery.filter((label) => /^(clarity|impl|review|verify):/.test(label)), keys.flatMap((key) => [`clarity:${key}`, `impl:${key}`, `review:${key}`, `verify:${key}`]));
  assert.ok(Math.max(...places[0]) < Math.min(...places[1]) && Math.max(...places[1]) < Math.min(...places[2]), delivery.join("\n"));
  assert.ok(result.notes.includes("Tasks are built one at a time: args.implementers and args.reviewers have no effect."), result.notes.join("\n"));
});

// The script with its agent cap set lower; the real values are pinned first.
const capped = (values) => {
  let source = SOURCE;
  for (const [name, value] of Object.entries(values)) {
    const real = { AGENT_CAP: 900, HARD_CAP: 960, STORY_CALLS: 90 }[name];
    assert.ok(source.includes(`\nconst ${name} = ${real}\n`), `${name} is ${real}`);
    source = source.replace(`\nconst ${name} = ${real}\n`, `\nconst ${name} = ${value}\n`);
  }
  return source;
};

test("the run counts every agent call, couriers too, and takes a new story only while the calls made and the 90 set aside for it stay within 900", { timeout: 60000 }, async (t) => {
  // 2 calls come before the first story, and a story makes 14 with the
  // listing and its clarity check before it. With 52 and 30 for 900 and 90,
  // the first two stories fit, after 2 and 16 calls; the third, after 30,
  // does not.
  const source = capped({ AGENT_CAP: 52, STORY_CALLS: 30 });
  const dirs = scratch(t, [story("US-1"), story("US-2"), story("US-3")]);

  const { result, error, logs } = await deliver(dirs, { tests: "off" }, {}, { source });

  assert.equal(error, null);
  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => claimsOf(dirs, key)), [["implementing", "review", "testing"], ["implementing", "review", "testing"], []]);
  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => dirs.story(key).status), ["done", "done", "backlog"]);
  assert.equal(result.capped, true);
  assert.ok(logs.some((l) => /^The run has made \d+ agent calls: it takes no new story; the next run carries on$/.test(l)), logs.join("\n"));
});

test("a story in flight has 90 agent calls set aside: one whose test turn fails three times makes more than 30 and at most 45, couriers included, now that steps that follow each other go in one call and no check runs as a job", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] })]);
  const pink = verified({ 0: "It is pink" });

  const { result, error, calls } = await deliver(dirs, {}, { "verify:US-1": [pink, pink, pink] });

  assert.equal(error, null);
  assert.deepEqual(result.outcomes.map((o) => o.outcome), ["parked"]);
  const made = calls.filter((c) => c.label.endsWith(":US-1") || c.label.includes(":US-1:")).length;
  assert.ok(made > 30 && made <= 45, `${made} calls`);
  assert.ok(SOURCE.includes("\nconst STORY_CALLS = 90\n"), "STORY_CALLS is 90");
});

test("a story in flight that reaches 960 agent calls stops there: it is released with no attempt used, the run says so, and the calls stay under the runtime's 1000", { timeout: 60000 }, async (t) => {
  // The implementer asks three questions the council settles, which keeps
  // the story claimed from its 8th call to about its 32nd; it stops at 20.
  const source = capped({ AGENT_CAP: 15, HARD_CAP: 20, STORY_CALLS: 1 });
  const dirs = scratch(t, [story("US-1")]);
  const asks = (n) => ({ status: "needs_decision", summary: "Stopped.", question: `Question ${n}?`, options: ["A", "B"], recommendation: "B" });
  const quoted = vote(1, { quote: "Use A", source: "src/a.rs:1" });
  const roles = { "impl:US-1": [asks(1), asks(2), asks(3), built("src/badge.rs")], ...councilOf("US-1", [quoted, quoted, quoted], [vote(1), vote(1), vote(1)], [vote(1), vote(1), vote(1)]) };

  const { result, error, logs } = await deliver(dirs, {}, roles, { source });

  assert.equal(error, null);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "stopped", detail: "stopped at the agent cap of 20" }]);
  assert.ok(logs.includes("US-1: stopped at 20 agent calls, and released without using an attempt; the next run carries on"), logs.join("\n"));
  const done = dirs.story("US-1");
  assert.deepEqual([done.status, done.holder, done.blocked, done.findings || [], questions(dirs)], ["backlog", null, false, [], []]);
  assert.ok(result.agents <= 20 + 4, `${result.agents} calls`);
  assert.equal(result.capped, true);
});

test("a clarity check raises no gap a decision settles, and records its story after its own writes: a story it checked that stays in the backlog is not due a check at the next start", { timeout: 60000 }, async (t) => {
  const decided = { question: "Which colour is the badge?", choice: "Red", by: "human" };
  const dirs = scratch(t, [story("US-1", { decisions: [decided] })]);
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux"), gap("Which shade?", "ux", { blocking: false, recommendation: "Crimson" })] }],
    // Its implementer returns nothing, so the story stays in the backlog, checked.
    "impl:US-1": [null, null, null],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.equal(calls.filter((c) => c.label.startsWith("council:")).length, 0);
  assert.deepEqual(dirs.story("US-1").decisions, [decided, { question: "Which shade?", choice: "Crimson", by: "agent" }]);
  assert.deepEqual([dirs.story("US-1").status, result.clarity.map((c) => c.key)], ["backlog", ["US-1"]]);
  assert.deepEqual((await helperStep(dirs, await nextRun(dirs), "clarity-pending")).keys, []);
});

test("args.clarity false skips the clarity phase: no clarity check runs, the tasks go straight to delivery and land, and the report's notes say that clarity was skipped", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);

  const { result, error, calls, phases } = await deliver(dirs, { clarity: false });

  assert.equal(error, null);
  assert.deepEqual(calls.filter((c) => c.label.startsWith("clarity:")), []);
  assert.deepEqual(result.clarity, []);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]).sort(), [["US-1", "done"], ["US-2", "done"]]);
  assert.ok(result.notes.includes("Clarity was skipped in this run (args.clarity false): no task got a clarity check, also not the 2 tasks whose check was due."), result.notes.join("\n"));
  assert.ok(phases.includes("Deliver"));
});

test("the clarity check runs for one task, right before it is built, and none runs ahead: a run with storyLimit 1 on a board of three pickable tasks checks only the task it builds, before its claim and in the phase Clarity, and the next start finds the other two still due", { timeout: 60000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3"];
  const dirs = scratch(t, keys.map((key) => story(key)));

  const { result, error, calls } = await deliver(dirs, { storyLimit: 1 });

  assert.equal(error, null);
  assert.deepEqual(calls.filter((c) => c.label.startsWith("clarity:")).map((c) => c.label), ["clarity:US-1"]);
  assert.deepEqual(stepsNamed(calls, "clarity-record").map((s) => s.fields.key), ["US-1"]);
  assert.deepEqual([result.clarity.map((c) => c.key), result.outcomes], [["US-1"], [{ key: "US-1", outcome: "done" }]]);
  // The check has ended, and is recorded, before the task is claimed.
  const order = calls.map((c) => c.label);
  const record = order.indexOf("courier:clarity-record:US-1");
  assert.ok(order.indexOf("clarity:US-1") < record && record < order.indexOf("courier:claim+context+task-open:US-1"), order.join("\n"));
  assert.deepEqual(calls.slice(0, record + 1).filter((c) => c.label.endsWith(":US-1")).map((c) => [c.label, c.phase]), [["courier:context:US-1", "Clarity"], ["clarity:US-1", "Clarity"], ["courier:clarity-record:US-1", "Clarity"]]);
  assert.deepEqual((await helperStep(dirs, await nextRun(dirs), "clarity-pending")).keys, ["US-2", "US-3"]);
});

test("a task whose clarity check leaves a question for the human, or returns nothing, is not built in that run: the run goes on to the next task on the board and builds it, and neither counts against storyLimit", { timeout: 60000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3", "US-4"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  const roles = {
    // The council splits on the gap of US-1, so the human is asked; the check of US-2 returns nothing.
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
    ...councilOf("US-1", [vote(1)], [vote(2)], [vote(0)]),
    "clarity:US-2": [null],
  };

  const { result, error, calls, logs } = await deliver(dirs, { storyLimit: 1 }, roles);

  assert.equal(error, null);
  assert.deepEqual(keys.map((key) => claimsOf(dirs, key)), [[], [], ["implementing", "review", "testing"], []]);
  assert.deepEqual(keys.map((key) => [dirs.story(key).status, dirs.story(key).blocked]), [["backlog", true], ["backlog", false], ["done", false], ["backlog", false]]);
  assert.deepEqual(calls.filter((c) => /^(clarity|impl):/.test(c.label)).map((c) => c.label), ["clarity:US-1", "clarity:US-2", "clarity:US-3", "impl:US-3"]);
  assert.deepEqual([result.outcomes, result.clarity.map((c) => c.key), questions(dirs).map((th) => th.title)], [[{ key: "US-3", outcome: "done" }], ["US-1", "US-3"], ["US-1: Which colour is the badge?"]]);
  assert.ok(logs.includes("US-1: the clarity check left 1 question for the human; the story is not delivered in this run"), logs.join("\n"));
  assert.ok(logs.includes("The run has taken 1 of its storyLimit of 1: it takes no new story"), logs.join("\n"));
  assert.ok(result.notes.includes("The run took its storyLimit of 1 stories."), result.notes.join("\n"));
});

test("a task whose clarity result an earlier run recorded is not checked again: the next run builds it with no clarity agent called", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);

  // The first run checks the task, and its implementer returns nothing: the task stays in the backlog, checked.
  const first = await deliver(dirs, {}, { "impl:US-1": [null, null, null] });
  const second = await deliver(dirs);

  assert.deepEqual([first.error, second.error], [null, null]);
  assert.deepEqual([first.result.clarity.map((c) => c.key), first.result.outcomes.map((o) => o.outcome)], [["US-1"], ["no_result"]]);
  assert.deepEqual(second.calls.filter((c) => /^(clarity:|courier:clarity-record)/.test(c.label)), []);
  assert.deepEqual([second.result.clarity, second.result.outcomes, dirs.story("US-1").status], [[], [{ key: "US-1", outcome: "done" }], "done"]);
});

test("prompts give the context first and the criteria and the task last, tell the agent to read the story, its decisions and its linked doc nodes with omni as this run's role and quote none of them, use absolute paths, say who is read-only and that the workflow makes every board write; models and agent types come from args", { timeout: 60000 }, async (t) => {
  const docs = { "doc-spec": '<p data-omni-id="n1">SPEC NODE ONE</p><p data-omni-id="n2">SPEC NODE TWO</p>' };
  const dirs = scratch(t, [story("US-1", {
    text: "Show a badge.",
    criteria: [{ text: "The badge is red", human_check: false }, { text: "It looks right", human_check: true }],
    decisions: [{ question: "Which red?", choice: "#c00", by: "human" }],
    links: [{ doc_id: "doc-spec", node_id: "n1", label: "spec" }, { doc_id: "doc-spec", node_id: "n2", label: "counts" }],
  })], [], { docs });

  const { result, error, calls } = await deliver(dirs, { models: { review: "sonnet" }, agentTypes: { impl: "implementer", review: "verifier" } });

  assert.equal(error, null);
  const [clarity] = agentsOf(calls, "clarity:US-1");
  const [impl] = agentsOf(calls, "impl:US-1");
  const [review] = agentsOf(calls, "review:US-1");
  assert.deepEqual([clarity, impl, review].map((c) => [c.model, c.agentType]), [["opus", "omni-clarity"], ["sonnet", "implementer"], ["sonnet", "verifier"]]);
  const order = (prompt, headings) => headings.map((h) => prompt.indexOf(`\n${h}\n`));
  for (const [prompt, headings] of [
    [clarity.prompt, ["## The story", "## The shared parts", "## The board", "## Acceptance criteria", "## Your result, as a file", "## Your task now"]],
    [impl.prompt, ["## Your worktree", "## The story", "## The board", "## Rules", "## Acceptance criteria", "## Your result, as a file", "## Your task now"]],
    [review.prompt, ["## The change", "## The story", "## The board", "## Rules", "## Acceptance criteria", "## Your result, as a file", "## Your task now"]],
  ]) {
    const at = order(prompt, headings);
    assert.ok(at.every((n) => n > 0), `${headings} in ${prompt}`);
    assert.deepEqual(at, [...at].sort((a, b) => a - b), prompt);
    assert.match(prompt, /\nThe workflow makes every write to the board itself, through its helper, from what you return\./);
    assert.match(prompt, /\nA scratch file you make along the way, such as a screenshot or a log, goes in the folder of that file, and nowhere else/);
    assert.doesNotMatch(prompt, /SPEC NODE|Show a badge|The badge is red|It looks right|Which red|#c00|doc-spec|n1|counts/);
  }
  for (const [prompt, role] of [[clarity.prompt, "clarity"], [impl.prompt, "impl"], [review.prompt, "review"]]) {
    assert.equal(resultFileIn(prompt), join(dirs.repo, ".omni", "runs", result.run, "out", `${role}-US-1-1.json`));
    assert.ok(prompt.includes(`\n## The story\nRead the story US-1 first, from OmniState, with \`OMNI_RUN=${result.run} OMNI_ROLE=${role} OMNI_TRACK='board' omni story read US-1 --json\`. It prints the story as JSON:\n`), prompt);
    assert.ok(prompt.includes(`\n- links: each one with a doc_id and a node_id is a node of a doc the story links. Read the linked nodes of each of those docs in one call, with \`OMNI_RUN=${result.run} OMNI_ROLE=${role} OMNI_TRACK='board' omni doc read <doc_id> --node <node_id>\`, with one --node for each node of that doc: it prints each node with what is inside it. A doc can be hundreds of KB, so read one whole, without --node, only when a linked node cannot be understood without the rest of it.\n`), prompt);
  }
  assert.ok(clarity.prompt.includes(`\`OMNI_RUN=${result.run} OMNI_ROLE=clarity OMNI_TRACK='board' omni doc list\``));
  assert.match(clarity.prompt, /\n- decisions: each a question, the choice taken, and by whom, agent or human\. They are settled: a gap one of them already settles is NOT raised again\.\n/);
  assert.match(clarity.prompt, /\n## Acceptance criteria\nThe story's 2 criteria, numbered from 0 to 1 in the order the story gives them\. A criterion with human_check true is confirmed by a human later\.\n/);
  assert.match(impl.prompt, /\n- decisions: each a question, the choice taken, and by whom, agent or human\. They are settled: build against them as if the spec said so\.\n/);
  assert.ok(impl.prompt.includes("\n- You may start the app from the delivery folder to look at what you built, since no other story is being built or tested at the same time. Start it with the commands the project's own files give, such as its build files. When the story builds or changes a screen, open that screen, in a headless browser when the machine has one, and compare it with the design boards before you return ready. Stop everything you started before you return, and confirm that nothing you started is left running. Do not run the stack tests or the full checks: the story's verifier runs the code's checks after the review.\n"), impl.prompt);
  assert.ok(impl.prompt.includes("\n- Before you finish, run the typecheck of each package you changed, and its lint where it has one, and fix what they report, also in an existing test your change no longer compiles against: the story's verifier runs the code's checks, and a failure there costs a try. Beyond that, run the narrowest existing check that proves your change, such as one crate's existing tests. Do not run the full checks: the verifier runs them, in this folder, after the review.\n"), impl.prompt);
  assert.ok(review.prompt.includes(`See the diff with \`git -C ${dirs.work} diff ${git(dirs.repo, "rev-parse", "main").trim()}..HEAD\``), review.prompt);
  for (const prompt of [clarity.prompt, impl.prompt, review.prompt]) assert.doesNotMatch(prompt, /\blane\b|story\/US-1|rebase/);
  assert.match(review.prompt, /\n## Acceptance criteria\nThe story's 2 criteria, numbered from 0 to 1 in the order the story gives them\. No criterion is a test obligation\.\n/);
  for (const prompt of [clarity.prompt, review.prompt]) assert.match(prompt, /You are read-only: you change no file but your result file, make no commit, and write nothing to the board\./);
  assert.doesNotMatch(impl.prompt, /You are read-only/);
});

// ---- the write-back ---------------------------------------------------------------------

test("in a track with Operations or Tables, each task that lands gets one docs agent once its task-land has answered landed, inline: it ends before the next task is claimed; blocked and no result leave the task done with a note, nothing adds none, and the run returns each outcome; a task sent back gets none for the try that did not land", { timeout: 120000 }, async (t) => {
  const docList = [{ id: "d-tables", kind: "html", pillar: "db", title: "Tables" }];
  const dirs = scratch(t, ["US-1", "US-2", "US-3"].map((key) => story(key, { criteria: [{ text: "The badge is red", human_check: false }] })), [], { docList });
  const roles = {
    "verify:US-3": [verified({ 0: "The badge is blue" })],
    "docs:US-1": [{ status: "blocked", changed: [], reason: "Tables has no section for badges" }],
    "docs:US-2": [null, null, null],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles, { concurrent: false });

  assert.equal(error, null);
  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => dirs.story(key).status), ["done", "done", "done"]);
  assert.deepEqual(result.docs.map((d) => [d.key, d.outcome]), [["US-1", "blocked"], ["US-2", "none"], ["US-3", "nothing"]]);
  assert.deepEqual(result.notes.filter((n) => n.includes("write-back")), ["US-1 landed without its write-back: Tables has no section for badges", "US-2 landed without its write-back: the docs agent returned nothing"]);
  // Each docs agent comes after its task's task-land answered landed, US-3's after its second test turn only, and its last call before the next task's claim.
  const firstOf = (label) => calls.findIndex((c) => c.label === label);
  const lastOf = (label) => calls.findLastIndex((c) => c.label === label);
  for (const key of ["US-1", "US-2", "US-3"]) {
    const lands = calls.flatMap((c, i) => (c.label === `courier:work-back+work-clean+task-land:${key}` && JSON.parse(c.output).body.results[2].landed === true ? [i] : []));
    assert.ok(lands.length === 1 && firstOf(`docs:${key}`) > lands[0], `${key}: docs at ${firstOf(`docs:${key}`)}, landed at ${lands}`);
  }
  assert.deepEqual([agentsOf(calls, "docs:US-1").length, agentsOf(calls, "docs:US-2").length], [1, 3]);
  assert.ok(lastOf("docs:US-1") < firstOf("courier:claim+context+task-open:US-2") && lastOf("docs:US-2") < firstOf("courier:claim+context+task-open:US-3"), "each write-back ends before the next task is claimed");
  assert.deepEqual(agentsOf(calls, "docs:US-1").map((c) => c.phase), ["Test"]);
  assert.equal(agentsOf(calls, "docs:US-3").length, 1);
  assert.equal(agentsOf(calls, "verify:US-3").length, 2);
});

test("a track with neither Operations nor Tables calls no docs agent, and the run returns no write-back", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")], [], { docList: [{ id: "d-ops", kind: "html", pillar: "spec", title: "Operations" }] });

  const { result, error, calls } = await deliver(dirs);

  assert.equal(error, null);
  assert.equal(dirs.story("US-1").status, "done");
  assert.deepEqual([calls.filter((c) => c.label.startsWith("docs:")), result.docs], [[], []]);
});

// ---- the agent types ------------------------------------------------------------------

// One story through every role: a clarity gap the council settles, a review
// that fails once, so that attempt 2 runs on implRetry, the task's verifier,
// the docs agent of a track with Operations, the track's test author, which
// adds no test, and the final check.
async function everyRole(t, agentTypes, runtimeOpts = {}) {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge has a colour", human_check: false }] })], [], { docList: [{ id: "d-ops", kind: "html", pillar: "architecture", title: "Operations" }] });
  const quoted = vote(1, { quote: "Badges are red", source: "doc doc-spec node n1" });
  const roles = {
    "clarity:US-1": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
    ...councilOf("US-1", [quoted], [vote(1)], [vote(1)]),
    "review:US-1": [reviewed("fail", { unmet: { 0: "The badge has no colour" } }), reviewed("pass")],
  };
  const run = await deliver(dirs, { tests: "end", ...(agentTypes ? { agentTypes } : {}) }, roles, runtimeOpts);
  assert.equal(run.error, null);
  assert.equal(dirs.story("US-1").status, "done");
  // Each call by role: the label's first part, and implRetry for the
  // implementer's second attempt.
  const byRole = {};
  for (const c of run.calls) {
    let role = c.label.split(":")[0];
    if (role === "impl" && byRole.impl) role = "implRetry";
    (byRole[role] ||= []).push(c);
  }
  return { byRole, run };
}
const ROLES = ["clarity", "council", "impl", "implRetry", "review", "verify", "tests", "docs", "final", "courier"];
const typeOf = (role) => (role === "implRetry" ? "omni-impl" : `omni-${role}`);

test("every role runs as its omni- agent type by default, omni-impl for implRetry too, and the courier as omni-courier", { timeout: 60000 }, async (t) => {
  const { byRole } = await everyRole(t);

  assert.deepEqual(Object.keys(byRole).sort(), [...ROLES].sort());
  for (const role of ROLES) assert.deepEqual([...new Set(byRole[role].map((c) => c.agentType))], [typeOf(role)], role);
});

test("args.agentTypes overrides the agent type of the roles it names, implRetry apart from impl, and leaves the others at their default", { timeout: 60000 }, async (t) => {
  const { byRole } = await everyRole(t, { implRetry: "implementer", courier: "carrier" });

  const expected = { ...Object.fromEntries(ROLES.map((role) => [role, typeOf(role)])), implRetry: "implementer", courier: "carrier" };
  for (const role of ROLES) assert.deepEqual([...new Set(byRole[role].map((c) => c.agentType))], [expected[role]], role);
});

const notInstalled = (type, role) => `agent type ${type} is not installed (make install-agent-tools); running role ${role} without it`;

test("a role whose agent type is not installed runs without it: the runtime refuses each missing type once in the run, every other call of its roles goes without an agentType, the installed types still apply, and the log and the report's notes say it once per type", { timeout: 60000 }, async (t) => {
  const missing = ["omni-courier", "omni-council", "omni-impl"];
  const installed = ROLES.map(typeOf).filter((type) => !missing.includes(type));
  const { byRole, run } = await everyRole(t, undefined, { installed });

  assert.deepEqual(run.refused.map((c) => c.agentType).sort(), [...missing].sort());
  for (const role of ROLES) assert.deepEqual([...new Set(byRole[role].map((c) => c.agentType))], [missing.includes(typeOf(role)) ? undefined : typeOf(role)], role);
  // The refused call's role runs all the same, with the same prompt.
  for (const refused of run.refused) assert.ok(run.calls.some((c) => c.label === refused.label && c.prompt === refused.prompt && c.agentType === undefined), refused.label);
  const lines = [notInstalled("omni-courier", "courier"), notInstalled("omni-council", "council"), notInstalled("omni-impl", "impl")];
  assert.deepEqual(run.logs.filter((l) => l.includes("is not installed")), lines);
  assert.deepEqual(run.result.notes, [...lines, "The track's test author added no test: the existing tests already catch what it ranked."]);
  const report = readFileSync(run.result.report, "utf8");
  for (const line of lines) assert.equal(report.split(line).length - 1, 1, report);
});

test("an error other than a missing agent type is rethrown unchanged: in a run whose couriers go without omni-courier, the journeys check's own error stops the run, its role never runs without its type, and the log says only that the courier's type is missing", { timeout: 60000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const lost = new Error("agent({agentType}): the runtime lost its agents");
  const installed = ROLES.map(typeOf).filter((type) => type !== "omni-courier");
  const run = await deliver(dirs, {}, {}, { installed, broken: { "omni-final": lost } });

  assert.equal(run.error, lost);
  assert.equal(dirs.story("US-1").status, "done");
  assert.deepEqual(run.refused.map((c) => c.agentType), ["omni-courier", "omni-final"]);
  assert.deepEqual(run.calls.filter((c) => c.label.startsWith("final")), []);
  assert.deepEqual(run.logs.filter((l) => l.includes("is not installed")), [notInstalled("omni-courier", "courier")]);
});

test("every agent file parses, is named after its file, and lists the tools its role's prompts ask for: Write and Read for a result or payload file, Bash for a command, Edit only where the prompt is not read-only, a browser where it says to use one", { timeout: 60000 }, async (t) => {
  const agents = readAgents();
  for (const a of agents) {
    assert.equal(a.file, `${a.name}.md`);
    assert.ok(a.description && !a.description.includes(": "), `${a.file}: a description with no ": ", which YAML would read as a mapping`);
    assert.ok(a.tools.length && a.body, a.file);
  }
  const byName = new Map(agents.map((a) => [a.name, a]));
  const { byRole } = await everyRole(t);

  assert.deepEqual([...byName.keys()].sort(), [...new Set(ROLES.map(typeOf))].sort());
  for (const role of ROLES) {
    const { tools } = byName.get(typeOf(role));
    for (const { prompt } of byRole[role]) {
      const needs = [];
      if (/\bWrite tool\b/.test(prompt)) needs.push("Write");
      if (/\bRead the file\b/.test(prompt)) needs.push("Read");
      if (/\bBash tool\b|`[^`\n]*\b(omni|git)\b[^`\n]*`/.test(prompt)) needs.push("Bash");
      if (role !== "courier" && !/You are read-only/.test(prompt)) needs.push("Edit");
      for (const tool of needs) assert.ok(tools.includes(tool), `${role} needs ${tool}: ${tools}`);
      if (/You are read-only/.test(prompt)) assert.ok(!tools.includes("Edit"), `${role} is read-only but has Edit`);
      if (/use a browser tool/.test(prompt)) assert.ok(tools.includes("mcp__Claude_Browser"), `${role} is told to use a browser`);
    }
  }
});

// ---- the delivery folder -------------------------------------------------------------------

const subjectsOf = (dirs, range) => git(dirs.repo, "log", "--format=%s", range).trim().split("\n");
const worktreesOf = (dirs) => git(dirs.repo, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9));

test("three tasks in a row are built in one delivery folder, each on the commit the one before it landed, and deliver/<slug> ends at the third: no worktree of a task and no story/<key> is made", { timeout: 120000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();
  // Where each implementer found its folder when it started.
  const found = {};
  const roles = Object.fromEntries(keys.map((key) => [`impl:${key}`, [async (call, serial) => {
    await serial(() => { found[key] = where(worktreeIn(call.prompt)); });
    return built(`${key}.txt`)(call, serial);
  }]]));

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(result.outcomes, keys.map((key) => ({ key, outcome: "done" })));
  const commits = git(dirs.repo, "rev-list", "--reverse", `${head}..refs/heads/deliver/board`).trim().split("\n");
  assert.deepEqual(subjectsOf(dirs, `${head}..refs/heads/deliver/board`), ["feat: US-3.txt", "feat: US-2.txt", "feat: US-1.txt"]);
  // Each one started in the same folder, on the branch, clean, at the commit the one before it landed, which its prompt names as its base.
  assert.deepEqual(keys.map((key) => found[key]), [head, commits[0], commits[1]].map((at) => [at, "deliver/board", ""]));
  for (const [i, key] of keys.entries()) {
    const [impl] = agentsOf(calls, `impl:${key}`);
    assert.equal(worktreeIn(impl.prompt), dirs.work, key);
    assert.ok(impl.prompt.includes(`this story starts from the commit ${[head, ...commits][i]}, its base`), impl.prompt);
  }
  assert.deepEqual([where(dirs.work), landedOf(dirs), result.tip], [[commits[2], "deliver/board", ""], commits[2], commits[2]]);
  assert.deepEqual([readdirSync(join(dirs.root, "app-stories")), git(dirs.repo, "branch", "--list", "story/*"), worktreesOf(dirs)], [["_deliver"], "", [dirs.repo, dirs.work]]);
});

test("a task that waits on a question for the human is shelved: its commits are kept on story/<key>, the delivery folder is back at the landed commit, and the next task is built on that commit, not on the shelved work", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();
  let found = null;
  const roles = {
    "impl:US-1": [async (call, serial) => {
      await serial(() => {
        commit(worktreeIn(call.prompt), "half.rs");
        writeFileSync(join(worktreeIn(call.prompt), "wip.rs"), "uncommitted\n");
      });
      return { status: "needs_decision", summary: "The badge colour is open.", question: "Which red?", options: ["#c00", "#f00"], recommendation: "#c00" };
    }],
    "impl:US-2": [async (call, serial) => {
      await serial(() => { found = where(worktreeIn(call.prompt)); });
      return built("US-2.txt")(call, serial);
    }],
  };

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([result.outcomes.map((o) => [o.key, o.outcome]), result.waiting, dirs.story("US-1").blocked], [[["US-1", "waiting"], ["US-2", "done"]], ["US-1"], true]);
  // The task's commit is on its branch, from the commit it was made on, and what it left uncommitted is gone.
  assert.deepEqual([subjectsOf(dirs, `${head}..refs/heads/story/US-1`), git(dirs.repo, "rev-parse", "refs/omni/base/US-1").trim()], [["feat: half.rs"], head]);
  assert.ok(logs.includes("US-1: off deliver/board: 1 commit kept on story/US-1, 1 uncommitted file thrown away"), logs.join("\n"));
  // The next task started on the landed commit, in a clean folder, once the first was off the branch.
  assert.deepEqual(found, [head, "deliver/board", ""]);
  const labels = couriersOf(calls).map((c) => c.label);
  assert.ok(labels.indexOf("courier:task-shelve:US-1") !== -1 && labels.indexOf("courier:task-shelve:US-1") < labels.indexOf("courier:claim+context+task-open:US-2"), labels.join("\n"));
  const tip = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();
  assert.deepEqual([subjectsOf(dirs, `${head}..${tip}`), landedOf(dirs), where(dirs.work)], [["feat: US-2.txt"], tip, [tip, "deliver/board", ""]]);
  assert.deepEqual(git(dirs.repo, "ls-tree", "-r", "--name-only", tip).split("\n").filter(Boolean), [".gitignore", "README", "US-2.txt"]);
});

test("a parked task is shelved the same way: the commits of its tries are kept on story/<key> and off deliver/<slug>; a later run brings them back into the delivery folder, on top of what landed since, and lands the task with them", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] }), story("US-2")]);
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();
  const unmet = reviewed("fail", { unmet: { 0: "Pink" } });

  const first = await deliver(dirs, { tries: 2 }, { "review:US-1": [unmet, unmet] });
  const landed = landedOf(dirs);
  const kept = [subjectsOf(dirs, `${head}..refs/heads/story/US-1`), git(dirs.repo, "rev-parse", "refs/omni/base/US-1").trim(), subjectsOf(dirs, `${head}..refs/heads/deliver/board`), where(dirs.work)];
  const second = await deliver(dirs, { tries: 2 });

  assert.deepEqual([first.error, second.error], [null, null]);
  assert.deepEqual([first.result.outcomes.map((o) => [o.key, o.outcome]), first.result.parked], [[["US-1", "parked"], ["US-2", "done"]], ["US-1"]]);
  assert.deepEqual(kept, [["feat: US-1.txt", "feat: US-1.txt"], head, ["feat: US-2.txt"], [landed, "deliver/board", ""]]);
  assert.deepEqual(second.result.outcomes, [{ key: "US-1", outcome: "done" }]);
  const [impl] = agentsOf(second.calls, "impl:US-1");
  assert.ok(impl.prompt.includes(`this story starts from the commit ${landed}, its base`), impl.prompt);
  assert.match(lineAfter(impl.prompt, "## Your task now\n"), /^This is attempt 1 of 2 of this round\. The story was parked after the failed attempts of its earlier round, and its commits kept: they are in the delivery folder again, after the base\. /);
  // The two tries of the first round, brought back onto what landed since, then the try that landed.
  assert.deepEqual(subjectsOf(dirs, `${head}..refs/heads/deliver/board`), ["feat: US-1.txt", "feat: US-1.txt", "feat: US-1.txt", "feat: US-2.txt"]);
  assert.deepEqual([git(dirs.repo, "branch", "--list", "story/*"), git(dirs.repo, "for-each-ref", "refs/omni/base"), dirs.story("US-1").status], ["", "", "done"]);
});

test("a run that died in the middle of a task is resumed by the next run in place: the start leaves the delivery folder as it is, the task is taken first, and its implementer finds its commit and what was left uncommitted still there; nothing is shelved, and the task lands from its own base", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { priority: 1 }), story("US-2")]);
  const left = await died(dirs, "US-2", "half.rs");
  writeFileSync(join(left.dir, "wip.rs"), "uncommitted\n");
  let found = null;
  const roles = { "impl:US-2": [async (call, serial) => {
    await serial(() => {
      const wt = worktreeIn(call.prompt);
      found = where(wt);
      git(wt, "add", "wip.rs");
      git(wt, "commit", "-q", "-m", "feat: wip.rs");
    });
    return { status: "ready", summary: "Finished.", decisions: [], commits: [] };
  }] };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(found, [left.head, "deliver/board", "?? wip.rs\n"]);
  assert.deepEqual(result.outcomes, [{ key: "US-2", outcome: "done" }, { key: "US-1", outcome: "done" }]);
  assert.deepEqual(stepsNamed(calls, "task-shelve"), []);
  const [impl] = agentsOf(calls, "impl:US-2");
  assert.deepEqual([worktreeIn(impl.prompt), impl.prompt.includes(`this story starts from the commit ${left.base}, its base`)], [dirs.work, true]);
  assert.deepEqual(subjectsOf(dirs, `${left.base}..refs/heads/deliver/board`), ["feat: US-1.txt", "feat: wip.rs", "feat: half.rs"]);
  assert.deepEqual(dirs.story("US-2").files_changed, ["half.rs", "wip.rs"]);
});

test("a task an earlier run left open in the delivery folder whose clarity check leaves a question for the human is not built: its work goes off the branch, kept on story/<key>, before the next task is built, on the landed commit", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const left = await died(dirs, "US-2", "half.rs");
  const roles = {
    "clarity:US-2": [{ testObligations: [], gaps: [gap("Which colour is the badge?", "ux")] }],
    ...councilOf("US-2", [vote(1)], [vote(2)], [vote(0)]),
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([agentsOf(calls, "impl:US-2"), dirs.story("US-2").blocked, result.outcomes], [[], true, [{ key: "US-1", outcome: "done" }]]);
  assert.deepEqual(stepsNamed(calls, "task-shelve").map((s) => s.fields.key), ["US-2"]);
  const order = calls.map((c) => c.label);
  assert.ok(order.indexOf("courier:task-shelve:US-2") < order.indexOf("courier:claim+context+task-open:US-1"), order.join("\n"));
  assert.deepEqual([subjectsOf(dirs, `${left.base}..refs/heads/story/US-2`), subjectsOf(dirs, `${left.base}..refs/heads/deliver/board`)], [["feat: half.rs"], ["feat: US-1.txt"]]);
});

test("the main checkout is untouched by a whole run, with what the human left uncommitted in it, and finish pushes the landed commit as deliver/<slug>: the commits of a task that was shelved are pushed nowhere", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { blocked_by: ["US-1"] })]);
  const bare = join(dirs.root, "origin.git");
  git(dirs.root, "init", "-q", "--bare", bare);
  git(dirs.repo, "remote", "add", "origin", bare);
  git(dirs.repo, "push", "-q", "origin", "main");
  const fakeGh = fileURLToPath(new URL("./fixtures/fake-gh.mjs", import.meta.url));
  writeFileSync(join(dirs.bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${fakeGh}" "$@"\n`);
  chmodSync(join(dirs.bin, "gh"), 0o755);
  dirs.env.FAKE_GH_STATE = join(dirs.root, "gh-state.json");
  writeFileSync(join(dirs.repo, "README"), "edited by the human, not committed\n");
  const checkout = () => [git(dirs.repo, "rev-parse", "HEAD").trim(), git(dirs.repo, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(dirs.repo, "status", "--porcelain"), readFileSync(join(dirs.repo, "README"), "utf8"), readdirSync(dirs.repo).filter((name) => name !== ".omni").sort()];
  // But for .omni/, which git ignores: the run keeps its files there.
  const before = checkout();
  // US-1 lands; the verifier of US-2 cannot exercise it, so US-2 goes back with its work shelved.
  const roles = { "verify:US-2": [(call, serial, d) => ({ criteria: criteriaIn(call, d).map((c) => ({ ...c, ok: false, evidence: "Not exercised" })), blocked: { reason: "The browser session is gone" } })] };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]), [["US-1", "done"], ["US-2", "env_blocked"]]);
  assert.deepEqual(checkout(), before);
  const landed = landedOf(dirs);
  const remote = (...argv) => git(bare, ...argv).trim();
  assert.deepEqual([remote("rev-parse", "refs/heads/deliver/board"), subjectsOf(dirs, `main..${landed}`), result.pr], [landed, ["feat: US-1.txt"], "https://example.com/pr/1"]);
  // The shelved task's commit is here, on its branch, and on the remote under no name.
  assert.deepEqual([subjectsOf(dirs, `${landed}..refs/heads/story/US-2`), remote("for-each-ref", "--format=%(refname)"), remote("ls-tree", "-r", "--name-only", "refs/heads/deliver/board").split("\n")], [["feat: US-2.txt"], "refs/heads/deliver/board\nrefs/heads/main", [".gitignore", "README", "US-1.txt"]]);
});

test("a repository as a run from before the delivery folder left it starts cleanly: the lane worktree becomes the delivery folder, with its ignored files, the tip worktree and a task's clean worktree go, and the task whose branch story/<key> was kept gets its commits back, on what landed since, when it is taken, and lands", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { status: "implemented" }), story("US-2")]);
  const stories = join(dirs.root, "app-stories");
  const [old, lane, tipDir] = ["US-1", "_lane", "_tip"].map((name) => join(stories, name));
  // US-1 was built in a worktree of its own, on story/US-1; something landed after it was cut; the lane and the tip worktree are detached there.
  git(dirs.repo, "worktree", "add", "-q", "-b", "story/US-1", old);
  commit(old, "kept.rs");
  landedSince(dirs, ["landed.rs"], "landed\n");
  git(dirs.repo, "worktree", "add", "-q", "--detach", lane, "deliver/board");
  git(dirs.repo, "worktree", "add", "-q", "--detach", tipDir, "deliver/board");
  mkdirSync(join(lane, ".omni"));
  writeFileSync(join(lane, ".omni", "warm"), "a build cache\n");

  const { result, error, calls, logs } = await deliver(dirs);

  assert.equal(error, null);
  for (const line of [`${lane}, the lane worktree, is now the delivery worktree ${dirs.work}`, `Removed ${tipDir}, a worktree from before the delivery worktree`, `Removed ${old}, a worktree from before the delivery worktree`]) assert.ok(logs.includes(line), logs.join("\n"));
  assert.deepEqual([worktreesOf(dirs), readdirSync(stories).filter((name) => name !== "_trash"), readFileSync(join(dirs.work, ".omni", "warm"), "utf8")], [[dirs.repo, dirs.work], ["_deliver"], "a build cache\n"]);
  // US-1 starts at its review, with its kept commit back in the folder, and lands; then US-2 on top of it.
  assert.deepEqual([timeline(dirs, "US-1"), agentsOf(calls, "impl:US-1").length], [["claim review", "move reviewed", "claim testing", "move done"], 0]);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "done" }, { key: "US-2", outcome: "done" }]);
  assert.deepEqual(subjectsOf(dirs, "main..refs/heads/deliver/board"), ["feat: US-2.txt", "feat: kept.rs", "feat: landed since"]);
  assert.deepEqual([git(dirs.repo, "branch", "--list", "story/*"), where(dirs.work), landedOf(dirs)], ["", [result.tip, "deliver/board", ""], result.tip]);
});

// ---- the test turn ----------------------------------------------------------------------

// What the script sent a courier, as the payload object.
const payloadOf = (call) => JSON.parse(payloadIn(call.prompt));
// The payload with the parts of the agents' result files it names put in, as
// the helper puts them in.
const filledOf = (call) => {
  const { outs = [], ...payload } = payloadOf(call);
  const results = outs.map((o) => JSON.parse(readFileSync(o.file, "utf8")));
  const fill = (v) => {
    if (Array.isArray(v)) return v.map(fill);
    if (!v || typeof v !== "object") return v;
    if ("$out" in v) return v.at.reduce((x, k) => (x == null ? undefined : x[k]), results[v.$out]);
    if ("$join" in v) return v.$join.map((p) => (typeof p === "string" ? p : String(fill(p) ?? "").trim())).join("");
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]));
  };
  return fill(payload);
};
// What landed on deliver/board since the checkout's HEAD, before the run's
// start: the files with that text, in one commit, as a landing an earlier run
// made after it shelved a task.
function landedSince(dirs, files, text) {
  const wt = join(dirs.root, `landed-${++edits}`);
  git(dirs.repo, "worktree", "add", "-q", "-b", "deliver/board", wt);
  for (const file of files) writeFileSync(join(wt, file), text);
  git(wt, "add", ...files);
  git(wt, "commit", "-q", "-m", "feat: landed since");
  git(dirs.repo, "worktree", "remove", wt);
}

test("a reviewed story's test turn runs no command of the workflow's: a verifier on opus runs the code's checks and the story in the delivery folder, and with every check passed the story lands with no job step called anywhere in the run; work-clean throws away what the verifier left, and task-land moves what has landed to the verified commit: the story is done, no story/<key> is left, and the main checkout untouched", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] })]);
  const passed = [{ command: "pnpm lint", ok: true, evidence: "no problems" }, { command: "cargo test --workspace", ok: true, evidence: "test result: ok. 212 passed" }];
  const roles = {
    "verify:US-1": [async (call, serial, d) => {
      // Left behind: an untracked file and an edit, which must not land.
      await serial(() => {
        writeFileSync(join(d.work, "stray.txt"), "stray\n");
        writeFileSync(join(d.work, "US-1.txt"), "edited\n");
      });
      return verified({}, passed)(call, serial, d);
    }],
  };
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  // No job and no check of the workflow's: not among the steps the couriers carried, not among the steps the helper recorded, and omni is never asked for checks.
  assert.deepEqual(stepsOf(calls).map((s) => s.name).filter((name) => name.startsWith("job-") || name === "checks-set"), []);
  const ran = readFileSync(join(dirs.repo, ".omni", "runs", result.run, "timings.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).step);
  assert.ok(ran.includes("task-land") && !ran.some((step) => step.startsWith("job-")), ran.join(" "));
  assert.equal(existsSync(join(dirs.repo, ".omni", "runs", result.run, "jobs")), false);
  assert.equal(dirs.state().calls.some((c) => c.argv[0] === "checks"), false);
  // work-back and work-clean go ahead of task-land, in one call with it, right after the verifier.
  const labels = calls.map((c) => c.label);
  assert.equal(labels[labels.indexOf("verify:US-1") + 1], "courier:work-back+work-clean+task-land:US-1");
  assert.deepEqual(couriersOf(calls).map((c) => c.label).filter((l) => l.includes("work-clean")), ["courier:work-back+work-clean+task-land:US-1", "courier:work-clean"]);
  assert.ok(logs.includes("US-1: work-clean threw away what the verifier left: 2 uncommitted files (US-1.txt, stray.txt)"), logs.join("\n"));
  const tip = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", `${head}..${tip}`).trim().split("\n"), ["feat: US-1.txt"]);
  assert.deepEqual([dirs.story("US-1").status, where(dirs.work), landedOf(dirs)], ["done", [tip, "deliver/board", ""], tip]);
  assert.deepEqual([git(dirs.repo, "rev-parse", "HEAD").trim(), git(dirs.repo, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(dirs.repo, "status", "--porcelain")], [head, "main", ""]);
  assert.deepEqual([result.landed, result.tip, result.outcomes, result.notes], [["US-1"], tip, [{ key: "US-1", outcome: "done" }], [NO_TESTS]]);
  assert.deepEqual([existsSync(join(dirs.root, "app-stories", "US-1")), git(dirs.repo, "branch", "--list", "story/US-1").trim()], [false, ""]);
  const [verify] = agentsOf(calls, "verify:US-1");
  assert.deepEqual([verify.model, verify.phase, verify.schema.required, verify.schema.properties.checks.items.required], ["opus", "Test", ["criteria", "checks"], ["command", "ok", "evidence"]]);
  assert.ok(verify.prompt.includes(`\n## Where\nThe delivery folder ${dirs.work} holds the story on the branch deliver/board, its commits after ${head}, its base, the last commit that landed. Work only there: cd into it first, and run every command there. Stay on deliver/board: never check out or create a branch, and never amend or reset a commit that was there when you started.\n\nThe track has no test rig. To run what the story needs running, start the app in ${dirs.work} yourself, `), verify.prompt);
  assert.ok(verify.prompt.includes("\n## The code's checks\nRun the commands that check the code with nothing running (lint, typecheck, the tests), as the project's own files give them, such as its README or its build files. Run each to its end: start a long one in the background and wait for it, since a Bash call stops after 10 minutes. Return each in checks as {command, ok, evidence}: the command as you ran it, ok true only when it passed, and as evidence its summary line when it passed, or the failing lines when it did not. A check that failed sends the story back, as a criterion not met does. A check that cannot run for a cause outside the story's code, such as a database that is down, is no failed check: return blocked, with the reason.\n"), verify.prompt);
  assert.ok(verify.prompt.includes("\n- The stack has no users until a seed runs: for a credential, run the project's seed command, which its Setup doc or its own files give. Never write into the stack's database yourself.\n- A criterion with human_check true: "), verify.prompt);
  assert.ok(verify.prompt.includes("\n## Your task now\nRun the code's checks and exercise every criterion of the story, and return one entry for each check, and one for each criterion, by its number, with its text copied verbatim.\n"), verify.prompt);
  assert.doesNotMatch(verify.prompt, /The workflow ran its checks|the workflow's check passed|the story's checks passed|the stack is up|OMNI_STORY|A criterion about lint/);
  assert.match(verify.prompt, /You are read-only/);
  assert.doesNotMatch(verify.prompt, /\blane\b|story\/US-1|rebase|detached/);
});

test("a check of the code that the verifier ran and that failed sends the story back, alone and together with a criterion not met in the same turn: its finding names the command and carries the verifier's evidence, from the verifier's file, a try is used each time, and nothing lands", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] })]);
  const evidence = 'test badge::colour ... FAILED\nassertion `left == right` failed\n  left: "pink"\n right: "red"';
  const checks = [{ command: "pnpm lint", ok: true, evidence: "no problems" }, { command: "cargo test --workspace", ok: false, evidence }];
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();

  // Every criterion met and one check red; then the same check red and a criterion not met.
  const { result, error, calls, logs } = await deliver(dirs, { tries: 2 }, { "verify:US-1": [verified({}, checks), verified({ 0: "It is pink" }, checks)] });

  assert.equal(error, null);
  assert.deepEqual(findingsOf(dirs, "US-1"), [
    ["testing", `[attempt 1] The check \`cargo test --workspace\` failed: ${evidence}`, [], false],
    ["testing", `[attempt 2] The check \`cargo test --workspace\` failed: ${evidence}`, [], false],
    ["testing", '[attempt 2] Criterion not met when run: "The badge is red". It is pink', [], false],
  ]);
  assert.deepEqual(logs.filter((l) => l.startsWith("US-1: attempt ")), ["US-1: attempt 1 failed its verification with 1 check failed", "US-1: attempt 2 failed its verification with 1 check failed and 1 criterion not met"]);
  // The command and the evidence come from the verifier's result file, never from the courier's copy.
  const [finding] = stepsNamed(calls, "finding", "US-1");
  assert.deepEqual(finding.fields.findings.map((f) => f.text.$join.map((p) => (typeof p === "string" ? p : p.at))), [["The check `", ["checks", 1, "command"], "` failed: ", ["checks", 1, "evidence"]]]);
  assert.ok(!JSON.stringify(finding.fields).includes("FAILED"), JSON.stringify(finding.fields));
  // Each try is used and nothing landed: after its second the story is parked, and its commits are off the branch.
  assert.deepEqual([agentsOf(calls, "impl:US-1").length, result.outcomes, result.landed, stepsNamed(calls, "task-land")], [2, [{ key: "US-1", outcome: "parked", detail: "failed 2 tries" }], [], []]);
  assert.deepEqual([dirs.story("US-1").status, where(dirs.work), landedOf(dirs)], ["backlog", [head, "deliver/board", ""], head]);
});

test("a verifier that returns no check of the code lands nothing, whatever its criteria say: the story goes back to reviewed with no try used and no finding, its work goes off the branch, the report's notes name it, and the run goes on with the next story", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] }), story("US-2")]);

  const { result, error, calls } = await deliver(dirs, {}, { "verify:US-1": [verified({}, [])] });

  assert.equal(error, null);
  const us1 = dirs.story("US-1");
  assert.deepEqual([us1.status, us1.holder, us1.findings || []], ["reviewed", null, []]);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "no_result", detail: "the verifier returned no check of the code; the story is released without using an attempt" }, { key: "US-2", outcome: "done" }]);
  assert.ok(result.notes.includes("US-1 did not land: its verifier returned no check of the code. It went back to its waiting state with no try used."), result.notes.join("\n"));
  assert.deepEqual([agentsOf(calls, "verify:US-1").length, stepsNamed(calls, "task-land", "US-1"), result.landed], [1, [], ["US-2"]]);
  assert.deepEqual([git(dirs.repo, "log", "--format=%s", "main..refs/heads/story/US-1").trim(), git(dirs.repo, "log", "--format=%s", "main..refs/heads/deliver/board").trim()], ["feat: US-1.txt", "feat: US-2.txt"]);
});

test("a verifier that committed in the delivery folder and left it with a detached HEAD costs the story nothing: work-back and work-clean put the folder back on deliver/<slug> at the head that was judged, and the story lands without the stray commit at its first attempt", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  let stray = null;
  const roles = {
    "verify:US-1": [async (call, serial, d) => {
      await serial(() => {
        commit(d.work, "stray.test");
        stray = git(d.work, "rev-parse", "HEAD").trim();
        git(d.work, "checkout", "-q", "--detach");
      });
      return verified()(call, serial, d);
    }],
  };
  const base = git(dirs.repo, "rev-parse", "HEAD").trim();

  const { result, error, calls, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const tip = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();
  assert.throws(() => git(dirs.repo, "merge-base", "--is-ancestor", stray, tip));
  assert.deepEqual([git(dirs.repo, "log", "--format=%s", `${base}..${tip}`).trim(), findingsOf(dirs, "US-1"), agentsOf(calls, "impl:US-1").length], ["feat: US-1.txt", [], 1]);
  assert.ok(logs.includes("US-1: work-clean threw away what the verifier left: 1 commit"), logs.join("\n"));
  const sent = stepsOf(calls).filter((s) => s.label.endsWith(":US-1")).map((s) => s.name).filter((name) => name === "work-back" || name === "work-clean" || name === "task-land");
  assert.deepEqual(sent, ["work-back", "work-clean", "task-land"]);
  assert.deepEqual([dirs.story("US-1").status, result.landed, result.tip, where(dirs.work), result.outcomes, result.notes], ["done", ["US-1"], tip, [tip, "deliver/board", ""], [{ key: "US-1", outcome: "done" }], [NO_TESTS]]);
});

test("the verifier's prompt names no seed or lint command of the workflow's, and says that the stack has no users until a seed runs and never to write into its database; a test obligation is the test author's: the verifier skips it, and the story lands without it judged", { timeout: 120000 }, async (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "A regression test covers the badge", human_check: false }];
  const dirs = scratch(t, [story("US-1", { criteria })]);
  const roles = { "clarity:US-1": [{ testObligations: [1], gaps: [] }], "verify:US-1": [verified({ 1: "No test ran" })] };

  const { result, error, calls } = await deliver(dirs, { tests: "end" }, roles);

  assert.equal(error, null);
  const [verify] = agentsOf(calls, "verify:US-1");
  assert.ok(verify.prompt.includes("\n- The stack has no users until a seed runs: for a credential, run the project's seed command, which its Setup doc or its own files give. Never write into the stack's database yourself.\n"), verify.prompt);
  assert.doesNotMatch(verify.prompt, /seed command as|OMNI_STORY|A criterion about lint|the stack is up|The workflow ran its checks/);
  assert.equal(owedIn(verify.prompt), "Criterion 1 is a test obligation.");
  const [author] = agentsOf(calls, "tests:track");
  assert.ok(author.prompt.includes("A decision whose choice reads \"treated as a test obligation: the lane's test author owns it, and the verifier skips it\" names a criterion that is a test obligation: the verifier skipped it, and it is yours."), author.prompt);
  assert.deepEqual([result.outcomes, findingsOf(dirs, "US-1")], [[{ key: "US-1", outcome: "done" }], []]);
});

// ---- the design boards --------------------------------------------------------------

// A track with one design doc of two boards, b1 and b2, and a linked folder.
const designed = (extra = {}) => ({
  link: { path: "/work/app", matched: "/work/app", workspace_id: "w-1", project_id: "p-1" },
  docList: [{ id: "0190aaaa-d1d1d1d1", kind: "design", pillar: "ui", title: "Screens" }],
  boards: [{ doc: "0190aaaa-d1d1d1d1", board: "b1", name: "List" }, { doc: "0190aaaa-d1d1d1d1", board: "b2", name: "Empty" }],
  ...extra,
});
const boardLinks = (...boards) => boards.map((b) => ({ doc_id: "0190aaaa-d1d1d1d1", node_id: b, label: "" }));
// A verifier that met every criterion, with these entries for the boards.
const compared = (boards) => (call, serial, dirs) => ({ ...verified()(call, serial, dirs), boards });

test("a difference from a board sends the task back with every criterion met: each is a testing finding naming the board and the kind in words, a try is used, and the next try lands; the design is exported once in the run, before the first implementer", { timeout: 120000 }, async (t) => {
  const criteria = [{ text: "The list shows", human_check: false }];
  const dirs = scratch(t, [story("US-1", { criteria, links: boardLinks("b1") }), story("US-2", { criteria, links: boardLinks("b2"), blocked_by: ["US-1"] })], [], designed());
  const differs = [{ board: "b1", compared: true, reason: "", differences: [{ kind: "text", what: "The title reads Items, the board says List" }, { kind: "colour", what: "The button is grey" }] }];
  const roles = { "verify:US-1": [compared(differs), compared([{ board: "b1", compared: true, reason: "", differences: [] }])] };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(findingsOf(dirs, "US-1"), [
    ["testing", "[attempt 1] Differs from the board b1: other text: The title reads Items, the board says List", [], true],
    ["testing", "[attempt 1] Differs from the board b1: a colour that is not the board's: The button is grey", [], true],
  ]);
  assert.deepEqual([agentsOf(calls, "impl:US-1").length, dirs.story("US-1").status, result.landed], [2, "done", ["US-1", "US-2"]]);
  assert.equal(stepsNamed(calls, "design-export").length, 1);
  const order = calls.map((c) => c.label);
  assert.ok(order.indexOf("courier:design-export") < order.indexOf("impl:US-1"), order.join(" "));
  const [verify] = agentsOf(calls, "verify:US-1");
  assert.deepEqual(verify.schema.required, ["criteria", "checks", "boards"]);
  // The app's frame and the focus or hover of the moment are not what the task builds.
  assert.ok(verify.prompt.includes("the app's frame around it as your session happens to show it (the navigation sidebar expanded or collapsed, the header, a panel the member opens and closes, such as a side panel left closed) is no difference, and neither is the focus ring or the hover style of the element that has the focus or the pointer while you look, where the board draws it at rest."), verify.prompt);
});

test("the verifier of a story with a board is told to hold every layer of the board against the built screen before it returns, and to list every difference in the one turn, since each one left out costs the story another attempt", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { links: boardLinks("b1") })], [], designed());

  const { error, calls } = await deliver(dirs, {}, { "verify:US-1": [compared([{ board: "b1", compared: true, reason: "", differences: [] }])] });

  assert.equal(error, null);
  const [verify] = agentsOf(calls, "verify:US-1");
  assert.ok(verify.prompt.includes("\n\nGo through each board whole before you return. Its tags list every layer of the part the story builds: for each one (a title, a tab, a heading, a row, a button, a line of text) take its text, its colour and its type style (family, size, weight) from the tags, and hold them against the built element in the browser, by its text and its computed style. A difference you have found is no reason to stop: the story is sent back once for all of them, and each one you leave out costs it another whole attempt. You are done with a board when every layer of that part has been held against the built screen. Return in boards one entry per board, by its board ID: compared true once you compared it so, with every difference by its kind and what differs; compared false, with the reason, when you could not compare it.\n"), verify.prompt);
  // What a difference is, and what is none, stay as they were.
  assert.ok(verify.prompt.includes("A difference is a part missing (missing_part) or extra (extra_part), parts in another order or place (order_or_place), other text (text), a state the boards show missing (missing_state), or a colour (colour) or type style (type_style) that is not the board's. Small differences in size and position are fine: they are no difference."), verify.prompt);
});

test("the reviewer of a story with a board is told to compare what the code will draw with each board, from the code alone, with the board lines and the exported folder its implementer and its verifier are given: every layer's text, colour token and type style against the code, every difference a defect that names the board, and each board gone through whole; the reviewer of a story without a board gets no design section", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { links: boardLinks("b1") }), story("US-2", { blocked_by: ["US-1"] })], [], designed());

  const { result, error, calls } = await deliver(dirs, {}, { "verify:US-1": [compared([{ board: "b1", compared: true, reason: "", differences: [] }])] });

  assert.equal(error, null);
  assert.deepEqual(result.landed, ["US-1", "US-2"]);
  const [impl] = agentsOf(calls, "impl:US-1");
  const [review] = agentsOf(calls, "review:US-1");
  const [verify] = agentsOf(calls, "verify:US-1");
  const board = (role) => `- the board b1 of the design doc 0190aaaa-d1d1d1d1: \`OMNI_RUN=${result.run} OMNI_ROLE=${role} OMNI_TRACK='board' omni design read --doc 0190aaaa-d1d1d1d1 --board b1\` prints its tags\n`;
  const exported = `The run exported the track's boards to ${join(dirs.repo, ".omni", "runs", result.run, "design")}. `;
  assert.ok(review.prompt.includes(`\n## The design\nThe story links 1 board of the track's design. Compare what the story's code will draw with each one, from the code alone:\n${board("review")}${exported}`), review.prompt);
  for (const [prompt, role] of [[impl.prompt, "impl"], [verify.prompt, "verify"]]) assert.ok(prompt.includes(`${board(role)}${exported}`), prompt);
  assert.ok(review.prompt.includes("\n\nA board's tags list every layer of the part the story builds. For each one (a title, a tab, a heading, a row, a button, a line of text) take its text, its colour token and its type style (family, size, weight) from the tags, and with them the parts and their order, and hold them against the code: its strings, its translation values, its class names and its tokens.\n"), review.prompt);
  assert.ok(review.prompt.includes("\n\nEvery difference is a defect. Its text starts with \"Differs from the board <board ID>: \", then says what differs, with the board's value and the code's value, and its files name the file the code's value is in. Small differences in size and position are no difference, and neither is what only a running page can show, such as the computed layout or a state the code does not decide: the test turn compares those.\n"), review.prompt);
  assert.ok(review.prompt.includes("\n\nGo through each board whole. A difference you have found is no reason to stop: the story is sent back once for all of them, and each one you leave out costs it another whole attempt. You are done with a board when every layer of that part has been held against the code.\n"), review.prompt);
  // The section stands between the rules and the criteria, and the reviewer's result has no field for it.
  const at = ["## Rules", "## The design", "## Acceptance criteria"].map((h) => review.prompt.indexOf(`\n${h}\n`));
  assert.ok(at[0] > 0 && at[0] < at[1] && at[1] < at[2], review.prompt);
  assert.deepEqual(Object.keys(review.schema.properties), ["verdict", "criteria", "defects", "question", "options", "recommendation", "node"]);
  const [plain] = agentsOf(calls, "review:US-2");
  assert.doesNotMatch(plain.prompt, /## The design|Differs from the board|design read|the track's boards/);
});

test("a difference between the code and a board, which the reviewer lists as a defect, sends the story back as any other defect does, before any test turn: a review finding with its text and its file, a try used, and the next try lands; a story that starts at its review has the design exported before its first reviewer", { timeout: 120000 }, async (t) => {
  const criteria = [{ text: "The list shows", human_check: false }];
  const dirs = scratch(t, [story("US-1", { status: "implemented", criteria, links: boardLinks("b1") })], [], designed());
  shelved(dirs, "US-1", "src/list.tsx");
  const differs = { text: "Differs from the board b1: the title's type style: the board has $type.title.md, the code has text-sm font-medium", files: ["src/list.tsx"], criterion: "" };
  const roles = {
    "review:US-1": [reviewed("fail", { defects: [differs] }), reviewed("pass")],
    "verify:US-1": [compared([{ board: "b1", compared: true, reason: "", differences: [] }])],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(findingsOf(dirs, "US-1"), [["review", `[attempt 1] ${differs.text}`, ["src/list.tsx"], true]]);
  // The story goes back to its implementer from the review: its only test turn comes after the review that passed.
  assert.deepEqual(calls.filter((c) => /^(impl|review|verify):/.test(c.label)).map((c) => c.label), ["review:US-1", "impl:US-1", "review:US-1", "verify:US-1"]);
  assert.deepEqual([claimsOf(dirs, "US-1").filter((stage) => stage === "testing").length, dirs.story("US-1").status, result.landed], [1, "done", ["US-1"]]);
  const order = calls.map((c) => c.label);
  assert.equal(stepsNamed(calls, "design-export").length, 1);
  assert.ok(order.indexOf("courier:design-export") < order.indexOf("review:US-1"), order.join(" "));
  assert.ok(agentsOf(calls, "review:US-1")[0].prompt.includes(`The run exported the track's boards to ${join(dirs.repo, ".omni", "runs", result.run, "design")}. `));
});

test("a board the verifier did not compare, or gave no entry for, lands the task with every criterion met and no difference, and the report's uncompared names the task, the boards and the distinct reasons; a task without boards gets a verifier whose schema does not require them, lands on its criteria and is not in uncompared", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { links: boardLinks("b1", "b2") }), story("US-2", { blocked_by: ["US-1"] })], [], designed());
  const roles = { "verify:US-1": [compared([{ board: "b1", compared: false, reason: "The page did not open", differences: [] }])] };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(result.landed, ["US-1", "US-2"]);
  const [finish] = agentsOf(calls, "courier:finish");
  assert.deepEqual(filledOf(finish).report.uncompared, [{ key: "US-1", boards: ["b1", "b2"], reason: "The page did not open; the verifier did not report on this board" }]);
  // The verifier's own words come from its result file, never from the courier's copy.
  const { outs, report } = payloadOf(finish);
  const { $join } = report.uncompared[0].reason;
  assert.deepEqual($join, [{ $out: $join[0].$out, at: ["boards", 0, "reason"] }, "; ", "the verifier did not report on this board"]);
  assert.match(outs[$join[0].$out].file, /verify/);
  assert.ok(!JSON.stringify(payloadOf(finish)).includes("The page did not open"));
  const [verify] = agentsOf(calls, "verify:US-2");
  assert.deepEqual(verify.schema.required, ["criteria", "checks"]);
});

test("a design export that fails stops no task: the run notes it once, and the tasks with boards land on their verifiers", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { links: boardLinks("b1") }), story("US-2", { links: boardLinks("b2") })], [], designed({ link: undefined }));
  const roles = {
    "verify:US-1": [compared([{ board: "b1", compared: true, reason: "", differences: [] }])],
    "verify:US-2": [compared([{ board: "b2", compared: true, reason: "", differences: [] }])],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([...result.landed].sort(), ["US-1", "US-2"]);
  assert.deepEqual(result.notes.filter((n) => n.startsWith("The design could not be exported")), ["The design could not be exported: this folder is not linked to a project: run omni link <project name|id> here, or pass --project"]);
  assert.equal(stepsNamed(calls, "design-export").length, 1);
});

test("no prompt needs a skill this machine may lack: the verifier opens a page with a browser tool if one is available, and the test author's policy carries the rules of writing tests itself, naming the writing-tests skill as optional", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] })]);

  const { error, calls } = await deliver(dirs, { tests: "end" });

  assert.equal(error, null);
  const [impl] = agentsOf(calls, "impl:US-1");
  const [verify] = agentsOf(calls, "verify:US-1");
  const [tests] = agentsOf(calls, "tests:track");
  assert.ok(verify.prompt.includes(": call the endpoint, run the command, and for a criterion about a page, open the page: use a browser tool if one is available. Reading code is not a check."), verify.prompt);
  assert.ok(tests.prompt.includes("\nThese rules are complete. The writing-tests skill (~/.claude/skills/writing-tests/SKILL.md), where this\nmachine has it, explains them at more length; reading it is optional.\n"), tests.prompt);
  for (const rule of ["THE ORACLE TABLE: ", "Rank the rows, highest first: ", "THE INVENTORY: ", "A TEST: ", "PROVE IT GOES RED: ", "NO TARGET COUNT: "]) assert.ok(tests.prompt.includes(rule), rule);
  assert.doesNotMatch(tests.prompt, /skill step|skill's search|FIRST read/);
  for (const prompt of [impl.prompt, verify.prompt]) assert.doesNotMatch(prompt, /dev-browser|writing-tests/);
});

test("a task whose kept commits conflict with what landed since is opened all the same: the conflict is a finding with its files, no attempt is used, and its implementer, on attempt 1, starts from the landed commit with story/<key> to read; one that waited in reviewed goes to its implementer the same way; both land", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { status: "reviewed" })]);
  // Both tasks changed README before something else landed that changed it too.
  for (const key of ["US-1", "US-2"]) {
    const wt = join(dirs.root, `kept-${key}`);
    git(dirs.repo, "worktree", "add", "-q", "-b", `story/${key}`, wt);
    writeFileSync(join(wt, "README"), `the README of ${key}\n`);
    git(wt, "commit", "-q", "-am", "feat: README");
    git(dirs.repo, "worktree", "remove", wt);
    git(dirs.repo, "update-ref", `refs/omni/base/${key}`, "HEAD");
  }
  landedSince(dirs, ["README"], "deliver's README\n");
  const landed = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();

  const { result, error, calls } = await deliver(dirs);

  assert.equal(error, null);
  const conflict = (key) => `The commits of the earlier attempts, kept on story/${key}, conflict with what landed on deliver/board since, in README: they are not in the delivery folder, which starts from the landed commit. Read them on story/${key}, and build the story again on what landed`;
  for (const key of ["US-1", "US-2"]) assert.deepEqual(findingsOf(dirs, key), [["implementing", conflict(key), ["README"], true]], key);
  assert.deepEqual(stepsNamed(calls, "finding").map((s) => [s.fields.key, s.fields.counts]), [["US-2", false], ["US-1", false]]);
  const once = ["claim implementing", "move implemented", "claim review", "move reviewed", "claim testing", "move done"];
  assert.deepEqual([timeline(dirs, "US-1"), timeline(dirs, "US-2")], [once, ["claim testing", "move backlog", ...once]]);
  for (const key of ["US-1", "US-2"]) {
    const impls = agentsOf(calls, `impl:${key}`);
    assert.deepEqual(impls.map((c) => c.model), ["sonnet"], key);
    const base = key === "US-2" ? landed : git(dirs.repo, "rev-parse", `${landedOf(dirs)}~1`).trim();
    assert.equal(lineAfter(impls[0].prompt, "## Your task now\n"), `This is attempt 1 of 3 of this round. The commits of this story's earlier attempts conflict with what landed since, so they are not in the delivery folder, which is at the base: they are on the branch story/${key}, to read with \`git log -p ${base}..story/${key}\`, never to check out. Build the story again from the base, taking over from them what still holds, and fix every open finding of the story.`, key);
    assert.ok(impls[0].prompt.includes("The story has 0 open findings of earlier attempts, 1 open finding that used no attempt, and 0 findings from an earlier round. Fix every open one."), impls[0].prompt);
  }
  assert.deepEqual([git(dirs.repo, "show", "refs/heads/deliver/board:README"), git(dirs.repo, "branch", "--list", "story/*")], ["deliver's README\n", ""]);
  assert.deepEqual(result.outcomes, [{ key: "US-2", outcome: "done" }, { key: "US-1", outcome: "done" }]);
});

test("kept commits that conflict with what landed since in more than 20 files name the first 20 in the finding, which task-open gives, and count the rest", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const names = Array.from({ length: 21 }, (_, i) => `f${String(i).padStart(2, "0")}.rs`);
  const wt = join(dirs.root, "kept-US-1");
  git(dirs.repo, "worktree", "add", "-q", "-b", "story/US-1", wt);
  for (const name of names) writeFileSync(join(wt, name), "the story's\n");
  git(wt, "add", ...names);
  git(wt, "commit", "-q", "-m", "feat: the story's");
  git(dirs.repo, "worktree", "remove", wt);
  git(dirs.repo, "update-ref", "refs/omni/base/US-1", "HEAD");
  landedSince(dirs, names, "deliver's\n");

  const { result, error } = await deliver(dirs);

  assert.equal(error, null);
  assert.deepEqual(findingsOf(dirs, "US-1"), [["implementing", `The commits of the earlier attempts, kept on story/US-1, conflict with what landed on deliver/board since, in ${names.slice(0, 20).join(", ")} and 1 more: they are not in the delivery folder, which starts from the landed commit. Read them on story/US-1, and build the story again on what landed`, names.slice(0, 20), true]]);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "done" }]);
});

test("task-ready's dirty and empty use an attempt, with the reason as the finding: a story with uncommitted changes is fixed on attempt 2, one whose implementer committed nothing is told so, and one that waits in reviewed with nothing of it in the folder goes back from its test turn", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { status: "reviewed" }), story("US-3")]);
  const roles = {
    "impl:US-1": [async (call, serial) => {
      await serial(() => {
        const wt = worktreeIn(call.prompt);
        commit(wt, "US-1.txt");
        writeFileSync(join(wt, "README"), "half done\n");
      });
      return { status: "ready", summary: "Built.", decisions: [], commits: [] };
    }, async (call, serial) => {
      await serial(() => {
        const wt = worktreeIn(call.prompt);
        git(wt, "checkout", "-q", "--", "README");
        commit(wt, "US-1.txt");
      });
      return { status: "ready", summary: "Cleaned up.", decisions: [], commits: [] };
    }],
    "impl:US-3": [{ status: "ready", summary: "Nothing to build.", decisions: [], commits: [] }],
  };
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const outcome = (key) => result.outcomes.find((o) => o.key === key);
  assert.deepEqual(findingsOf(dirs, "US-1"), [["implementing", `[attempt 1] ${dirs.work} has uncommitted changes in 1 file, which would not land: commit or discard them`, ["README"], true]]);
  assert.deepEqual([agentsOf(calls, "impl:US-1").map((c) => c.model), outcome("US-1")], [["sonnet", "opus"], { key: "US-1", outcome: "done" }]);
  assert.deepEqual(findingsOf(dirs, "US-2"), [["testing", `[attempt 1] deliver/board is at ${head.slice(0, 7)} in ${dirs.work}, the commit the task started from: the task has no commit`, [], true]]);
  assert.deepEqual([timeline(dirs, "US-2").slice(0, 3), agentsOf(calls, "impl:US-2").map((c) => lineAfter(c.prompt, "## Your task now\n").slice(0, 22)), outcome("US-2")], [["claim testing", "move backlog", "claim implementing"], ["This is attempt 2 of 3"], { key: "US-2", outcome: "done" }]);
  const [finding] = findingsOf(dirs, "US-3");
  assert.match(finding[1], new RegExp(`^\\[attempt 1\\] deliver/board is at [0-9a-f]{7} in ${dirs.work}, the commit the task started from: the task has no commit$`));
  assert.deepEqual([finding[0], agentsOf(calls, "impl:US-3").length, timeline(dirs, "US-3").slice(0, 3), outcome("US-3"), questions(dirs)], ["implementing", 2, ["claim implementing", "move backlog", "claim implementing"], { key: "US-3", outcome: "done" }, []]);
});

// A verifier the environment kept from its task: it says so with blocked.
const envBlocked = (reason) => (call, serial, dirs) => ({ criteria: criteriaIn(call, dirs).map((c) => ({ ...c, ok: false, evidence: "Not exercised" })), blocked: { reason } });

test("a verifier that could not exercise its task for a cause outside the task's code says so with blocked: the task goes back to reviewed with no try used and no finding, whatever its criteria say, its work goes off the branch and the run goes on with the next task, which lands on the landed commit, and the report's note names the task and the reason", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { criteria: [{ text: "The badge is red", human_check: false }] }), story("US-2")]);
  const roles = { "verify:US-1": [envBlocked("The browser session is gone: every page redirects to /login")] };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const [verify] = agentsOf(calls, "verify:US-1");
  assert.deepEqual([verify.schema.properties.blocked.required, verify.schema.required], [["reason"], ["criteria", "checks"]]);
  assert.match(verify.prompt, /\n- blocked is for the environment, never for the story\. Return blocked, with the reason, only when you could not open or exercise the built screen, or the API the criteria need, or run a check of the code, for a cause outside the story's diff \(`git diff [0-9a-f]{40}\.\.HEAD` in /);
  assert.match(verify.prompt, /Never return blocked for a defect of the story: /);
  const us1 = dirs.story("US-1");
  assert.deepEqual([us1.status, us1.holder, us1.blocked, us1.findings || []], ["reviewed", null, false, []]);
  assert.deepEqual([agentsOf(calls, "impl:US-1").length, agentsOf(calls, "verify:US-1").length], [1, 1]);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]).sort(), [["US-1", "env_blocked"], ["US-2", "done"]]);
  assert.ok(result.notes.includes("US-1 went back to reviewed with no try used: its verifier could not exercise it, for a cause outside its code: The browser session is gone: every page redirects to /login."), result.notes.join("\n"));
  assert.equal(result.testingStopped, null);
  assert.deepEqual([git(dirs.repo, "log", "--format=%s", "main..refs/heads/story/US-1").trim(), git(dirs.repo, "log", "--format=%s", "main..refs/heads/deliver/board").trim()], ["feat: US-1.txt", "feat: US-2.txt"]);
});

test("a second task whose verifier is blocked by the environment stops testing for the rest of the run: both go back to reviewed with no try used, each named in the notes with its reason, the note of the stop names both, and a task reviewed after them waits in reviewed unclaimed", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2"), story("US-3")]);
  const reason = "The stack does not serve /api/badges, which the diff does not touch";
  const roles = Object.fromEntries(["US-1", "US-2", "US-3"].map((key) => [`verify:${key}`, [envBlocked(reason)]]));

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const tested = boardLog(dirs).filter((e) => e.endsWith(" testing")).map((e) => e.split(" ")[1]);
  assert.equal(tested.length, 2, boardLog(dirs).join("\n"));
  const [first, second] = tested;
  const third = ["US-1", "US-2", "US-3"].find((key) => !tested.includes(key));
  const outcome = (key) => result.outcomes.find((o) => o.key === key).outcome;
  assert.deepEqual([outcome(first), outcome(second), outcome(third)], ["env_blocked", "testing_stopped", "reviewed"]);
  for (const key of ["US-1", "US-2", "US-3"]) assert.deepEqual([dirs.story(key).status, dirs.story(key).holder, dirs.story(key).findings || []], ["reviewed", null, []]);
  for (const key of tested) assert.ok(result.notes.includes(`${key} went back to reviewed with no try used: its verifier could not exercise it, for a cause outside its code: ${reason}.`), result.notes.join("\n"));
  const why = `the verifiers of ${first} and ${second} could not exercise them, for a cause outside their code`;
  assert.deepEqual([result.testingStopped, result.notes.filter((n) => n.startsWith("Testing stopped on "))], [why, [`Testing stopped on ${second}: ${why}.`]]);
});

test("an agent of the test turn that returns nothing is asked again after 30 s and after 2 minutes: a verifier that returns nothing 3 times sends its story back to reviewed with no attempt used, and its work goes off the branch", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const roles = { "verify:US-1": [null, null, null] };
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();

  const { result, error, calls, sleeps } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([agentsOf(calls, "verify:US-1").length, sleeps], [3, [30, 120]]);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "no_result", detail: "the verifier returned nothing, 3 times; the story is released without using an attempt" }]);
  assert.deepEqual([dirs.story("US-1").status, dirs.story("US-1").holder, dirs.story("US-1").findings || []], ["reviewed", null, []]);
  assert.deepEqual([agentsOf(calls, "courier:work-back+work-clean:US-1").length, agentsOf(calls, "courier:task-shelve:US-1").length], [1, 1]);
  assert.deepEqual([where(dirs.work), git(dirs.repo, "log", "--format=%s", `${head}..refs/heads/story/US-1`).trim(), git(dirs.repo, "rev-parse", "refs/omni/base/US-1").trim()], [[head, "deliver/board", ""], "feat: US-1.txt", head]);
});

test("agents that return nothing for 3 stories in a row stop the run taking stories, with no thread and one note that names the 3 stories; each story goes back with no attempt used, not blocked", { timeout: 120000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3", "US-4"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  const roles = Object.fromEntries(keys.map((key) => [`impl:${key}`, [null, null, null]]));

  const { result, error, logs } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(questions(dirs), []);
  assert.deepEqual([result.halted, claimsOf(dirs, "US-4")], ["agents returned nothing for US-1, US-2, US-3, in a row", []]);
  assert.ok(logs.includes("The run takes no new story: agents returned nothing for US-1, US-2, US-3, in a row"), logs.join("\n"));
  const rows = result.notes.filter((n) => n.includes("returned nothing"));
  assert.equal(rows.length, 1, result.notes.join("\n"));
  assert.match(rows[0], /^The run took no new story once agents returned nothing for US-1, US-2, US-3, in a row/);
  for (const key of keys.slice(0, 3)) assert.deepEqual([dirs.story(key).status, dirs.story(key).holder, dirs.story(key).findings || [], dirs.story(key).blocked, result.outcomes.find((o) => o.key === key).outcome], ["backlog", null, [], false, "no_result"], key);
});

test("an agent that returns something ends the row: two stories sent back for nothing, then one whose implementer answers, then one more sent back, do not stop the run", { timeout: 120000 }, async (t) => {
  const keys = ["US-1", "US-2", "US-3", "US-4", "US-5"];
  const dirs = scratch(t, keys.map((key) => story(key)));
  const roles = Object.fromEntries(["US-1", "US-2", "US-4"].map((key) => [`impl:${key}`, [null, null, null]]));

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual([result.halted, questions(dirs)], [null, []]);
  assert.deepEqual(claimsOf(dirs, "US-5")[0], "implementing");
});

test("a story that reaches the hard cap in its test turn stops there: the folder is put back, the story is released with no attempt used, and its work goes off the branch, past the cap", { timeout: 120000 }, async (t) => {
  // 14 calls come before the verifier, which returns nothing and is asked again after a sleep: that second ask is the 17th call, one past the cap.
  const source = capped({ AGENT_CAP: 15, HARD_CAP: 16, STORY_CALLS: 1 });
  const dirs = scratch(t, [story("US-1")]);

  const { result, error, calls } = await deliver(dirs, {}, { "verify:US-1": [null, null, null] }, { source });

  assert.equal(error, null);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "stopped", detail: "stopped at the agent cap of 16" }]);
  assert.equal(agentsOf(calls, "verify:US-1").length, 1);
  const labels = couriersOf(calls).map((c) => c.label);
  const after = ["courier:claim+task-ready+context:US-1", "courier:work-back+work-clean:US-1", "courier:release:US-1", "courier:task-shelve:US-1"].map((label) => labels.indexOf(label));
  assert.ok(after[0] !== -1 && after[0] < after[1] && after[1] < after[2] && after[2] < after[3], labels.join("\n"));
  const done = dirs.story("US-1");
  assert.deepEqual([done.status, done.holder, done.findings || []], ["reviewed", null, []]);
  assert.deepEqual([where(dirs.work), git(dirs.repo, "log", "--format=%s", "main..refs/heads/story/US-1").trim()], [[git(dirs.repo, "rev-parse", "main").trim(), "deliver/board", ""], "feat: US-1.txt"]);
  assert.ok(result.agents <= 16 + 9, `${result.agents} calls`);
});

test("a rebase the implementer left in progress in the delivery folder is the story's: task-ready gives dirty, the story uses an attempt, and the next implementer gets the folder as it is, told by the finding to finish or abort the rebase; the story lands, and the next one after it", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const roles = {
    "impl:US-1": [async (call, serial) => {
      await serial(() => {
        const wt = worktreeIn(call.prompt);
        writeFileSync(join(wt, "README"), "the story's README\n");
        git(wt, "commit", "-q", "-am", "feat: README");
        git(wt, "checkout", "-q", "-b", "other", "HEAD~1");
        writeFileSync(join(wt, "README"), "another README\n");
        git(wt, "commit", "-q", "-am", "other README");
        git(wt, "checkout", "-q", "deliver/board");
        assert.throws(() => git(wt, "rebase", "-q", "other"));
      });
      return { status: "ready", summary: "Built.", decisions: [], commits: [] };
    }, async (call, serial) => {
      await serial(() => {
        const wt = worktreeIn(call.prompt);
        git(wt, "rebase", "--abort");
        commit(wt, "src/badge.rs");
      });
      return { status: "ready", summary: "Rebuilt.", decisions: [], commits: [] };
    }],
  };

  const { result, error, calls } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  assert.deepEqual(findingsOf(dirs, "US-1"), [["implementing", `[attempt 1] a rebase of deliver/board is in progress in ${dirs.work}: finish it or abort it, and commit the task's work on deliver/board`, ["README"], true]]);
  assert.deepEqual(agentsOf(calls, "impl:US-1").map((c) => worktreeIn(c.prompt)), [dirs.work, dirs.work]);
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", "main..refs/heads/deliver/board").trim().split("\n"), ["feat: US-2.txt", "feat: src/badge.rs", "feat: README"]);
  assert.deepEqual([result.testingStopped, questions(dirs), result.outcomes.map((o) => [o.key, o.outcome]).sort()], [null, [], [["US-1", "done"], ["US-2", "done"]]]);
});

test("on a track with a test rig the tester starts and stops what the story needs and takes the code's checks from the rig: the verifier and the implementer are given the rig, and the turn runs no job", { timeout: 120000 }, async (t) => {
  const docList = [{ id: "d-rig", kind: "html", pillar: "architecture", title: "Test rig" }];
  const dirs = scratch(t, [story("US-1")], [], { docList });

  const { error, calls } = await deliver(dirs, { tests: "off" });

  assert.equal(error, null);
  assert.deepEqual(stepsOf(calls).filter((s) => s.name.startsWith("job-")), []);
  const [verify] = agentsOf(calls, "verify:US-1");
  assert.match(verify.prompt, /The track has a test rig: read it with `[^`]*doc read d-rig`/);
  assert.match(verify.prompt, /\n## The code's checks\nRun the commands that check the code with nothing running \(lint, typecheck, the tests\), as the track's Test rig lists them under `The code's checks` \(`[^`]*doc read d-rig`\)\. /);
  assert.match(verify.prompt, /run the project's seed command, which the test rig gives\./);
  assert.doesNotMatch(verify.prompt, /The track has no test rig/);
  assert.match(agentsOf(calls, "impl:US-1")[0].prompt, /Start it with the commands the track's test rig gives: read it with `[^`]*doc read d-rig`\. /);
  assert.equal(dirs.story("US-1").status, "done");
});

test("a delivery folder that is dirty when task-land runs, from something an agent left running, is refused: the folder is put back once more as the story was checked, and the story lands at its first attempt", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  let late = false;
  // A file that appears after the last work-clean, as a process an agent left
  // running would write it: work-clean and task-land go in one call, so the
  // file is there before it, and written once more as soon as work-clean has
  // thrown it away.
  const fault = (call) => {
    if (call.label === "courier:work-back+work-clean+task-land:US-1" && !late) {
      late = true;
      const file = join(dirs.work, "late.log");
      writeFileSync(file, "written before the clean\n");
      const again = setInterval(() => {
        if (existsSync(file)) return;
        writeFileSync(file, "written after the clean\n");
        clearInterval(again);
      }, 1);
      t.after(() => clearInterval(again));
    }
    return null;
  };
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();

  const { result, error, calls, logs } = await deliver(dirs, {}, {}, { fault });

  assert.equal(error, null);
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", `${head}..refs/heads/deliver/board`).trim(), "feat: US-1.txt");
  assert.ok(logs.includes("US-1: task-land refused the folder as the verifier left it: the delivery worktree has uncommitted changes in 1 file (late.log): what lands must be what was checked, so work-clean it and check it again; the folder goes back to the story as it was checked"), logs.join("\n"));
  assert.equal(agentsOf(calls, "courier:work-back+work-clean+task-land:US-1").length, 2);
  assert.deepEqual([result.outcomes, findingsOf(dirs, "US-1"), result.notes, where(dirs.work)], [[{ key: "US-1", outcome: "done" }], [], [NO_TESTS], [landedOf(dirs), "deliver/board", ""]]);
});

test("a stop of testing whose release fails stops testing all the same, with no thread, and the report notes the release", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  // The verifiers of both are blocked by the environment: the second stops testing, and its release fails.
  const roles = Object.fromEntries(["US-1", "US-2"].map((key) => [`verify:${key}`, [envBlocked("The browser session is gone")]]));
  const released = [];
  const fault = (call) => {
    if (!call.label.startsWith("courier:release:")) return null;
    const key = call.label.split(":")[2];
    if (!released.includes(key)) released.push(key);
    return released.indexOf(key) === 1 ? "nothing" : null;
  };

  const { result, error } = await deliver(dirs, {}, roles, { fault });

  assert.equal(error, null);
  assert.deepEqual(questions(dirs), []);
  const [first, second] = released;
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]), [[first, "env_blocked"], [second, "testing_stopped"]]);
  assert.ok(result.notes.includes(`${second} could not be released when testing stopped, and stays in testing until the next run's start releases it: courier:release:${second}: the courier returned nothing, after 3 retries`), result.notes.join("\n"));
  assert.equal(dirs.story(second).status, "testing");
});

// ---- the end of the run ---------------------------------------------------------------

test("the run ends with the journeys check in the delivery folder, on the branch at the landed commit, then finish gets the report: every outcome, the council's counts, the journeys and the notes, and the helper adds the blocked stories with their threads from the board, with no courier for them; the report goes on the Run thread, the lock is given up, and the run returns the report's path and the landed state", { timeout: 120000 }, async (t) => {
  // US-2 waits on US-1, so the two land in that order.
  const dirs = scratch(t, [story("US-1"), story("US-2", { blocked_by: ["US-1"] }), story("US-3", { blocked: true, links: [{ thread_id: "th-1", label: "question" }] })], [{ id: "th-1", title: "US-3: Which red?", track: "board", posts: [], conclusion: null }]);
  const roles = {
    final: [{ healthy: true, journeys: ["Badge, then count: works"], report: "One journey spans them." }],
  };

  const { result, error, calls, phases, logs } = await deliver(dirs, { storyLimit: 2 }, roles);

  assert.equal(error, null);
  assert.deepEqual([result.pr, result.why, logs.filter((l) => /^(No p|P)ull request/.test(l))], [null, "the checkout has no remote", ["No pull request: the checkout has no remote"]]);
  const [final] = agentsOf(calls, "final");
  assert.deepEqual([final.model, final.phase], ["opus", "Report"]);
  assert.ok(final.prompt.includes(`\n## Where\nThe delivery folder ${dirs.work}, on the branch deliver/board at its landed commit, where this run landed its stories. Work only there: cd into it first, and run every command there. Stay on deliver/board: never check out or create a branch, and never amend or reset a commit that was there when you started.\n`), final.prompt);
  assert.deepEqual(stepsNamed(calls, "work-clean").filter((s) => !s.fields.key && s.label === "courier:work-clean").map((s) => s.fields), [{ to: result.tip }]);
  assert.ok(final.prompt.includes("\n## The stories this run landed\n- US-1\n- US-2\n"), final.prompt);
  const [finish] = agentsOf(calls, "courier:finish");
  const { report } = filledOf(finish);
  assert.deepEqual({ ...report, outcomes: [...report.outcomes].sort((a, b) => a.key.localeCompare(b.key)) }, {
    outcomes: [{ key: "US-1", outcome: "done" }, { key: "US-2", outcome: "done" }],
    council: { settled: 0, majority: 0, asked: 0 },
    tries: 3,
    journeys: ["healthy: One journey spans them.", "Badge, then count: works"],
    notes: [NO_TESTS, "The run took its storyLimit of 2 stories."],
  });
  const posted = dirs.state().threads.find((th) => th.id === result.thread).posts;
  assert.deepEqual([posted.length, posted[0].summary, result.posted], [1, `Report of ${result.run}`, true]);
  assert.equal(posted[0].body, readFileSync(result.report, "utf8"));
  assert.deepEqual(stepsNamed(calls, "context", "US-3"), []);
  assert.equal(result.report, join(dirs.repo, ".omni", "runs", result.run, "report.md"));
  assert.match(posted[0].body, /\n## Built\n- US-1 Story US-1: [0-9a-f]{7} feat: US-1\.txt\n- US-2 Story US-2: [0-9a-f]{7} feat: US-2\.txt\n\n## /);
  assert.ok(posted[0].body.includes("\n## Waiting on a question\n- US-3 Story US-3: thread th-1\n"), posted[0].body);
  assert.ok(posted[0].body.includes("\n## Journeys\n- healthy: One journey spans them.\n- Badge, then count: works\n"), posted[0].body);
  assert.deepEqual([result.landed, result.tip, landedOf(dirs), where(dirs.work)], [["US-1", "US-2"], git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim(), result.tip, [result.tip, "deliver/board", ""]]);
  assert.equal(existsSync(join(dirs.repo, ".omni", "run.lock")), false);
  assert.deepEqual(phases, ["Start", "Unblock", "Deliver", "Report"]);
});

test("the journeys check is handed no check of the run's: it runs the code's checks itself, as the track's Test rig lists them, says in its report each one it ran and how it ended, or that it ran none, and is not healthy when one failed", { timeout: 120000 }, async (t) => {
  const docList = [{ id: "d-rig", kind: "html", pillar: "architecture", title: "Test rig" }];
  const dirs = scratch(t, [story("US-1")], [], { docList });

  const { result, error, calls } = await deliver(dirs);

  assert.equal(error, null);
  const [final] = agentsOf(calls, "final");
  assert.ok(final.prompt.includes(`\n## The code's checks\nEach story's verifier ran the code's checks before the story landed, and the workflow keeps no result of them. Run the commands that check the code with nothing running (lint, typecheck, the tests), as the track's Test rig lists them under \`The code's checks\` (\`OMNI_RUN=${result.run} OMNI_ROLE=final OMNI_TRACK='board' omni doc read d-rig\`). Run each to its end: start a long one in the background and wait for it, since a Bash call stops after 10 minutes. Say in report each command you ran and how it ended; when you ran none, say so.\n`), final.prompt);
  assert.doesNotMatch(final.prompt, /The run's last check|run none of them yourself|The workflow ran/);
  assert.ok(final.prompt.includes("healthy is false if a check you ran failed or a journey fails; a failure is reported, not repaired."), final.prompt);
  assert.ok(final.prompt.includes(" and exercise up to 3 of them for real, with the real components. Report each with its outcome.\n"), final.prompt);
  assert.equal(final.schema.properties.healthy.description, "Every check you ran passed and every cross-story journey worked");
});

test("a journeys check whose delivery folder cannot be put at the landed commit is not run: the report says why, and the run finishes", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const fault = (call) => (call.label === "courier:work-clean" ? "nothing" : null);

  const { result, error, calls } = await deliver(dirs, {}, {}, { fault });

  assert.equal(error, null);
  assert.deepEqual(agentsOf(calls, "final"), []);
  const [finish] = agentsOf(calls, "courier:finish");
  assert.deepEqual(payloadOf(finish).report.journeys, ["not run: the delivery folder could not be put at the landed commit of deliver/board: courier:work-clean: the courier returned nothing, after 3 retries"]);
  assert.deepEqual([result.outcomes, result.posted], [[{ key: "US-1", outcome: "done" }], true]);
});

test("finish runs whenever start succeeded: a run that throws posts its report, with the error among its notes, and gives the lock up before the throw goes on", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  // The board cannot be listed: the deliver loop throws, and finish lists the blocked stories itself.
  const fault = (call) => (call.label === "courier:list" ? "nothing" : null);

  const { error, calls, logs } = await deliver(dirs, {}, {}, { fault });

  assert.equal(error.message, "courier:list: the courier returned nothing, after 3 retries");
  assert.equal(logs.at(-1), "No pull request: the checkout has no remote");
  assert.equal(existsSync(join(dirs.repo, ".omni", "run.lock")), false);
  const [run] = dirs.state().threads.filter((th) => /^Run run-\d{8}-\d{6}-\d+$/.test(th.title));
  assert.equal(run.posts.length, 1);
  assert.ok(run.posts[0].body.includes("\nThe run stopped on an error: courier:list: the courier returned nothing, after 3 retries\n"), run.posts[0].body);
  assert.ok(run.posts[0].body.includes("\n## Waiting on a question\n- none\n"), run.posts[0].body);
  assert.equal(agentsOf(calls, "courier:finish").length, 1);
});

test("a run on a checkout whose base branch is on a remote with gh ends with the track's pull request, which it logs and returns", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const bare = join(dirs.root, "origin.git");
  git(dirs.root, "init", "-q", "--bare", bare);
  git(dirs.repo, "remote", "add", "origin", bare);
  git(dirs.repo, "push", "-q", "origin", "main");
  const fakeGh = fileURLToPath(new URL("./fixtures/fake-gh.mjs", import.meta.url));
  writeFileSync(join(dirs.bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${fakeGh}" "$@"\n`);
  chmodSync(join(dirs.bin, "gh"), 0o755);
  dirs.env.FAKE_GH_STATE = join(dirs.root, "gh-state.json");

  const { result, error, logs } = await deliver(dirs);

  assert.equal(error, null);
  assert.deepEqual([result.pr, result.why, logs.at(-1)], ["https://example.com/pr/1", null, "Pull request: https://example.com/pr/1"]);
  assert.equal(git(bare, "rev-parse", "refs/heads/deliver/board").trim(), result.tip);
});

// ---- the setup task -----------------------------------------------------------------

// The folder of a new project: the scratch checkout without its repository.
function newProject(t, stories, extra = {}) {
  const dirs = scratch(t, stories, [], extra);
  rmSync(join(dirs.repo, ".git"), { recursive: true, force: true });
  rmSync(join(dirs.repo, ".gitignore"), { force: true });
  return dirs;
}
const setupTask = (key, fields = {}) => story(key, { title: "Set up the project", criteria: ["The app starts"], ...fields });
// A setup implementer that makes the repository in the folder and commits it.
const setUp = () => async (call, serial, dirs) => {
  await serial(() => {
    if (!existsSync(join(dirs.repo, ".git"))) {
      git(dirs.repo, "init", "-q", "-b", "main");
      git(dirs.repo, "config", "user.email", "test@example.com");
      git(dirs.repo, "config", "user.name", "Test");
    }
    writeFileSync(join(dirs.repo, ".gitignore"), ".omni/\n");
    git(dirs.repo, "add", ".gitignore", "README");
    git(dirs.repo, "commit", "-q", "--allow-empty", "-m", "feat: Set up");
  });
  return { status: "ready", summary: "Set up.", decisions: [], commits: [] };
};

test("a setup run builds the task Set up the project first and alone, straight in the folder: implementer, setup-check, one verifier, which runs the code's checks there, setup-land and repo-open, with no job and no .omni.toml; then a task blocked by it is built and landed the normal way, its implementer told of the Setup doc", { timeout: 180000 }, async (t) => {
  const docList = [{ id: "doc-setup", kind: "html", pillar: "architecture", title: "Setup" }];
  const dirs = newProject(t, [setupTask("US-1"), story("US-2", { blocked_by: ["US-1"] })], { docList });

  const { result, error, calls } = await deliver(dirs, {}, { "impl:US-1": [setUp()] });

  assert.equal(error, null);
  const [impl] = agentsOf(calls, "impl:US-1");
  assert.ok(impl.prompt.includes(`## Where\n${dirs.repo}, the project's folder.`), impl.prompt);
  const names = stepsOf(calls).map((s) => `${s.name}${s.fields.key ? ` ${s.fields.key}` : ""}`);
  const at = (name) => names.indexOf(name);
  assert.ok(at("setup-check US-1") > -1 && at("setup-check US-1") < at("setup-land US-1") && at("setup-land US-1") < at("repo-open"), names.join("\n"));
  assert.deepEqual([names.filter((n) => n.startsWith("job-")), existsSync(join(dirs.repo, ".omni.toml"))], [[], false]);
  assert.doesNotMatch(impl.prompt, /\.omni\.toml|\[checks\]/);
  assert.ok(impl.prompt.includes("\n- Give the project a command that runs its lint or typecheck and one that runs its tests. They must pass.\n"), impl.prompt);
  assert.deepEqual(["task-open", "task-ready", "task-land", "task-shelve"].flatMap((n) => stepsNamed(calls, n, "US-1")), []);
  assert.deepEqual([...agentsOf(calls, "review:US-1"), ...agentsOf(calls, "tests:US-1"), ...agentsOf(calls, "clarity:US-1")], []);
  assert.equal(agentsOf(calls, "verify:US-1").length, 1);
  const [verify] = agentsOf(calls, "verify:US-1");
  assert.deepEqual(verify.schema.required, ["criteria", "checks"]);
  assert.ok(verify.prompt.includes(`\n## Where\n${dirs.repo}, the project's folder, where the task was built and committed. Work only there: `), verify.prompt);
  assert.ok(verify.prompt.includes("\n## The code's checks\nRun the commands that check the code with nothing running (lint, typecheck, the tests), as the project-level doc titled Setup gives them, or, where it gives none, the project's own files. Run each to its end: start a long one in the background and wait for it, since a Bash call stops after 10 minutes. Return each in checks as {command, ok, evidence}: the command as you ran it, ok true only when it passed, and as evidence its summary line when it passed, or the failing lines when it did not. A check that failed sends the task back, as a criterion not met does.\n"), verify.prompt);
  // Nothing else starts before repo-open has answered.
  assert.ok(names.findIndex((n) => n === "claim US-2" || n === "clarity-pending") > at("repo-open"), names.join("\n"));
  assert.ok(agentsOf(calls, "impl:US-2")[0].prompt.includes("doc read doc-setup"));
  assert.ok(agentsOf(calls, "impl:US-2")[0].prompt.includes("Start it with the commands the project's Setup doc gives. "));
  assert.deepEqual(result.landed, ["US-1", "US-2"]);
  assert.deepEqual([result.branch, result.tip], ["deliver/board", git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim()]);
  // The verifier of a task built the normal way takes the code's checks from the Setup doc.
  assert.match(agentsOf(calls, "verify:US-2")[0].prompt, /\(lint, typecheck, the tests\), as the project's Setup doc gives them \(`[^`]*doc read doc-setup`\), or, where it gives none, the project's own files give them, such as its README or its build files\. /);
  assert.equal(dirs.story("US-1").status, "done");
});

test("a setup task still blocked after unblock-pass is not claimed: the run reports it waiting and builds nothing else", { timeout: 120000 }, async (t) => {
  const dirs = newProject(t, [setupTask("US-1", { blocked: true }), story("US-2", { blocked_by: ["US-1"] })]);

  const { result, error, calls } = await deliver(dirs);

  assert.equal(error, null);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]), [["US-1", "waiting"]]);
  assert.deepEqual([...claimsOf(dirs, "US-1"), ...claimsOf(dirs, "US-2")], []);
  assert.deepEqual(agentsOf(calls, "impl:US-1"), []);
  assert.equal(existsSync(join(dirs.repo, ".omni", "run.lock")), false);
});

test("a setup run whose setup task did not land has no branch for the track's tests: in the default tests mode it still ends cleanly", { timeout: 120000 }, async (t) => {
  const dirs = newProject(t, [setupTask("US-1", { blocked: true }), story("US-2", { blocked_by: ["US-1"] })]);

  const { result, error } = await deliver(dirs, { tests: "end" });

  assert.equal(error, null);
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome]), [["US-1", "waiting"]]);
});

const idle = { status: "ready", summary: "Nothing done.", decisions: [], commits: [] };

test("a setup try stops at its first failure, which gives its finding and uses the try: not_ready runs no verifier, and a check of the code that the verifier ran and that failed is a finding as a criterion not met is; after the third the task is parked, nothing else is claimed and the run finishes; the next run takes it up in a new round", { timeout: 240000 }, async (t) => {
  const dirs = newProject(t, [setupTask("US-1"), story("US-2", { blocked_by: ["US-1"] })]);

  const red = [{ command: "make check", ok: false, evidence: "1 test failed: starts_the_app" }];
  const first = await deliver(dirs, {}, { "impl:US-1": [idle, setUp(), setUp()], "verify:US-1": [verified({}, red), verified({ 0: "It does not start." })] });

  assert.equal(first.error, null);
  assert.deepEqual(dirs.story("US-1").findings.map((f) => [f.stage, f.text.split("\n")[0], f.resolved]), [
    ["testing", `[attempt 1] The setup is not ready: ${dirs.repo} is not a git repository`, false],
    ["testing", "[attempt 2] The check `make check` failed: 1 test failed: starts_the_app", false],
    ["testing", "[attempt 3] Criterion not met when run: \"The app starts\". It does not start.", false],
  ]);
  assert.deepEqual(stepsOf(first.calls).filter((s) => s.name.startsWith("job-")), []);
  assert.equal(agentsOf(first.calls, "verify:US-1").length, 2);
  const prompts = agentsOf(first.calls, "impl:US-1").map((c) => c.prompt);
  for (const p of prompts.slice(1)) assert.ok(p.includes("The folder holds the earlier try's work: continue from it, do not start over, and fix every open finding of the task."), p);
  assert.deepEqual(first.result.outcomes.map((o) => [o.key, o.outcome]), [["US-1", "parked"]]);
  assert.deepEqual([dirs.story("US-1").status, dirs.story("US-1").blocked, claimsOf(dirs, "US-2")], ["backlog", false, []]);
  assert.equal(agentsOf(first.calls, "courier:finish").length, 1);
  assert.equal(existsSync(join(dirs.repo, ".omni", "run.lock")), false);

  const second = await deliver(dirs, {}, { "impl:US-1": [setUp()] });

  assert.equal(second.error, null);
  const [again] = agentsOf(second.calls, "impl:US-1");
  assert.ok(again.prompt.includes("This is attempt 1 of 3 of this round. The folder holds the work of the earlier round of tries"), again.prompt);
  assert.deepEqual(second.result.landed, ["US-1", "US-2"]);
});

test("a setup task's criterion worded like the write-back is judged by its verifier, since no docs agent runs for the setup task: not met, it gives a finding and a second try", { timeout: 180000 }, async (t) => {
  const dirs = newProject(t, [setupTask("US-1", { criteria: ["The app starts", "Operations and Tables say what the landed code does"] }), story("US-2", { blocked_by: ["US-1"] })]);

  const { calls } = await deliver(dirs, {}, { "impl:US-1": [setUp(), setUp()], "verify:US-1": [verified({ 1: "The docs say nothing yet." }), verified()] });

  assert.equal(agentsOf(calls, "impl:US-1").length, 2);
  assert.deepEqual(dirs.story("US-1").findings.map((f) => f.text.split("\n")[0]), ['[attempt 1] Criterion not met when run: "Operations and Tables say what the landed code does". The docs say nothing yet.']);
  assert.equal(dirs.story("US-1").status, "done");
  assert.equal(agentsOf(calls, "verify:US-1")[0].prompt.includes("is the write-back"), false);
});

test("a setup implementer's question the council does not settle is asked on the node . of the tree, the task is blocked, and the run ends with it waiting", { timeout: 180000 }, async (t) => {
  const dirs = newProject(t, [setupTask("US-1"), story("US-2", { blocked_by: ["US-1"] })], { behaviour: { nodes: [{ id: "n-root", path: "" }], questions: [] } });
  const asking = { status: "needs_decision", summary: "Which database?", decisions: [], commits: [], question: "Which database does the app use?", options: ["SQLite", "Postgres"], recommendation: "SQLite" };

  const { result, error } = await deliver(dirs, {}, { "impl:US-1": [asking] });

  assert.equal(error, null);
  const [q] = dirs.state().behaviour.questions;
  assert.equal(q.node_id, "n-root");
  assert.deepEqual(result.outcomes.map((o) => [o.key, o.outcome, o.question]), [["US-1", "waiting", q.id]]);
  assert.equal(dirs.story("US-1").blocked, true);
  assert.deepEqual(claimsOf(dirs, "US-2"), []);
  assert.equal(existsSync(join(dirs.repo, ".omni", "run.lock")), false);
});

// ---- a run across parts -----------------------------------------------------------------

test("a run whose task waits on a task of another part's track builds that task first, in its part's repository, every step of it sent with its track, its agents told that repository's delivery folder; then its own, whose verifier is told the other part's landed code; both land, each on deliver/board of its repository, and finish opens a pull request in each", { timeout: 180000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { track: "svc", criteria: ["The endpoint answers"] }), story("US-2", { track: "board", blocked_by: ["US-1"], criteria: ["The page shows it"] })], [], {}, { svc: true });
  // Each checkout's base on a remote of its own, so that gh opens a pull
  // request in each.
  for (const [repo, name] of [[dirs.repo, "app"], [dirs.svc, "svc"]]) {
    const bare = join(dirs.root, `${name}-origin.git`);
    git(dirs.root, "init", "-q", "--bare", bare);
    git(repo, "remote", "add", "origin", `https://example.com/acme/${name}.git`);
    git(repo, "config", "remote.origin.pushurl", bare);
    git(repo, "push", "-q", "origin", "main");
  }
  const fakeGh = fileURLToPath(new URL("./fixtures/fake-gh.mjs", import.meta.url));
  writeFileSync(join(dirs.bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${fakeGh}" "$@"\n`);
  chmodSync(join(dirs.bin, "gh"), 0o755);
  dirs.env.FAKE_GH_STATE = join(dirs.root, "gh-state.json");

  const { result, error, calls } = await deliver(dirs);

  assert.equal(error, null);
  assert.deepEqual(result.landed, ["US-1", "US-2"]);
  const order = boardLog(dirs);
  assert.ok(order.indexOf("move US-1 done") < order.indexOf("claim US-2 implementing"), order.join("\n"));
  // Every step of US-1, those of its delivery folder too, carries its track; none of US-2 does.
  const of = (key) => stepsOf(calls).filter((s) => s.fields.key === key || s.label.endsWith(`:${key}`));
  assert.deepEqual([...new Set(of("US-1").map((s) => s.fields.track))], ["svc"]);
  assert.deepEqual([...new Set(of("US-2").map((s) => s.fields.track))], [undefined]);
  assert.deepEqual(stepsOf(calls).filter((s) => s.name.startsWith("job-")), []);
  const [impl] = agentsOf(calls, "impl:US-1");
  assert.ok(impl.prompt.includes(`ONE story of the track "svc" in the track's delivery folder.\n\n## Your worktree\n${dirs.svcWork} (branch deliver/board), the delivery folder: this story starts from the commit ${git(dirs.svc, "rev-parse", "main").trim()}, its base`), impl.prompt);
  assert.ok(impl.prompt.includes("OMNI_TRACK='svc' omni story read US-1 --json"), impl.prompt);
  const [verify1] = agentsOf(calls, "verify:US-1");
  const [verify2] = agentsOf(calls, "verify:US-2");
  assert.ok(verify1.prompt.includes(`The delivery folder ${dirs.svcWork} holds the story on the branch deliver/board`), verify1.prompt);
  assert.doesNotMatch(verify1.prompt, /OMNI_PART_|across parts/);
  assert.ok(verify2.prompt.includes(`the part svc, on the track "svc", is landed in ${dirs.svcWork}, the delivery folder of its repository`), verify2.prompt);
  assert.ok(verify2.prompt.includes("the delivery folder of its repository. Where the story needs such a part running, run its landed code from that folder: exercise the story against it, and change nothing there."), verify2.prompt);
  assert.doesNotMatch(verify2.prompt, /OMNI_PART_/);
  // Each task's commit is on deliver/board of its own repository only, and
  // the svc delivery folder is at what landed there.
  const files = (repo) => git(repo, "ls-tree", "-r", "--name-only", "deliver/board").split("\n").filter(Boolean);
  assert.deepEqual([files(dirs.svc), files(dirs.repo)], [["US-1.txt", "api/README"], [".gitignore", "README", "US-2.txt"]]);
  assert.deepEqual([where(dirs.svcWork), git(dirs.svc, "rev-parse", "refs/omni/landed/board").trim()], [[git(dirs.svc, "rev-parse", "deliver/board").trim(), "deliver/board", ""], git(dirs.svc, "rev-parse", "deliver/board").trim()]);
  assert.deepEqual(readdirSync(join(dirs.root, "svc-stories")), ["_deliver"]);
  assert.equal(result.tip, git(dirs.repo, "rev-parse", "deliver/board").trim());
  assert.deepEqual([result.pr, result.prs], ["https://example.com/pr/1", [{ root: dirs.repo, pr: "https://example.com/pr/1", why: null }, { root: dirs.svc, pr: "https://example.com/pr/2", why: null }]]);
  assert.deepEqual(JSON.parse(readFileSync(dirs.env.FAKE_GH_STATE, "utf8")).prs.map((pr) => [pr.repo, pr.head, pr.title]), [["example.com/acme/app", "deliver/board", "board"], ["example.com/acme/svc", "deliver/board", "board"]]);
  assert.deepEqual([existsSync(join(dirs.repo, ".omni", "run.lock")), existsSync(join(dirs.svc, ".omni", "run.lock"))], [false, false]);
});

test("a run after one that landed the task of another part's track and parked the task that waits on it keeps that part's repository in the run, with nothing to build there: its delivery folder at what landed, its verifier is told the other part's landed code, and finish covers both repositories", { timeout: 180000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { track: "svc" }), story("US-2", { track: "board", blocked_by: ["US-1"] })], [], {}, { svc: true });
  const svcWork = dirs.svcWork;

  // US-1 lands in svc; the implementer of US-2 is blocked, which parks it after its one try.
  const first = await deliver(dirs, { tries: 1 }, { "impl:US-2": [{ status: "blocked", summary: "The page has no route yet." }] });
  const landed = git(dirs.svc, "rev-parse", "deliver/board").trim();
  const again = await deliver(dirs, { tries: 1 });

  assert.deepEqual([first.error, again.error], [null, null]);
  assert.deepEqual([first.result.landed, first.result.parked, again.result.landed], [["US-1"], ["US-2"], ["US-2"]]);
  assert.deepEqual([git(svcWork, "rev-parse", "HEAD").trim(), git(dirs.svc, "log", "-1", "--format=%s", landed).trim()], [landed, "feat: US-1.txt"]);
  const [verify] = agentsOf(again.calls, "verify:US-2");
  assert.ok(verify.prompt.includes(`the part svc, on the track "svc", is landed in ${svcWork}, the delivery folder of its repository`), verify.prompt);
  assert.deepEqual(again.result.prs.map((p) => p.root), [dirs.repo, dirs.svc]);
  assert.deepEqual(JSON.parse(readFileSync(join(dirs.repo, ".omni", "runs", again.result.run, "run.json"), "utf8")).units.svc.needs, []);
  assert.deepEqual(stepsOf(again.calls).filter((s) => s.fields.track !== undefined), []);
  assert.deepEqual([existsSync(join(dirs.repo, ".omni", "run.lock")), existsSync(join(dirs.svc, ".omni", "run.lock"))], [false, false]);
});

test("a run after one that landed both the task of another part's track and the task that waited on it still keeps that part's repository in the run for a task of its track that waits on nothing: its verifier is told that part's landed code, its delivery folder at what landed, and finish covers both repositories", { timeout: 180000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { track: "svc" }), story("US-2", { track: "board", blocked_by: ["US-1"] }), story("US-3", { track: "board" })], [], {}, { svc: true });
  const svcWork = dirs.svcWork;

  // US-1 lands in svc and US-2 in app; the implementer of US-3 is blocked, which parks it after its one try.
  const first = await deliver(dirs, { tries: 1 }, { "impl:US-3": [{ status: "blocked", summary: "The page has no route yet." }] });
  const landed = git(dirs.svc, "rev-parse", "deliver/board").trim();
  const again = await deliver(dirs, { tries: 1 });

  assert.deepEqual([first.error, again.error], [null, null]);
  assert.deepEqual([[...first.result.landed].sort(), first.result.parked, again.result.landed], [["US-1", "US-2"], ["US-3"], ["US-3"]]);
  const [verify] = agentsOf(again.calls, "verify:US-3");
  assert.ok(verify.prompt.includes(`the part svc, on the track "svc", is landed in ${svcWork}, the delivery folder of its repository`), verify.prompt);
  assert.equal(git(svcWork, "rev-parse", "HEAD").trim(), landed);
  assert.deepEqual(again.result.prs.map((p) => p.root), [dirs.repo, dirs.svc]);
  assert.deepEqual(JSON.parse(readFileSync(join(dirs.repo, ".omni", "runs", again.result.run, "run.json"), "utf8")).units.svc.needs, []);
});

test("a question the council does not settle about a task of another part's track, a track with no behaviour tree in a run whose start track has one, opens a thread on that task's track: the task is blocked and waits on the thread, and nothing is asked on the start track's tree", { timeout: 120000 }, async (t) => {
  const onBoard = { behaviour: { nodes: [{ id: "root", path: "", track: "board" }], questions: [] } };
  const dirs = scratch(t, [story("US-1", { track: "svc" }), story("US-2", { track: "board", blocked_by: ["US-1"] })], [], onBoard, { svc: true });
  const roles = { "impl:US-1": [{ status: "needs_decision", summary: "Stopped.", question: "Which status answers an empty list?", options: ["200", "204"], recommendation: "204" }] };

  const { result, error } = await deliver(dirs, {}, roles);

  assert.equal(error, null);
  const [asked] = questions(dirs);
  assert.deepEqual(result.outcomes, [{ key: "US-1", outcome: "waiting", thread: asked && asked.id }]);
  assert.deepEqual([questions(dirs).length, asked.title, asked.track], [1, "US-1: Which status answers an empty list?", "svc"]);
  assert.match(asked.posts[0].body, /\nAsked by the implementer\.\n[\s\S]*\nRecommendation: 204 \(the recommendation of the implementer\)\n$/);
  assert.deepEqual([dirs.story("US-1").blocked, dirs.story("US-1").links, dirs.state().behaviour.questions], [true, [{ thread_id: asked.id, label: "question" }], []]);
  assert.deepEqual(result.waiting, ["US-1"]);
});

test("with args.tests end, the default, no test author runs per task, and a run after which no task of the track is open writes the track's tests once: in the delivery folder, on the branch at the landed commit, by an author on opus in the phase Tests told of every done task; what it left uncommitted is thrown away, its check, which it ran itself and returned as passed, runs in no job, its commit lands, what has landed and refs/omni/tests/<slug> moving to it, the report names them, and a later run with nothing new writes none", { timeout: 180000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const check = "test -f track.test && test ! -e mutant.txt";
  const seen = {};
  const roles = {
    "tests:track": [async (call, serial) => {
      await serial(() => {
        Object.assign(seen, { at: where(dirs.work), landed: landedOf(dirs) });
        commit(dirs.work, "track.test");
        writeFileSync(join(dirs.work, "mutant.txt"), "left behind\n");
      });
      return authored({ check, checked: PASSED, added: [{ test: "track.test", file: "track.test", risk: "", overlapCheck: "", sensitivity: "" }] });
    }],
  };
  const head = git(dirs.repo, "rev-parse", "HEAD").trim();

  const { result, error, calls } = await deliver(dirs, { tests: undefined }, roles);

  assert.equal(error, null);
  assert.deepEqual([agentsOf(calls, "tests:US-1").length, agentsOf(calls, "tests:US-2").length], [0, 0]);
  assert.deepEqual(seen.at, [seen.landed, "deliver/board", ""]);
  const tip = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();
  assert.deepEqual(git(dirs.repo, "log", "--format=%s", `${seen.landed}..${tip}`).trim(), "feat: track.test");
  assert.deepEqual([where(dirs.work), landedOf(dirs)], [[tip, "deliver/board", ""], tip]);
  // The folder at the landed commit for the author; then what it left uncommitted goes, before the landing, in one call with it. No job runs its check.
  const steps = stepsOf(calls).filter((s) => s.label.endsWith(":track-tests")).map((s) => [s.name, s.fields.to]);
  assert.deepEqual(steps, [["work-clean", seen.landed], ["work-clean", undefined], ["tests-land", undefined]]);
  assert.deepEqual([stepsOf(calls).filter((s) => s.name.startsWith("job-")), existsSync(join(dirs.work, "mutant.txt"))], [[], false]);
  assert.deepEqual([result.tip, result.trackTests], [tip, { outcome: "landed", tests: 1 }]);
  assert.deepEqual(git(dirs.repo, "rev-parse", "refs/omni/tests/board").trim(), tip);
  const report = readFileSync(result.report, "utf8");
  assert.ok(report.includes(`\n- The track's tests: ${tip.slice(0, 7)} feat: track.test\n`), report);
  const [author] = agentsOf(calls, "tests:track");
  assert.deepEqual([author.model, author.phase], ["opus", "Tests"]);
  assert.ok(author.prompt.includes(`\n## Your worktree\n${dirs.work}, the delivery folder, on the branch deliver/board at ${seen.landed.slice(0, 7)}, its landed commit, where every task below has landed: a verifier ran the code's checks on each, and confirmed each against its criteria by hand. Work only there: cd into it first, and run every command there. Commit your tests there, on deliver/board: the workflow lands your commits once their check has passed. Stay on deliver/board: never check out or create a branch, and never amend or reset a commit that was there when you started. You own tests; you never change production code.\n`), author.prompt);
  assert.ok(author.prompt.includes(`What the track changed is \`git diff ${head}..${seen.landed}\`. Its tasks that are done: US-1, US-2.`), author.prompt);
  assert.ok(author.prompt.includes("Never return needs_decision."), author.prompt);
  assert.ok(author.prompt.includes('Commit only test files, in one or a few commits: "test: <summary>". Then run the command you return in check to its end, on your last commit, and return in checked how it ended: ok true only when it passed, and as evidence its summary line when it passed, or the failing lines when it did not. The workflow lands your tests only when it passed.'), author.prompt);
  assert.deepEqual(author.schema.properties.checked.required, ["ok", "evidence"]);

  const again = await deliver(dirs, { tests: undefined }, {});
  assert.equal(again.error, null);
  assert.equal(agentsOf(again.calls, "tests:track").length, 0);
  assert.deepEqual(again.result.trackTests, { outcome: "not_due", detail: `the track's tests are up to date at ${tip.slice(0, 7)}` });
});

test("with args.tests end, a run that landed a task of another part's track writes the track's tests once in each repository: those of the other part's task by an author of their own in that part's repository, told its track and its done task, at work in its delivery folder, whose commit lands there, what has landed moving to it; the result and the report name each repository", { timeout: 180000 }, async (t) => {
  const dirs = scratch(t, [story("US-1", { track: "svc" }), story("US-2", { track: "board", blocked_by: ["US-1"] })], [], {}, { svc: true });
  const writes = (dir, file) => async (call, serial) => {
    await serial(() => commit(dir, file));
    return authored({ check: `test -f ${file}`, checked: PASSED, added: [{ test: file, file, risk: "", overlapCheck: "", sensitivity: "" }] });
  };
  const svcHead = git(dirs.svc, "rev-parse", "HEAD").trim();

  const { result, error, calls } = await deliver(dirs, { tests: undefined }, { "tests:track": [writes(dirs.work, "app.test")], "tests:track:svc": [writes(dirs.svcWork, "api/svc.test")] });

  assert.equal(error, null);
  assert.deepEqual(result.landed, ["US-1", "US-2"]);
  assert.deepEqual(calls.filter((c) => c.label.startsWith("tests:")).map((c) => c.label), ["tests:track", "tests:track:svc"]);
  const [, author] = calls.filter((c) => c.label.startsWith("tests:"));
  const svcTip = git(dirs.svc, "rev-parse", "refs/heads/deliver/board").trim();
  const landed = git(dirs.svc, "rev-parse", `${svcTip}~1`).trim();
  assert.deepEqual(git(dirs.svc, "log", "--format=%s", `${svcHead}..${svcTip}`).trim().split("\n"), ["feat: api/svc.test", "feat: US-1.txt"]);
  assert.deepEqual([git(dirs.svc, "rev-parse", "refs/omni/tests/board").trim(), git(dirs.svc, "rev-parse", "refs/omni/landed/board").trim(), where(dirs.svcWork)], [svcTip, svcTip, [svcTip, "deliver/board", ""]]);
  assert.ok(author.prompt.startsWith('You write the lasting regression tests for the track "svc", once'), author.prompt);
  assert.ok(author.prompt.includes(`\n## Your worktree\n${dirs.svcWork}, the delivery folder, on the branch deliver/board at ${landed.slice(0, 7)}, its landed commit`), author.prompt);
  assert.ok(author.prompt.includes(`What the track changed is \`git diff ${svcHead}..${landed}\`. Its tasks that are done: US-1. Read each with \`OMNI_RUN=${result.run} OMNI_ROLE=tests OMNI_TRACK='svc' omni story read <key> --json\``), author.prompt);
  assert.deepEqual(["tests-due", "work-clean", "tests-land"].map((name) => [...new Set(stepsNamed(calls, name).filter((s) => s.label.endsWith(name === "tests-due" ? ":tests-due" : ":track-tests")).map((s) => s.fields.track))]), [[undefined, "svc"], [undefined, "svc"], [undefined, "svc"]]);
  // The start repository's tests are its own, and the result has both.
  assert.deepEqual(git(dirs.repo, "log", "-2", "--format=%s", "refs/heads/deliver/board").trim().split("\n"), ["feat: app.test", "feat: US-2.txt"]);
  assert.deepEqual([result.tip, result.trackTests], [git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim(), { outcome: "landed", tests: 1 }]);
  assert.deepEqual(result.trackTestsIn, [{ root: dirs.repo, outcome: "landed", tests: 1 }, { root: dirs.svc, outcome: "landed", tests: 1 }]);
  const report = readFileSync(result.report, "utf8");
  assert.ok(report.includes(`\n- The track's tests: in app: ${result.tip.slice(0, 7)} feat: app.test\n- The track's tests: in svc: ${svcTip.slice(0, 7)} feat: api/svc.test\n`), report);
});

test("with args.tests end, a run that leaves a task of the track open writes no tests and says when they will be; with now, the same run writes them for what is done", { timeout: 180000 }, async (t) => {
  const open = scratch(t, [story("US-1"), story("US-2")]);
  const { result, error, calls } = await deliver(open, { tests: "end", storyLimit: 1 }, {});
  assert.equal(error, null);
  assert.equal(agentsOf(calls, "tests:track").length, 0);
  assert.deepEqual(result.trackTests, { outcome: "not_due", detail: "1 task of the track is open" });
  assert.ok(result.notes.includes("The track's regression tests were not written in this run: 1 task of the track is open; they are written at the end of the first run after which none is open, or of a run with args.tests now."), result.notes.join("\n"));

  const now = scratch(t, [story("US-1"), story("US-2")]);
  const roles = { "tests:track": [async (call, serial) => {
    await serial(() => commit(now.work, "now.test"));
    return authored({ check: "test -f now.test", checked: PASSED, added: [{ test: "now.test", file: "now.test", risk: "", overlapCheck: "", sensitivity: "" }] });
  }] };
  const ran = await deliver(now, { tests: "now", storyLimit: 1 }, roles);
  assert.equal(ran.error, null);
  const [author] = agentsOf(ran.calls, "tests:track");
  assert.ok(author.prompt.includes("Its tasks that are done: US-1."), author.prompt);
  assert.deepEqual(ran.result.trackTests, { outcome: "landed", tests: 1 });
});

test("the track's tests whose check their author returns as red, or does not say how it ended, get the author once more, and still red after that are dropped: nothing of them lands, the delivery folder is back at the landed commit, without their commits, the tasks stay done, and the report's notes say why, with the author's evidence; with args.tests off no test author runs and the notes say so", { timeout: 180000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  // The first says nothing of how its check ended; the second ran it, and it failed.
  const red = (checked) => async (call, serial) => {
    await serial(() => commit(dirs.work, `red-${agentsOfCount++}.test`));
    return authored({ check: "make red", ...checked, added: [{ test: "red.test", file: "red.test", risk: "", overlapCheck: "", sensitivity: "" }] });
  };
  let agentsOfCount = 0;
  const { result, error, calls } = await deliver(dirs, { tests: undefined }, { "tests:track": [red({}), red({ checked: { ok: false, evidence: "1 test failed: red.test" } })] });
  assert.equal(error, null);
  const authors = agentsOf(calls, "tests:track");
  assert.equal(authors.length, 2);
  assert.ok(authors[1].prompt.includes("An earlier session committed tests in the delivery folder, on deliver/board, and they did not land: the author did not say how their check `make red` ended.\n"), authors[1].prompt);
  assert.ok(authors[1].prompt.includes("for a check that failed, run it again and make it pass. Commit the fix on top of those commits, and return the result with the check and how it ended."), authors[1].prompt);
  assert.deepEqual(stepsOf(calls).filter((s) => s.name.startsWith("job-") || s.name === "tests-land"), []);
  const tip = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();
  assert.deepEqual(git(dirs.repo, "log", "-1", "--format=%s", tip).trim(), "feat: US-1.txt");
  assert.deepEqual([where(dirs.work), landedOf(dirs), git(dirs.repo, "for-each-ref", "refs/omni/tests")], [[tip, "deliver/board", ""], tip, ""]);
  assert.deepEqual([result.outcomes, result.trackTests.outcome], [[{ key: "US-1", outcome: "done" }], "dropped"]);
  assert.ok(result.notes.includes("The track's regression tests were not written: their check `make red` failed: 1 test failed: red.test, after the author was asked once more."), result.notes.join("\n"));

  const off = scratch(t, [story("US-1")]);
  const quiet = await deliver(off, { tests: "off" }, {});
  assert.equal(quiet.error, null);
  assert.deepEqual([agentsOf(quiet.calls, "tests:track").length, agentsOf(quiet.calls, "tests:US-1").length, quiet.result.trackTests], [0, 0, null]);
  assert.ok(quiet.result.notes.includes("No regression tests were written in this run (args.tests off)."), quiet.result.notes.join("\n"));
});

test("the workflow's copy of the test obligation's wording is the helper's", async () => {
  const { TEST_OBLIGATION } = await import(helper);
  assert.ok(SOURCE.includes(`const TEST_OBLIGATION_TEXT = '${TEST_OBLIGATION.replace(/'/g, "\\'")}'`));
});

test("a track's test author that adds no test lands nothing: the track's tests count as up to date at the tip, and the notes say the existing tests already catch what it ranked", { timeout: 120000 }, async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { result, error } = await deliver(dirs, { tests: undefined }, { "tests:track": [async () => authored()] });
  assert.equal(error, null);
  const tip = git(dirs.repo, "rev-parse", "refs/heads/deliver/board").trim();
  assert.deepEqual([result.trackTests, git(dirs.repo, "rev-parse", "refs/omni/tests/board").trim()], [{ outcome: "none" }, tip]);
  assert.ok(result.notes.includes("The track's test author added no test: the existing tests already catch what it ranked."), result.notes.join("\n"));
});

test("args.tests task, the mode that wrote each task's tests once it had landed, runs as end, and the report's notes say that the mode is gone: no test author runs per task, a run that leaves a task open writes no tests, and the run after which none is open writes the track's tests once", { timeout: 180000 }, async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const gone = "The per-task mode of args.tests is gone: the track's regression tests are written once, at its end, as with args.tests end.";
  const roles = { "tests:track": [async (call, serial) => {
    await serial(() => commit(dirs.work, "track.test"));
    return authored({ check: "test -f track.test", checked: PASSED, added: [{ test: "track.test", file: "track.test", risk: "", overlapCheck: "", sensitivity: "" }] });
  }] };

  const open = await deliver(dirs, { tests: "task", storyLimit: 1 }, roles);
  const last = await deliver(dirs, { tests: "task" }, roles);

  assert.deepEqual([open.error, last.error], [null, null]);
  assert.deepEqual([open.calls, last.calls].map((calls) => calls.filter((c) => c.label.startsWith("tests:")).map((c) => c.label)), [[], ["tests:track"]]);
  assert.deepEqual(open.result.trackTests, { outcome: "not_due", detail: "1 task of the track is open" });
  assert.deepEqual(open.result.notes, [gone, "The track's regression tests were not written in this run: 1 task of the track is open; they are written at the end of the first run after which none is open, or of a run with args.tests now.", "The run took its storyLimit of 1 stories."]);
  assert.deepEqual([last.result.trackTests, last.result.notes], [{ outcome: "landed", tests: 1 }, [gone]]);
  assert.deepEqual(["US-1", "US-2"].map((key) => dirs.story(key).status), ["done", "done"]);
});
