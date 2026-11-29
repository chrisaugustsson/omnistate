// deliver-step.mjs, the host side of the native omni-deliver workflow, run as
// a child process the way a courier runs it: in a real temp git repository,
// with a fake omni first on PATH (fixtures/fake-omni.mjs) whose state is a
// JSON file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fnv1a, prBody, TEST_OBLIGATION, testQuestion, waitSeconds, WRITE_BACK, writeBackQuestion } from "./deliver-step.mjs";

const helper = fileURLToPath(new URL("./deliver-step.mjs", import.meta.url));
const fakeOmni = fileURLToPath(new URL("./fixtures/fake-omni.mjs", import.meta.url));

const git = (cwd, ...argv) => execFileSync("git", argv, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function liveProcess(t) {
  const child = spawn("sleep", ["60"], { stdio: "ignore" });
  t.after(() => child.kill());
  return child.pid;
}

function deadPid() {
  return spawnSync("true").pid;
}

// A checkout `app` with one commit, the fake omni, and a live process standing
// in for the Claude Code session whose pid the lock holds. With options.svc, a
// second checkout `svc` beside it, with a commit of its own, whose folder `api`
// is the part svc of the track svc; app is the part app of the track board.
function scratch(t, stories = [], threads = [], extra = {}, options = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "deliver-step-")));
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
  writeFileSync(statePath, JSON.stringify({ stories, threads, calls: [], checks: { fast: "true", stack_up: "true", stack: "true" }, ...linked, ...extra }));
  // A job a test left running is stopped, with its supervisor, before its folders go.
  t.after(() => {
    for (const run of existsSync(join(repo, ".omni", "runs")) ? readdirSync(join(repo, ".omni", "runs")) : []) {
      const dir = join(repo, ".omni", "runs", run, "jobs");
      for (const name of existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".job.json")) : []) {
        const job = JSON.parse(readFileSync(join(dir, name), "utf8"));
        if (existsSync(join(dir, name.replace(/\.job\.json$/, ".json")))) continue;
        for (const pid of [job.pgid > 0 ? -job.pgid : null, job.supervisor > 0 ? job.supervisor : null]) {
          if (Number.isInteger(pid)) try { process.kill(pid, "SIGKILL"); } catch {}
        }
      }
    }
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const session = liveProcess(t);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_OMNI_STATE: statePath, OMNI_DELIVER_SESSION_PID: String(session) };
  for (const name of ["FAKE_OMNI_FAIL", "FAKE_OMNI_DOWN", "FAKE_OMNI_HANG", "FAKE_OMNI_HANG_AFTER"]) delete env[name];
  const state = () => JSON.parse(readFileSync(statePath, "utf8"));
  return {
    root,
    repo,
    env,
    session,
    lock: join(repo, ".omni", "run.lock"),
    lane: join(root, "app-stories", "_lane"),
    svc,
    svcLock: join(svc, ".omni", "run.lock"),
    svcLane: join(root, "svc-stories", "_lane"),
    svcTip: join(root, "svc-stories", "_tip"),
    state,
    edit: (change) => {
      const s = state();
      change(s);
      writeFileSync(statePath, JSON.stringify(s));
    },
    story: (key) => state().stories.find((s) => s.key === key),
    // The story writes sent to the board, as "<verb> <key>".
    writes: () => state().calls.filter((c) => c.argv[0] === "story" && !["list", "read"].includes(c.argv[1])).map((c) => `${c.argv[1]} ${c.argv[2]}`),
  };
}

function story(key, fields = {}) {
  return { key, title: `Story ${key}`, text: "", criteria: [], status: "backlog", blocked: false, holder: null, version: 1, decisions: [], links: [], blocked_by: [], files_planned: [], ...fields };
}

// A thread on the track as `omni thread read` shows it; conclusion null when open.
function thread(id, title, conclusion = null) {
  return { id, title, track: "board", posts: [], conclusion };
}

const questionLink = (id) => ({ thread_id: id, label: "question" });
// The threads on the board besides the Run threads that start opens.
const questions = (dirs) => dirs.state().threads.filter((th) => !/^Run run-\d{8}-\d{6}-\d+$/.test(th.title));
const sha = (dirs, rev) => git(dirs.repo, "rev-parse", rev).trim();
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const readLock = (dirs) => JSON.parse(readFileSync(dirs.lock, "utf8"));
// A body without the payload's hash.
const pick = ({ received, ...rest }) => rest;

function writeLock(dirs, lock) {
  mkdirSync(dirname(dirs.lock), { recursive: true });
  writeFileSync(dirs.lock, JSON.stringify(lock) + "\n");
}

function commit(cwd, file) {
  writeFileSync(join(cwd, file), `${file}\n`);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `feat: ${file}`);
  return git(cwd, "rev-parse", "HEAD").trim();
}

// A commit on the branch that the checkout never sees, as a story the lane landed.
function landOn(dirs, branch, file) {
  if (!git(dirs.repo, "branch", "--list", branch).trim()) git(dirs.repo, "branch", branch);
  const wt = join(dirs.root, `land-${file}`);
  git(dirs.repo, "worktree", "add", "-q", wt, branch);
  commit(wt, file);
  git(dirs.repo, "worktree", "remove", wt);
  return sha(dirs, `refs/heads/${branch}`);
}

// Runs the helper in the checkout as a courier's shell does, and returns the
// body of its output after checking the envelope: exit 0, nothing on standard
// error, one line, and the hash of the body.
function helperRun(dirs, argv, env = {}) {
  const r = spawnSync(process.execPath, [helper, ...argv], { cwd: dirs.repo, env: { ...dirs.env, ...env }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  assert.match(r.stdout, /^[^\n]+\n$/);
  const out = JSON.parse(r.stdout);
  assert.equal(out.hash, fnv1a(JSON.stringify(out.body)));
  return out.body;
}

// start's flags as the command carries them, with the hash of its payload object.
function startArgv({ track = "board", op = "start-1", force = false } = {}) {
  return ["start", "--op", op, "--track", track, ...(force ? ["--force"] : []), "--hash", fnv1a(JSON.stringify({ opId: op, track, force }))];
}

function start(dirs, options = {}) {
  return helperRun(dirs, startArgv(options));
}

function payloadPath(dirs, run, opId) {
  const file = join(dirs.repo, ".omni", "runs", run, "in", `${opId}.json`);
  mkdirSync(dirname(file), { recursive: true });
  return file;
}

// A step's command as a courier runs it, after writing the payload where it
// goes; the command carries the payload's hash.
function stepArgv(dirs, run, name, obj) {
  const payload = JSON.stringify(obj);
  const file = payloadPath(dirs, run, obj.opId);
  writeFileSync(file, payload);
  return [name, "--run", run, "--payload", file, "--hash", fnv1a(payload)];
}

let ops = 0;
// A step of the run, with its payload written where a courier writes it; the
// body must have received the payload's hash. fields.opId sets the opId.
function step(dirs, run, name, fields = {}, env = {}) {
  const obj = { opId: `${name}-${++ops}`, ...fields };
  const body = helperRun(dirs, stepArgv(dirs, run, name, obj), env);
  assert.equal(body.received, fnv1a(JSON.stringify(obj)));
  return body;
}

// The record of applied ops, of one step when given.
const appliedOf = (dirs, run, step) => {
  const applied = JSON.parse(readFileSync(join(dirs.repo, ".omni", "runs", run, "applied.json"), "utf8"));
  return step ? applied[step] || {} : applied;
};
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const runFile = (dirs, run, name) => join(dirs.repo, ".omni", "runs", run, name);
const jobOf = (dirs, run, id) => JSON.parse(readFileSync(runFile(dirs, run, join("jobs", `${id}.job.json`)), "utf8"));
// True once no process has that pid, or with a negative pid, that group.
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === "ESRCH"; } };
// The pid of the process that runs __supervise on this job file, as ps shows it.
const supervisorOf = (jobFile) => {
  const line = execFileSync("ps", ["-ax", "-ww", "-o", "pid=,args="], { encoding: "utf8" }).split("\n").find((l) => l.includes("__supervise") && l.includes(jobFile));
  assert.ok(line, `no supervisor of ${jobFile}`);
  return Number(line.trim().split(/\s+/)[0]);
};
async function eventually(check, ms = 5000) {
  for (const end = Date.now() + ms; !check(); await pause(50)) if (Date.now() > end) return false;
  return true;
}

// ---- the courier protocol -------------------------------------------------------

test("fnv1a is the 32-bit FNV-1a of the string's UTF-16 code units, as 8 lowercase hex digits", () => {
  assert.equal(fnv1a(""), "811c9dc5");
  assert.equal(fnv1a("a"), "e40c292c");
  assert.equal(fnv1a("foobar"), "bf9cf968");
  // Past ASCII it hashes code units, not UTF-8 bytes: a reference in BigInt.
  const reference = (s) => {
    let h = 2166136261n;
    for (let i = 0; i < s.length; i++) h = ((h ^ BigInt(s.charCodeAt(i))) * 16777619n) & 0xffffffffn;
    return h.toString(16).padStart(8, "0");
  };
  const leadingZero = Array.from({ length: 1000 }, (_, i) => `k${i}`).find((s) => reference(s).startsWith("0"));
  for (const s of ["é", "日本語", "😀 grinning", "line\r\nnext", leadingZero]) assert.equal(fnv1a(s), reference(s), s);
});

test("a step reads its payload file as UTF-8, removes one trailing newline, deletes the file, and answers received: the FNV-1a of the payload text", (t) => {
  const dirs = scratch(t);
  const { run } = start(dirs);
  const payload = JSON.stringify({ opId: "list-1", note: "naïve 😀 \"quoted\"" });
  const receivedFor = (text) => {
    const file = payloadPath(dirs, run, "list-1");
    writeFileSync(file, text);
    const body = helperRun(dirs, ["list", "--run", run, "--payload", file, "--hash", fnv1a(text.replace(/\n$/, ""))]);
    assert.equal(body.ok, true);
    assert.equal(existsSync(file), false, "the payload file is deleted");
    return body.received;
  };

  assert.equal(receivedFor(payload), fnv1a(payload));
  assert.equal(receivedFor(`${payload}\n`), fnv1a(payload));
  assert.equal(receivedFor(`${payload}\n\n`), fnv1a(`${payload}\n`));
});

test("every call prints one line, JSON.stringify({body, hash}) with the FNV-1a of JSON.stringify(body), and exits 0, also when the step fails or the call is wrong", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const claim = stepArgv(dirs, run, "claim", { opId: "claim-1", key: "US-1", stage: "review" });

  for (const argv of [claim, ["no-such-step"], ["list", "--run", run, "--payload", join(dirs.repo, "elsewhere.json"), "--hash", "811c9dc5"]]) {
    const r = spawnSync(process.execPath, [helper, ...argv], { cwd: dirs.repo, env: dirs.env, encoding: "utf8" });
    assert.equal(r.status, 0);
    assert.equal(r.stderr, "");
    assert.match(r.stdout, /^[^\n]+\n$/);
    const line = r.stdout.trimEnd();
    const out = JSON.parse(line);
    assert.equal(line, JSON.stringify({ body: out.body, hash: fnv1a(JSON.stringify(out.body)) }));
    assert.equal(out.body.ok, false);
    assert.equal(typeof out.body.error, "string");
  }
});

test("a write repeated with its opId is answered from .omni/runs/<run>/applied.json and writes nothing again; a new opId writes", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const decision = { opId: "decide-US-1-1", key: "US-1", question: "Which colour is the badge?", choice: "Red", by: "agent" };
  const question = { opId: "thread-US-1-1", key: "US-1", title: "US-1: Which size is the badge?", body: "Options:\n1. Small\n2. Large\n" };

  const first = [step(dirs, run, "decision", decision), step(dirs, run, "thread-open", question)];
  const again = [step(dirs, run, "decision", decision), step(dirs, run, "thread-open", question)];

  assert.deepEqual(again, first);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which colour is the badge?", choice: "Red", by: "agent" }]);
  assert.equal(questions(dirs).length, 1);
  const applied = JSON.parse(readFileSync(join(dirs.repo, ".omni", "runs", run, "applied.json"), "utf8"));
  assert.deepEqual([applied.decision["decide-US-1-1"], applied["thread-open"]["thread-US-1-1"]], first);
  step(dirs, run, "decision", { ...decision, opId: "decide-US-1-2", choice: "Blue" });
  assert.equal(dirs.story("US-1").decisions.length, 2);
});

test("a decision the story has already, the same question with the same choice, is not written again under a new opId, whoever took it: the script no longer knows the story's decisions", (t) => {
  const dirs = scratch(t, [story("US-1", { decisions: [{ question: "Which red?", choice: "#c00", by: "human" }] })]);
  const { run } = start(dirs);

  const same = step(dirs, run, "decision", { key: "US-1", question: "Which red?", choice: "#c00", by: "agent" });
  const other = step(dirs, run, "decision", { key: "US-1", question: "Which red?", choice: "#f00", by: "agent" });

  assert.deepEqual([same.recorded, other.recorded], [false, true]);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: "#c00", by: "human" }, { question: "Which red?", choice: "#f00", by: "agent" }]);
});

// An agent's result as the agent writes it in the run's out folder, pretty
// printed, which the parts' hash does not see.
function result(dirs, run, name, r) {
  const file = join(dirs.repo, ".omni", "runs", run, "out", `${name}.json`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(r, null, 2));
  return file;
}
// The hash of the parts a payload takes from one file, in their order, as
// the script computes it from the object the agent returned.
const partsHash = (...values) => fnv1a(JSON.stringify(values));

test("a payload names the parts of agents' result files it writes, by path, in text joined with literal strings and trimmed, so that no courier copies an agent's text: the helper reads each file, checks its parts' hash, and writes them; its answer stays small", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const evidence = `Pink at src/badge.rs:1\n${'a "quoted" \\ backslash '.repeat(300)}`;
  const reviewFile = result(dirs, run, "review-US-1-1", { verdict: "fail", criteria: [{ index: 0, criterion: "The badge is red", met: false, evidence: ` ${evidence}\n` }], defects: [{ text: "No border", files: ["src/badge.rs", "src/b.css"], criterion: "" }] });
  const voteFile = result(dirs, run, "council-US-1-spec-1", { pick: 1, quote: "red, always", source: "doc d1 node n1" });
  const clarityFile = result(dirs, run, "clarity-US-1-1", { testObligations: [], gaps: [{ question: "Which red?", options: ["#c00", "#f00"] }] });

  const finding = step(dirs, run, "finding", { key: "US-1", stage: "review", findings: [
    { text: { $join: ["Criterion not met: \"", { $out: 0, at: ["criteria", 0, "criterion"] }, "\". ", { $out: 0, at: ["criteria", 0, "evidence"] }] }, files: [] },
    { text: { $join: [{ $out: 0, at: ["defects", 0, "text"] }] }, files: { $out: 0, at: ["defects", 0, "files"] } },
  ], outs: [{ file: reviewFile, hash: partsHash("The badge is red", ` ${evidence}\n`, "No border", ["src/badge.rs", "src/b.css"]) }] });
  const decision = step(dirs, run, "decision", {
    key: "US-1",
    question: { $out: 0, at: ["gaps", 0, "question"] },
    choice: { $join: [{ $out: 0, at: ["gaps", 0, "options", 0] }, " (council: \"", { $out: 1, at: ["quote"] }, "\" (", { $out: 1, at: ["source"] }, "))"] },
    by: "agent",
    outs: [{ file: clarityFile, hash: partsHash("Which red?", "#c00") }, { file: voteFile, hash: partsHash("red, always", "doc d1 node n1") }],
  });

  assert.deepEqual([finding.ok, decision.ok], [true, true]);
  assert.deepEqual(dirs.story("US-1").findings.map((f) => [f.text, f.files]), [[`[attempt 1] Criterion not met: "The badge is red". ${evidence.trim()}`, []], ["[attempt 1] No border", ["src/badge.rs", "src/b.css"]]]);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: '#c00 (council: "red, always" (doc d1 node n1))', by: "agent" }]);
  assert.ok(JSON.stringify(finding).length < 200);
});

test("a result file that is missing, or whose parts hash otherwise than the object the agent returned, is refused with retry false, naming the file, before anything is written or recorded, since the file cannot change once its agent has finished; the same op goes on once the file is right; outs that name a file outside the run's out folder are refused for good", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const file = join(dirs.repo, ".omni", "runs", run, "out", "impl-US-1-1.json");
  const obj = { opId: "decision-out-1", key: "US-1", question: { $out: 0, at: ["decisions", 0, "question"] }, choice: { $out: 0, at: ["decisions", 0, "choice"] }, by: "agent", outs: [{ file, hash: partsHash("Which red?", "#c00") }] };

  const missing = helperRun(dirs, stepArgv(dirs, run, "decision", obj));
  result(dirs, run, "impl-US-1-1", { status: "ready", decisions: [{ question: "Which red?", choice: "#c01" }] });
  const changed = helperRun(dirs, stepArgv(dirs, run, "decision", obj));
  const before = [dirs.story("US-1").decisions.length, appliedOf(dirs, run, "decision")[obj.opId]];
  // The same object with its keys in another order.
  result(dirs, run, "impl-US-1-1", { decisions: [{ choice: "#c00", question: "Which red?" }], status: "ready" });
  const right = helperRun(dirs, stepArgv(dirs, run, "decision", obj));
  const outside = helperRun(dirs, stepArgv(dirs, run, "decision", { ...obj, opId: "decision-out-2", outs: [{ file: join(dirs.repo, "impl-US-1-1.json"), hash: obj.outs[0].hash }] }));

  assert.deepEqual([missing.ok, missing.retry, missing.outFile, changed.ok, changed.retry, changed.outFile], [false, false, file, false, false, file]);
  assert.equal(missing.error, `the agent's result file ${file} is missing: the agent did not write it`);
  assert.equal(changed.error, `the agent's result in ${file} is not what the agent returned: the parts the payload takes from it hash to ${partsHash("Which red?", "#c01")}, not ${obj.outs[0].hash}`);
  assert.deepEqual(before, [0, undefined]);
  assert.deepEqual([right.ok, right.recorded], [true, true]);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: "#c00", by: "agent" }]);
  assert.deepEqual([outside.ok, outside.retry, outside.outFile], [false, false, undefined]);
});

test("every write repeated with its opId gets its first body back from the record and calls nothing again", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { blocked: true, links: [questionLink("th-1")] })], [thread("th-1", "US-2: Which red?", "#c00")]);
  const { run } = start(dirs);
  const writes = [
    ["claim", { key: "US-1", stage: "implementing" }],
    ["worktree", { key: "US-1" }],
    ["files", { key: "US-1" }],
    ["finding", { key: "US-1", stage: "review", findings: [{ text: "The badge is blue" }] }],
    ["decision", { key: "US-1", question: "Which red?", choice: "#c00", by: "agent" }],
    ["move", { key: "US-1", to: "implemented" }],
    ["claim", { key: "US-1", stage: "review" }],
    ["block", { key: "US-1" }],
    ["unblock", { key: "US-1" }],
    ["claim", { key: "US-1", stage: "review" }],
    ["release", { key: "US-1" }],
    ["thread-open", { title: "Run question", body: "Plain\n" }],
    ["unblock-pass", {}],
    ["clarity-record", { key: "US-1" }],
  ];

  for (const [i, [name, fields]] of writes.entries()) {
    const obj = { opId: `${name}-${i}`, ...fields };
    const first = step(dirs, run, name, obj);
    if (name === "worktree") commit(first.path, "badge.rs");
    const calls = dirs.state().calls.length;
    const again = step(dirs, run, name, obj);

    assert.equal(first.ok, true, `${name}: ${first.error}`);
    assert.deepEqual(again, first, name);
    assert.equal(dirs.state().calls.length, calls, `${name} called nothing again`);
  }
  assert.deepEqual(dirs.story("US-1").files_changed, ["badge.rs"]);
  assert.deepEqual(dirs.state().threads.map((th) => th.title), ["US-2: Which red?", `Run ${run}`, "Run question"]);
});

test("a payload that does not hash to the command's --hash is refused before anything, even for an applied op: nothing is written or recorded; start checks its flags the same way", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const sent = { opId: "decide-1", key: "US-1", question: "Which red?", choice: "#c00", by: "agent" };
  const copied = { ...sent, choice: "#c0O" };
  // The courier wrote `obj`; the command carries the hash of what the script sent.
  const asSent = (obj) => helperRun(dirs, [...stepArgv(dirs, run, "decision", obj).slice(0, -1), fnv1a(JSON.stringify(sent))]);

  const refused = asSent(copied);
  const recorded = appliedOf(dirs, run, "decision")["decide-1"];
  const applied = asSent(sent);
  const late = asSent(copied);
  const badStart = helperRun(dirs, [...startArgv({ op: "start-2", force: true }).slice(0, -1), fnv1a("{}")]);

  assert.deepEqual([refused.ok, refused.received, recorded], [false, fnv1a(JSON.stringify(copied)), undefined]);
  assert.equal(refused.error, `the payload hashes to ${fnv1a(JSON.stringify(copied))}, not ${fnv1a(JSON.stringify(sent))}: write it again exactly`);
  assert.deepEqual([applied.ok, late.ok, late.error], [true, false, refused.error]);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: "#c00", by: "agent" }]);
  assert.deepEqual([badStart.ok, readLock(dirs).run], [false, run]);
  assert.match(badStart.error, /^the flags hash to [0-9a-f]{8}, not [0-9a-f]{8}: run the command again exactly$/);
});

test("a repeat of an applied opId with another payload is an error, not a replay, and writes nothing", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const decision = { opId: "decide-1", key: "US-1", question: "Which red?", choice: "#c00", by: "agent" };

  const first = step(dirs, run, "decision", decision);
  const other = step(dirs, run, "decision", { ...decision, choice: "#f00" });

  assert.equal(first.ok, true);
  assert.deepEqual([other.ok, other.error], [false, `the op decide-1 was applied with another payload, which hashed to ${first.received}; a new payload needs a new opId`]);
  assert.equal(dirs.story("US-1").decisions.length, 1);
});

test("the record of applied ops is keyed by step name and opId: an opId one step used is new to another", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);

  const decided = step(dirs, run, "decision", { opId: "op-1", key: "US-1", question: "Which red?", choice: "#c00", by: "agent" });
  const claimed = step(dirs, run, "claim", { opId: "op-1", key: "US-1", stage: "implementing" });

  assert.deepEqual([decided.ok, claimed.ok, claimed.status], [true, true, "implementing"]);
  assert.deepEqual([appliedOf(dirs, run, "decision")["op-1"], appliedOf(dirs, run, "claim")["op-1"]], [decided, claimed]);
});

test("a body with ok false says whether the same command again can work: retry true for flags or a payload that came wrong and for a write that failed, which the repeat carries on; false for a claim the board refuses, a lock another run holds, a worktree on another branch with no story/<key>, a start that must merge first and a payload the step cannot take", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { status: "implemented" }), story("US-3")]);
  const { run } = start(dirs);
  const decision = { opId: "decide-1", key: "US-1", question: "Which red?", choice: "#c00", by: "agent" };
  const question = { opId: "thread-1", title: "Run question", body: "Plain\n" };

  const miscopied = helperRun(dirs, [...stepArgv(dirs, run, "decision", decision).slice(0, -1), "00000000"]);
  const badFlags = helperRun(dirs, [...startArgv({ op: "start-2" }).slice(0, -1), "00000000"]);
  const cutShort = step(dirs, run, "thread-open", question, { FAKE_OMNI_FAIL: "thread" });
  const carried = step(dirs, run, "thread-open", question);
  const notWaiting = step(dirs, run, "claim", { key: "US-2", stage: "testing" });
  git(dirs.repo, "worktree", "add", "-q", "-b", "elsewhere", join(dirs.root, "app-stories", "US-3"));
  const wrongBranch = step(dirs, run, "worktree", { key: "US-3" });
  const unfit = step(dirs, run, "decision", { key: "US-1" });
  writeLock(dirs, { ...readLock(dirs), run: "run-20261107-120000-1" });
  const lost = step(dirs, run, "list");
  const held = start(dirs, { op: "start-3" });
  rmSync(dirs.lock);
  landOn(dirs, "deliver/board", "landed.rs");
  commit(dirs.repo, "main.rs");
  const diverged = start(dirs, { op: "start-4" });

  const flags = (body) => [body.ok, body.retry];
  assert.deepEqual([miscopied, badFlags, cutShort].map(flags), [[false, true], [false, true], [false, true]]);
  assert.deepEqual([carried.ok, questions(dirs).length], [true, 1]);
  assert.deepEqual([notWaiting, wrongBranch, unfit, lost, held, diverged].map(flags), [[false, false], [false, false], [false, false], [false, false], [false, false], [false, false]]);
  assert.match(notWaiting.error, /^not_waiting: /);
});

// Runs a step as a courier's helper does, and kills that helper once `made`
// sees the step's first write on the board. FAKE_OMNI_HANG_AFTER holds the
// write's omni call after the fake saved it, so the write is made and its
// answer never comes back, as when a courier's Bash call is cut off.
async function cutOff(t, dirs, run, name, obj, made, env = {}) {
  const child = spawn(process.execPath, [helper, ...stepArgv(dirs, run, name, obj)], { cwd: dirs.repo, env: { ...dirs.env, ...env }, detached: true, stdio: "ignore" });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  t.after(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} });
  const seen = () => { try { return made(); } catch { return false; } };
  for (const until = Date.now() + 10000; !seen(); await pause(20)) assert.ok(Date.now() < until, `${name} made no write to be cut off after`);
  process.kill(-child.pid, "SIGKILL");
  await exited;
}

// A git hook in the checkout, whatever core.hooksPath the machine sets.
function hook(dirs, name, script) {
  const dir = join(dirs.repo, ".git", "hooks");
  git(dirs.repo, "config", "core.hooksPath", dir);
  writeFileSync(join(dir, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(dir, name), 0o755);
  return join(dir, name);
}

test("a write whose helper was cut off after its board write left a pending marker, and its repeat carries it on without writing twice: claim, release, move, block, unblock, decision and finding", async (t) => {
  const dirs = scratch(t, ["US-1", "US-2", "US-3", "US-4", "US-5", "US-6", "US-7"].map((key) => story(key)));
  const { run } = start(dirs);
  const held = { run, stage: "implementing" };
  dirs.edit((s) => {
    const at = (key) => s.stories.find((x) => x.key === key);
    Object.assign(at("US-2"), { status: "implementing", holder: held });
    Object.assign(at("US-3"), { status: "implementing", holder: held });
    at("US-5").blocked = true;
  });
  const cases = [
    ["claim", { key: "US-1", stage: "implementing" }, (s) => s.status === "implementing"],
    ["release", { key: "US-2" }, (s) => s.holder === null],
    ["move", { key: "US-3", to: "implemented" }, (s) => s.status === "implemented"],
    ["block", { key: "US-4" }, (s) => s.blocked],
    ["unblock", { key: "US-5" }, (s) => !s.blocked],
    ["decision", { key: "US-6", question: "Which red?", choice: "#c00", by: "agent" }, (s) => s.decisions.length === 1],
    ["finding", { key: "US-7", stage: "review", findings: [{ text: "First" }, { text: "Second" }] }, (s) => (s.findings || []).length === 1],
  ];

  for (const [name, fields, made] of cases) {
    const obj = { opId: `${name}-cut`, ...fields };
    await cutOff(t, dirs, run, name, obj, () => made(dirs.story(fields.key)), { FAKE_OMNI_HANG_AFTER: `story ${name} ${fields.key}` });
    const marker = appliedOf(dirs, run, name)[obj.opId];
    const again = step(dirs, run, name, obj);

    assert.equal(marker.pending, true, `${name} left a pending marker`);
    assert.equal(again.ok, true, `${name}: ${again.error}`);
    assert.deepEqual(appliedOf(dirs, run, name)[obj.opId], again, `${name} recorded its body`);
    assert.equal(dirs.state().calls.filter((c) => c.argv[1] === name && c.argv[2] === fields.key).length, name === "finding" ? 2 : 1, `${name} wrote each thing once`);
  }
  assert.deepEqual(dirs.story("US-1").holder, held);
  assert.deepEqual(dirs.story("US-6").decisions, [{ question: "Which red?", choice: "#c00", by: "agent" }]);
  assert.deepEqual(dirs.story("US-7").findings.map((f) => f.text), ["[attempt 1] First", "[attempt 1] Second"]);
});

test("a claim cut off before its write is made by its repeat", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const obj = { opId: "claim-cut", key: "US-1", stage: "implementing" };

  await cutOff(t, dirs, run, "claim", obj, () => appliedOf(dirs, run, "claim")["claim-cut"].pending, { FAKE_OMNI_HANG: "story claim US-1" });
  const before = dirs.story("US-1").status;
  const again = step(dirs, run, "claim", obj);

  assert.equal(before, "backlog");
  assert.deepEqual([again.ok, again.status, again.holder], [true, "implementing", run]);
});

test("a thread-open cut off after its post, or after its link, is carried on by its repeat: one thread with one post, linked from the story, which is blocked", async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const titled = (title) => dirs.state().threads.filter((th) => th.title === title);

  for (const [key, words, made] of [
    ["US-1", "post", (title) => titled(title).some((th) => th.posts.length === 1)],
    ["US-2", "story edit US-2", () => dirs.story("US-2").links.length === 1],
  ]) {
    const obj = { opId: `thread-${key}`, key, title: `${key}: Which colour is the badge?`, body: "Options:\n1. Red\n2. Blue\n" };
    await cutOff(t, dirs, run, "thread-open", obj, () => made(obj.title), { FAKE_OMNI_HANG_AFTER: words });
    const again = step(dirs, run, "thread-open", obj);

    const threads = titled(obj.title);
    assert.equal(threads.length, 1, `${key}: one thread`);
    assert.equal(threads[0].posts.length, 1, `${key}: one post`);
    assert.deepEqual([again.ok, again.thread, dirs.story(key).links, dirs.story(key).blocked], [true, threads[0].id, [questionLink(threads[0].id)], true]);
  }
});

test("two thread-opens on one story at once both link it: a story's link writes go one at a time, under a lock of the story", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  // Each read of the story takes a second: thread-opens at once would each
  // link the story from what they read, and the second would drop the first's.
  const env = { ...dirs.env, FAKE_OMNI_HANG_AFTER: "story read US-1", FAKE_OMNI_HANG_MS: "1000" };
  const open = (n) => new Promise((resolve) => {
    const child = spawn(process.execPath, [helper, ...stepArgv(dirs, run, "thread-open", { opId: `thread-${n}`, key: "US-1", title: `US-1: Question ${n}?`, body: `Body ${n}\n` })], { cwd: dirs.repo, env });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("close", () => resolve(JSON.parse(out).body));
  });

  const bodies = await Promise.all([open(1), pause(300).then(() => open(2))]);

  assert.deepEqual(bodies.map((b) => b.ok), [true, true]);
  assert.deepEqual(dirs.story("US-1").links.map((l) => l.thread_id).sort(), bodies.map((b) => b.thread).sort());
  assert.equal(dirs.story("US-1").blocked, true);
});

test("a worktree step cut off after it made the worktree is carried on by its repeat, which keeps that worktree and answers created", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = join(dirs.root, "app-stories", "US-1");
  // git worktree add runs post-checkout once the worktree is there: the hook
  // says so, and holds the step until it is cut off.
  const made = join(dirs.root, "made");
  const held = hook(dirs, "post-checkout", `touch "${made}"; sleep 30`);

  await cutOff(t, dirs, run, "worktree", { opId: "wt-cut", key: "US-1" }, () => existsSync(made));
  rmSync(held);
  const again = step(dirs, run, "worktree", { opId: "wt-cut", key: "US-1" });

  assert.deepEqual(pick(again), { ok: true, key: "US-1", path: wt, branch: "story/US-1", created: true });
  assert.equal(git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim(), "story/US-1");
});

test("a worktree step cut off while it made the worktree, which it left with a staged deletion, removes that worktree on its repeat and makes it again: one it was making counts only when clean and on story/<key>", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = join(dirs.root, "app-stories", "US-1");
  // A checkout killed half way leaves its files staged as deleted; this hook
  // leaves one so, says so, and holds the step until it is cut off. The test
  // runs no git there meanwhile: a git status takes index.lock, which would
  // fail the hook's git rm.
  const staged = join(dirs.root, "staged");
  const held = hook(dirs, "post-checkout", `git rm -q --cached README && touch "${staged}"; sleep 30`);

  await cutOff(t, dirs, run, "worktree", { opId: "wt-cut", key: "US-1" }, () => existsSync(staged));
  rmSync(held);
  const again = step(dirs, run, "worktree", { opId: "wt-cut", key: "US-1" });

  assert.deepEqual(pick(again), { ok: true, key: "US-1", path: wt, branch: "story/US-1", created: true });
  assert.deepEqual([git(wt, "status", "--porcelain"), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim()], ["", "story/US-1"]);
});

test("a write waits to record its op while another call holds the record's lock, and takes over a lock left for more than 10 s", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const lock = join(dirs.repo, ".omni", "runs", run, "applied.json.lock");
  const decision = (opId) => stepArgv(dirs, run, "decision", { opId, key: "US-1", question: `Question ${opId}?`, choice: "A", by: "agent" });
  writeFileSync(lock, "");

  const child = spawn(process.execPath, [helper, ...decision("decide-1")], { cwd: dirs.repo, env: dirs.env });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const whileHeld = out;
  rmSync(lock);
  await closed;
  writeFileSync(lock, "");
  const old = new Date(Date.now() - 20000);
  utimesSync(lock, old, old);
  const started = Date.now();
  const late = helperRun(dirs, decision("decide-2"));

  assert.equal(whileHeld, "", "no answer while the lock is held");
  assert.equal(JSON.parse(out).body.ok, true);
  assert.equal(late.ok, true);
  assert.ok(Date.now() - started < 10000, "the stale lock was taken over at once");
  assert.equal(existsSync(lock), false);
  assert.deepEqual(Object.entries(appliedOf(dirs, run)).map(([name, ops]) => [name, Object.keys(ops)]), [["start", ["start-1"]], ["decision", ["decide-1", "decide-2"]]]);
});

test("a waiter takes a stale lock over only while it holds the lock's takeover guard, after a fresh look under it: while another waiter takes it over it waits, and the lock that waiter has just taken stays", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const lock = join(dirs.repo, ".omni", "runs", run, "applied.json.lock");
  // A lock its holder left 20 s ago, and another waiter in the middle of taking it over.
  writeFileSync(lock, `${deadPid()} 1`);
  const old = new Date(Date.now() - 20000);
  utimesSync(lock, old, old);
  writeFileSync(`${lock}.takeover`, "");
  const child = spawn(process.execPath, [helper, ...stepArgv(dirs, run, "decision", { opId: "decide-1", key: "US-1", question: "Which red?", choice: "#c00", by: "agent" })], { cwd: dirs.repo, env: dirs.env });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  await pause(1500);
  const whileTaking = out;
  // That waiter has taken the lock, and gives its guard up.
  const taker = liveProcess(t);
  writeFileSync(lock, `${taker} 2`);
  rmSync(`${lock}.takeover`);
  await pause(1500);
  const whileHeld = [out, readFileSync(lock, "utf8")];
  rmSync(lock);
  await closed;

  assert.equal(whileTaking, "", "no answer while another waiter takes the lock over");
  assert.deepEqual(whileHeld, ["", `${taker} 2`], "the lock that waiter took stays, and is waited for");
  assert.equal(JSON.parse(out).body.ok, true);
});

test("a lock whose holder has ended is taken over at once, young as it is", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  writeFileSync(join(dirs.repo, ".omni", "runs", run, "applied.json.lock"), `${deadPid()} 1`);
  const begun = Date.now();

  const body = step(dirs, run, "decision", { key: "US-1", question: "Which red?", choice: "#c00", by: "agent" });

  assert.equal(body.ok, true);
  assert.ok(Date.now() - begun < 5000, `${Date.now() - begun} ms`);
});

test("each call with --run refreshes the lock's heartbeat; once another run holds the lock, every step of the run fails, a write writes nothing, and the lock stays as it is", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const old = { ...readLock(dirs), heartbeat: "2026-01-01T00:00:00.000Z" };
  writeLock(dirs, old);
  const before = Date.now();

  step(dirs, run, "list");

  const lock = readLock(dirs);
  assert.deepEqual({ ...lock, heartbeat: old.heartbeat }, old);
  assert.ok(Date.parse(lock.heartbeat) >= before, `${lock.heartbeat} is the time of the call`);
  const other = { ...lock, run: "run-20261107-120000-1" };
  writeLock(dirs, other);
  const lost = [step(dirs, run, "list"), step(dirs, run, "claim", { opId: "claim-late", key: "US-1", stage: "implementing" })];
  assert.deepEqual(lost.map((b) => [b.ok, b.error]), [[false, `run ${run} no longer holds the lock`], [false, `run ${run} no longer holds the lock`]]);
  assert.deepEqual(readLock(dirs), other);
  assert.deepEqual(dirs.writes(), []);
  assert.equal(appliedOf(dirs, run, "claim")["claim-late"], undefined);
});

test("the helper runs through a symlink to it, as ~/.claude/omni/deliver-step.mjs links it", (t) => {
  const dirs = scratch(t);
  const link = join(dirs.root, "omni", "deliver-step.mjs");
  mkdirSync(dirname(link));
  symlinkSync(helper, link);

  const r = spawnSync(process.execPath, [link, ...startArgv()], { cwd: dirs.repo, env: dirs.env, encoding: "utf8" });

  assert.equal(JSON.parse(r.stdout).body.ok, true);
});

// ---- batch ------------------------------------------------------------------------

// A batch as a courier runs it: [name, fields] pairs under one opId.
function batch(dirs, run, list, { opId = `batch-${++ops}`, outs, env = {} } = {}) {
  const obj = { opId, steps: list.map(([name, fields = {}]) => ({ name, fields })), ...(outs ? { outs } : {}) };
  const body = helperRun(dirs, stepArgv(dirs, run, "batch", obj), env);
  assert.equal(body.received, fnv1a(JSON.stringify(obj)));
  return body;
}
const timedOps = (dirs, run) => readFileSync(runFile(dirs, run, "timings.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((l) => `${l.step} ${l.op}`);

test("a batch runs its steps in order in one call, each as a step of its own under <opId>.<n>, recorded and timed as one, and answers with their bodies in order, without ok and received", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);

  const body = batch(dirs, run, [["claim", { key: "US-1", stage: "implementing" }], ["context", { key: "US-1" }], ["worktree", { key: "US-1" }]], { opId: "begin-US-1-1" });
  const alone = [step(dirs, run, "claim", { key: "US-2", stage: "implementing" }), step(dirs, run, "context", { key: "US-2" }), step(dirs, run, "worktree", { key: "US-2" })];

  assert.deepEqual(Object.keys(body).sort(), ["ok", "received", "results"]);
  assert.equal(body.ok, true);
  assert.equal(JSON.stringify(body.results).replaceAll("US-1", "US-2"), JSON.stringify(alone.map(({ ok, received, ...rest }) => rest)));
  assert.deepEqual(dirs.writes().slice(0, 1), ["claim US-1"]);
  assert.equal(git(dirs.repo, "worktree", "list").includes(body.results[2].path), true);
  assert.deepEqual([Object.keys(appliedOf(dirs, run, "claim"))[0], Object.keys(appliedOf(dirs, run, "worktree"))[0]], ["begin-US-1-1.1", "begin-US-1-1.3"]);
  assert.deepEqual(timedOps(dirs, run).slice(0, 3), ["claim begin-US-1-1.1", "context begin-US-1-1.2", "worktree begin-US-1-1.3"]);
});

test("a batch stops at the first step that fails: its body names that step's index, name, error and retry, with the bodies of those before it, and no step after it runs", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const decision = (choice) => ["decision", { key: "US-1", question: `Which ${choice}?`, choice, by: "agent" }];

  // A claim for review of a story in the backlog, which the board refuses.
  const body = batch(dirs, run, [decision("red"), ["claim", { key: "US-1", stage: "review" }], decision("blue")]);

  assert.deepEqual([body.ok, body.at, body.step, body.retry], [false, 1, "claim", false]);
  assert.match(body.error, /not_waiting/);
  assert.deepEqual(body.results, [{ key: "US-1", recorded: true }]);
  assert.deepEqual(dirs.story("US-1").decisions.map((d) => d.choice), ["red"]);
  assert.equal(dirs.story("US-1").status, "backlog");
});

test("a batch repeated with its opId answers the steps that were applied from the record, without writing them again, and carries on with the rest", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const list = [
    ["decision", { key: "US-1", question: "Which red?", choice: "#c00", by: "agent" }],
    ["thread-open", { key: "US-1", title: "US-1: Which size?", body: "Options:\n1. Small\n2. Large\n" }],
    ["decision", { key: "US-1", question: "Which blue?", choice: "#00c", by: "agent" }],
  ];

  const cut = batch(dirs, run, list, { opId: "writes-US-1-1", env: { FAKE_OMNI_FAIL: "thread" } });
  const between = dirs.story("US-1").decisions.map((d) => d.choice);
  const again = batch(dirs, run, list, { opId: "writes-US-1-1" });

  assert.deepEqual([cut.ok, cut.at, cut.step, cut.retry], [false, 1, "thread-open", true]);
  assert.deepEqual(between, ["#c00"]);
  assert.equal(again.ok, true);
  assert.deepEqual(again.results[0], cut.results[0]);
  assert.deepEqual(dirs.story("US-1").decisions.map((d) => d.choice), ["#c00", "#00c"]);
  assert.deepEqual(dirs.writes(), ["decision US-1", "edit US-1", "block US-1", "decision US-1"]);
  assert.equal(questions(dirs).length, 1);
  assert.deepEqual(batch(dirs, run, list, { opId: "writes-US-1-1" }), again);
});

test("a batch that names a result file the helper cannot take is refused before its first step runs, with the file: nothing is written or recorded, and the same batch goes on once the file is right", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const file = join(dirs.repo, ".omni", "runs", run, "out", "impl-US-1-1.json");
  const list = [
    ["decision", { key: "US-1", question: "Which red?", choice: "#c00", by: "agent" }],
    ["decision", { key: "US-1", question: { $out: 0, at: ["decisions", 0, "question"] }, choice: { $join: [{ $out: 0, at: ["decisions", 0, "choice"] }, " (the implementer)"] }, by: "agent" }],
  ];
  const outs = [{ file, hash: partsHash("Which blue?", " #00c ") }];

  const missing = batch(dirs, run, list, { opId: "writes-US-1-1", outs });
  const before = [dirs.story("US-1").decisions.length, appliedOf(dirs, run, "decision")];
  result(dirs, run, "impl-US-1-1", { status: "ready", decisions: [{ question: "Which blue?", choice: " #00c " }] });
  const right = batch(dirs, run, list, { opId: "writes-US-1-1", outs });

  assert.deepEqual(pick(missing), { ok: false, error: `the agent's result file ${file} is missing: the agent did not write it`, retry: false, outFile: file });
  assert.deepEqual(before, [0, {}]);
  assert.equal(right.ok, true);
  assert.deepEqual(dirs.story("US-1").decisions.map((d) => [d.question, d.choice]), [["Which red?", "#c00"], ["Which blue?", "#00c (the implementer)"]]);
});

test("a batch takes neither start, finish nor a batch, nor a step the helper lacks: it is refused for good, and none of its steps runs", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const decision = ["decision", { key: "US-1", question: "Which red?", choice: "#c00", by: "agent" }];

  const bodies = ["start", "finish", "batch", "no-such-step"].map((name) => batch(dirs, run, [decision, [name, {}]]));
  const empty = helperRun(dirs, stepArgv(dirs, run, "batch", { opId: "batch-empty", steps: [] }));

  for (const [i, name] of ["start", "finish", "batch", "no-such-step"].entries()) {
    assert.deepEqual([bodies[i].ok, bodies[i].retry, bodies[i].results], [false, false, undefined], name);
    assert.match(bodies[i].error, new RegExp(`^no step ${name} in a batch; a batch takes `));
  }
  assert.deepEqual([empty.ok, empty.retry], [false, false]);
  assert.deepEqual(dirs.story("US-1").decisions, []);
  assert.equal(existsSync(dirs.lock), true, "no finish ran");
});

// ---- start: the lock --------------------------------------------------------------

test("start takes .omni/run.lock: the run, the track, the session's pid, the op, and a heartbeat that starts at the run's start; received is the hash of {opId, track, force}", (t) => {
  const dirs = scratch(t);

  const body = start(dirs, { op: "start-7" });

  assert.equal(body.ok, true);
  assert.match(body.run, /^run-\d{8}-\d{6}-\d+$/);
  const lock = readLock(dirs);
  assert.deepEqual({ ...lock, started: null, heartbeat: null }, { run: body.run, track: "board", pid: dirs.session, op: "start-7", started: null, heartbeat: null });
  assert.equal(lock.heartbeat, lock.started);
  assert.ok(Date.now() - Date.parse(lock.started) < 60000);
  assert.equal(body.received, fnv1a(JSON.stringify({ opId: "start-7", track: "board", force: false })));
});

test("start names the run by the local time of its start", (t) => {
  const dirs = scratch(t);

  const body = helperRun(dirs, startArgv(), { TZ: "Asia/Tokyo" });

  // Tokyo is UTC+9 all year.
  const tokyo = new Date(Date.parse(readLock(dirs).started) + 9 * 3600000);
  const p = (n) => String(n).padStart(2, "0");
  const local = `${tokyo.getUTCFullYear()}${p(tokyo.getUTCMonth() + 1)}${p(tokyo.getUTCDate())}-${p(tokyo.getUTCHours())}${p(tokyo.getUTCMinutes())}${p(tokyo.getUTCSeconds())}`;
  assert.match(body.run, new RegExp(`^run-${local}-\\d+$`));
});

test("a lock whose session lives and whose heartbeat is under 2 hours old refuses the run, naming it and its track, and nothing is touched: the board is only read", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "review", holder: { run: "run-old", stage: "review" } })]);
  const held = { run: "run-20261107-090000-1", track: "billing", pid: liveProcess(t), op: "start-1", started: ago(3 * 3600000), heartbeat: ago(90 * 60000) };
  writeLock(dirs, held);

  const body = start(dirs);

  assert.equal(body.ok, false);
  assert.match(body.error, /^the tree is held by run run-20261107-090000-1 for track billing, .*start with force if that run is dead$/);
  assert.deepEqual(readLock(dirs), held);
  // The only call is the read of the board that tells a setup run from another.
  assert.deepEqual(dirs.state().calls.map((c) => c.argv.slice(0, 2).join(" ")), ["story list"]);
  assert.equal(git(dirs.repo, "branch", "--list", "deliver/*"), "");
});

test("a lock whose session has ended is taken over, and the start logs it", (t) => {
  const dirs = scratch(t);
  writeLock(dirs, { run: "run-old", track: "billing", pid: deadPid(), op: "start-1", started: ago(60000), heartbeat: ago(60000) });

  const body = start(dirs);

  assert.equal(body.ok, true);
  assert.equal(readLock(dirs).run, body.run);
  assert.ok(body.log.some((l) => /^Took over the lock of run run-old for track billing: its session \(pid \d+\) has ended$/.test(l)), body.log.join("\n"));
});

test("a lock whose heartbeat is more than 2 hours old is taken over while its session still lives, and the start logs it", (t) => {
  const dirs = scratch(t);
  writeLock(dirs, { run: "run-old", track: "billing", pid: liveProcess(t), op: "start-1", started: ago(5 * 3600000), heartbeat: ago(2 * 3600000 + 60000) });

  const body = start(dirs);

  assert.equal(body.ok, true);
  assert.equal(readLock(dirs).run, body.run);
  assert.ok(body.log.some((l) => /^Took over the lock of run run-old for track billing: its last heartbeat, \S+, is more than 2 hours old$/.test(l)), body.log.join("\n"));
});

test("start with force takes over a live lock", (t) => {
  const dirs = scratch(t);
  writeLock(dirs, { run: "run-old", track: "billing", pid: liveProcess(t), op: "start-1", started: ago(60000), heartbeat: ago(60000) });

  const body = start(dirs, { force: true });

  assert.equal(body.ok, true);
  assert.equal(readLock(dirs).run, body.run);
  assert.ok(body.log.includes("Took over the lock of run run-old for track billing: start with force"), body.log.join("\n"));
  assert.equal(body.received, fnv1a(JSON.stringify({ opId: "start-1", track: "board", force: true })));
});

test("the same start again from the same session, before its run made any call, gets the first start's body back; once the run has called, it is refused", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "review", holder: { run: "run-old", stage: "review" } })]);

  const first = start(dirs);
  const again = start(dirs);
  step(dirs, first.run, "list");
  const late = start(dirs);

  assert.deepEqual(again, first);
  assert.deepEqual(dirs.writes(), ["release US-1"]);
  assert.equal(late.ok, false);
  assert.match(late.error, new RegExp(`^the tree is held by run ${first.run} for track board`));
});

test("the same start from the same session is answered from its record only within 5 minutes of it; a forced start's retry too, which gets the run its first try started instead of taking its lock over", (t) => {
  const dirs = scratch(t);
  const first = start(dirs);
  const sixMinutes = ago(6 * 60000);
  writeLock(dirs, { ...readLock(dirs), started: sixMinutes, heartbeat: sixMinutes });

  const later = start(dirs);
  const forced = start(dirs, { force: true });
  const forcedAgain = start(dirs, { force: true });
  const lockAfter = readLock(dirs);
  const fiveHours = ago(5 * 3600000);
  writeLock(dirs, { ...readLock(dirs), started: fiveHours, heartbeat: fiveHours });
  const next = start(dirs);

  assert.equal(later.ok, false);
  assert.match(later.error, new RegExp(`^the tree is held by run ${first.run} for track board`));
  assert.deepEqual([forced.ok, forced.received], [true, fnv1a(JSON.stringify({ opId: "start-1", track: "board", force: true }))]);
  assert.notEqual(forced.run, first.run);
  assert.deepEqual(forcedAgain, forced);
  assert.equal(lockAfter.run, forced.run);
  assert.deepEqual(dirs.state().threads.map((th) => th.title), [`Run ${first.run}`, `Run ${forced.run}`, `Run ${next.run}`]);
  assert.equal(next.ok, true);
  assert.notEqual(next.run, forced.run);
  assert.equal(readLock(dirs).run, next.run);
});

test("start reads and takes the lock while it holds the lock's own lock: a start waits while another start holds it, then finds that start's lock and is refused", async (t) => {
  const dirs = scratch(t);
  mkdirSync(dirname(dirs.lock), { recursive: true });
  writeFileSync(`${dirs.lock}.lock`, "");
  const child = spawn(process.execPath, [helper, ...startArgv()], { cwd: dirs.repo, env: dirs.env });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  const closed = new Promise((resolve) => child.on("close", resolve));
  await pause(1500);
  const whileHeld = out;
  const other = { run: "run-20261107-120000-1", track: "billing", pid: liveProcess(t), op: "start-1", started: ago(1000), heartbeat: ago(1000) };
  writeLock(dirs, other);
  rmSync(`${dirs.lock}.lock`);
  await closed;

  assert.equal(whileHeld, "", "no answer while the lock's lock is held");
  const body = JSON.parse(out).body;
  assert.equal(body.ok, false);
  assert.match(body.error, /^the tree is held by run run-20261107-120000-1 for track billing/);
  assert.deepEqual(readLock(dirs), other);
});

test("a start that stops keeps the log of what it did before it stopped", (t) => {
  const dirs = scratch(t);
  writeLock(dirs, { run: "run-old", track: "billing", pid: deadPid(), op: "start-1", started: ago(60000), heartbeat: ago(60000) });
  landOn(dirs, "deliver/board", "landed.rs");
  commit(dirs.repo, "main.rs");

  const body = start(dirs);

  assert.equal(body.ok, false);
  assert.match(body.error, /^deliver\/board and HEAD have diverged/);
  assert.ok(body.log.some((l) => /^Took over the lock of run run-old for track billing: its session \(pid \d+\) has ended$/.test(l)), JSON.stringify(body.log));
});

test("without OMNI_DELIVER_SESSION_PID the lock holds the nearest ancestor that is not a shell: the process that ran the helper, directly or through sh", (t) => {
  const dirs = scratch(t);
  const env = { ...dirs.env };
  delete env.OMNI_DELIVER_SESSION_PID;

  const direct = spawnSync(process.execPath, [helper, ...startArgv()], { cwd: dirs.repo, env, encoding: "utf8" });
  const directPid = readLock(dirs).pid;
  rmSync(dirs.lock);
  // `; exit $?` keeps sh from running node with exec, so sh is node's parent.
  const viaShell = spawnSync("/bin/sh", ["-c", `"${process.execPath}" "${helper}" ${startArgv({ op: "start-2" }).join(" ")}; exit $?`], { cwd: dirs.repo, env, encoding: "utf8" });

  assert.deepEqual([JSON.parse(direct.stdout).body.ok, JSON.parse(viaShell.stdout).body.ok], [true, true]);
  assert.deepEqual([directPid, readLock(dirs).pid], [process.pid, process.pid]);
});

// ---- start: ignored files, the deliver branch, the checks, the lane -----------------

test("start adds .omni/ to .git/info/exclude when nothing ignores it, and only once", (t) => {
  const dirs = scratch(t);
  git(dirs.repo, "rm", "-q", ".gitignore");
  git(dirs.repo, "commit", "-q", "-m", "no ignores");

  start(dirs);
  start(dirs, { op: "start-2", force: true });

  const exclude = readFileSync(join(dirs.repo, ".git", "info", "exclude"), "utf8");
  assert.equal(exclude.split("\n").filter((l) => l === ".omni/").length, 1);
  assert.equal(git(dirs.repo, "status", "--porcelain"), "");
});

test("start leaves .git/info/exclude alone when the checkout already ignores .omni/", (t) => {
  const dirs = scratch(t);
  const before = readFileSync(join(dirs.repo, ".git", "info", "exclude"), "utf8");

  start(dirs);

  assert.equal(readFileSync(join(dirs.repo, ".git", "info", "exclude"), "utf8"), before);
});

test("start creates deliver/<slug> at the checkout's HEAD when it is missing, the slug being the track lowercased with each non-alphanumeric a dash; the checkout's branch and files stay as they were", (t) => {
  const dirs = scratch(t);
  writeFileSync(join(dirs.repo, "README"), "edited, not committed\n");
  const head = sha(dirs, "HEAD");

  const body = start(dirs, { track: "Link a Folder: v2" });

  assert.equal(body.branch, "deliver/link-a-folder--v2");
  assert.deepEqual([sha(dirs, "refs/heads/deliver/link-a-folder--v2"), body.tip], [head, head]);
  assert.deepEqual([git(dirs.repo, "rev-parse", "--abbrev-ref", "HEAD").trim(), sha(dirs, "HEAD")], ["main", head]);
  assert.equal(git(dirs.repo, "status", "--porcelain"), " M README\n");
  assert.ok(body.log.includes(`deliver/link-a-folder--v2 created at ${head.slice(0, 7)}, the checkout's HEAD`), body.log.join("\n"));
});

test("start fast-forwards deliver/<slug> to the checkout's HEAD when HEAD is ahead of it", (t) => {
  const dirs = scratch(t);
  const old = sha(dirs, "HEAD");
  git(dirs.repo, "branch", "deliver/board");
  const head = commit(dirs.repo, "main.rs");

  const body = start(dirs);

  assert.deepEqual([sha(dirs, "refs/heads/deliver/board"), body.tip], [head, head]);
  assert.ok(body.log.includes(`deliver/board fast-forwarded from ${old.slice(0, 7)} to ${head.slice(0, 7)}, the checkout's HEAD`), body.log.join("\n"));
});

test("start keeps deliver/<slug> where it is when it is ahead of the checkout's HEAD", (t) => {
  const dirs = scratch(t);
  const head = sha(dirs, "HEAD");
  const landed = landOn(dirs, "deliver/board", "landed.rs");

  const body = start(dirs);

  assert.deepEqual([sha(dirs, "refs/heads/deliver/board"), body.tip, sha(dirs, "HEAD")], [landed, landed, head]);
  assert.ok(body.log.includes(`deliver/board kept at ${landed.slice(0, 7)}, ahead of the checkout's HEAD ${head.slice(0, 7)}`), body.log.join("\n"));
});

test("start stops with 'merge first' when deliver/<slug> and the checkout's HEAD have diverged, before any work: no lock left, nothing asked of the board but its tasks, the branch untouched and no lane", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "review", holder: { run: "run-old", stage: "review" } })]);
  const landed = landOn(dirs, "deliver/board", "landed.rs");
  commit(dirs.repo, "main.rs");

  const body = start(dirs);

  assert.equal(body.ok, false);
  assert.equal(body.error, "deliver/board and HEAD have diverged: merge first (git merge deliver/board), then start again");
  assert.equal(existsSync(dirs.lock), false);
  // The only call is the read of the board that tells a setup run from another.
  assert.deepEqual(dirs.state().calls.map((c) => c.argv.slice(0, 2).join(" ")), ["story list"]);
  assert.equal(sha(dirs, "refs/heads/deliver/board"), landed);
  assert.equal(existsSync(dirs.lane), false);
});

test("start gives the checks fast, stack_up, stack, stack_reset, stack_down, seed and lint as omni checks has them, each an empty string when unset", (t) => {
  const dirs = scratch(t, [], [], { checks: { fast: "make fast", stack: "make stack", stack_reset: "make stack-down", seed: "make seed NAME=x" } });

  const body = start(dirs);

  assert.deepEqual(body.checks, { fast: "make fast", stack_up: "", stack: "make stack", stack_reset: "make stack-down", stack_down: "", seed: "make seed NAME=x", lint: "" });
});

test("start gives as setup the first app-level architecture doc titled Setup in any letter case that the project's doc list gives, read with --global; a doc of a track, a feature or a part, another pillar or another title is not it, and with none setup is null", (t) => {
  const docList = [
    { id: "d-track", kind: "html", pillar: "architecture", title: "Setup", track_id: "t-1" },
    { id: "d-feature", kind: "html", pillar: "architecture", title: "Setup", feature_id: "f-1" },
    { id: "d-part", kind: "html", pillar: "architecture", title: "Setup", part_id: "p-1" },
    { id: "d-spec", kind: "html", pillar: "spec", title: "Setup" },
    { id: "d-notes", kind: "html", pillar: "architecture", title: "Setup notes" },
    { id: "d-setup", kind: "html", pillar: "architecture", title: "SETUP" },
    { id: "d-second", kind: "html", pillar: "architecture", title: "setup" },
  ];
  const dirs = scratch(t, [], [], { docList });
  const bare = scratch(t, [], [], { docList: docList.slice(0, 5) });

  const body = start(dirs);

  assert.equal(body.setup, "d-setup");
  assert.equal(start(bare).setup, null);
  assert.ok(dirs.state().calls.some((c) => c.argv.join(" ") === "doc list --global --json"), JSON.stringify(dirs.state().calls.map((c) => c.argv)));
});

test("start gives as rig the track's architecture doc titled Test rig, which omni-proof writes, and null with none", (t) => {
  const dirs = scratch(t, [], [], { docList: [{ id: "d-rig", kind: "html", pillar: "architecture", title: "Test rig" }] });
  const bare = scratch(t, [], [], { docList: [{ id: "d-ops", kind: "html", pillar: "architecture", title: "Operations" }] });

  assert.equal(start(dirs).rig, "d-rig");
  assert.equal(start(bare).rig, null);
});

test("start gives as how the IDs of the track's docs titled Operations with pillar architecture and Tables with pillar db, or null for one it lacks, and null for both when the docs cannot be listed, which it logs", (t) => {
  const docList = [
    { id: "d-ops-spec", kind: "html", pillar: "spec", title: "Operations" },
    { id: "d-ops", kind: "html", pillar: "architecture", title: "Operations" },
    { id: "d-map", kind: "html", pillar: "architecture", title: "Map" },
  ];
  const one = scratch(t, [], [], { docList });
  const both = scratch(t, [], [], { docList: [...docList, { id: "d-tables", kind: "html", pillar: "db", title: "Tables" }] });
  const failing = scratch(t, [], [], { docList });
  writeFileSync(join(failing.root, "bin", "omni"), `#!/bin/sh\nif [ "$1" = doc ] && [ "$2" = list ]; then echo "doc list is down" >&2; exit 1; fi\nexec "${process.execPath}" "${fakeOmni}" "$@"\n`);

  const [a, b, down] = [start(one), start(both), start(failing)];

  assert.deepEqual([a.how, b.how, down.ok, down.how], [{ operations: "d-ops", tables: null }, { operations: "d-ops", tables: "d-tables" }, true, { operations: null, tables: null }]);
  assert.ok(down.log.some((l) => l.includes("doc list is down")), down.log.join("\n"));
});

test("a start whose behaviour list fails goes on with tree false, so questions go to threads, and logs the list's error; a tree with a node gives tree true", (t) => {
  const failing = scratch(t, [], [], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [] } });
  writeFileSync(join(failing.root, "bin", "omni"), `#!/bin/sh\nif [ "$1" = behaviour ] && [ "$2" = list ]; then echo "behaviour list is down" >&2; exit 1; fi\nexec "${process.execPath}" "${fakeOmni}" "$@"\n`);
  const listed = scratch(t, [], [], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [] } });

  const [down, up] = [start(failing), start(listed)];

  assert.deepEqual([down.ok, down.tree, up.ok, up.tree], [true, false, true, true]);
  assert.ok(down.log.some((l) => l.includes("behaviour list is down")), down.log.join("\n"));
});

test("a start whose checks cannot be read stops before any work and leaves no lock, and is not tried again: a repeat would read the same configuration", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "review", holder: { run: "run-old", stage: "review" } })], [], { checks: null });

  const body = start(dirs);

  assert.deepEqual([body.ok, body.retry], [false, false]);
  assert.match(body.error, /^the checks could not be read: /);
  assert.equal(existsSync(dirs.lock), false);
  assert.deepEqual(dirs.writes(), []);
  assert.equal(git(dirs.repo, "branch", "--list", "deliver/*"), "");
});

test("start creates the lane worktree <stories dir>/_lane, detached at the tip of deliver/<slug>, when it is missing", (t) => {
  const dirs = scratch(t);
  const landed = landOn(dirs, "deliver/board", "landed.rs");

  const body = start(dirs);

  assert.equal(body.lane, dirs.lane);
  assert.deepEqual([git(dirs.lane, "rev-parse", "HEAD").trim(), git(dirs.lane, "rev-parse", "--abbrev-ref", "HEAD").trim()], [landed, "HEAD"]);
});

test("start cleans an existing lane worktree with reset --hard and clean -fd: edits and untracked files go, ignored files and its HEAD stay", (t) => {
  const dirs = scratch(t);
  writeFileSync(join(dirs.repo, ".gitignore"), ".omni/\ntarget/\n");
  git(dirs.repo, "commit", "-q", "-am", "ignore target");
  start(dirs);
  const head = git(dirs.lane, "rev-parse", "HEAD").trim();
  writeFileSync(join(dirs.lane, "README"), "edited\n");
  mkdirSync(join(dirs.lane, "stray"));
  writeFileSync(join(dirs.lane, "stray", "notes"), "untracked\n");
  mkdirSync(join(dirs.lane, "target"));
  writeFileSync(join(dirs.lane, "target", "build.out"), "warm cache\n");

  start(dirs, { op: "start-2", force: true });

  assert.equal(readFileSync(join(dirs.lane, "README"), "utf8"), "app\n");
  assert.equal(existsSync(join(dirs.lane, "stray")), false);
  assert.equal(readFileSync(join(dirs.lane, "target", "build.out"), "utf8"), "warm cache\n");
  assert.equal(git(dirs.lane, "rev-parse", "HEAD").trim(), head);
});

test("a directory in the lane worktree's place that is not a worktree of the checkout stops the start, and is left as it is", (t) => {
  const dirs = scratch(t);
  mkdirSync(dirs.lane, { recursive: true });
  writeFileSync(join(dirs.lane, "notes"), "mine\n");

  const body = start(dirs);

  assert.equal(body.ok, false);
  assert.equal(body.error, `${dirs.lane} is not a worktree of ${dirs.repo}, so it cannot be the lane worktree; move it away`);
  assert.equal(readFileSync(join(dirs.lane, "notes"), "utf8"), "mine\n");
  assert.equal(existsSync(dirs.lock), false);
});

test("a lane folder that lost its .git file inside an enclosing repository stops the start, and neither that repository nor the folder is touched", (t) => {
  const dirs = scratch(t);
  // The checkout sits in a repository of its own, as in a monorepo folder or a home kept in git.
  git(dirs.root, "init", "-q", "-b", "main");
  git(dirs.root, "config", "user.email", "test@example.com");
  git(dirs.root, "config", "user.name", "Test");
  writeFileSync(join(dirs.root, "notes.txt"), "committed\n");
  git(dirs.root, "add", "notes.txt");
  git(dirs.root, "commit", "-q", "-m", "outer");
  start(dirs);
  rmSync(dirs.lock);
  rmSync(join(dirs.lane, ".git"));
  mkdirSync(join(dirs.lane, "target"));
  writeFileSync(join(dirs.lane, "target", "cache.bin"), "warm\n");
  writeFileSync(join(dirs.root, "notes.txt"), "uncommitted work\n");

  const body = start(dirs, { op: "start-2" });

  assert.equal(body.ok, false);
  assert.equal(body.error, `${dirs.lane} is not a worktree of ${dirs.repo}, so it cannot be the lane worktree; move it away`);
  assert.equal(readFileSync(join(dirs.root, "notes.txt"), "utf8"), "uncommitted work\n");
  assert.deepEqual([readFileSync(join(dirs.lane, "target", "cache.bin"), "utf8"), readFileSync(join(dirs.lane, "README"), "utf8")], ["warm\n", "app\n"]);
});

// root writes anywhere, so a folder it may not write takes another user.
test("a start that cannot write the stories folder beside the checkout stops before any work, and says to add it to the session's working directories", { skip: process.getuid?.() === 0 && "run as root" }, (t) => {
  const dirs = scratch(t, [story("US-1", { status: "review", holder: { run: "run-old", stage: "review" } })]);
  const stories = join(dirs.root, "app-stories");
  // Empty, so that the scratch's removal takes it all the same.
  mkdirSync(stories);
  chmodSync(stories, 0o555);

  const body = start(dirs);

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `${stories} cannot be written (EACCES): add ${stories} to this session's working directories, then start again`]);
  assert.deepEqual([existsSync(dirs.lock), dirs.writes(), dirs.state().threads, git(dirs.repo, "branch", "--list", "deliver/*")], [false, [], [], ""]);
});

// ---- start: reconcile ---------------------------------------------------------------

test("start releases the stories another run holds, and the working ones nobody holds, to their waiting states, keeping an implementing story's worktree, and lists them; of the track's stories it gives only their keys and counts, since outputs stay small", (t) => {
  const dirs = scratch(t, [
    story("US-1", { status: "review", holder: { run: "run-old", stage: "review" } }),
    story("US-2", { status: "testing", holder: { run: "run-old", stage: "testing" } }),
    story("US-3", { status: "implementing", holder: { run: "run-old", stage: "implementing" } }),
    story("US-4", { status: "review" }),
    story("US-5", { status: "implemented", blocked: true }),
  ]);
  const wt = join(dirs.root, "app-stories", "US-3");
  git(dirs.repo, "worktree", "add", "-q", "-b", "story/US-3", wt);
  commit(wt, "work.rs");

  const body = start(dirs);

  assert.deepEqual(body.released, [{ key: "US-1", status: "implemented" }, { key: "US-2", status: "reviewed" }, { key: "US-3", status: "backlog" }, { key: "US-4", status: "implemented" }]);
  assert.deepEqual(dirs.state().calls.filter((c) => c.argv[1] === "release").map((c) => c.argv[c.argv.indexOf("--run") + 1]), [body.run, body.run, body.run, body.run]);
  assert.deepEqual(body.stories, { keys: ["US-1", "US-2", "US-3", "US-4", "US-5"], counts: { implemented: 3, reviewed: 1, backlog: 1 }, blocked: 1 });
  assert.equal(readFileSync(join(wt, "work.rs"), "utf8"), "work.rs\n");
});

// ---- start: a folder without a repository ---------------------------------------------

// The scratch checkout without its repository: a folder of a new project.
function noRepo(dirs) {
  rmSync(join(dirs.repo, ".git"), { recursive: true, force: true });
  rmSync(join(dirs.repo, ".gitignore"), { force: true });
  return dirs;
}
const setupStory = (key, fields = {}) => story(key, { title: "Set up the project", ...fields });
// start run in another folder than the checkout's top.
function startIn(dirs, cwd) {
  const r = spawnSync(process.execPath, [helper, ...startArgv()], { cwd, env: dirs.env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).body;
}

test("start in a folder that is no git repository, with a backlog task Set up the project, takes the lock, creates the Run thread and the stories folder, and does nothing with git: branch, tip and lane null, six empty checks", (t) => {
  const dirs = noRepo(scratch(t, [setupStory("US-1"), story("US-2", { blocked_by: ["US-1"] })]));

  const body = start(dirs);

  assert.equal(body.ok, true, body.error);
  assert.deepEqual([body.root, body.setupTask, body.branch, body.tip, body.lane, body.base], [dirs.repo, "US-1", null, null, null, null]);
  assert.deepEqual(body.checks, { fast: "", stack_up: "", stack: "", stack_reset: "", stack_down: "", seed: "", lint: "" });
  assert.equal(readLock(dirs).run, body.run);
  assert.ok(dirs.state().threads.some((th) => th.id === body.thread && th.title === `Run ${body.run}`));
  assert.ok(existsSync(join(dirs.root, "app-stories")));
  assert.equal(existsSync(join(dirs.repo, ".git")), false);
  assert.equal(existsSync(dirs.lane), false);
  assert.equal(dirs.state().calls.some((c) => c.argv[0] === "checks"), false);
});

test("start in a folder without a repository refuses when the track has no task Set up the project, or only one that is done or cancelled, before the lock: nothing is left behind", (t) => {
  for (const stories of [[story("US-1")], [setupStory("US-1", { status: "done" })], [setupStory("US-1", { status: "cancelled" })]]) {
    const dirs = noRepo(scratch(t, stories));

    const body = start(dirs);

    assert.deepEqual([body.ok, body.retry], [false, false]);
    assert.equal(body.error, `${dirs.repo} has no git repository, and the track has no task "Set up the project" to make one: split the track with omni-stories first`);
    assert.equal(existsSync(dirs.lock), false);
    assert.equal(existsSync(join(dirs.root, "app-stories")), false);
    assert.equal(dirs.state().threads.length, 0);
  }
});

test("start in a repository whose task set up the project, in any letter case, is not done gives its key as setupTask, and creates no deliver/<slug>, no lane worktree and reads no checks; without that task setupTask is null and base the branch checked out", (t) => {
  const setup = scratch(t, [story("US-1", { title: "SET UP the Project", status: "implementing" }), story("US-2")]);
  const plain = scratch(t, [setupStory("US-1", { status: "done" })]);

  const [s, p] = [start(setup), start(plain)];

  assert.deepEqual([s.ok, s.setupTask, s.branch, s.lane, s.base], [true, "US-1", null, null, "main"]);
  assert.equal(git(setup.repo, "branch", "--list", "deliver/*"), "");
  assert.equal(existsSync(setup.lane), false);
  assert.equal(setup.state().calls.some((c) => c.argv[0] === "checks"), false);
  assert.deepEqual([p.ok, p.setupTask, p.branch, p.lane, p.base], [true, null, "deliver/board", plain.lane, "main"]);
});

test("a setup run whose omni link matches a folder inside the checkout, not its top, works in that folder: the lock and the stories folder go there; started elsewhere it is refused; a run that is no setup run keeps the checkout's top", (t) => {
  const dirs = scratch(t, [setupStory("US-1")]);
  const sub = join(dirs.repo, "web");
  mkdirSync(sub);
  dirs.edit((s) => { s.link = { project_id: "p1", matched: sub }; });

  const elsewhere = startIn(dirs, dirs.repo);
  assert.deepEqual([elsewhere.ok, elsewhere.retry, elsewhere.error], [false, false, `start the build from ${sub}, the folder linked to the project`]);
  assert.equal(existsSync(dirs.lock), false);

  const body = startIn(dirs, sub);
  assert.deepEqual([body.ok, body.root, body.base], [true, sub, null]);
  assert.ok(existsSync(join(sub, ".omni", "run.lock")));
  assert.ok(existsSync(join(dirs.repo, "web-stories")));

  const plain = scratch(t, [story("US-1")]);
  mkdirSync(join(plain.repo, "web"));
  plain.edit((s) => { s.link = { project_id: "p1", matched: join(plain.repo, "web") }; });
  const kept = startIn(plain, join(plain.repo, "web"));
  assert.deepEqual([kept.ok, kept.root], [true, plain.repo]);
});

// ---- the setup steps ------------------------------------------------------------------

// A setup run in a folder without a repository, and what its setup task makes there.
function setupRun(t, stories = [setupStory("US-1")], extra = {}) {
  const dirs = noRepo(scratch(t, stories, [], { checks: null, ...extra }));
  const body = start(dirs);
  assert.equal(body.ok, true, body.error);
  return { dirs, run: body.run };
}
function gitInit(dirs) {
  git(dirs.repo, "init", "-q", "-b", "main");
  git(dirs.repo, "config", "user.email", "test@example.com");
  git(dirs.repo, "config", "user.name", "Test");
}

test("setup-check answers not_ready with the first reason that holds: no repository, no commit, uncommitted changes outside .omni/, no fast command; then ready with HEAD and the checks, which go into run.json, and .omni/ into .git/info/exclude", (t) => {
  const { dirs, run } = setupRun(t);
  const reason = () => step(dirs, run, "setup-check", { key: "US-1" }).reason;

  assert.equal(reason(), `${dirs.repo} is not a git repository`);
  gitInit(dirs);
  assert.equal(reason(), "the repository has no commit");
  commit(dirs.repo, "README");
  for (const f of ["a.rs", "b.rs", "c.rs", "d.rs", "e.rs", "f.rs"]) writeFileSync(join(dirs.repo, f), "x\n");
  writeFileSync(join(dirs.repo, "README"), "changed\n");
  assert.equal(reason(), "uncommitted changes in 7 files (README, a.rs, b.rs, c.rs, d.rs)");
  git(dirs.repo, "add", ".");
  git(dirs.repo, "reset", "-q", ".omni");
  git(dirs.repo, "commit", "-q", "-m", "app");
  const noFast = "omni checks gives no fast command: add fast to the [checks] table of .omni.toml";
  assert.equal(reason(), noFast);
  writeFileSync(join(dirs.repo, ".omni.toml"), "[checks]\nfast = \"\"\n");
  git(dirs.repo, "add", ".omni.toml");
  git(dirs.repo, "commit", "-q", "-m", "checks");
  assert.equal(reason(), noFast);
  writeFileSync(join(dirs.repo, ".omni.toml"), "[checks]\nfast = \"make check\"\n");
  git(dirs.repo, "commit", "-q", "-am", "fast");

  const body = step(dirs, run, "setup-check", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "ready", head: sha(dirs, "HEAD"), checks: { fast: "make check", stack_up: "", stack: "", stack_reset: "", stack_down: "", seed: "", lint: "" } });
  assert.match(readFileSync(join(dirs.repo, ".git", "info", "exclude"), "utf8"), /^\.omni\/$/m);
  assert.equal(JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8")).checks.fast, "make check");
});

test("setup-check keeps the checks checks-set gave the run on top of those omni checks gives", (t) => {
  const { dirs, run } = setupRun(t);
  gitInit(dirs);
  writeFileSync(join(dirs.repo, ".gitignore"), ".omni/\n");
  writeFileSync(join(dirs.repo, ".omni.toml"), "[checks]\nfast = \"make check\"\nstack = \"make stack\"\n");
  git(dirs.repo, "add", ".gitignore", ".omni.toml", "README");
  git(dirs.repo, "commit", "-q", "-m", "setup");
  step(dirs, run, "checks-set", { checks: { stack: "make e2e" } });

  const body = step(dirs, run, "setup-check", { key: "US-1" });

  assert.equal(body.outcome, "ready", body.reason);
  assert.deepEqual([body.checks.fast, body.checks.stack], ["make check", "make e2e"]);
});

test("setup-land records the paths git ls-files gives as the task's files, ticks every criterion, a human check as pending, resolves its open findings and moves it to done; a repeat writes nothing twice", (t) => {
  const { dirs, run } = setupRun(t, [setupStory("US-1", { status: "implementing", criteria: ["It starts", { text: "It looks right", human_check: true }], findings: [{ stage: "testing", text: "[attempt 1] no commit", files: [], resolved: false }] })]);
  gitInit(dirs);
  commit(dirs.repo, "README");
  commit(dirs.repo, "main.rs");

  const fields = { opId: "setup-land-1", key: "US-1" };
  const body = step(dirs, run, "setup-land", fields);
  const calls = dirs.state().calls.length;
  const again = step(dirs, run, "setup-land", fields);

  assert.deepEqual(pick(body), { ok: true, key: "US-1", head: sha(dirs, "HEAD"), files: 2 });
  assert.deepEqual(pick(again), pick(body));
  assert.equal(dirs.state().calls.length, calls);
  const s = dirs.story("US-1");
  assert.deepEqual(s.files_changed, ["README", "main.rs"]);
  assert.deepEqual(s.criteria.map((c) => [c.ticked, c.pending === true]), [[true, false], [true, true]]);
  assert.deepEqual([s.findings[0].resolved, s.status], [true, "done"]);
});

test("repo-open creates deliver/<slug> at HEAD and the lane worktree, and gives the checks, base as the branch checked out and setup as the project-level Setup doc of pillar architecture, else null", (t) => {
  const docList = [{ id: "d0", kind: "html", pillar: "architecture", title: "Setup", track_id: "t1" }, { id: "d1", kind: "html", pillar: "spec", title: "Setup" }, { id: "d2", kind: "html", pillar: "architecture", title: "SETUP" }, { id: "d3", kind: "html", pillar: "architecture", title: "setup" }];
  const { dirs, run } = setupRun(t, [setupStory("US-1"), story("US-2")], { docList, checks: { fast: "make check" } });
  dirs.edit((s) => { s.stories[0].status = "done"; });
  gitInit(dirs);
  writeFileSync(join(dirs.repo, ".gitignore"), ".omni/\n");
  git(dirs.repo, "add", ".gitignore");
  git(dirs.repo, "commit", "-q", "-m", "setup");

  const body = step(dirs, run, "repo-open", {});

  assert.deepEqual([body.ok, body.branch, body.tip, body.lane, body.base, body.setup], [true, "deliver/board", sha(dirs, "HEAD"), dirs.lane, "main", "d2"]);
  assert.equal(body.checks.fast, "make check");
  assert.equal(sha(dirs, "refs/heads/deliver/board"), sha(dirs, "HEAD"));
  assert.equal(git(dirs.lane, "rev-parse", "HEAD").trim(), sha(dirs, "HEAD"));
  const info = JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8"));
  assert.deepEqual([info.tip, info.base], [sha(dirs, "HEAD"), "main"]);
  dirs.edit((s) => { s.docList = []; });
  assert.equal(step(dirs, run, "repo-open", {}).setup, null);
});

test("repo-open refuses for good a root that is no repository, and one without a commit", (t) => {
  const { dirs, run } = setupRun(t);

  const none = step(dirs, run, "repo-open", {});
  gitInit(dirs);
  const empty = step(dirs, run, "repo-open", {});

  assert.deepEqual([none.ok, none.retry, none.error], [false, false, `${dirs.repo} is not a git repository`]);
  assert.deepEqual([empty.ok, empty.retry, empty.error], [false, false, `${dirs.repo} has no commit to start the track's branch from`]);
  assert.equal(existsSync(dirs.lane), false);
});

// ---- the board steps ------------------------------------------------------------------

test("list gives, of the other stories, only those the script takes up where they wait, implemented or reviewed and not blocked, as key and status, since outputs stay small, and the keys the board calls pickable", (t) => {
  const dirs = scratch(t, [
    story("US-1", { priority: 1 }),
    story("US-2", { blocked: true }),
    story("US-3", { status: "implemented" }),
    story("US-4", { status: "done" }),
    story("US-5", { status: "cancelled" }),
    story("US-6", { status: "reviewed" }),
    story("US-7", { status: "reviewed", blocked: true }),
  ]);
  const { run } = start(dirs);

  const body = step(dirs, run, "list");

  assert.deepEqual(body.waiting, [{ key: "US-3", status: "implemented" }, { key: "US-6", status: "reviewed" }]);
  assert.deepEqual(body.pickable, ["US-1"]);
  assert.equal(body.stories, undefined);
});

test("list gives the pickable stories with a worktree from an earlier attempt first, then in the board's order: priority, then how many open stories each one unblocks, then number", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { priority: 1 }), story("US-3"), story("US-4"), story("US-5", { blocked_by: ["US-4"] }), story("US-6")]);
  const { run } = start(dirs);
  // US-6 kept the worktree of an attempt that failed; US-1 has a folder that is not a worktree.
  storyWork(dirs, run, "US-6");
  mkdirSync(join(dirs.root, "app-stories", "US-1"));

  const body = step(dirs, run, "list");

  assert.deepEqual(body.pickable, ["US-6", "US-2", "US-4", "US-1", "US-3"]);
});

test("context gives only the facts the script decides by, and no text of the story: the attempt, the status, blocked, clarified, how many criteria, which are test obligations by index, how many findings are open, used no attempt or came before the latest answer, the node IDs of its Covers lines in order, and the fnv1a of each decision's question", (t) => {
  const docs = { "doc-spec": '<p data-omni-id="n1" data-rev="1">SPEC NODE ONE</p>' };
  const dirs = scratch(t, [
    story("US-1", { id: "id-1", status: "done" }),
    story("US-2", {
      id: "id-2",
      status: "implemented",
      blocked: true,
      text: "STORY TEXT: show a badge.\nCovers, in the track's behaviour tree (`omni behaviour read <id> --track \"board\"`):\n- node-9 v2 `shows/red`\n- node-4 v1 `shows`",
      criteria: [{ text: "The badge is red", human_check: false }, { text: "A regression test covers the badge", human_check: false }, { text: "It looks right", human_check: true }],
      files_planned: ["src/badge.rs"],
      blocked_by: ["id-1"],
      decisions: [{ question: "Which red?", choice: "#c00", by: "human" }, { question: "Which red?", choice: "#f00", by: "agent" }, { question: "How big?", choice: "16px", by: "agent" }],
      links: [{ doc_id: "doc-spec", node_id: "n1", label: "spec" }, questionLink("th-1")],
      findings: [
        { stage: "review", text: "[attempt 1] An old one, answered", files: [], resolved: true },
        { stage: "review", text: "[attempt 1] The badge is blue", files: ["src/badge.rs"], resolved: false },
        { stage: "testing", text: "[attempt 2] The count is missing", files: [], resolved: false },
        { stage: "review", text: "[attempt 1] It has no border", files: [], resolved: false },
        { stage: "testing", text: "rebase conflict in README: rebase it", files: ["README"], resolved: false },
        { stage: "testing", text: "an uncounted one, resolved", files: [], resolved: true },
      ],
    }),
  ], [], { docs });
  const { run } = start(dirs);

  const body = step(dirs, run, "context", { key: "US-2" });

  assert.deepEqual(pick(body), {
    ok: true,
    key: "US-2",
    status: "implemented",
    blocked: true,
    attempt: 2,
    clarified: false,
    criteria: 3,
    obligations: [1],
    writeBack: [],
    findings: { open: 3, uncounted: 1, earlier: 1 },
    nodes: ["node-9", "node-4"],
    boards: [],
    questions: [fnv1a("Which red?"), fnv1a("How big?")],
  });
  assert.doesNotMatch(JSON.stringify(body), /NODE|STORY TEXT|badge|#c00|border|README|doc-spec|th-1|shows/);
});

// ---- the design boards ---------------------------------------------------------

test("context gives as boards each link to a board of a design doc, as {doc, board}, each pair once and the first 20 in link order; a link to an html doc or to a design doc without a node is not a board, and a task with no such link has none", (t) => {
  const docList = [{ id: "d1", kind: "design", pillar: "ui", title: "Screens" }, { id: "d2", kind: "html", pillar: "spec", title: "Spec" }, { id: "d3", kind: "design", pillar: "ui", title: "More" }];
  const many = Array.from({ length: 22 }, (_, i) => ({ doc_id: "d3", node_id: `m${i}`, label: "" }));
  const dirs = scratch(t, [
    story("US-1", { links: [{ doc_id: "d2", node_id: "n1", label: "spec" }, { doc_id: "d1", node_id: "b2", label: "" }, questionLink("th-1"), { doc_id: "d1", node_id: "b1", label: "" }, { doc_id: "d1", node_id: "b2", label: "again" }, { doc_id: "d1", label: "" }] }),
    story("US-2", { links: [{ doc_id: "d2", node_id: "n1", label: "spec" }] }),
    story("US-3", { links: many }),
  ], [], { docList });
  const { run } = start(dirs);

  assert.deepEqual(step(dirs, run, "context", { key: "US-1" }).boards, [{ doc: "d1", board: "b2" }, { doc: "d1", board: "b1" }]);
  assert.deepEqual(step(dirs, run, "context", { key: "US-2" }).boards, []);
  assert.deepEqual(step(dirs, run, "context", { key: "US-3" }).boards, many.slice(0, 20).map((l) => ({ doc: "d3", board: l.node_id })));
});

const exportsOf = (dirs) => dirs.state().calls.filter((c) => c.argv[0] === "export").map((c) => c.argv);
const designState = () => ({
  link: { path: "/work/app", matched: "/work/app", workspace_id: "w-1", project_id: "p-1" },
  docList: [{ id: "0190aaaa-d1d1d1d1", kind: "design", pillar: "ui", title: "Rename screens" }],
  boards: [{ doc: "0190aaaa-d1d1d1d1", board: "b1", name: "Rename" }, { doc: "0190aaaa-d1d1d1d1", board: "b2", name: "Name taken" }],
});

test("design-export runs omni export for the linked project and the track into the run's design folder and leaves the files where it puts them: the manifest gives each board's tags file, with its image beside it; a second design-export under a new opId exports nothing again and gives the same body", (t) => {
  const dirs = scratch(t, [], [], designState());
  const { run } = start(dirs);
  const dir = join(dirs.repo, ".omni", "runs", run, "design");

  const body = step(dirs, run, "design-export");
  const again = step(dirs, run, "design-export");

  assert.deepEqual(pick(body), { ok: true, dir, boards: 2 });
  assert.deepEqual(pick(again), pick(body));
  assert.deepEqual(exportsOf(dirs), [["export", "--project", "p-1", "--track", "board", "--out", dir]]);
  const entry = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")).files.find((f) => f.doc_id === "0190aaaa-d1d1d1d1" && f.board_id === "b1");
  assert.equal(entry.path, "ui/rename-screens-d1d1d1d1/rename-b1.tags");
  assert.equal(existsSync(join(dir, entry.path)), true);
  assert.equal(existsSync(join(dir, entry.path.replace(/\.tags$/, ".png"))), true);
});

test("design-export answers ok false and retry false with omni's message, trimmed, when omni link fails or omni export exits non-zero, and names a link without a project_id; only a success is remembered, so the next call exports again", (t) => {
  const dirs = scratch(t, [], [], { ...designState(), link: undefined });
  const { run } = start(dirs);

  const unlinked = step(dirs, run, "design-export");
  dirs.edit((s) => { s.link = { path: "/work/app", workspace_id: "w-1" }; });
  const noProject = step(dirs, run, "design-export");
  dirs.edit((s) => { s.link = designState().link; });
  const failed = step(dirs, run, "design-export", {}, { FAKE_OMNI_FAIL: "export" });
  const worked = step(dirs, run, "design-export");

  assert.deepEqual(pick(unlinked), { ok: false, error: "the design could not be exported: this folder is not linked to a project: run omni link <project name|id> here, or pass --project", retry: false });
  assert.deepEqual(pick(noProject), { ok: false, error: "the design could not be exported: omni link gives no project_id for this folder", retry: false });
  assert.deepEqual(pick(failed), { ok: false, error: "the design could not be exported: export failed: the server could not render the boards", retry: false });
  assert.deepEqual([worked.ok, worked.boards, exportsOf(dirs).length], [true, 2, 2]);
});

test("context gives as test obligations, once clarity has checked the story, only the criteria clarity's decisions name, with the question and choice the script writes; before, a criterion that delivers a test, never one with a bare test or suite in it", (t) => {
  const criteria = [{ text: "The Test connection button shows Connected" }, { text: "A regression test covers the badge" }, { text: "The suite of badges loads" }, { text: "Tests cover the badge count" }];
  const decided = { question: testQuestion("The Test connection button shows Connected"), choice: TEST_OBLIGATION, by: "agent" };
  const dirs = scratch(t, [story("US-1", { criteria }), story("US-2", { criteria, decisions: [decided] })]);
  const { run } = start(dirs);
  mkdirSync(join(dirs.repo, ".omni"), { recursive: true });
  writeFileSync(join(dirs.repo, ".omni", "clarity.json"), JSON.stringify({ "US-2": "0123abcd" }));

  const [unchecked, checked] = ["US-1", "US-2"].map((key) => step(dirs, run, "context", { key }));

  assert.deepEqual([unchecked.clarified, unchecked.obligations], [false, [1, 3]]);
  assert.deepEqual([checked.clarified, checked.obligations], [true, [0]]);
});

test("obligations writes the test obligation decision of each criterion by index, with the criterion's text from the board, which context then names; an index the story has no criterion for is refused for good, and nothing is written; a repeat writes none twice", (t) => {
  const criteria = [{ text: "The badge is red" }, { text: "A regression test covers the badge's \"red\" colour" }];
  const dirs = scratch(t, [story("US-1", { criteria })]);
  const { run } = start(dirs);
  mkdirSync(join(dirs.repo, ".omni"), { recursive: true });
  writeFileSync(join(dirs.repo, ".omni", "clarity.json"), JSON.stringify({ "US-1": "0123abcd" }));

  const past = step(dirs, run, "obligations", { key: "US-1", indexes: [1, 2] });
  const negative = step(dirs, run, "obligations", { key: "US-1", indexes: [-1] });
  const written = step(dirs, run, "obligations", { key: "US-1", indexes: [1, 1] });
  const again = step(dirs, run, "obligations", { key: "US-1", indexes: [1] });

  assert.deepEqual([past.ok, past.retry, negative.ok, negative.retry], [false, false, false, false]);
  assert.equal(past.error, "US-1 has 2 criteria, numbered from 0, so 2 names none of them");
  assert.deepEqual([written.recorded, again.recorded], [1, 0]);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: testQuestion(criteria[1].text), choice: TEST_OBLIGATION, by: "agent" }]);
  assert.deepEqual(step(dirs, run, "context", { key: "US-1" }).obligations, [1]);
});

test("obligations writes one decision for two criteria with the same text, which share its question", (t) => {
  const criteria = [{ text: "A regression test covers the badge" }, { text: "A regression test covers the badge" }];
  const dirs = scratch(t, [story("US-1", { criteria })]);
  const { run } = start(dirs);

  const written = step(dirs, run, "obligations", { key: "US-1", indexes: [0, 1] });

  assert.equal(written.recorded, 1);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: testQuestion(criteria[0].text), choice: TEST_OBLIGATION, by: "agent" }]);
});

test("obligations with kind write-back writes the write-back decision of each criterion by index, which context then names as writeBack and not as a test obligation; another kind is refused for good, and nothing is written", (t) => {
  const criteria = [{ text: "The badge is red" }, { text: "`Operations` and `Tables` say what the landed code does for every operation and table this task touched" }];
  const dirs = scratch(t, [story("US-1", { criteria })]);
  const { run } = start(dirs);
  mkdirSync(join(dirs.repo, ".omni"), { recursive: true });
  writeFileSync(join(dirs.repo, ".omni", "clarity.json"), JSON.stringify({ "US-1": "0123abcd" }));

  const other = step(dirs, run, "obligations", { key: "US-1", indexes: [1], kind: "docs" });
  const before = step(dirs, run, "context", { key: "US-1" });
  const written = step(dirs, run, "obligations", { key: "US-1", indexes: [1], kind: "write-back" });
  const again = step(dirs, run, "obligations", { key: "US-1", indexes: [1], kind: "write-back" });
  const after = step(dirs, run, "context", { key: "US-1" });

  assert.deepEqual([other.ok, other.retry], [false, false]);
  assert.deepEqual([before.writeBack, written.recorded, again.recorded], [[], 1, 0]);
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: writeBackQuestion(criteria[1].text), choice: WRITE_BACK, by: "agent" }]);
  assert.deepEqual([after.obligations, after.writeBack], [[], [1]]);
});

test("context gives as the write-back, for a story clarity has not checked, a criterion that contains `say what the landed code does`", (t) => {
  const criteria = [{ text: "The docs say what the badge does" }, { text: "`Operations` and `Tables` say what the landed code does for every operation and table this task touched" }];
  const dirs = scratch(t, [story("US-1", { criteria })]);
  const { run } = start(dirs);

  assert.deepEqual(step(dirs, run, "context", { key: "US-1" }).writeBack, [1]);
});

test("park leaves a task that failed its third try in the backlog, not blocked, with no holder, its findings open and no thread, and removes its worktree but keeps its branch with the tries' commits; a task that never had them and a repeat say removed too", (t) => {
  const findings = [1, 2, 3].map((n) => ({ stage: "review", text: `[attempt ${n}] Still blue`, files: [], resolved: false }));
  const dirs = scratch(t, [story("US-1", { status: "implemented", findings }), story("US-2", { findings })]);
  const { run } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  const work = git(wt, "rev-parse", "HEAD").trim();
  step(dirs, run, "claim", { key: "US-1", stage: "review" });

  const body = step(dirs, run, "park", { key: "US-1", opId: "park-US-1-1" });
  const again = step(dirs, run, "park", { key: "US-1", opId: "park-US-1-1" });
  const never = step(dirs, run, "park", { key: "US-2", opId: "park-US-2-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", attempt: 3, removed: true });
  assert.deepEqual(pick(again), pick(body));
  assert.deepEqual(pick(never), { ok: true, key: "US-2", attempt: 3, removed: true });
  const parked = dirs.story("US-1");
  assert.deepEqual([parked.status, parked.blocked, parked.holder, parked.findings.map((f) => [f.text, f.resolved])], ["backlog", false, null, findings.map((f) => [f.text, false])]);
  assert.deepEqual([existsSync(wt), sha(dirs, "refs/heads/story/US-1"), git(dirs.repo, "worktree", "list").includes(wt), questions(dirs)], [false, work, false, []]);
  assert.equal(git(dirs.repo, "branch", "--list", "story/US-2"), "");
});

test("the next round of a parked task gets its worktree again on the branch park kept, with the tries' commits, and answers created false", (t) => {
  const findings = [1, 2, 3].map((n) => ({ stage: "review", text: `[attempt ${n}] Still blue`, files: [], resolved: false }));
  const dirs = scratch(t, [story("US-1", { status: "implemented", findings })]);
  const { run } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  const work = git(wt, "rev-parse", "HEAD").trim();
  step(dirs, run, "claim", { key: "US-1", stage: "review" });
  step(dirs, run, "park", { key: "US-1" });
  landOn(dirs, "deliver/board", "landed.rs");

  const body = step(dirs, run, "worktree", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", path: wt, branch: "story/US-1", created: false });
  assert.deepEqual([git(wt, "rev-parse", "HEAD").trim(), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim(), readFileSync(join(wt, "badge.rs"), "utf8")], [work, "story/US-1", "badge.rs\n"]);
});

test("a worktree an older run left registered does not stop the worktree step: the story's folder gone with its registration locked is unlocked and pruned, a registration still there on story/<key> is kept with its work, and a worktree of story/<key> in another folder is moved to the story's folder", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2"), story("US-3")]);
  const { run } = start(dirs);
  // US-1: the folder gone, its registration locked, as a git worktree add that was stopped leaves it.
  const gone = storyWork(dirs, run, "US-1");
  const goneWork = git(gone, "rev-parse", "HEAD").trim();
  git(dirs.repo, "worktree", "lock", gone);
  rmSync(gone, { recursive: true, force: true });
  // US-2: the folder still there, on story/US-2, with what it left uncommitted.
  const kept = storyWork(dirs, run, "US-2");
  writeFileSync(join(kept, "wip.rs"), "wip\n");
  // US-3: story/US-3 checked out in the stories folder of a checkout that was moved.
  const old = join(dirs.root, "old-stories", "US-3");
  git(dirs.repo, "worktree", "add", "-q", "-b", "story/US-3", old, "main");
  const oldWork = commit(old, "moved.rs");

  const bodies = ["US-1", "US-2", "US-3"].map((key) => step(dirs, run, "worktree", { key }));

  assert.deepEqual(bodies.map((b) => [b.ok, b.path, b.created, b.moved]), [[true, gone, false, undefined], [true, kept, false, undefined], [true, join(dirs.root, "app-stories", "US-3"), false, old]]);
  assert.deepEqual([git(gone, "rev-parse", "HEAD").trim(), git(gone, "rev-parse", "--abbrev-ref", "HEAD").trim()], [goneWork, "story/US-1"]);
  assert.equal(readFileSync(join(kept, "wip.rs"), "utf8"), "wip\n");
  assert.deepEqual([git(bodies[2].path, "rev-parse", "HEAD").trim(), existsSync(old)], [oldWork, false]);
});

test("exhaust is no longer a step: the helper refuses it", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);

  const body = helperRun(dirs, stepArgv(dirs, run, "exhaust", { opId: "exhaust-US-1-1", key: "US-1" }));

  assert.equal(body.ok, false);
  assert.match(body.error, /^no step exhaust/);
});

test("a story list past 1 MB is read whole", (t) => {
  const dirs = scratch(t, [story("US-1", { text: "x".repeat(2 * 1024 * 1024) })]);
  const { run } = start(dirs);

  const body = step(dirs, run, "context", { key: "US-1" });

  assert.equal(body.key, "US-1");
});

test("claim, move, block, unblock and release write the story as this run and give back its status; a claim the board refuses is ok: false with the board's reason", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2", { status: "implemented" })]);
  const { run } = start(dirs);
  const state = (body) => [body.ok, body.status, body.blocked, body.holder];

  assert.deepEqual(state(step(dirs, run, "claim", { key: "US-1", stage: "implementing" })), [true, "implementing", false, run]);
  assert.deepEqual(state(step(dirs, run, "move", { key: "US-1", to: "implemented" })), [true, "implemented", false, null]);
  assert.deepEqual(state(step(dirs, run, "claim", { key: "US-1", stage: "review" })), [true, "review", false, run]);
  assert.deepEqual(state(step(dirs, run, "block", { key: "US-1" })), [true, "implemented", true, null]);
  assert.deepEqual(state(step(dirs, run, "unblock", { key: "US-1" })), [true, "implemented", false, null]);
  assert.deepEqual(state(step(dirs, run, "claim", { key: "US-1", stage: "review" })), [true, "review", false, run]);
  assert.deepEqual(state(step(dirs, run, "release", { key: "US-1" })), [true, "implemented", false, null]);
  const refused = step(dirs, run, "claim", { key: "US-2", stage: "testing" });

  assert.equal(refused.ok, false);
  assert.match(refused.error, /^not_waiting: story US-2 is implemented/);
  const writes = dirs.state().calls.filter((c) => ["claim", "move", "block", "unblock"].includes(c.argv[1]));
  assert.deepEqual([...new Set(writes.map((c) => c.argv[c.argv.indexOf("--run") + 1]))], [run]);
});

test("finding numbers the findings of a failed attempt one past the attempts the open findings show, gives a failure that uses no attempt no number, and refuses an attempt that counts without a finding", (t) => {
  const earlier = [{ stage: "review", text: "[attempt 1] The badge is missing", files: [], resolved: false }, { stage: "review", text: "[attempt 4] Answered long ago", files: [], resolved: true }];
  const dirs = scratch(t, [story("US-1", { findings: earlier })]);
  const { run } = start(dirs);

  const counted = step(dirs, run, "finding", { key: "US-1", stage: "review", findings: [{ text: "The badge is blue", files: ["src/badge.rs"] }, { text: "It has no border" }], counts: true });
  const uncounted = step(dirs, run, "finding", { key: "US-1", stage: "testing", findings: [{ text: "rebase conflict in README", files: ["README"] }], counts: false });
  const empty = step(dirs, run, "finding", { key: "US-1", stage: "review", findings: [] });

  assert.deepEqual([counted.attempt, uncounted.attempt], [2, 2]);
  assert.deepEqual(dirs.story("US-1").findings.slice(2), [
    { stage: "review", text: "[attempt 2] The badge is blue", files: ["src/badge.rs"], resolved: false },
    { stage: "review", text: "[attempt 2] It has no border", files: [], resolved: false },
    { stage: "testing", text: "rebase conflict in README", files: ["README"], resolved: false },
  ]);
  assert.equal(empty.ok, false);
  assert.equal(dirs.story("US-1").findings.length, 5);
});

test("a finding's text loses any attempt number it brings: an uncounted one can never count as an attempt, and a counted one gets only its own", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);

  step(dirs, run, "finding", { key: "US-1", stage: "testing", findings: [{ text: "[attempt 3] rebase conflict in README" }], counts: false });
  const counted = step(dirs, run, "finding", { key: "US-1", stage: "review", findings: [{ text: "[attempt 9] [attempt 8] The badge is blue" }] });

  assert.deepEqual(dirs.story("US-1").findings.map((f) => f.text), ["rebase conflict in README", "[attempt 1] The badge is blue"]);
  assert.equal(counted.attempt, 1);
});

test("files records a path that is not ASCII as it is, not quoted, and gives how many files, not their paths", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = step(dirs, run, "worktree", { key: "US-1" }).path;
  mkdirSync(join(wt, "docs"));
  commit(wt, "docs/översikt.md");

  const body = step(dirs, run, "files", { key: "US-1" });

  assert.equal(body.files, 1);
  assert.deepEqual(dirs.story("US-1").files_changed, ["docs/översikt.md"]);
});

test("files sets the story's files_changed to what its branch changed since it left deliver/<slug>, not what landed there since", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = step(dirs, run, "worktree", { key: "US-1" }).path;
  commit(wt, "board.rs");
  landOn(dirs, "deliver/board", "landed.rs");

  const body = step(dirs, run, "files", { key: "US-1" });

  assert.equal(body.files, 1);
  assert.deepEqual(dirs.story("US-1").files_changed, ["board.rs"]);
});

test("thread-open creates a thread on the track with its body posted from a file in the run's folder that is gone after; given a key, it links the thread from the story, keeping its links, and blocks it", (t) => {
  const dirs = scratch(t, [story("US-1", { links: [{ doc_id: "doc-spec", node_id: "n1", label: "spec" }] })]);
  const { run } = start(dirs);
  step(dirs, run, "claim", { key: "US-1", stage: "implementing" });

  const plain = step(dirs, run, "thread-open", { title: "Run question", body: "Plain\n" });
  const linked = step(dirs, run, "thread-open", { title: "US-1: Which colour is the badge?", body: "Options:\n1. Paint it red\n2. Paint it blue\n", key: "US-1" });

  assert.deepEqual(questions(dirs).map((th) => [th.id, th.title, th.track, th.posts]), [
    [plain.thread, "Run question", "board", [{ summary: "Run question", body: "Plain\n" }]],
    [linked.thread, "US-1: Which colour is the badge?", "board", [{ summary: "US-1: Which colour is the badge?", body: "Options:\n1. Paint it red\n2. Paint it blue\n" }]],
  ]);
  for (const c of dirs.state().calls.filter((c) => c.argv[0] === "post")) {
    const file = c.argv[c.argv.indexOf("--body-file") + 1];
    assert.deepEqual([dirname(file), existsSync(file)], [join(dirs.repo, ".omni", "runs", run), false]);
  }
  assert.deepEqual(dirs.story("US-1").links, [{ doc_id: "doc-spec", node_id: "n1", label: "spec" }, questionLink(linked.thread)]);
  assert.deepEqual([dirs.story("US-1").status, dirs.story("US-1").blocked, dirs.story("US-1").holder], ["backlog", true, null]);
  assert.equal(linked.key, "US-1");
});

// ---- question-ask ---------------------------------------------------------------------

// The choice of the decision a question on the tree leaves on its task.
const askedOn = (question, node) => `Asked on the behaviour tree: question ${question} on node ${node}. The task waits for the answer.`;
// The asks sent to the tree, as their arguments after `behaviour ask`, without the track every call names.
const asks = (dirs) => dirs.state().calls.filter((c) => c.argv[0] === "behaviour" && c.argv[1] === "ask").map((c) => c.argv.slice(2).filter((a, i, all) => a !== "--track" && all[i - 1] !== "--track"));
const covers = (...lines) => `Show a badge.\nCovers, in the track's behaviour tree (\`omni behaviour read <id> --track "board"\`):\n${lines.map((l) => `${l}\n`).join("")}`;

test("question-ask asks on the payload's node with the options numbered and who asks, and the recommendation; the task gets the question with the Asked wording as the agent's decision, and with block true it is blocked with no holder", (t) => {
  const dirs = scratch(t, [story("US-1")], [], { behaviour: { nodes: [{ id: "root", path: "" }, { id: "n1", path: "a" }], questions: [] } });
  const { run } = start(dirs);
  dirs.edit((s) => Object.assign(s.stories[0], { status: "implementing", holder: { run, stage: "implementing" } }));

  const body = step(dirs, run, "question-ask", { key: "US-1", node: "n1", question: "Which red?", recommendation: "#c00", options: ["#c00", "#f00"], asker: "the implementer", block: true });

  const [q] = dirs.state().behaviour.questions;
  assert.deepEqual(asks(dirs), [["n1", "Which red? Options: 1. #c00 2. #f00 (Asked by the build of US-1, the implementer.)", "--recommend", "#c00"]]);
  assert.deepEqual(pick(body), { ok: true, key: "US-1", question: q.id, node: "n1" });
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: askedOn(q.id, "n1"), by: "agent" }]);
  assert.deepEqual([dirs.story("US-1").blocked, dirs.story("US-1").holder], [true, null]);
});

test("question-ask asks on the task's first Covers node when the tree lacks the payload's node, and on . when it lacks that one too, naming the node by its ID; without options or a recommendation the question has no Options part and no --recommend; with block false the task keeps its status and flag", (t) => {
  const dirs = scratch(t, [
    story("US-1", { status: "implemented", text: covers("- n2 v1 `b`", "- n3 v2 `c`") }),
    story("US-2", { status: "implemented", text: covers("- gone-too v1 `x`", "- n2 v1 `b`") }),
    story("US-3", { status: "implemented", text: "Show a badge." }),
  ], [], { behaviour: { nodes: [{ id: "root", path: "" }, { id: "n2", path: "b" }, { id: "n3", path: "c" }], questions: [] } });
  const { run } = start(dirs);
  const ask = (key) => step(dirs, run, "question-ask", { key, node: "gone", question: "How big?", recommendation: "", options: [], asker: "the reviewer", block: false });

  const bodies = ["US-1", "US-2", "US-3"].map(ask);

  const ids = dirs.state().behaviour.questions.map((q) => q.id);
  assert.deepEqual(asks(dirs), [
    ["n2", "How big? (Asked by the build of US-1, the reviewer.)"],
    [".", "How big? (Asked by the build of US-2, the reviewer.)"],
    [".", "How big? (Asked by the build of US-3, the reviewer.)"],
  ]);
  assert.deepEqual(bodies.map(pick), [
    { ok: true, key: "US-1", question: ids[0], node: "n2" },
    { ok: true, key: "US-2", question: ids[1], node: "root" },
    { ok: true, key: "US-3", question: ids[2], node: "root" },
  ]);
  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => dirs.story(key).decisions), [
    [{ question: "How big?", choice: askedOn(ids[0], "n2"), by: "agent" }],
    [{ question: "How big?", choice: askedOn(ids[1], "root"), by: "agent" }],
    [{ question: "How big?", choice: askedOn(ids[2], "root"), by: "agent" }],
  ]);
  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => [dirs.story(key).status, dirs.story(key).blocked]), [["implemented", false], ["implemented", false], ["implemented", false]]);
});

test("question-ask fails naming the last read's error when the tree has none of the payload's node, the first Covers node and .: nothing is asked, no decision is recorded and the task's status stays", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "implemented", text: covers("- gone-too v1 `x`") })], [], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [] } });
  const { run } = start(dirs);

  const body = step(dirs, run, "question-ask", { key: "US-1", node: "gone", question: "Which red?", recommendation: "#c00", options: [], asker: "the implementer", block: true });

  assert.equal(body.ok, false);
  assert.match(body.error, /not_found: no node \. in this track/);
  assert.deepEqual([asks(dirs), dirs.state().behaviour.questions], [[], []]);
  assert.deepEqual([dirs.story("US-1").decisions, dirs.story("US-1").status, dirs.story("US-1").blocked], [[], "implemented", false]);
});

test("a question-ask cut off after its ask is carried on by its repeat without asking again: the tree holds one question, and the task one decision naming it", async (t) => {
  const dirs = scratch(t, [story("US-1")], [], { behaviour: { nodes: [{ id: "root", path: "" }, { id: "n1", path: "a" }], questions: [] } });
  const { run } = start(dirs);
  const obj = { opId: "qa-1", key: "US-1", node: "n1", question: "Which red?", recommendation: "#c00", options: ["#c00", "#f00"], asker: "the implementer", block: true };

  await cutOff(t, dirs, run, "question-ask", obj, () => dirs.state().behaviour.questions.length > 0, { FAKE_OMNI_HANG_AFTER: "behaviour ask" });
  const again = step(dirs, run, "question-ask", obj);

  const questions = dirs.state().behaviour.questions;
  assert.equal(questions.length, 1);
  assert.equal(asks(dirs).length, 1);
  assert.deepEqual(pick(again), { ok: true, key: "US-1", question: questions[0].id, node: "n1" });
  assert.deepEqual(dirs.story("US-1").decisions, [{ question: "Which red?", choice: askedOn(questions[0].id, "n1"), by: "agent" }]);
  assert.equal(dirs.story("US-1").blocked, true);
});

// ---- retry-pass -----------------------------------------------------------------------

test("retry-pass resolves every open finding of each task in the backlog, not blocked, with an open finding marked [attempt 3], and gives their keys; a blocked task, one out of the backlog, one short of 3 tries and one whose [attempt 3] is resolved keep theirs; a repeat gives the same keys", (t) => {
  const tries = (n, resolved = false) => ({ stage: "review", text: `[attempt ${n}] Still blue`, files: [], resolved });
  const conflict = { stage: "testing", text: "rebase conflict in README", files: ["README"], resolved: false };
  const parked = [tries(1, true), tries(1), tries(2), tries(3), conflict];
  const dirs = scratch(t, [
    story("US-1", { findings: parked }),
    story("US-2", { blocked: true, findings: parked }),
    story("US-3", { status: "implemented", findings: parked }),
    story("US-4", { findings: [tries(1), tries(2)] }),
    story("US-5", { findings: [tries(3, true), tries(1)] }),
    story("US-6", { findings: [tries(1), tries(2), tries(3)] }),
  ]);
  const { run } = start(dirs);

  const body = step(dirs, run, "retry-pass", { opId: "retry-pass-1", tries: 3 });
  const again = step(dirs, run, "retry-pass", { opId: "retry-pass-1", tries: 3 });

  assert.deepEqual(body.retried, ["US-1", "US-6"]);
  assert.deepEqual(pick(again), pick(body));
  const resolved = (key) => dirs.story(key).findings.map((f) => f.resolved);
  assert.deepEqual(["US-1", "US-2", "US-3", "US-4", "US-5", "US-6"].map(resolved), [
    [true, true, true, true, true],
    [true, false, false, false, false],
    [true, false, false, false, false],
    [false, false],
    [true, false],
    [true, true, true],
  ]);
  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => [dirs.story(key).status, dirs.story(key).blocked]), [["backlog", false], ["backlog", true], ["implemented", false]]);
  assert.equal(step(dirs, run, "context", { key: "US-1" }).attempt, 0);
});

// ---- unblock-pass ---------------------------------------------------------------------

test("unblock-pass records a concluded thread's conclusion as a human decision with the thread's question, unblocks the story, and gives its key", (t) => {
  const dirs = scratch(t, [story("US-5", { blocked: true, links: [questionLink("th-1")] })], [thread("th-1", "US-5: Which colour is the badge?", "Use option A")]);
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual(body.unblocked, ["US-5"]);
  assert.equal(dirs.story("US-5").blocked, false);
  assert.deepEqual(dirs.story("US-5").decisions, [{ question: "US-5: Which colour is the badge?", choice: "Use option A", by: "human" }]);
  assert.deepEqual(dirs.story("US-5").links, [questionLink("th-1")]);
});

test("unblock-pass keeps a story blocked, with no decision, while one of its threads has no conclusion", (t) => {
  const dirs = scratch(t, [story("US-5", { blocked: true, links: [questionLink("th-1"), questionLink("th-2")] })], [thread("th-1", "US-5: Which colour is the badge?", "Use option A"), thread("th-2", "US-5: Which size is the badge?")]);
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual(body.unblocked, []);
  assert.equal(dirs.story("US-5").blocked, true);
  assert.deepEqual(dirs.story("US-5").decisions, []);
});

test("unblock-pass keeps a story whose thread cannot be read blocked, says so in its log, and goes on with the next story", (t) => {
  const dirs = scratch(t, [story("US-1", { blocked: true, links: [questionLink("th-gone")] }), story("US-2", { blocked: true, links: [questionLink("th-2")] })], [thread("th-2", "US-2: Which red?", "#c00")]);
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual([body.ok, body.unblocked, body.log], [true, ["US-2"], ["US-1 stays blocked: the thread th-gone could not be read: not_found: no thread th-gone in this project"]]);
  assert.deepEqual([dirs.story("US-1").blocked, dirs.story("US-2").blocked], [true, false]);
});

test("unblock-pass logs the first 20 stories it keeps blocked on threads it cannot read, and counts the rest, since outputs stay small", (t) => {
  const keys = Array.from({ length: 22 }, (_, i) => `US-${i + 1}`);
  const dirs = scratch(t, keys.map((key) => story(key, { blocked: true, links: [questionLink(`th-${key}`)] })));
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual(body.log, [
    ...keys.slice(0, 20).map((key) => `${key} stays blocked: the thread th-${key} could not be read: not_found: no thread th-${key} in this project`),
    "and 2 more stories stay blocked on threads that could not be read",
  ]);
});

test("unblock-pass records only the conclusions that are not human decisions yet", (t) => {
  const earlier = { question: "US-5: Which colour is the badge?", choice: "Use option A", by: "human" };
  const dirs = scratch(t, [story("US-5", { blocked: true, decisions: [earlier], links: [questionLink("th-1"), questionLink("th-2")] })], [thread("th-1", "US-5: Which colour is the badge?", "Use option A"), thread("th-2", "US-5: Which size is the badge?", "Use option B")]);
  const { run } = start(dirs);

  step(dirs, run, "unblock-pass");

  assert.deepEqual(dirs.story("US-5").decisions, [earlier, { question: "US-5: Which size is the badge?", choice: "Use option B", by: "human" }]);
  assert.equal(dirs.story("US-5").blocked, false);
});

test("an answer restarts the attempt budget: unblock-pass resolves the story's open findings, context counts no attempt, and the next three failed attempts are 1, 2 and 3", (t) => {
  const findings = [1, 2, 3].map((n) => ({ stage: "review", text: `[attempt ${n}] Still blue`, files: [], resolved: false }));
  const dirs = scratch(t, [story("US-1", { blocked: true, findings, links: [questionLink("th-1")] })], [thread("th-1", "US-1: still failing after 3 attempts", "Red is #c00; try again")]);
  const { run } = start(dirs);

  step(dirs, run, "unblock-pass");
  const context = step(dirs, run, "context", { key: "US-1" });
  const attempts = [1, 2, 3].map(() => step(dirs, run, "finding", { key: "US-1", stage: "review", findings: [{ text: "Still not red" }] }).attempt);

  assert.deepEqual([context.attempt, context.findings], [0, { open: 0, uncounted: 0, earlier: 3 }]);
  assert.deepEqual(attempts, [1, 2, 3]);
  assert.deepEqual(dirs.story("US-1").findings.map((f) => [f.text, f.resolved]), [
    ["[attempt 1] Still blue", true],
    ["[attempt 2] Still blue", true],
    ["[attempt 3] Still blue", true],
    ["[attempt 1] Still not red", false],
    ["[attempt 2] Still not red", false],
    ["[attempt 3] Still not red", false],
  ]);
});

// A question on the tree as `omni behaviour question --json` shows it: open, or answered with `answer` by `by`.
const treeQuestion = (id, answer = null, by = "human") => ({
  id,
  node_id: "n1",
  node_path: "a",
  question: "asked text",
  recommendation: null,
  state: answer === null ? "open" : "answered",
  answered_by: answer === null ? null : by,
  asked_by: { kind: "agent", run: null, role: null },
  answer: answer === null ? null : { answer, given_by: by, author: "someone", at: "2026-11-01T00:00:00Z" },
});
// The decision question-ask leaves on a task for the question `id`.
const asked = (question, id) => ({ question, choice: askedOn(id, "n1"), by: "agent" });

test("unblock-pass records an answered tree question as a decision with the asked question and the answer's text, by human or agent as the answer was given, resolves the task's open findings and unblocks it", (t) => {
  const findings = [{ stage: "review", text: "[attempt 1] Still blue", files: [], resolved: false }];
  const dirs = scratch(t, [
    story("US-1", { blocked: true, findings, decisions: [asked("Which red?", "q-1")] }),
    story("US-2", { blocked: true, decisions: [asked("How big?", "q-2")] }),
  ], [], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [treeQuestion("q-1", "#c00", "human"), treeQuestion("q-2", "Large", "agent")] } });
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual([body.unblocked, body.log], [["US-1", "US-2"], []]);
  assert.deepEqual(dirs.story("US-1").decisions, [asked("Which red?", "q-1"), { question: "Which red?", choice: "#c00", by: "human" }]);
  assert.deepEqual(dirs.story("US-2").decisions, [asked("How big?", "q-2"), { question: "How big?", choice: "Large", by: "agent" }]);
  assert.deepEqual(dirs.story("US-1").findings.map((f) => f.resolved), [true]);
  assert.deepEqual([dirs.story("US-1").blocked, dirs.story("US-2").blocked], [false, false]);
});

test("unblock-pass keeps a task with one of its two asked questions open blocked, records neither answer, and logs the open question", (t) => {
  const dirs = scratch(t, [story("US-1", { blocked: true, decisions: [asked("Which red?", "q-1"), asked("How big?", "q-2")] })], [], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [treeQuestion("q-1", "#c00"), treeQuestion("q-2")] } });
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual([body.unblocked, body.log], [[], ["US-1 stays blocked: the question q-2 is open"]]);
  assert.deepEqual(dirs.story("US-1").decisions, [asked("Which red?", "q-1"), asked("How big?", "q-2")]);
  assert.equal(dirs.story("US-1").blocked, true);
});

test("unblock-pass keeps a task whose asked question cannot be read blocked, records not even its answered one, logs why, and goes on with the next task", (t) => {
  const dirs = scratch(t, [
    story("US-1", { blocked: true, decisions: [asked("Which red?", "q-1"), asked("How big?", "q-gone")] }),
    story("US-2", { blocked: true, decisions: [asked("Which font?", "q-2")] }),
  ], [], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [treeQuestion("q-1", "#c00"), treeQuestion("q-2", "Inter")] } });
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual([body.ok, body.unblocked, body.log], [true, ["US-2"], ["US-1 stays blocked: the question q-gone could not be read: not_found: no question q-gone in this track"]]);
  assert.deepEqual(dirs.story("US-1").decisions, [asked("Which red?", "q-1"), asked("How big?", "q-gone")]);
  assert.deepEqual([dirs.story("US-1").blocked, dirs.story("US-2").blocked], [true, false]);
});

test("unblock-pass unblocks a task with a linked thread and an asked question only once the thread is concluded and the question answered", (t) => {
  const dirs = scratch(t, [
    story("US-1", { blocked: true, links: [questionLink("th-1")], decisions: [asked("Which red?", "q-1")] }),
    story("US-2", { blocked: true, links: [questionLink("th-2")], decisions: [asked("Which red?", "q-2")] }),
    story("US-3", { blocked: true, links: [questionLink("th-3")], decisions: [asked("Which red?", "q-3")] }),
  ], [
    thread("th-1", "US-1: Which size?"),
    thread("th-2", "US-2: Which size?", "Large"),
    thread("th-3", "US-3: Which size?", "Small"),
  ], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [treeQuestion("q-1", "#c00"), treeQuestion("q-2"), treeQuestion("q-3", "#f00")] } });
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual(body.unblocked, ["US-3"]);
  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => dirs.story(key).blocked), [true, true, false]);
  assert.deepEqual(["US-1", "US-2"].map((key) => dirs.story(key).decisions.length), [1, 1]);
  assert.deepEqual(dirs.story("US-3").decisions, [
    asked("Which red?", "q-3"),
    { question: "US-3: Which size?", choice: "Small", by: "human" },
    { question: "Which red?", choice: "#f00", by: "human" },
  ]);
});

test("unblock-pass does not record again an answer that is already a decision of the task", (t) => {
  const earlier = { question: "Which red?", choice: "#c00", by: "human" };
  const dirs = scratch(t, [story("US-1", { blocked: true, decisions: [asked("Which red?", "q-1"), earlier] })], [], { behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [treeQuestion("q-1", "#c00")] } });
  const { run } = start(dirs);

  const body = step(dirs, run, "unblock-pass");

  assert.deepEqual(body.unblocked, ["US-1"]);
  assert.deepEqual(dirs.story("US-1").decisions, [asked("Which red?", "q-1"), earlier]);
});

// ---- worktrees and waits ------------------------------------------------------------

test("a new story worktree is cut from the tip of deliver/<slug>, not the checkout's HEAD, on the branch story/<key>", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const landed = landOn(dirs, "deliver/board", "landed.rs");
  const { run } = start(dirs);

  const body = step(dirs, run, "worktree", { key: "US-1" });

  const wt = join(dirs.root, "app-stories", "US-1");
  assert.deepEqual(pick(body), { ok: true, key: "US-1", path: wt, branch: "story/US-1", created: true });
  assert.deepEqual([git(wt, "rev-parse", "HEAD").trim(), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim()], [landed, "story/US-1"]);
});

test("an existing story worktree is kept, with its commits and what it left uncommitted", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = step(dirs, run, "worktree", { key: "US-1" }).path;
  const head = commit(wt, "half.rs");
  writeFileSync(join(wt, "wip.rs"), "wip\n");
  landOn(dirs, "deliver/board", "landed.rs");

  const body = step(dirs, run, "worktree", { key: "US-1" });

  assert.equal(body.created, false);
  assert.equal(git(wt, "rev-parse", "HEAD").trim(), head);
  assert.equal(readFileSync(join(wt, "wip.rs"), "utf8"), "wip\n");
});

test("worktree keeps an existing folder only when it is a worktree of the checkout: a plain folder, or a worktree on another branch with no story/<key> to go back to, is an error, and stays as it is", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const plain = join(dirs.root, "app-stories", "US-1");
  mkdirSync(plain);
  writeFileSync(join(plain, "notes"), "mine\n");
  const other = join(dirs.root, "app-stories", "US-2");
  git(dirs.repo, "worktree", "add", "-q", "-b", "elsewhere", other);

  const bodies = [step(dirs, run, "worktree", { key: "US-1" }), step(dirs, run, "worktree", { key: "US-2" })];

  assert.deepEqual(bodies.map((b) => [b.ok, b.error]), [
    [false, `${plain} is not a worktree of ${dirs.repo} on story/US-1; move it away`],
    [false, `${other} is not a worktree of ${dirs.repo} on story/US-2; move it away`],
  ]);
  assert.equal(readFileSync(join(plain, "notes"), "utf8"), "mine\n");
  assert.equal(git(other, "rev-parse", "--abbrev-ref", "HEAD").trim(), "elsewhere");
});

test("a worktree step that finds story/<key> without its worktree makes the worktree again on that branch, so its commits stay, and answers created false: the story has earlier work", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = step(dirs, run, "worktree", { key: "US-1" }).path;
  const work = commit(wt, "half.rs");
  rmSync(wt, { recursive: true, force: true });

  const body = step(dirs, run, "worktree", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", path: wt, branch: "story/US-1", created: false });
  assert.deepEqual([git(wt, "rev-parse", "HEAD").trim(), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim(), readFileSync(join(wt, "half.rs"), "utf8")], [work, "story/US-1", "half.rs\n"]);
});

test("a worktree an implementer left clean, with another branch or a detached HEAD checked out, goes back on story/<key>: the body names what it had and its commits not on story/<key>, oldest first, for a cherry-pick, and those commits stay where they are", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const side = storyWork(dirs, run, "US-1");
  const onStory = sha(dirs, "refs/heads/story/US-1");
  git(side, "checkout", "-q", "-b", "side");
  const first = commit(side, "first.rs");
  const second = commit(side, "second.rs");
  const loose = storyWork(dirs, run, "US-2");
  git(loose, "checkout", "-q", "--detach");
  const detached = commit(loose, "loose.rs");

  const named = step(dirs, run, "worktree", { key: "US-1" });
  const headless = step(dirs, run, "worktree", { key: "US-2" });

  const one = (rev, file) => `${rev.slice(0, 7)} feat: ${file}`;
  assert.deepEqual(pick(named), { ok: true, key: "US-1", path: side, branch: "story/US-1", created: false, head: "side", commits: [one(first, "first.rs"), one(second, "second.rs")], back: true, reason: `${side} had the branch side checked out, not story/US-1, which is what lands: the workflow checked story/US-1 out again. Bring over its 2 commits not on story/US-1 with git cherry-pick, oldest first: ${one(first, "first.rs")}; ${one(second, "second.rs")}.` });
  assert.deepEqual(pick(headless), { ok: true, key: "US-2", path: loose, branch: "story/US-2", created: false, head: null, commits: [one(detached, "loose.rs")], back: true, reason: `${loose} had a detached HEAD at ${detached.slice(0, 7)} checked out, not story/US-2, which is what lands: the workflow checked story/US-2 out again. Bring over its 1 commit not on story/US-2 with git cherry-pick, oldest first: ${one(detached, "loose.rs")}.` });
  assert.deepEqual([git(side, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(side, "rev-parse", "HEAD").trim(), git(side, "status", "--porcelain"), sha(dirs, "refs/heads/side")], ["story/US-1", onStory, "", second]);
  assert.deepEqual([git(loose, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(loose, "cat-file", "-t", detached).trim()], ["story/US-2", "commit"]);
});

test("a worktree an implementer left with another branch or a detached HEAD checked out and work in progress stays as it is, back false, and the body says what to do first: commit or stash uncommitted changes, finish or abort a rebase in progress, remove an index.lock", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2"), story("US-3")]);
  const { run } = start(dirs);
  const changed = storyWork(dirs, run, "US-1");
  git(changed, "checkout", "-q", "-b", "side");
  const onSide = commit(changed, "side.rs");
  writeFileSync(join(changed, "README"), "half done\n");
  // US-2's implementer stopped in a rebase of its own, on a conflict, on a detached HEAD.
  const stuck = step(dirs, run, "worktree", { key: "US-2" }).path;
  writeFileSync(join(stuck, "README"), "the story's README\n");
  git(stuck, "commit", "-q", "-am", "feat: README");
  landOn(dirs, "deliver/board", "README");
  assert.throws(() => git(stuck, "rebase", "deliver/board"));
  const rebasing = git(stuck, "rev-parse", "HEAD").trim();
  const locked = storyWork(dirs, run, "US-3");
  git(locked, "checkout", "-q", "-b", "other");
  const lock = join(dirs.repo, ".git", "worktrees", "US-3", "index.lock");
  writeFileSync(lock, "");

  const [left, mid, stopped] = ["US-1", "US-2", "US-3"].map((key) => step(dirs, run, "worktree", { key }));

  const one = `${onSide.slice(0, 7)} feat: side.rs`;
  assert.deepEqual(pick(left), { ok: true, key: "US-1", path: changed, branch: "story/US-1", created: false, head: "side", commits: [one], back: false, reason: `${changed} has the branch side checked out, not story/US-1, which is what lands, with uncommitted changes in 1 file (README), so the workflow left it as it is: commit or stash the changes, check story/US-1 out, bring over the 1 commit not on story/US-1 with git cherry-pick, oldest first (${one}), and commit the story's work there.` });
  assert.deepEqual(pick(mid), { ok: true, key: "US-2", path: stuck, branch: "story/US-2", created: false, head: null, commits: [], back: false, reason: `${stuck} has a detached HEAD at ${rebasing.slice(0, 7)} checked out, not story/US-2, which is what lands, with a rebase of story/US-2 in progress, so the workflow left it as it is: finish the rebase or abort it, check story/US-2 out, and commit the story's work there.` });
  assert.deepEqual(pick(stopped), { ok: true, key: "US-3", path: locked, branch: "story/US-3", created: false, head: "other", commits: [], back: false, reason: `${locked} has the branch other checked out, not story/US-3, which is what lands, with ${lock}, which a git command that was stopped left, so the workflow left it as it is: remove the index.lock once no git command runs there, check story/US-3 out, and commit the story's work there.` });
  assert.deepEqual([git(changed, "rev-parse", "--abbrev-ref", "HEAD").trim(), readFileSync(join(changed, "README"), "utf8"), existsSync(join(dirs.repo, ".git", "worktrees", "US-2", "rebase-merge")), existsSync(lock)], ["side", "half done\n", true, true]);
});

test("a worktree step cut off while it put a worktree back on story/<key> is carried on by its repeat, which answers as the first try found it: the branch it had, and its commits to cherry-pick", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  git(wt, "checkout", "-q", "-b", "side");
  const work = commit(wt, "side.rs");
  // The switch back runs post-checkout once story/US-1 is checked out.
  const held = hook(dirs, "post-checkout", "sleep 30");

  await cutOff(t, dirs, run, "worktree", { opId: "wt-back", key: "US-1" }, () => git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim() === "story/US-1");
  rmSync(held);
  const again = step(dirs, run, "worktree", { opId: "wt-back", key: "US-1" });

  assert.deepEqual([again.ok, again.created, again.head, again.commits, again.back], [true, false, "side", [`${work.slice(0, 7)} feat: side.rs`], true]);
  assert.match(again.reason, /^\S+ had the branch side checked out, not story\/US-1, which is what lands: the workflow checked story\/US-1 out again\. Bring over its 1 commit not on story\/US-1 with git cherry-pick/);
  assert.deepEqual([git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(wt, "status", "--porcelain")], ["story/US-1", ""]);
});

test("context says whether the clarity cache has a hash of the story, as clarified; a story version the old runner kept there is not one, since that runner recorded no test obligation", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2"), story("US-3")]);
  const { run } = start(dirs);
  writeFileSync(join(dirs.repo, ".omni", "clarity.json"), JSON.stringify({ "US-3": 7 }));

  step(dirs, run, "clarity-record", { key: "US-1" });

  assert.deepEqual(["US-1", "US-2", "US-3"].map((key) => step(dirs, run, "context", { key }).clarified), [true, false, false]);
});

test("rework moves a story sent back to the backlog and claims it for implementing, in one call; a rework cut off after its move is carried on by its repeat, which only claims", async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  dirs.edit((s) => {
    for (const held of s.stories) Object.assign(held, { status: "review", holder: { run, stage: "review" } });
  });

  const body = step(dirs, run, "rework", { key: "US-1" });
  await cutOff(t, dirs, run, "rework", { opId: "rework-cut", key: "US-2" }, () => dirs.story("US-2").status === "backlog", { FAKE_OMNI_HANG_AFTER: "story move US-2" });
  const again = step(dirs, run, "rework", { opId: "rework-cut", key: "US-2" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", status: "implementing", blocked: false, holder: run });
  assert.deepEqual([again.ok, again.status, again.holder], [true, "implementing", run]);
  assert.deepEqual(dirs.writes(), ["move US-1", "claim US-1", "move US-2", "claim US-2"]);
});

test("sleep waits the seconds it is given", (t) => {
  const dirs = scratch(t);
  const { run } = start(dirs);
  const before = Date.now();

  const body = step(dirs, run, "sleep", { seconds: 1 });

  assert.equal(body.seconds, 1);
  assert.ok(Date.now() - before >= 1000);
});

// ---- the clarity cache ------------------------------------------------------------------

test("clarity-pending lists the backlog stories that are not blocked and have no check recorded; once clarity-record records one it is not pending, in a later run too", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2"), story("US-3", { blocked: true }), story("US-4", { status: "implemented" })]);
  const { run } = start(dirs);

  const before = step(dirs, run, "clarity-pending").keys;
  const record = step(dirs, run, "clarity-record", { key: "US-1" });
  const after = step(dirs, run, "clarity-pending").keys;
  const next = start(dirs, { op: "start-2", force: true });

  assert.deepEqual([before, after], [["US-1", "US-2"], ["US-2"]]);
  assert.deepEqual(JSON.parse(readFileSync(join(dirs.repo, ".omni", "clarity.json"), "utf8")), { "US-1": record.hash });
  assert.deepEqual(step(dirs, next.run, "clarity-pending").keys, ["US-2"]);
});

test("a story's clarity check is pending again when its text, criteria, decisions or linked node text change, all of the node; not when its title or another node of the doc changes", (t) => {
  // The linked node n1 holds a node of the same element, and text after it.
  const doc = ({ inner = "Badges are red.", tail = "They count.", other = "Unrelated." } = {}) =>
    `<div data-omni-id="n1" data-rev="1"><div data-omni-id="n1a" data-rev="1">${inner}</div><p data-omni-id="n1b" data-rev="1">${tail}</p></div><p data-omni-id="n2" data-rev="1">${other}</p>`;
  const dirs = scratch(t, [story("US-1", { text: "Show a badge.", criteria: [{ text: "The badge is red" }], links: [{ doc_id: "doc-spec", node_id: "n1", label: "spec" }] })], [], { docs: { "doc-spec": doc() } });
  const { run } = start(dirs);
  const pendingAfter = (change) => {
    step(dirs, run, "clarity-record", { key: "US-1" });
    dirs.edit(change);
    return step(dirs, run, "clarity-pending").keys;
  };
  const us1 = (change) => (state) => change(state.stories.find((s) => s.key === "US-1"));
  const spec = (parts) => (state) => { state.docs["doc-spec"] = doc(parts); };

  assert.deepEqual(pendingAfter(us1((s) => { s.title = "A renamed story"; })), []);
  assert.deepEqual(pendingAfter(spec({ other: "Changed elsewhere." })), []);
  assert.deepEqual(pendingAfter(us1((s) => { s.text = "Show a red badge."; })), ["US-1"]);
  assert.deepEqual(pendingAfter(us1((s) => { s.criteria.push({ text: "The badge counts" }); })), ["US-1"]);
  assert.deepEqual(pendingAfter(us1((s) => { s.decisions.push({ question: "Which red?", choice: "#c00", by: "human" }); })), ["US-1"]);
  assert.deepEqual(pendingAfter(spec({ other: "Changed elsewhere.", inner: "Badges are dark red." })), ["US-1"]);
  assert.deepEqual(pendingAfter(spec({ other: "Changed elsewhere.", inner: "Badges are dark red.", tail: "They do not count." })), ["US-1"]);
});

test("what the run itself writes leaves a story's clarity check done: its links to the track's Operations and Tables docs, which the docs agent writes back to, and the decisions by agent; a human's decision and a change to another linked node still make it pending", (t) => {
  const node = (id, text) => `<p data-omni-id="${id}" data-rev="1">${text}</p>`;
  const docs = { "doc-spec": node("s1", "Badges are red."), "doc-ops": node("o1", "GET /badges"), "doc-tables": node("t1", "badges(id)") };
  const docList = [{ id: "doc-spec", title: "Spec", pillar: "spec" }, { id: "doc-ops", title: "Operations", pillar: "architecture" }, { id: "doc-tables", title: "Tables", pillar: "db" }];
  const links = [{ doc_id: "doc-spec", node_id: "s1", label: "spec" }, { doc_id: "doc-ops", node_id: "o1", label: "operation" }, { doc_id: "doc-tables", node_id: "t1", label: "table" }];
  const dirs = scratch(t, [story("US-1", { text: "Show a badge.", links })], [], { docs, docList });
  const { run, how } = start(dirs);
  const pendingAfter = (change) => {
    step(dirs, run, "clarity-record", { key: "US-1" });
    dirs.edit(change);
    return step(dirs, run, "clarity-pending").keys;
  };
  const us1 = (change) => (state) => change(state.stories.find((s) => s.key === "US-1"));

  assert.deepEqual(how, { operations: "doc-ops", tables: "doc-tables" });
  assert.deepEqual(pendingAfter((state) => { state.docs["doc-ops"] = node("o1", "GET /badges: {id, colour}"); }), []);
  assert.deepEqual(pendingAfter((state) => { state.docs["doc-tables"] = node("t1", "badges(id, colour)"); }), []);
  assert.deepEqual(pendingAfter(us1((s) => { s.decisions.push({ question: "Which helper?", choice: "badge_colour()", by: "agent" }); })), []);
  assert.deepEqual(pendingAfter(us1((s) => { s.decisions.push({ question: "Which red?", choice: "#c00", by: "human" }); })), ["US-1"]);
  assert.deepEqual(pendingAfter((state) => { state.docs["doc-spec"] = node("s1", "Badges are dark red."); }), ["US-1"]);
});

// ---- the run's thread, its checks and its timings -------------------------------------

test("start opens the run's thread on the track, named Run <run> as omni-deliver.js names it, returns it, and keeps it in run.json with the run's start, tip, base, checks and the track's how", (t) => {
  const dirs = scratch(t);

  const body = start(dirs);

  assert.deepEqual(dirs.state().threads.map((th) => [th.id, th.title, th.track, th.posts]), [[body.thread, `Run ${body.run}`, "board", []]]);
  const info = JSON.parse(readFileSync(runFile(dirs, body.run, "run.json"), "utf8"));
  assert.ok(Date.now() - Date.parse(info.started) < 60000);
  assert.deepEqual({ ...info, started: null }, { run: body.run, track: "board", root: dirs.repo, thread: body.thread, started: null, tip: body.tip, base: "main", checks: body.checks, how: body.how, landed: [] });
});

test("checks-set merges checks into the run's run.json and gives all six back, stack_reset among them; an unknown check, or a command that is not a string, is refused", (t) => {
  const dirs = scratch(t, [], [], { checks: { fast: "make fast", stack_up: "make up", stack: "make stack" } });
  const { run } = start(dirs);

  const body = step(dirs, run, "checks-set", { checks: { seed: "make seed NAME=x", lint: "make lint", fast: "make quick", stack_reset: "make down" } });
  const unknown = step(dirs, run, "checks-set", { checks: { stackup: "make up" } });
  const odd = step(dirs, run, "checks-set", { checks: { seed: 3 } });

  const checks = { fast: "make quick", stack_up: "make up", stack: "make stack", stack_reset: "make down", stack_down: "", seed: "make seed NAME=x", lint: "make lint" };
  assert.deepEqual(body.checks, checks);
  assert.deepEqual(JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8")).checks, checks);
  assert.deepEqual([unknown.ok, unknown.error], [false, "no check stackup; the checks are fast, stack_up, stack, stack_reset, stack_down, seed, lint"]);
  assert.deepEqual([odd.ok, odd.error], [false, "a check is a command, as a string: seed"]);
});

test("every step that runs records its step, op, key, stage, start and end in the run's timings.jsonl; a repeat answered from the record does not", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const before = Date.now();

  step(dirs, run, "list", { opId: "list-x" });
  step(dirs, run, "claim", { opId: "claim-x", key: "US-1", stage: "implementing" });
  step(dirs, run, "claim", { opId: "claim-x", key: "US-1", stage: "implementing" });

  const lines = readFileSync(runFile(dirs, run, "timings.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => [l.step, l.op, l.key, l.stage, l.ok]), [["list", "list-x", undefined, undefined, true], ["claim", "claim-x", "US-1", "implementing", true]]);
  for (const l of lines) {
    assert.ok(Date.parse(l.started) >= before - 1000 && Date.parse(l.ended) >= Date.parse(l.started));
    assert.equal(l.ms, Date.parse(l.ended) - Date.parse(l.started));
  }
});

// ---- jobs -------------------------------------------------------------------------------

test("job-start runs the command in a process group of its own, its output going to the job's log; job-wait answers done: false at maxSeconds while it runs, then the result once it ends, never its output, which the log holds", (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  // The job runs past its 2 s until the test lets it end, once the first wait
  // has answered (or for 10 s more), so that wait answers while it runs.
  const go = join(dirs.root, "go");

  const started = step(dirs, run, "job-start", { name: "fast", key: "US-1", cmd: `echo "leader $$ group $(ps -o pgid= -p $$)"; sleep 2; [ -e "${go}" ] || sleep 10; echo done`, cwd: lane });
  const begun = Date.now();
  const waiting = step(dirs, run, "job-wait", { id: started.id, maxSeconds: 0.5 });
  const waited = Date.now() - begun;
  writeFileSync(go, "");
  const ended = step(dirs, run, "job-wait", { id: started.id, maxSeconds: 30 });
  const failing = step(dirs, run, "job-start", { name: "stack", key: "US-1", cmd: "echo the stack is down; exit 3", cwd: lane });
  const failed = step(dirs, run, "job-wait", { id: failing.id, maxSeconds: 30 });

  assert.deepEqual(pick(started), { ok: true, id: "US-1-fast-1", log: runFile(dirs, run, join("jobs", "US-1-fast-1.log")) });
  assert.deepEqual(pick(waiting), { ok: true, id: "US-1-fast-1", done: false });
  assert.ok(waited >= 500, `${waited} ms`);
  assert.deepEqual(Object.keys(ended.result).sort(), ["code", "durationMs", "ended", "ok", "signal", "started", "timedOut"]);
  assert.deepEqual([ended.done, ended.result.ok, ended.result.code, ended.result.signal, ended.result.timedOut, ended.tail], [true, true, 0, null, false, undefined]);
  assert.ok(ended.result.durationMs >= 2000);
  const [, leader, group] = readFileSync(started.log, "utf8").match(/^leader (\d+) group\s+(\d+)\ndone\n$/);
  assert.equal(leader, group, "the command leads a group of its own");
  assert.deepEqual([failed.done, failed.result.ok, failed.result.code, failed.tail], [true, false, 3, undefined]);
  assert.equal(readFileSync(failing.log, "utf8"), "the stack is down\n");
});

test("job-start with waitSeconds waits for its job as job-wait does: done with the result for a job that ends within the wait, done false at the end of the wait for one that still runs", (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);

  const short = step(dirs, run, "job-start", { name: "fast", cmd: "echo quick; exit 3", cwd: lane, waitSeconds: 30 });
  const begun = Date.now();
  const long = step(dirs, run, "job-start", { name: "stack", cmd: "sleep 30", cwd: lane, waitSeconds: 0.5 });
  const waited = Date.now() - begun;
  const stopped = step(dirs, run, "job-kill", { id: long.id });

  assert.deepEqual(Object.keys(short).sort(), ["done", "id", "log", "ok", "received", "result"]);
  assert.deepEqual([short.id, short.done, short.result.ok, short.result.code, short.result.timedOut], ["fast-1", true, false, 3, false]);
  assert.deepEqual(pick(long), { ok: true, id: "stack-1", log: runFile(dirs, run, join("jobs", "stack-1.log")), done: false });
  assert.ok(waited >= 500 && waited < 10000, `${waited} ms`);
  assert.equal(stopped.killed, true);
});

test("a job's command runs with OMNI_RUN set to its run, and OMNI_STORY to its story's key, unset for a job without one, so that a project's check can tell runs and stories apart", (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  // A story the courier's own shell names is not the job's.
  const shell = { OMNI_STORY: "US-9", OMNI_RUN: "run-elsewhere" };

  const keyed = step(dirs, run, "job-start", { name: "seed", key: "US-1", cmd: 'echo "story=$OMNI_STORY run=$OMNI_RUN"', cwd: lane }, shell);
  const bare = step(dirs, run, "job-start", { name: "fast", cmd: 'echo "story=${OMNI_STORY-unset} run=$OMNI_RUN"', cwd: lane }, shell);

  for (const { id } of [keyed, bare]) step(dirs, run, "job-wait", { id, maxSeconds: 30 });
  assert.deepEqual([keyed, bare].map(({ log }) => readFileSync(log, "utf8")), [`story=US-1 run=${run}\n`, `story=unset run=${run}\n`]);
});

test("a job past its limit gets SIGTERM to its whole group, and its result says it timed out; its log ends naming the job, not its command", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const pidFile = join(dirs.root, "child.pid");

  const { id, log } = step(dirs, run, "job-start", { name: "stack", cmd: `sleep 30 & echo $! > ${pidFile}; wait`, cwd: lane, limitMinutes: 1 / 60 });
  const body = step(dirs, run, "job-wait", { id, maxSeconds: 30 });

  assert.deepEqual([body.done, body.result.ok, body.result.timedOut, body.result.signal], [true, false, true, "SIGTERM"]);
  assert.ok(body.result.durationMs >= 1000 && body.result.durationMs < 8000, `${body.result.durationMs} ms`);
  assert.ok(await eventually(() => gone(Number(readFileSync(pidFile, "utf8")))), "the command's own child was stopped with it");
  const text = readFileSync(log, "utf8");
  assert.ok(text.endsWith(`\nTimed out: the job ${id} ran past its limit of 1s and was stopped.\n`), text);
  assert.doesNotMatch(text, /sleep 30/);
});

test("the SIGKILL stays armed after the group's leader exits: a member that ignores SIGTERM is killed when the grace is over", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const pidFile = join(dirs.root, "stubborn.pid");
  // The leader waits and dies of SIGTERM; its child ignores SIGTERM and keeps no hold on the log.
  const cmd = `sh -c 'trap "" TERM; echo $$ > ${pidFile}; exec sleep 30' > /dev/null 2>&1 & wait`;

  const { id } = step(dirs, run, "job-start", { name: "stack", cmd, cwd: lane, limitMinutes: 1 / 60 }, { OMNI_DELIVER_KILL_GRACE_MS: "1000" });
  const body = step(dirs, run, "job-wait", { id, maxSeconds: 30 });

  assert.deepEqual([body.done, body.result.timedOut], [true, true]);
  assert.ok(body.result.durationMs >= 2000, `${body.result.durationMs} ms: the result waited for the SIGKILL`);
  assert.ok(await eventually(() => gone(Number(readFileSync(pidFile, "utf8")))), "the member that ignored SIGTERM got SIGKILL");
});

test("a job's limit is rounded to whole milliseconds and kept to 2^31 - 1 ms; none, 0 or less, or not a number means 45 minutes", (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const job = (limitMinutes, cmd = "true") => step(dirs, run, "job-start", { name: "check", cmd, cwd: lane, ...(limitMinutes === undefined ? {} : { limitMinutes }) }).id;

  const huge = job(1e9, "sleep 1");
  const fraction = job(0.02057, "sleep 5");
  const odd = [undefined, 0, -5, "soon", null].map((m) => job(m));
  const results = new Map([huge, fraction, ...odd].map((id) => [id, step(dirs, run, "job-wait", { id, maxSeconds: 30 }).result]));

  assert.deepEqual([huge, fraction, ...odd].map((id) => jobOf(dirs, run, id).limitMs), [2 ** 31 - 1, 1234, ...odd.map(() => 45 * 60000)]);
  assert.deepEqual([results.get(huge).ok, results.get(huge).timedOut], [true, false]);
  assert.deepEqual([results.get(fraction).ok, results.get(fraction).timedOut], [false, true]);
  assert.ok(results.get(fraction).durationMs >= 1234 && results.get(fraction).durationMs < 4000, `${results.get(fraction).durationMs} ms`);
  for (const id of odd) assert.deepEqual([results.get(id).ok, results.get(id).timedOut], [true, false], id);
});

test("a job's output reaches its log byte for byte, so a character split across two writes survives; a finding that names a job that failed quotes the log's last 2 KB from its first whole character", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, lane } = start(dirs);
  // é (C3 A9) split across two writes, then a thousand three-byte 日 (E6 97 A5).
  const cmd = "printf '\\303'; sleep 0.3; printf '\\251 caf\\303\\251\\n'; i=0; while [ $i -lt 1000 ]; do printf '\\346\\227\\245'; i=$((i+1)); done; exit 1";

  const { id, log } = step(dirs, run, "job-start", { name: "fast", cmd, cwd: lane });
  const body = step(dirs, run, "job-wait", { id, maxSeconds: 30 });
  step(dirs, run, "finding", { key: "US-1", stage: "testing", findings: [{ text: "The fast check failed.", files: [], job: id }] });

  assert.equal(readFileSync(log, "utf8"), `é café\n${"日".repeat(1000)}`);
  assert.equal(body.tail, undefined);
  // 3009 bytes: the last 2048 begin inside a 日, whose two remaining bytes are dropped.
  assert.equal(dirs.story("US-1").findings[0].text, `[attempt 1] The fast check failed.\n\nThe end of its output:\n\`\`\`\n${"日".repeat(682)}\n\`\`\``);
});

test("a finding or a thread that names a job of the run gets the end of the job's log after its text, which the helper reads, so that no courier carries the output; one that names no job of the run is refused and writes nothing", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, lane } = start(dirs);
  const { id } = step(dirs, run, "job-start", { name: "stack", cmd: "echo booting; echo FAILED: db is down; exit 1", cwd: lane });
  step(dirs, run, "job-wait", { id, maxSeconds: 30 });
  const block = "The end of its output:\n```\nbooting\nFAILED: db is down\n```";

  const finding = step(dirs, run, "finding", { key: "US-1", stage: "testing", findings: [{ text: "The stack check failed.", files: [], job: id }, { text: "Another", files: [] }] });
  const opened = step(dirs, run, "thread-open", { title: "Run: the lane stopped", body: "The lane stopped.\n", job: id });
  const unknown = [
    step(dirs, run, "finding", { key: "US-1", stage: "testing", findings: [{ text: "x", files: [], job: "US-1-nope-1" }] }),
    step(dirs, run, "thread-open", { title: "Run: x", body: "x\n", job: "../escape" }),
  ];

  assert.equal(finding.ok, true);
  assert.deepEqual(dirs.story("US-1").findings.map((f) => f.text), [`[attempt 1] The stack check failed.\n\n${block}`, "[attempt 1] Another"]);
  assert.equal(opened.ok, true);
  assert.deepEqual(questions(dirs).find((th) => th.id === opened.thread).posts.map((p) => p.body), [`The lane stopped.\n\n${block}\n`]);
  assert.deepEqual(unknown.map((b) => [b.ok, b.retry, b.error]), [[false, false, `no job US-1-nope-1 in run ${run}`], [false, false, `no job ../escape in run ${run}`]]);
  assert.equal(dirs.story("US-1").findings.length, 2);
  assert.equal(questions(dirs).length, 1);
});

test("job-kill stops a running job's group, and gives its result, its log saying so; a second kill finds it ended", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const { id, log } = step(dirs, run, "job-start", { name: "stack", cmd: "sleep 30", cwd: lane });
  const { pgid } = jobOf(dirs, run, id);

  const body = step(dirs, run, "job-kill", { id });
  const again = step(dirs, run, "job-kill", { id });

  assert.deepEqual([body.killed, body.done, body.result.ok, body.result.timedOut, body.result.signal], [true, true, false, false, "SIGTERM"]);
  assert.equal(body.tail, undefined);
  assert.ok(readFileSync(log, "utf8").endsWith(`\nStopped: the job ${id} was stopped before it ended.\n`));
  assert.ok(await eventually(() => gone(-pgid)));
  assert.deepEqual([again.killed, again.done, again.result], [false, true, body.result]);
});

test("start stops the jobs of earlier runs that still run, found by the pids in their job files, and logs each", async (t) => {
  const dirs = scratch(t);
  const first = start(dirs);
  const { id } = step(dirs, first.run, "job-start", { name: "stack", cmd: "sleep 30", cwd: first.lane });
  const { pgid } = jobOf(dirs, first.run, id);
  // The first run's session ended without a finish.
  writeLock(dirs, { ...readLock(dirs), pid: deadPid() });

  const next = start(dirs, { op: "start-2" });

  assert.equal(next.ok, true);
  assert.ok(next.log.includes(`Stopped the job ${id} of run ${first.run}, which had ended`), next.log.join("\n"));
  assert.ok(await eventually(() => gone(-pgid)));
  const result = JSON.parse(readFileSync(runFile(dirs, first.run, join("jobs", `${id}.json`)), "utf8"));
  assert.deepEqual([result.ok, result.signal], [false, "SIGTERM"]);
});

test("job-wait answers a job whose supervisor is gone without its result as lost, and stops its command, which the group's leader still runs", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const { id } = step(dirs, run, "job-start", { name: "stack", cmd: "sleep 30", cwd: lane });
  const job = jobOf(dirs, run, id);
  process.kill(job.supervisor, "SIGKILL");
  await eventually(() => gone(job.supervisor));

  const body = step(dirs, run, "job-wait", { id, maxSeconds: 5 });

  assert.deepEqual([body.done, body.result.ok, body.result.error], [true, false, `the supervisor of the job ${id} ended without its result`]);
  assert.ok(await eventually(() => gone(-job.pgid)), "its command was stopped");
});

// A job whose supervisor was killed, its command still running.
async function orphan(dirs, run, cwd, cmd = "sleep 30") {
  const { id } = step(dirs, run, "job-start", { name: "stack", cmd, cwd });
  const job = jobOf(dirs, run, id);
  process.kill(job.supervisor, "SIGKILL");
  await eventually(() => gone(job.supervisor));
  return { id, job };
}

test("job-kill stops a job whose supervisor died: its group, whose leader still runs the job's command, gets SIGTERM, and the job is lost", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const { id, job } = await orphan(dirs, run, lane);

  const body = step(dirs, run, "job-kill", { id });

  assert.deepEqual([body.killed, body.done, body.result.ok, body.result.error], [true, true, false, `the supervisor of the job ${id} ended without its result`]);
  assert.ok(await eventually(() => gone(-job.pgid)), "its command was stopped");
});

test("start stops the job of an ended run whose supervisor died, and records it lost", async (t) => {
  const dirs = scratch(t);
  const first = start(dirs);
  // A command a shell runs with exec leads the group itself: the leader is sleep, not sh.
  const { id, job } = await orphan(dirs, first.run, first.lane, "exec sleep 30");
  writeLock(dirs, { ...readLock(dirs), pid: deadPid() });

  const next = start(dirs, { op: "start-2" });

  assert.ok(next.log.includes(`Stopped the job ${id} of run ${first.run}, which had ended`), next.log.join("\n"));
  assert.ok(await eventually(() => gone(-job.pgid)), "its command was stopped");
  assert.equal(JSON.parse(readFileSync(runFile(dirs, first.run, join("jobs", `${id}.json`)), "utf8")).error, `the supervisor of the job ${id} ended without its result`);
});

test("pids of a job that other processes took are never signalled: a supervisor's pid that runs something else, and a group whose leader runs another command; the job is lost all the same", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const { id, job } = await orphan(dirs, run, lane);
  process.kill(-job.pgid, "SIGKILL");
  await eventually(() => gone(-job.pgid));
  // The job started a minute ago, and processes started since have its pids:
  // one of them leads a group of its own.
  const other = spawn("sleep", ["61"], { stdio: "ignore" });
  const leader = spawn("sleep", ["62"], { stdio: "ignore", detached: true });
  t.after(() => { other.kill("SIGKILL"); try { process.kill(-leader.pid, "SIGKILL"); } catch {} });
  writeFileSync(runFile(dirs, run, join("jobs", `${id}.job.json`)), JSON.stringify({ ...job, started: ago(60000), supervisor: other.pid, pgid: leader.pid }));

  const body = step(dirs, run, "job-kill", { id }, { OMNI_DELIVER_KILL_GRACE_MS: "500" });
  await pause(500);

  assert.deepEqual([body.killed, body.done, body.result.error], [false, true, `the supervisor of the job ${id} ended without its result`]);
  assert.deepEqual([other.signalCode, other.exitCode, leader.signalCode, leader.exitCode], [null, null, null, null]);
});

test("a wait is kept to 0 to 480 seconds, so that it fits a courier's Bash call, and is 480 when the payload gives no number", () => {
  assert.deepEqual([-5, 0.5, 480, 1e9, undefined, "20"].map(waitSeconds), [0, 0.5, 480, 480, 480, 480]);
});

test("a job-start cut off after it made the job is carried on by its repeat: the same job, run once", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  // The job's supervisor waits for the job file's lock, which holds the step until it is cut off.
  const dir = runFile(dirs, run, "jobs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "US-1-fast-1.job.json.lock"), `${liveProcess(t)} 1`);
  const obj = { opId: "job-cut", name: "fast", key: "US-1", cmd: "echo ran", cwd: lane };

  await cutOff(t, dirs, run, "job-start", obj, () => existsSync(join(dir, "US-1-fast-1.job.json")));
  rmSync(join(dir, "US-1-fast-1.job.json.lock"));
  const again = step(dirs, run, "job-start", obj);
  const waited = step(dirs, run, "job-wait", { id: again.id, maxSeconds: 30 });

  assert.deepEqual([again.ok, again.id], [true, "US-1-fast-1"]);
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".job.json")), ["US-1-fast-1.job.json"]);
  assert.deepEqual([waited.done, waited.result.ok, readFileSync(again.log, "utf8")], [true, true, "ran\n"]);
});

// Loaded into a step with --import, it makes the file TRIED when the step
// tries to create the lock file TRY_LOCK, as withLock does to take a lock.
const TRY_HOOK = `import fs from "node:fs";
const write = fs.writeFileSync;
fs.writeFileSync = (file, ...rest) => {
  if (String(file) === process.env.TRY_LOCK) write(process.env.TRIED, "");
  return write(file, ...rest);
};
`;

test("a job-start records its job's id before it writes the job file: cut off between the two, it leaves no job file, and its repeat makes the job once", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const obj = { opId: "job-cut", name: "fast", key: "US-1", cmd: "echo ran", cwd: lane };
  // An earlier try left its pending marker, and the record's lock, held by a
  // live process, holds this try where it records the job's id.
  const applied = runFile(dirs, run, "applied.json");
  writeFileSync(applied, JSON.stringify({ ...appliedOf(dirs, run), "job-start": { "job-cut": { pending: true, received: fnv1a(JSON.stringify(obj)) } } }));
  writeFileSync(`${applied}.lock`, `${liveProcess(t)} 1`);
  const dir = runFile(dirs, run, "jobs");
  const tryHook = join(dirs.root, "try.mjs");
  writeFileSync(tryHook, TRY_HOOK);
  const tried = join(dirs.root, "tried");

  // Cut off once it tries to take the record's lock, to record the id: with
  // the marker there, that is its first try at that lock.
  await cutOff(t, dirs, run, "job-start", obj, () => existsSync(tried), { NODE_OPTIONS: `--import=${pathToFileURL(tryHook).href}`, TRY_LOCK: `${applied}.lock`, TRIED: tried });
  const cut = readdirSync(dir).filter((n) => n.endsWith(".job.json"));
  rmSync(`${applied}.lock`);
  const again = step(dirs, run, "job-start", obj);
  const waited = step(dirs, run, "job-wait", { id: again.id, maxSeconds: 30 });

  assert.deepEqual(cut, []);
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".job.json")), [`${again.id}.job.json`]);
  assert.deepEqual([waited.done, waited.result.ok, readFileSync(again.log, "utf8")], [true, true, "ran\n"]);
});

test("job-kill finds the job of a job-start whose answer never came back by that start's opId: a job its supervisor has not started yet is lost, and the supervisor never starts it; a start that made no job has nothing to stop", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  // The job's supervisor waits for the job file's lock, which holds the step until it is cut off.
  const dir = runFile(dirs, run, "jobs");
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, "US-1-fast-1.job.json.lock");
  writeFileSync(lock, `${liveProcess(t)} 1`);
  const ran = join(dirs.root, "ran");
  const obj = { opId: "job-cut", name: "fast", key: "US-1", cmd: `touch ${ran}`, cwd: lane };

  // Cut off once the supervisor it spawned runs, as ps shows it.
  await cutOff(t, dirs, run, "job-start", obj, () => supervisorOf(join(dir, "US-1-fast-1.job.json")));
  // job-kill takes that lock too: the supervisor, stopped where it waits, takes it only after job-kill.
  const supervisor = supervisorOf(join(dir, "US-1-fast-1.job.json"));
  process.kill(supervisor, "SIGSTOP");
  t.after(() => { try { process.kill(supervisor, "SIGKILL"); } catch {} });
  rmSync(lock);
  const body = step(dirs, run, "job-kill", { start: "job-cut" });
  process.kill(supervisor, "SIGCONT");
  assert.ok(await eventually(() => gone(supervisor)), "the supervisor left");
  const none = step(dirs, run, "job-kill", { start: "job-never" });

  assert.deepEqual([body.ok, body.id, body.killed, body.done, body.result?.ok, body.result?.error], [true, "US-1-fast-1", false, true, false, "the supervisor of the job US-1-fast-1 ended without its result"]);
  assert.equal(existsSync(ran), false, "the job never started");
  assert.deepEqual(pick(none), { ok: true, id: null, killed: false, done: false });
});

// Loaded into a supervisor with --import, it holds the supervisor inside the
// job file's lock, past its look for a result, where it opens the job's log,
// while a job-kill it starts there runs: until that job-kill has answered, or
// has tried to take the lock, which this file, loaded into it too, marks.
const RACE_HOOK = `import fs from "node:fs";
import { spawn } from "node:child_process";
const race = JSON.parse(process.env.RACE);
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
if (process.argv.includes("__supervise")) {
  const open = fs.openSync;
  fs.openSync = (...a) => {
    if (a[0] === race.log && a[1] === "a" && !fs.existsSync(race.out)) {
      const out = open(race.out, "w");
      spawn(process.execPath, ["--import", race.hook, ...race.kill], { cwd: race.cwd, stdio: ["ignore", out, "ignore"] });
      for (const until = Date.now() + 20000; Date.now() < until && !fs.existsSync(race.tried) && !fs.readFileSync(race.out, "utf8").endsWith("\\n"); ) nap(20);
    }
    return open(...a);
  };
} else {
  const write = fs.writeFileSync;
  fs.writeFileSync = (file, ...rest) => {
    if (String(file).endsWith(".job.json.lock")) write(race.tried, "");
    return write(file, ...rest);
  };
}
`;

test("job-kill never loses a job its supervisor is starting: the supervisor looked for a result under the job file's lock, and job-kill, which waits for that lock, finds the job started and stops it, and the result it gives stays", async (t) => {
  const dirs = scratch(t);
  const { run, lane } = start(dirs);
  const dir = runFile(dirs, run, "jobs");
  mkdirSync(dir, { recursive: true });
  // A job-start whose answer never came back made the job, and spawned its supervisor.
  const jobFile = join(dir, "US-1-fast-1.job.json");
  writeFileSync(jobFile, JSON.stringify({ id: "US-1-fast-1", run, name: "fast", key: "US-1", cmd: "sleep 5", cwd: lane, limitMs: 60000 }));
  writeFileSync(join(dir, "US-1-fast-1.log"), "");
  writeFileSync(runFile(dirs, run, "applied.json"), JSON.stringify({ ...appliedOf(dirs, run), "job-start": { "js-1": { pending: true, received: "x", id: "US-1-fast-1" } } }));
  const hook = join(dirs.root, "race.mjs");
  writeFileSync(hook, RACE_HOOK);
  const race = { log: join(dir, "US-1-fast-1.log"), out: join(dirs.root, "kill.out"), tried: join(dirs.root, "kill.tried"), hook: pathToFileURL(hook).href, kill: [helper, ...stepArgv(dirs, run, "job-kill", { opId: "kill-1", start: "js-1" })], cwd: dirs.repo };
  const supervisor = spawn(process.execPath, ["--import", race.hook, helper, "__supervise", jobFile], { cwd: dirs.repo, env: { ...dirs.env, RACE: JSON.stringify(race) }, detached: true, stdio: "ignore" });
  let exited = false;
  supervisor.on("exit", () => { exited = true; });
  t.after(() => { try { process.kill(supervisor.pid, "SIGKILL"); } catch {} });

  assert.ok(await eventually(() => existsSync(race.out) && readFileSync(race.out, "utf8").endsWith("\n"), 30000), "job-kill answered");
  assert.ok(await eventually(() => exited, 15000), "the supervisor ended");
  const { body } = JSON.parse(readFileSync(race.out, "utf8"));
  const result = JSON.parse(readFileSync(join(dir, "US-1-fast-1.json"), "utf8"));

  assert.deepEqual([body.ok, body.id, body.killed, body.done, body.result.ok, body.result.signal], [true, "US-1-fast-1", true, true, false, "SIGTERM"]);
  assert.ok(readFileSync(race.log, "utf8").endsWith("\nStopped: the job US-1-fast-1 was stopped before it ended.\n"));
  assert.deepEqual(result, body.result);
});

// ---- the lane ---------------------------------------------------------------------------

// A story whose worktree has one commit.
function storyWork(dirs, run, key, file = "badge.rs") {
  const wt = step(dirs, run, "worktree", { key }).path;
  commit(wt, file);
  return wt;
}

test("lane-prepare rebases story/<key> onto the tip of deliver/<slug> in its worktree, and checks the candidate out, detached, in a cleaned lane worktree; the checkout is untouched", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run, lane } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  const tip = landOn(dirs, "deliver/board", "landed.rs");
  writeFileSync(join(lane, "README"), "edited in the lane\n");
  writeFileSync(join(lane, "stray.txt"), "untracked\n");
  const head = sha(dirs, "HEAD");

  const body = step(dirs, run, "lane-prepare", { key: "US-1" });
  const missingOne = step(dirs, run, "lane-prepare", { key: "US-2" });

  const candidate = git(wt, "rev-parse", "HEAD").trim();
  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "ready", base: tip, candidate });
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), git(wt, "rev-parse", "HEAD^").trim()], [candidate, tip]);
  assert.deepEqual([git(lane, "rev-parse", "HEAD").trim(), git(lane, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(lane, "status", "--porcelain")], [candidate, "HEAD", ""]);
  assert.deepEqual([sha(dirs, "HEAD"), git(dirs.repo, "rev-parse", "--abbrev-ref", "HEAD").trim()], [head, "main"]);
  assert.deepEqual(pick(missingOne), { ok: true, key: "US-2", outcome: "missing", reason: `no worktree ${join(dirs.root, "app-stories", "US-2")}` });
});

test("a rebase conflict is an outcome: lane-prepare undoes the rebase and gives the conflicting files, and the story's branch and the lane stay as they were", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, lane } = start(dirs);
  const wt = step(dirs, run, "worktree", { key: "US-1" }).path;
  writeFileSync(join(wt, "README"), "the story's README\n");
  git(wt, "commit", "-q", "-am", "feat: README");
  const before = git(wt, "rev-parse", "HEAD").trim();
  landOn(dirs, "deliver/board", "README");
  const laneHead = git(lane, "rev-parse", "HEAD").trim();

  const body = step(dirs, run, "lane-prepare", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "conflict", files: ["README"], count: 1 });
  assert.deepEqual([git(wt, "rev-parse", "HEAD").trim(), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(wt, "status", "--porcelain")], [before, "story/US-1", ""]);
  assert.equal(git(lane, "rev-parse", "HEAD").trim(), laneHead);
});

test("lane-prepare gives a conflict in more than 20 files as the first 20 and the count of them all, since outputs stay small", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const names = Array.from({ length: 25 }, (_, i) => `f${String(i).padStart(2, "0")}.rs`);
  const both = (cwd, text) => {
    for (const name of names) writeFileSync(join(cwd, name), text);
    git(cwd, "add", ...names);
    git(cwd, "commit", "-q", "-m", `feat: ${text.trim()}`);
  };
  both(step(dirs, run, "worktree", { key: "US-1" }).path, "the story's\n");
  const other = join(dirs.root, "other");
  git(dirs.repo, "worktree", "add", "-q", other, "deliver/board");
  both(other, "deliver's\n");
  git(dirs.repo, "worktree", "remove", other);

  const body = step(dirs, run, "lane-prepare", { key: "US-1" });

  assert.deepEqual([body.outcome, body.files, body.count], ["conflict", names.slice(0, 20), 25]);
});

test("a rebase past its limit is infra, not a conflict: lane-prepare stops it, undoes it, and says so", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  landOn(dirs, "deliver/board", "landed.rs");
  const before = git(wt, "rev-parse", "HEAD").trim();
  // The hook holds the rebase for as long as the test's folders are there, 30 s
  // at most, and says so only when it ends at those 30 s: git leaves it
  // running, and it writes nothing that the test's cleanup could race.
  const hookEnded = join(dirs.root, "hook-ended");
  hook(dirs, "pre-rebase", `i=0; while [ -d "${dirs.root}" ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done; [ $i -lt 300 ] || touch "${hookEnded}"`);

  const body = step(dirs, run, "lane-prepare", { key: "US-1" }, { OMNI_DELIVER_REBASE_MS: "1000" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "infra", reason: "the rebase of story/US-1 onto deliver/board ran past its limit of 1s" });
  assert.equal(existsSync(hookEnded), false, "stopped at its limit, not at the hook's end");
  assert.deepEqual([git(wt, "rev-parse", "HEAD").trim(), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim()], [before, "story/US-1"]);
});

test("lane-prepare refuses a story worktree on another branch or on a detached HEAD as wrong_branch, naming what is checked out and the commits that are not on story/<key>, which would not land; nothing is rebased, and the lane stays", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run, lane } = start(dirs);
  const own = step(dirs, run, "worktree", { key: "US-1" }).path;
  git(own, "checkout", "-q", "-b", "fix-badge");
  const onBranch = commit(own, "badge.rs");
  const detached = storyWork(dirs, run, "US-2");
  const story2 = sha(dirs, "refs/heads/story/US-2");
  git(detached, "checkout", "-q", "--detach");
  const loose = commit(detached, "fix.rs");
  landOn(dirs, "deliver/board", "landed.rs");
  const laneHead = git(lane, "rev-parse", "HEAD").trim();

  const named = step(dirs, run, "lane-prepare", { key: "US-1" });
  const headless = step(dirs, run, "lane-prepare", { key: "US-2" });

  const one = (rev, file) => `${rev.slice(0, 7)} feat: ${file}`;
  assert.deepEqual(pick(named), { ok: true, key: "US-1", outcome: "wrong_branch", head: "fix-badge", commits: [one(onBranch, "badge.rs")], reason: `${own} has the branch fix-badge checked out, not story/US-1: only story/US-1 lands, so its 1 commit not on story/US-1 would be lost (${one(onBranch, "badge.rs")}). Commit on story/US-1` });
  assert.deepEqual(pick(headless), { ok: true, key: "US-2", outcome: "wrong_branch", head: null, commits: [one(loose, "fix.rs")], reason: `${detached} has a detached HEAD at ${loose.slice(0, 7)}, not story/US-2: only story/US-2 lands, so its 1 commit not on story/US-2 would be lost (${one(loose, "fix.rs")}). Commit on story/US-2` });
  assert.deepEqual([git(own, "rev-parse", "HEAD").trim(), sha(dirs, "refs/heads/story/US-2"), git(lane, "rev-parse", "HEAD").trim()], [onBranch, story2, laneHead]);
});

test("lane-prepare gives dirty, with the files, for what the implementer left half done in the story's own worktree, which would not land, on whatever branch: uncommitted changes, a rebase in progress that is not its own, which stays, and an index.lock; a rebase that fails on anything but unmerged paths is infra, with git's message", (t) => {
  const dirs = scratch(t, ["US-1", "US-2", "US-3", "US-4", "US-5"].map((key) => story(key)));
  const { run } = start(dirs);
  const dirty = storyWork(dirs, run, "US-1");
  writeFileSync(join(dirty, "README"), "left uncommitted\n");
  writeFileSync(join(dirty, "notes.txt"), "untracked\n");
  // US-2's implementer left a rebase of its own stopped on a conflict.
  const stuck = storyWork(dirs, run, "US-2", "README");
  git(stuck, "checkout", "-q", "-b", "other", "HEAD~1");
  writeFileSync(join(stuck, "README"), "other\n");
  git(stuck, "commit", "-q", "-am", "other README");
  git(stuck, "checkout", "-q", "story/US-2");
  assert.throws(() => git(stuck, "rebase", "other"));
  // US-4's implementer was stopped in the middle of a git command.
  const locked = storyWork(dirs, run, "US-4");
  const lock = join(dirs.repo, ".git", "worktrees", "US-4", "index.lock");
  writeFileSync(lock, "");
  // US-5's implementer left another branch checked out, with a change it did not commit.
  const away = storyWork(dirs, run, "US-5");
  git(away, "checkout", "-q", "-b", "side");
  writeFileSync(join(away, "README"), "left on side\n");
  storyWork(dirs, run, "US-3");
  landOn(dirs, "deliver/board", "landed.rs");
  const refusing = () => hook(dirs, "pre-rebase", "exit 1");

  const changed = step(dirs, run, "lane-prepare", { key: "US-1" });
  const midRebase = step(dirs, run, "lane-prepare", { key: "US-2" });
  const stopped = step(dirs, run, "lane-prepare", { key: "US-4" });
  const elsewhere = step(dirs, run, "lane-prepare", { key: "US-5" });
  refusing();
  const hooked = step(dirs, run, "lane-prepare", { key: "US-3" });

  assert.deepEqual(pick(changed), { ok: true, key: "US-1", outcome: "dirty", files: ["README", "notes.txt"], count: 2, reason: `${dirty} has uncommitted changes in 2 files, which would not land: commit or discard them` });
  assert.deepEqual(pick(midRebase), { ok: true, key: "US-2", outcome: "dirty", files: ["README"], count: 1, reason: `a rebase of story/US-2 is in progress in ${stuck}: finish it or abort it, and commit the story's work on story/US-2` });
  assert.ok(existsSync(join(dirs.repo, ".git", "worktrees", "US-2", "rebase-merge")), "the rebase in progress stays");
  assert.deepEqual(pick(stopped), { ok: true, key: "US-4", outcome: "dirty", files: [], count: 0, reason: `${locked} has ${lock}, which a git command that was stopped left, and every git command there that writes fails on it: remove it once no git command runs there` });
  assert.deepEqual(pick(elsewhere), { ok: true, key: "US-5", outcome: "dirty", files: ["README"], count: 1, reason: `${away} has uncommitted changes in 1 file, which would not land: commit or discard them` });
  assert.deepEqual([existsSync(lock), git(away, "rev-parse", "--abbrev-ref", "HEAD").trim()], [true, "side"]);
  assert.equal(hooked.outcome, "infra");
  assert.match(hooked.reason, /^the rebase of story\/US-3 onto deliver\/board failed: .*pre-rebase hook refused to rebase/);
});

test("lane-prepare does nothing in a story folder that is not a worktree of its own: in one that lost its .git file, inside a repository stopped in a rebase, that rebase stays as it was", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  // The folder around the checkout is a repository of its own, stopped in a rebase on a conflict.
  const outer = (...argv) => git(dirs.root, ...argv);
  outer("init", "-q", "-b", "main");
  outer("config", "user.email", "test@example.com");
  outer("config", "user.name", "Test");
  writeFileSync(join(dirs.root, ".gitignore"), "app/\napp-stories/\nbin/\nomni-state.json*\n");
  writeFileSync(join(dirs.root, "notes.txt"), "base\n");
  outer("add", ".gitignore", "notes.txt");
  outer("commit", "-q", "-m", "base");
  outer("checkout", "-q", "-b", "side");
  writeFileSync(join(dirs.root, "notes.txt"), "side\n");
  outer("commit", "-q", "-am", "side");
  outer("checkout", "-q", "main");
  writeFileSync(join(dirs.root, "notes.txt"), "main\n");
  outer("commit", "-q", "-am", "main");
  assert.throws(() => outer("rebase", "side"));
  rmSync(join(wt, ".git"));

  const body = step(dirs, run, "lane-prepare", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "missing", reason: `${wt} is not a worktree of ${dirs.repo} of its own, so git does nothing in it` });
  assert.ok(existsSync(join(dirs.root, ".git", "rebase-merge")), "the outer rebase is still in progress");
});

test("a lane-prepare cut off in the middle of its rebase is carried on by its repeat, which undoes that rebase of story/<key> and does it again", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, lane } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  const tip = landOn(dirs, "deliver/board", "landed.rs");
  // A rebase checks the base out, and its post-checkout hook holds it there.
  // The hook says so when it runs, after that checkout has let index.lock go;
  // the rebase-merge folder is there before the checkout, and a cut-off then
  // leaves index.lock behind.
  const checkedOut = join(dirs.root, "checked-out");
  const held = hook(dirs, "post-checkout", `[ -d "$(git rev-parse --git-path rebase-merge)" ] && touch "${checkedOut}" && sleep 30; exit 0`);
  const state = join(dirs.repo, ".git", "worktrees", "US-1", "rebase-merge");

  await cutOff(t, dirs, run, "lane-prepare", { opId: "prepare-cut", key: "US-1" }, () => existsSync(checkedOut));
  rmSync(held);
  const again = step(dirs, run, "lane-prepare", { opId: "prepare-cut", key: "US-1" });

  assert.deepEqual([again.outcome, again.base], ["ready", tip]);
  assert.deepEqual([existsSync(state), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(wt, "rev-parse", "HEAD^").trim(), git(lane, "rev-parse", "HEAD").trim()], [false, "story/US-1", tip, again.candidate]);
});

test("lane-prepare gives missing for a story worktree without its branch", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  git(dirs.repo, "worktree", "add", "-q", "--detach", join(dirs.root, "app-stories", "US-1"));

  const body = step(dirs, run, "lane-prepare", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "missing", reason: "no branch story/US-1" });
});

test("lane-land lands the lane's HEAD, the candidate with the test author's commits on it, by a compare-and-swap of deliver/<slug>; the story is done with its files, criteria ticked and findings resolved, and its worktree and branch are gone at once", async (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "It looks right", human_check: true }];
  const dirs = scratch(t, [story("US-1", { status: "reviewed", criteria, findings: [{ stage: "review", text: "[attempt 1] The badge is blue", files: [], resolved: false }] })]);
  const { run, lane } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base, candidate } = step(dirs, run, "lane-prepare", { key: "US-1" });
  const tested = commit(lane, "badge.test");
  const head = sha(dirs, "HEAD");

  const body = step(dirs, run, "lane-land", { key: "US-1", base });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", landed: true, base, final: tested, files: 2, removed: true });
  assert.deepEqual([sha(dirs, "refs/heads/deliver/board"), git(dirs.repo, "rev-parse", `${tested}^`).trim()], [tested, candidate]);
  const done = dirs.story("US-1");
  assert.deepEqual([done.status, done.files_changed], ["done", ["badge.rs", "badge.test"]]);
  assert.deepEqual(done.criteria.map((c) => [c.ticked, !!c.pending]), [[true, false], [true, true]]);
  assert.deepEqual(done.findings.map((f) => f.resolved), [true]);
  assert.deepEqual([existsSync(wt), git(dirs.repo, "branch", "--list", "story/US-1")], [false, ""]);
  assert.doesNotMatch(git(dirs.repo, "worktree", "list", "--porcelain"), /US-1/);
  assert.ok(await eventually(() => readdirSync(join(dirs.root, "app-stories", "_trash")).length === 0), "its files went in the background");
  assert.deepEqual([sha(dirs, "HEAD"), git(dirs.repo, "status", "--porcelain")], [head, ""]);
  assert.deepEqual(JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8")).landed, [{ key: "US-1", base, final: tested }]);
});

test("lane-land refuses a branch that moved since the base: deliver/<slug> stays where it moved to, and the story is not done", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed" })]);
  const { run } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base } = step(dirs, run, "lane-prepare", { key: "US-1" });
  const moved = landOn(dirs, "deliver/board", "other.rs");

  const body = step(dirs, run, "lane-land", { key: "US-1", base });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", landed: false, reason: `deliver/board moved to ${moved.slice(0, 7)} since the base ${base.slice(0, 7)}` });
  assert.equal(sha(dirs, "refs/heads/deliver/board"), moved);
  assert.deepEqual([dirs.story("US-1").status, existsSync(wt)], ["testing", true]);
});

test("lane-land refuses a lane HEAD that does not descend from the base, or does not hold the story's branch, as the lane's state, inLane, and moves nothing", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed" })]);
  const { run, lane } = start(dirs);
  storyWork(dirs, run, "US-1");
  const tip = landOn(dirs, "deliver/board", "landed.rs");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base } = step(dirs, run, "lane-prepare", { key: "US-1" });
  const story1 = sha(dirs, "refs/heads/story/US-1");

  git(lane, "checkout", "-q", "--detach", base);
  const testsOnly = commit(lane, "only.test");
  const dropped = step(dirs, run, "lane-land", { key: "US-1", base });
  git(lane, "checkout", "-q", "--detach", `${base}^`);
  const offBase = commit(lane, "elsewhere.test");
  const elsewhere = step(dirs, run, "lane-land", { key: "US-1", base });

  assert.deepEqual([dropped.landed, dropped.reason, dropped.inLane], [false, `the lane's HEAD ${testsOnly.slice(0, 7)} does not hold story/US-1 at ${story1.slice(0, 7)}`, true]);
  assert.deepEqual([elsewhere.landed, elsewhere.reason, elsewhere.inLane], [false, `the lane's HEAD ${offBase.slice(0, 7)} does not descend from the base ${base.slice(0, 7)}`, true]);
  assert.deepEqual([sha(dirs, "refs/heads/deliver/board"), dirs.story("US-1").status], [tip, "testing"]);
});

test("lane-land refuses a lane worktree with a branch checked out, as the lane's state, inLane: a commit the test author made on deliver/<slug> there moved the branch without a swap, so the branch goes back to the base by a compare-and-swap and the lane is detached; with another branch checked out, deliver/<slug> stays where it is, moved by another writer as it may be; and a lane HEAD is not landed when the story has no branch", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed" }), story("US-2", { status: "reviewed" })]);
  const { run, lane } = start(dirs);
  storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base } = step(dirs, run, "lane-prepare", { key: "US-1" });
  git(lane, "checkout", "-q", "deliver/board");
  const moved = commit(lane, "badge.test");
  const where = () => [sha(dirs, "refs/heads/deliver/board"), git(lane, "rev-parse", "--abbrev-ref", "HEAD").trim()];

  const onBranch = step(dirs, run, "lane-land", { key: "US-1", base });
  const afterOnBranch = where();
  step(dirs, run, "lane-reset");
  git(lane, "checkout", "-q", "-b", "tests");
  const tests = commit(lane, "other.test");
  const elsewhere = landOn(dirs, "deliver/board", "elsewhere.rs");
  const onOther = step(dirs, run, "lane-land", { key: "US-1", base });
  const afterOnOther = [...where(), git(lane, "rev-parse", "HEAD").trim()];
  const noBranch = step(dirs, run, "lane-land", { key: "US-2", base });

  assert.deepEqual(pick(onBranch), { ok: true, key: "US-1", landed: false, inLane: true, reason: `the lane worktree had deliver/board checked out, not a detached HEAD: a commit there moves that branch without the compare-and-swap. deliver/board is back at the base ${base.slice(0, 7)}, from ${moved.slice(0, 7)}, and the lane is now detached` });
  assert.deepEqual(afterOnBranch, [base, "HEAD"]);
  assert.deepEqual(pick(onOther), { ok: true, key: "US-1", landed: false, inLane: true, reason: "the lane worktree had tests checked out, not a detached HEAD: a commit there moves that branch without the compare-and-swap. The lane is now detached" });
  assert.deepEqual(afterOnOther, [elsewhere, "HEAD", tests]);
  assert.deepEqual(pick(noBranch), { ok: true, key: "US-2", landed: false, reason: "there is no branch story/US-2 to land" });
  assert.deepEqual([dirs.story("US-1").status, dirs.story("US-2").status], ["testing", "reviewed"]);
});

test("lane-clean throws away what is uncommitted in the lane worktree and says what, keeping ignored files and its HEAD; lane-land refuses a lane with uncommitted changes, so a fix the test author left uncommitted never lands unchecked", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed" })]);
  writeFileSync(join(dirs.repo, ".gitignore"), ".omni/\ntarget/\n");
  git(dirs.repo, "commit", "-q", "-am", "ignore target");
  const { run, lane } = start(dirs);
  storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base } = step(dirs, run, "lane-prepare", { key: "US-1" });
  // The test author fixed the story's code to pass its test, and committed only the test.
  writeFileSync(join(lane, "badge.rs"), "fixed\n");
  const tested = commit(lane, "badge.test");
  mkdirSync(join(lane, "target"));
  writeFileSync(join(lane, "target", "build.out"), "warm\n");

  const refused = step(dirs, run, "lane-land", { key: "US-1", base });
  const cleaned = step(dirs, run, "lane-clean");
  const landed = step(dirs, run, "lane-land", { key: "US-1", base });

  assert.deepEqual(pick(refused), { ok: true, key: "US-1", landed: false, inLane: true, reason: "the lane worktree has uncommitted changes in 1 file (badge.rs): what lands must be what was checked, so lane-clean it and check it again" });
  assert.deepEqual(pick(cleaned), { ok: true, discarded: ["badge.rs"], count: 1 });
  assert.deepEqual([readFileSync(join(lane, "badge.rs"), "utf8"), readFileSync(join(lane, "target", "build.out"), "utf8"), git(lane, "rev-parse", "HEAD").trim()], ["badge.rs\n", "warm\n", tested]);
  assert.deepEqual([landed.landed, landed.final, sha(dirs, "refs/heads/deliver/board")], [true, tested, tested]);
});

test("a lane-land cut off after its swap is carried on by its repeat from its record of that swap: the branch moved once, and the story is done", async (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed", criteria: [{ text: "The badge is red", human_check: false }] })]);
  const { run, lane } = start(dirs);
  storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base } = step(dirs, run, "lane-prepare", { key: "US-1" });
  const tested = commit(lane, "badge.test");
  const obj = { opId: "land-cut", key: "US-1", base };

  await cutOff(t, dirs, run, "lane-land", obj, () => (dirs.story("US-1").files_changed || []).length > 0, { FAKE_OMNI_HANG_AFTER: "story files US-1" });
  const marker = appliedOf(dirs, run, "lane-land")["land-cut"];
  const again = step(dirs, run, "lane-land", obj);

  assert.deepEqual([marker.pending, marker.swapped], [true, tested]);
  assert.deepEqual([again.ok, again.landed, again.final, again.files], [true, true, tested, 2]);
  assert.deepEqual([sha(dirs, "refs/heads/deliver/board"), dirs.story("US-1").status, dirs.story("US-1").criteria[0].ticked], [tested, "done", true]);
});

test("lane-land leaves the story's folder alone when it is not its worktree on story/<key>, and says so: removed false", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed" })]);
  const { run, lane } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base } = step(dirs, run, "lane-prepare", { key: "US-1" });
  commit(lane, "badge.test");
  git(wt, "checkout", "-q", "-b", "other");

  const body = step(dirs, run, "lane-land", { key: "US-1", base });

  assert.deepEqual([body.landed, body.removed, dirs.story("US-1").status], [true, false, "done"]);
  assert.deepEqual([existsSync(wt), git(wt, "rev-parse", "--abbrev-ref", "HEAD").trim()], [true, "other"]);
});

test("lane-land checks that the landed tree is the tested one: a branch moved again right after the swap is an error, and the story is not done", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed" })]);
  const { run } = start(dirs);
  storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base, candidate } = step(dirs, run, "lane-prepare", { key: "US-1" });
  // Another writer puts the branch back at the base as soon as the swap is committed.
  const once = join(dirs.root, "race");
  writeFileSync(once, base);
  hook(dirs, "reference-transaction", [
    '[ "$1" = committed ] || exit 0',
    "while read old new ref; do",
    `  if [ "$ref" = refs/heads/deliver/board ] && [ -f "${once}" ]; then`,
    `    target=$(cat "${once}"); rm "${once}"`,
    '    git update-ref refs/heads/deliver/board "$target"',
    "  fi",
    "done",
  ].join("\n"));

  const body = step(dirs, run, "lane-land", { key: "US-1", base });

  const tree = (rev) => git(dirs.repo, "rev-parse", `${rev}^{tree}`).trim().slice(0, 7);
  assert.deepEqual([body.ok, body.error], [false, `deliver/board holds the tree ${tree(base)} after the landing, not ${tree(candidate)}, the tree of ${candidate.slice(0, 7)} that was tested`]);
  assert.deepEqual([sha(dirs, "refs/heads/deliver/board"), dirs.story("US-1").status], [base, "testing"]);
});

test("lane-base and lane-reset put the lane worktree back at the tip of deliver/<slug>, clean and detached", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, lane } = start(dirs);
  storyWork(dirs, run, "US-1");
  const tip = landOn(dirs, "deliver/board", "landed.rs");
  step(dirs, run, "lane-prepare", { key: "US-1" });
  const dirty = () => {
    writeFileSync(join(lane, "README"), "edited\n");
    writeFileSync(join(lane, "stray.txt"), "untracked\n");
  };

  dirty();
  const onBase = step(dirs, run, "lane-base");
  const atBase = [git(lane, "rev-parse", "HEAD").trim(), git(lane, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(lane, "status", "--porcelain")];
  git(lane, "checkout", "-q", "--detach", "refs/heads/story/US-1");
  dirty();
  const reset = step(dirs, run, "lane-reset");

  assert.deepEqual([onBase.tip, reset.tip], [tip, tip]);
  assert.deepEqual(atBase, [tip, "HEAD", ""]);
  assert.deepEqual([git(lane, "rev-parse", "HEAD").trim(), git(lane, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(lane, "status", "--porcelain")], [tip, "HEAD", ""]);
});

test("lane-candidate puts the lane worktree back at the candidate lane-prepare gave, clean and detached, without what the test author committed; a candidate that is not a commit's full hash is refused", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, lane } = start(dirs);
  storyWork(dirs, run, "US-1");
  const { candidate } = step(dirs, run, "lane-prepare", { key: "US-1" });
  commit(lane, "badge.test");
  writeFileSync(join(lane, "stray.txt"), "left behind\n");

  const body = step(dirs, run, "lane-candidate", { candidate });
  const odd = step(dirs, run, "lane-candidate", { candidate: "HEAD~1" });

  assert.deepEqual(pick(body), { ok: true, head: candidate });
  assert.deepEqual([git(lane, "rev-parse", "HEAD").trim(), git(lane, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(lane, "status", "--porcelain")], [candidate, "HEAD", ""]);
  assert.deepEqual([odd.ok, odd.error], [false, "the candidate is a commit's full hash, not HEAD~1"]);
});

// ---- the delivery folder ----------------------------------------------------------------

const work = (dirs) => join(dirs.root, "app-stories", "_deliver");
const landedRef = "refs/omni/landed/board";
const taskFile = (dirs) => join(dirs.repo, ".omni", "task-board.json");
const taskOf = (dirs) => JSON.parse(readFileSync(taskFile(dirs), "utf8"));
// Where a folder stands: its commit, what it has checked out (HEAD when detached) and what git status shows.
const where = (dir) => [git(dir, "rev-parse", "HEAD").trim(), git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(dir, "status", "--porcelain")];
const subjects = (dir, range) => git(dir, "log", "--format=%s", range).trim().split("\n");

// A task open in the delivery folder with one commit, as its implementer left it.
function taskWork(dirs, run, key, file = "badge.rs") {
  const opened = step(dirs, run, "task-open", { key });
  assert.equal(opened.ok, true, opened.error);
  return { dir: opened.dir, base: opened.base, head: commit(opened.dir, file) };
}

// The task changed README, and so did a branch `other` cut before it: a rebase
// onto other, or a cherry-pick of it, stops on that conflict.
function conflicting(dir) {
  writeFileSync(join(dir, "README"), "the task's README\n");
  git(dir, "commit", "-q", "-am", "feat: README");
  const head = git(dir, "rev-parse", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "other", "HEAD~1");
  writeFileSync(join(dir, "README"), "other\n");
  git(dir, "commit", "-q", "-am", "other README");
  git(dir, "checkout", "-q", "deliver/board");
  return head;
}

// Loaded into a step with --import, it holds the step right after it renamed
// a file to HOLD_AFTER, as writeJson does, or right before it removes the file
// HOLD_BEFORE, and makes the file HELD: the step is there to be cut off.
const HOLD_HOOK = `import fs from "node:fs";
const hold = () => {
  fs.writeFileSync(process.env.HELD, "");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
};
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  rename(from, to);
  if (String(to) === process.env.HOLD_AFTER) hold();
};
const rm = fs.rmSync;
fs.rmSync = (file, ...rest) => {
  if (String(file) === process.env.HOLD_BEFORE) hold();
  return rm(file, ...rest);
};
`;
// The environment that holds a step at the task's record: after it wrote it, or before it removes it.
function holdAt(dirs, when) {
  const file = join(dirs.root, "hold.mjs");
  writeFileSync(file, HOLD_HOOK);
  const held = join(dirs.root, "held");
  return { held, env: { NODE_OPTIONS: `--import=${pathToFileURL(file).href}`, [when]: taskFile(dirs), HELD: held } };
}

test("task-open makes the delivery worktree <stories dir>/_deliver when it is missing, with deliver/<slug> checked out, puts refs/omni/landed/<slug> at the branch's tip and records the task with that commit as its base; the checkout is untouched", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const tip = landOn(dirs, "deliver/board", "landed.rs");
  const { run } = start(dirs);
  const head = sha(dirs, "HEAD");

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, dir: work(dirs), base: tip, restored: false });
  assert.deepEqual(where(work(dirs)), [tip, "deliver/board", ""]);
  assert.deepEqual([sha(dirs, landedRef), taskOf(dirs)], [tip, { key: "US-1", base: tip }]);
  assert.deepEqual([sha(dirs, "HEAD"), git(dirs.repo, "rev-parse", "--abbrev-ref", "HEAD").trim(), git(dirs.repo, "status", "--porcelain")], [head, "main", ""]);
});

test("task-open of the task the record names resumes it where it stood: nothing is touched, its commits, what it left uncommitted and what it has checked out stay, and its recorded base comes back", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  writeFileSync(join(dir, "wip.rs"), "wip\n");
  git(dir, "checkout", "-q", "--detach");

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, dir, base, restored: false });
  assert.deepEqual(where(dir), [head, "HEAD", "?? wip.rs\n"]);
});

test("task-open refuses, for good, a delivery folder with another branch or a detached HEAD checked out, and leaves it as it is", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, tip } = start(dirs);
  const dir = work(dirs);
  git(dirs.repo, "worktree", "add", "-q", dir, "deliver/board");
  git(dir, "checkout", "-q", "-b", "side");

  const named = step(dirs, run, "task-open", { key: "US-1" });
  git(dir, "checkout", "-q", "--detach");
  const detached = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual([named.ok, named.retry, named.error], [false, false, `${dir} has the branch side checked out, not deliver/board, so US-1 cannot start in it`]);
  assert.deepEqual([detached.ok, detached.retry, detached.error], [false, false, `${dir} has a detached HEAD at ${tip.slice(0, 7)} checked out, not deliver/board, so US-1 cannot start in it`]);
  assert.deepEqual([where(dir), existsSync(taskFile(dirs))], [[tip, "HEAD", ""], false]);
});

test("task-open refuses a delivery folder with uncommitted changes, naming the files, which stay", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, tip } = start(dirs);
  const dir = work(dirs);
  git(dirs.repo, "worktree", "add", "-q", dir, "deliver/board");
  writeFileSync(join(dir, "README"), "edited\n");
  writeFileSync(join(dir, "stray.txt"), "untracked\n");

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `${dir} has uncommitted changes in 2 files (README, stray.txt), so US-1 cannot start in it`]);
  assert.deepEqual([where(dir), existsSync(taskFile(dirs))], [[tip, "deliver/board", " M README\n?? stray.txt\n"], false]);
});

test("task-open refuses a delivery folder that is not at the landed commit, naming the task that is open in it, whose commits and record stay", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");

  const body = step(dirs, run, "task-open", { key: "US-2" });

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `${dir} is at ${head.slice(0, 7)}, not at ${base.slice(0, 7)}, the landed commit of deliver/board, so US-2 cannot start in it: the task US-1 is open there, and ends with task-land or task-shelve`]);
  assert.deepEqual([where(dir), taskOf(dirs)], [[head, "deliver/board", ""], { key: "US-1", base }]);
});

test("a folder in the delivery worktree's place that is not a worktree of the checkout stops task-open, and is left as it is", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  mkdirSync(work(dirs));
  writeFileSync(join(work(dirs), "notes"), "mine\n");

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `${work(dirs)} is not a worktree of ${dirs.repo}, so it cannot be the delivery worktree; move it away`]);
  assert.deepEqual([readFileSync(join(work(dirs), "notes"), "utf8"), existsSync(taskFile(dirs))], ["mine\n", false]);
});

test("task-open brings the commits a shelved task kept on story/<key> back by a fast-forward when nothing landed since, and answers restored true", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  step(dirs, run, "task-shelve", { key: "US-1" });

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, dir, base, restored: true });
  assert.deepEqual([where(dir), taskOf(dirs)], [[head, "deliver/board", ""], { key: "US-1", base }]);
});

test("task-open brings a shelved task's commits back by a cherry-pick onto what landed since, oldest first, and the task's base is that landed commit", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const { dir } = taskWork(dirs, run, "US-1", "badge.rs");
  commit(dir, "label.rs");
  step(dirs, run, "task-shelve", { key: "US-1" });
  const other = taskWork(dirs, run, "US-2", "other.rs");
  step(dirs, run, "task-land", { key: "US-2", head: other.head });

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, dir, base: other.head, restored: true });
  assert.deepEqual(subjects(dir, `${other.head}..HEAD`), ["feat: label.rs", "feat: badge.rs"]);
  assert.deepEqual([git(dir, "rev-parse", "HEAD~2").trim(), ...where(dir).slice(1)], [other.head, "deliver/board", ""]);
  assert.deepEqual(taskOf(dirs), { key: "US-1", base: other.head });
});

test("a shelved task whose commits conflict with what landed since is opened all the same, with conflict true and the files: task-open undoes the cherry-pick, the folder is clean at the landed commit, and the commits stay on story/<key>", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const { dir } = step(dirs, run, "task-open", { key: "US-1" });
  // The first of the task's two commits is the one that conflicts: the cherry-pick stops with a commit left to pick.
  writeFileSync(join(dir, "README"), "the task's README\n");
  git(dir, "commit", "-q", "-am", "feat: README");
  const kept = commit(dir, "badge.rs");
  step(dirs, run, "task-shelve", { key: "US-1" });
  step(dirs, run, "task-open", { key: "US-2" });
  writeFileSync(join(dir, "README"), "what landed\n");
  git(dir, "commit", "-q", "-am", "feat: landed README");
  const landed = git(dir, "rev-parse", "HEAD").trim();
  step(dirs, run, "task-land", { key: "US-2", head: landed });

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, dir, base: landed, restored: false, conflict: true, files: ["README"], count: 1 });
  assert.deepEqual(where(dir), [landed, "deliver/board", ""]);
  assert.doesNotMatch(git(dir, "status"), /cherry-pick/i);
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), taskOf(dirs)], [kept, { key: "US-1", base: landed }]);
});

test("task-open refuses, for good, a shelved task whose commits cannot be brought back for another reason than a conflict, such as a commit that what landed since made empty, with git's message: the folder is clean at the landed commit, the commits stay on story/<key>, and no task is open", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const { dir, head: kept } = taskWork(dirs, run, "US-1", "badge.rs");
  step(dirs, run, "task-shelve", { key: "US-1" });
  // US-2 lands the very change US-1 kept.
  const other = taskWork(dirs, run, "US-2", "badge.rs");
  step(dirs, run, "task-land", { key: "US-2", head: other.head });

  const body = step(dirs, run, "task-open", { key: "US-1" });

  assert.deepEqual([body.ok, body.retry], [false, false]);
  assert.match(body.error, /^the commits of story\/US-1 could not be brought back onto deliver\/board: /);
  assert.deepEqual([where(dir), sha(dirs, "refs/heads/story/US-1"), existsSync(taskFile(dirs))], [[other.head, "deliver/board", ""], kept, false]);
  assert.doesNotMatch(git(dir, "status"), /cherry-pick/i);
});

test("a task-open cut off in the middle of bringing a shelved task's commits back is carried on by its repeat, which puts the folder back at the landed commit and brings them back again: each commit is there once", async (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const { dir } = taskWork(dirs, run, "US-1", "badge.rs");
  commit(dir, "label.rs");
  step(dirs, run, "task-shelve", { key: "US-1" });
  const other = taskWork(dirs, run, "US-2", "other.rs");
  step(dirs, run, "task-land", { key: "US-2", head: other.head });
  // The hook holds the cherry-pick after its first commit, once, for as long as the test's folders are there.
  const held = join(dirs.root, "held");
  hook(dirs, "post-commit", `[ -e "${held}" ] && exit 0; touch "${held}"; i=0; while [ -d "${dirs.root}" ] && [ $i -lt 300 ]; do sleep 0.1; i=$((i+1)); done`);
  const obj = { opId: "open-cut", key: "US-1" };

  await cutOff(t, dirs, run, "task-open", obj, () => existsSync(held));
  const half = subjects(dir, `${other.head}..HEAD`);
  const marker = appliedOf(dirs, run, "task-open")["open-cut"];
  const again = step(dirs, run, "task-open", obj);

  assert.deepEqual([half, marker.pending, marker.restoring], [["feat: badge.rs"], true, true]);
  assert.deepEqual(pick(again), { ok: true, dir, base: other.head, restored: true });
  assert.deepEqual(subjects(dir, `${other.head}..HEAD`), ["feat: label.rs", "feat: badge.rs"]);
  assert.deepEqual([...where(dir).slice(1), taskOf(dirs)], ["deliver/board", "", { key: "US-1", base: other.head }]);
});

test("a task-open cut off right after it wrote the task's record is answered by its repeat as the first try would have: restored true, though the repeat finds the task open and brings nothing back", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  step(dirs, run, "task-shelve", { key: "US-1" });
  const { held, env } = holdAt(dirs, "HOLD_AFTER");
  const obj = { opId: "open-cut", key: "US-1" };

  await cutOff(t, dirs, run, "task-open", obj, () => existsSync(held), env);
  const cut = [appliedOf(dirs, run, "task-open")["open-cut"].pending, taskOf(dirs)];
  const again = step(dirs, run, "task-open", obj);

  assert.deepEqual(cut, [true, { key: "US-1", base }]);
  assert.deepEqual(pick(again), { ok: true, dir, base, restored: true });
  assert.deepEqual(where(dir), [head, "deliver/board", ""]);
});

test("task-ready answers ready with the folder's HEAD, the commit to judge and land, for a task with a commit on deliver/<slug> and nothing uncommitted", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, head } = taskWork(dirs, run, "US-1");

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "ready", head });
  assert.deepEqual(where(dir), [head, "deliver/board", ""]);
});

test("task-ready gives dirty, with the files, for uncommitted changes in the delivery folder, which would not land, and leaves them", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir } = taskWork(dirs, run, "US-1");
  writeFileSync(join(dir, "README"), "left uncommitted\n");
  writeFileSync(join(dir, "notes.txt"), "untracked\n");

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "dirty", files: ["README", "notes.txt"], count: 2, reason: `${dir} has uncommitted changes in 2 files, which would not land: commit or discard them` });
  assert.equal(git(dir, "status", "--porcelain"), " M README\n?? notes.txt\n");
});

test("task-ready gives dirty for a rebase in progress in the delivery folder, which stays", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir } = step(dirs, run, "task-open", { key: "US-1" });
  conflicting(dir);
  assert.throws(() => git(dir, "rebase", "other"));

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "dirty", files: ["README"], count: 1, reason: `a rebase of deliver/board is in progress in ${dir}: finish it or abort it, and commit the task's work on deliver/board` });
  assert.ok(existsSync(join(dirs.repo, ".git", "worktrees", "_deliver", "rebase-merge")), "the rebase in progress stays");
});

test("task-ready gives dirty for a cherry-pick in progress in the delivery folder, which stays", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir } = step(dirs, run, "task-open", { key: "US-1" });
  conflicting(dir);
  assert.throws(() => git(dir, "cherry-pick", "other"));

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "dirty", files: ["README"], count: 1, reason: `a cherry-pick is in progress in ${dir}: finish it or abort it, and commit the task's work on deliver/board` });
  assert.ok(existsSync(join(dirs.repo, ".git", "worktrees", "_deliver", "CHERRY_PICK_HEAD")), "the cherry-pick in progress stays");
});

test("task-ready gives dirty for an index.lock that a stopped git command left in the delivery folder, and leaves it", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir } = taskWork(dirs, run, "US-1");
  const lock = join(dirs.repo, ".git", "worktrees", "_deliver", "index.lock");
  writeFileSync(lock, "");

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "dirty", files: [], count: 0, reason: `${dir} has ${lock}, which a git command that was stopped left, and every git command there that writes fails on it: remove it once no git command runs there` });
  assert.equal(existsSync(lock), true);
});

test("task-ready gives wrong_branch for a delivery folder on another branch, or on a detached HEAD with a commit that is not on deliver/<slug>, naming what is checked out and the commits that would not land; the folder stays as it is", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir } = taskWork(dirs, run, "US-1");
  git(dir, "checkout", "-q", "-b", "fix-badge");
  const loose = commit(dir, "fix.rs");

  const named = step(dirs, run, "task-ready", { key: "US-1" });
  git(dir, "checkout", "-q", "--detach");
  const headless = step(dirs, run, "task-ready", { key: "US-1" });

  const one = `${loose.slice(0, 7)} feat: fix.rs`;
  assert.deepEqual(pick(named), { ok: true, key: "US-1", outcome: "wrong_branch", head: "fix-badge", commits: [one], reason: `${dir} has the branch fix-badge checked out, not deliver/board: only deliver/board lands, so its 1 commit not on deliver/board would be lost (${one}). Commit on deliver/board` });
  assert.deepEqual(pick(headless), { ok: true, key: "US-1", outcome: "wrong_branch", head: null, commits: [one], reason: `${dir} has a detached HEAD at ${loose.slice(0, 7)} checked out, not deliver/board: only deliver/board lands, so its 1 commit not on deliver/board would be lost (${one}). Commit on deliver/board` });
  assert.deepEqual(where(dir), [loose, "HEAD", ""]);
});

test("task-ready puts a clean delivery folder with a detached HEAD at a commit of deliver/<slug>, as work-base leaves it, back on the branch, and judges the task there: the one case in which it writes", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  step(dirs, run, "work-base");
  const detached = where(dir);

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(detached, [base, "HEAD", ""]);
  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "ready", head });
  assert.deepEqual(where(dir), [head, "deliver/board", ""]);
});

test("task-ready gives rewound for a task that amended the commit it started from: what lands must hold everything that landed before", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  landOn(dirs, "deliver/board", "landed.rs");
  const { run } = start(dirs);
  const { dir, base } = step(dirs, run, "task-open", { key: "US-1" });
  git(dir, "commit", "-q", "--amend", "-m", "feat: landed.rs, reworded");
  const head = commit(dir, "badge.rs");

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "rewound", reason: `deliver/board is at ${head.slice(0, 7)} in ${dir}, which does not come after ${base.slice(0, 7)}, the commit the task started from: a commit that had landed was amended or reset away. Put the task's commits on top of ${base.slice(0, 7)}, and leave that commit and those before it as they are` });
  assert.deepEqual(where(dir), [head, "deliver/board", ""]);
});

test("task-ready gives rewound for a delivery folder whose HEAD was reset to behind the landed commit", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  landOn(dirs, "deliver/board", "landed.rs");
  const { run } = start(dirs);
  const { dir, base } = step(dirs, run, "task-open", { key: "US-1" });
  git(dir, "reset", "-q", "--hard", "HEAD~1");
  const behind = git(dir, "rev-parse", "HEAD").trim();

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual([body.outcome, body.reason], ["rewound", `deliver/board is at ${behind.slice(0, 7)} in ${dir}, which does not come after ${base.slice(0, 7)}, the commit the task started from: a commit that had landed was amended or reset away. Put the task's commits on top of ${base.slice(0, 7)}, and leave that commit and those before it as they are`]);
  assert.equal(sha(dirs, landedRef), base);
});

test("task-ready gives rewound for a HEAD that comes after the task's base but not after the landed commit, which moved since", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  // Another writer landed a commit that the folder does not hold.
  const aside = join(dirs.root, "aside");
  git(dirs.repo, "worktree", "add", "-q", "--detach", aside, base);
  const landed = commit(aside, "elsewhere.rs");
  git(dirs.repo, "update-ref", landedRef, landed);

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual([body.outcome, body.reason], ["rewound", `deliver/board is at ${head.slice(0, 7)} in ${dir}, which does not come after ${landed.slice(0, 7)}, the landed commit: a commit that had landed was amended or reset away. Put the task's commits on top of ${landed.slice(0, 7)}, and leave that commit and those before it as they are`]);
});

test("task-ready gives empty for a task with no commit since the commit it started from", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = step(dirs, run, "task-open", { key: "US-1" });

  const body = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, key: "US-1", outcome: "empty", reason: `deliver/board is at ${base.slice(0, 7)} in ${dir}, the commit the task started from: the task has no commit` });
});

test("task-ready refuses, for good, a key that is not the task open in the delivery folder: with no task open, and with another one, which it names", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);
  const { dir } = taskWork(dirs, run, "US-1");
  step(dirs, run, "task-shelve", { key: "US-1" });

  const none = step(dirs, run, "task-ready", { key: "US-1" });
  step(dirs, run, "task-open", { key: "US-1" });
  const other = step(dirs, run, "task-ready", { key: "US-2" });

  assert.deepEqual([none.ok, none.retry, none.error], [false, false, `US-1 is not the task open in ${dir}: task-open opens it`]);
  assert.deepEqual([other.ok, other.retry, other.error], [false, false, `US-2 is not the task open in ${dir}, US-1 is: task-open opens it`]);
});

test("a task-ready repeated with its opId gets its first answer back, whatever the folder holds by then; under a new opId the folder is judged again", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir } = taskWork(dirs, run, "US-1");
  const obj = { opId: "ready-1", key: "US-1" };

  const first = step(dirs, run, "task-ready", obj);
  writeFileSync(join(dir, "wip.rs"), "wip\n");
  const again = step(dirs, run, "task-ready", obj);
  const fresh = step(dirs, run, "task-ready", { key: "US-1" });

  assert.deepEqual([first.outcome, again, fresh.outcome], ["ready", first, "dirty"]);
});

test("work-base detaches the delivery folder at the landed commit, the code without the task, and deliver/<slug> keeps the task's commit", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");

  const body = step(dirs, run, "work-base");

  assert.deepEqual(pick(body), { ok: true, base });
  assert.deepEqual([where(dir), existsSync(join(dir, "badge.rs")), sha(dirs, "refs/heads/deliver/board")], [[base, "HEAD", ""], false, head]);
});

test("work-base refuses, for good, a delivery folder with uncommitted changes, which stay, and the folder stays on deliver/<slug>", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, head } = taskWork(dirs, run, "US-1");
  writeFileSync(join(dir, "wip.rs"), "wip\n");

  const body = step(dirs, run, "work-base");

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `${dir} has uncommitted changes in 1 file (wip.rs), which a checkout of the landed commit would lose or carry along`]);
  assert.deepEqual(where(dir), [head, "deliver/board", "?? wip.rs\n"]);
});

test("a work-base run again finds the delivery folder detached at the landed commit, leaves it there and answers the same", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = taskWork(dirs, run, "US-1");

  const first = step(dirs, run, "work-base");
  const again = step(dirs, run, "work-base");

  assert.deepEqual([pick(first), pick(again)], [{ ok: true, base }, { ok: true, base }]);
  assert.deepEqual(where(dir), [base, "HEAD", ""]);
});

test("work-back puts the delivery folder on deliver/<slug> again, at the task's commit, without what the check left on the landed commit: a file in the checkout's way does not stop it", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, head } = taskWork(dirs, run, "US-1");
  step(dirs, run, "work-base");
  writeFileSync(join(dir, "badge.rs"), "written by the check\n");
  writeFileSync(join(dir, "README"), "edited by the check\n");

  const body = step(dirs, run, "work-back");

  assert.deepEqual(pick(body), { ok: true, head });
  assert.deepEqual([where(dir), readFileSync(join(dir, "badge.rs"), "utf8")], [[head, "deliver/board", ""], "badge.rs\n"]);
});

test("a work-back run again finds the delivery folder on deliver/<slug> and leaves it as it is, with what is uncommitted there", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, head } = taskWork(dirs, run, "US-1");
  step(dirs, run, "work-base");
  step(dirs, run, "work-back");
  writeFileSync(join(dir, "wip.rs"), "wip\n");

  const again = step(dirs, run, "work-back");

  assert.deepEqual(pick(again), { ok: true, head });
  assert.deepEqual(where(dir), [head, "deliver/board", "?? wip.rs\n"]);
});

test("task-ready, work-base, work-back, work-clean and task-land refuse, for good, a run whose delivery folder is missing: task-open makes it", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, tip } = start(dirs);

  const bodies = [["task-ready", { key: "US-1" }], ["work-base", {}], ["work-back", {}], ["work-clean", { to: tip }], ["task-land", { key: "US-1", head: tip }]].map(([name, fields]) => step(dirs, run, name, fields));

  for (const body of bodies) assert.deepEqual([body.ok, body.retry, body.error], [false, false, `no delivery worktree ${work(dirs)}: task-open makes it`]);
  assert.deepEqual([existsSync(work(dirs)), git(dirs.repo, "for-each-ref", "refs/omni")], [false, ""]);
});

test("work-clean puts deliver/<slug> in the delivery folder back at a commit and throws away what is uncommitted, and says what: the commits made after it, edits and untracked files go, ignored files stay", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  writeFileSync(join(dirs.repo, ".gitignore"), ".omni/\ntarget/\n");
  git(dirs.repo, "commit", "-q", "-am", "ignore target");
  const { run } = start(dirs);
  const { dir, head } = taskWork(dirs, run, "US-1");
  // The verifier committed a test after the task was judged, and left more behind.
  commit(dir, "badge.test");
  writeFileSync(join(dir, "badge.rs"), "edited\n");
  writeFileSync(join(dir, "stray.txt"), "untracked\n");
  mkdirSync(join(dir, "target"));
  writeFileSync(join(dir, "target", "build.out"), "warm\n");

  const body = step(dirs, run, "work-clean", { to: head });

  assert.deepEqual(pick(body), { ok: true, discarded: ["badge.rs", "stray.txt"], count: 2, commits: 1 });
  assert.deepEqual([where(dir), existsSync(join(dir, "badge.test")), readFileSync(join(dir, "target", "build.out"), "utf8")], [[head, "deliver/board", ""], false, "warm\n"]);
});

test("work-clean refuses, for good, a commit that does not descend from the landed one, and the folder stays as it is", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const tip = landOn(dirs, "deliver/board", "landed.rs");
  const { run } = start(dirs);
  const { dir, head } = taskWork(dirs, run, "US-1");
  writeFileSync(join(dir, "wip.rs"), "wip\n");
  const before = sha(dirs, `${tip}^`);

  const body = step(dirs, run, "work-clean", { to: before });

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `${before} does not descend from ${tip.slice(0, 7)}, the landed commit of deliver/board`]);
  assert.deepEqual(where(dir), [head, "deliver/board", "?? wip.rs\n"]);
});

test("work-clean refuses, for good, a delivery folder that is not on deliver/<slug>: nothing is reset there", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  git(dir, "checkout", "-q", "--detach");
  writeFileSync(join(dir, "wip.rs"), "wip\n");

  const body = step(dirs, run, "work-clean", { to: base });

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `${dir} has a detached HEAD at ${head.slice(0, 7)} checked out, not deliver/board, so nothing is reset there`]);
  assert.deepEqual(where(dir), [head, "HEAD", "?? wip.rs\n"]);
});

test("a work-clean run again finds nothing left to throw away, and the delivery folder where the first one put it", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, head } = taskWork(dirs, run, "US-1");
  commit(dir, "badge.test");
  writeFileSync(join(dir, "stray.txt"), "untracked\n");

  const first = step(dirs, run, "work-clean", { to: head });
  const again = step(dirs, run, "work-clean", { to: head });

  assert.deepEqual([pick(first), pick(again)], [{ ok: true, discarded: ["stray.txt"], count: 1, commits: 1 }, { ok: true, discarded: [], count: 0, commits: 0 }]);
  assert.deepEqual(where(dir), [head, "deliver/board", ""]);
});

test("task-land moves refs/omni/landed/<slug> to the delivery folder's HEAD, the commit that was judged, and the task is done with its files, its criteria ticked and its findings resolved; run.json keeps the landing, and the record of the task is gone", (t) => {
  const criteria = [{ text: "The badge is red", human_check: false }, { text: "It looks right", human_check: true }];
  const dirs = scratch(t, [story("US-1", { status: "reviewed", criteria, findings: [{ stage: "review", text: "[attempt 1] The badge is blue", files: [], resolved: false }] })]);
  const { run } = start(dirs);
  const { dir, base } = taskWork(dirs, run, "US-1");
  const head = commit(dir, "badge.test");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });

  const body = step(dirs, run, "task-land", { key: "US-1", head });

  assert.deepEqual(pick(body), { ok: true, landed: true, base, final: head });
  assert.deepEqual([sha(dirs, landedRef), where(dir)], [head, [head, "deliver/board", ""]]);
  const done = dirs.story("US-1");
  assert.deepEqual([done.status, done.files_changed], ["done", ["badge.rs", "badge.test"]]);
  assert.deepEqual(done.criteria.map((c) => [c.ticked, !!c.pending]), [[true, false], [true, true]]);
  assert.deepEqual(done.findings.map((f) => f.resolved), [true]);
  assert.deepEqual(JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8")).landed, [{ key: "US-1", base, final: head }]);
  assert.equal(existsSync(taskFile(dirs)), false);
});

test("task-land of a task that was shelved before removes story/<key> and refs/omni/base/<key>: its commits have landed", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { head } = taskWork(dirs, run, "US-1");
  step(dirs, run, "task-shelve", { key: "US-1" });
  step(dirs, run, "task-open", { key: "US-1" });
  const kept = [git(dirs.repo, "branch", "--list", "story/US-1").trim(), git(dirs.repo, "for-each-ref", "--format=%(refname)", "refs/omni/base").trim()];

  const body = step(dirs, run, "task-land", { key: "US-1", head });

  assert.deepEqual(kept, ["story/US-1", "refs/omni/base/US-1"]);
  assert.deepEqual([body.landed, body.final, sha(dirs, landedRef)], [true, head, head]);
  assert.deepEqual([git(dirs.repo, "branch", "--list", "story/US-1"), git(dirs.repo, "for-each-ref", "refs/omni/base")], ["", ""]);
});

test("task-land refuses a delivery folder whose HEAD is not head, the commit that was judged: a commit made after it does not land unjudged, and the task stays open", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  const later = commit(dir, "after.rs");

  const body = step(dirs, run, "task-land", { key: "US-1", head });

  assert.deepEqual(pick(body), { ok: true, landed: false, reason: `the delivery worktree is at ${later.slice(0, 7)}, not at ${head.slice(0, 7)}, the commit that was checked` });
  assert.deepEqual([sha(dirs, landedRef), dirs.story("US-1").status, taskOf(dirs)], [base, "backlog", { key: "US-1", base }]);
});

test("task-land refuses a delivery folder with uncommitted changes: what lands must be what was checked", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  writeFileSync(join(dir, "badge.rs"), "fixed\n");

  const body = step(dirs, run, "task-land", { key: "US-1", head });

  assert.deepEqual(pick(body), { ok: true, landed: false, reason: "the delivery worktree has uncommitted changes in 1 file (badge.rs): what lands must be what was checked, so work-clean it and check it again" });
  assert.deepEqual([sha(dirs, landedRef), dirs.story("US-1").status], [base, "backlog"]);
});

test("task-land refuses a delivery folder that is not on deliver/<slug>", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  git(dir, "checkout", "-q", "--detach");

  const body = step(dirs, run, "task-land", { key: "US-1", head });

  assert.deepEqual(pick(body), { ok: true, landed: false, reason: `the delivery worktree has a detached HEAD at ${head.slice(0, 7)} checked out, not deliver/board` });
  assert.deepEqual([sha(dirs, landedRef), dirs.story("US-1").status], [base, "backlog"]);
});

test("task-land refuses a head that does not descend from the landed commit, as after an amend of it, and the landed ref stays", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const tip = landOn(dirs, "deliver/board", "landed.rs");
  const { run } = start(dirs);
  const { dir } = step(dirs, run, "task-open", { key: "US-1" });
  git(dir, "commit", "-q", "--amend", "-m", "feat: landed.rs, reworded");
  const head = commit(dir, "badge.rs");

  const body = step(dirs, run, "task-land", { key: "US-1", head });

  assert.deepEqual(pick(body), { ok: true, landed: false, reason: `${head.slice(0, 7)} does not descend from ${tip.slice(0, 7)}, the landed commit of deliver/board` });
  assert.deepEqual([sha(dirs, landedRef), dirs.story("US-1").status], [tip, "backlog"]);
});

test("a task-land cut off after it moved the ref is carried on by its repeat, which finds the ref at head already, writes what the first try did not, and answers with the base its marker kept", async (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed", criteria: [{ text: "The badge is red", human_check: false }] })]);
  const { run } = start(dirs);
  const { base, head } = taskWork(dirs, run, "US-1");
  const obj = { opId: "land-cut", key: "US-1", head };

  await cutOff(t, dirs, run, "task-land", obj, () => (dirs.story("US-1").files_changed || []).length > 0, { FAKE_OMNI_HANG_AFTER: "story files US-1" });
  const marker = appliedOf(dirs, run, "task-land")["land-cut"];
  const moved = sha(dirs, landedRef);
  const again = step(dirs, run, "task-land", obj);

  assert.deepEqual([marker.pending, marker.base, moved], [true, base, head]);
  assert.deepEqual(pick(again), { ok: true, landed: true, base, final: head });
  assert.deepEqual([sha(dirs, landedRef), dirs.story("US-1").status, dirs.story("US-1").criteria[0].ticked, existsSync(taskFile(dirs))], [head, "done", true, false]);
  assert.deepEqual(JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8")).landed, [{ key: "US-1", base, final: head }]);
});

test("task-shelve takes a task's commits off deliver/<slug>: they stay on story/<key>, with the commit they were made on in refs/omni/base/<key>, the folder is back at that commit, and the record of the task is gone", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = taskWork(dirs, run, "US-1", "badge.rs");
  const head = commit(dir, "label.rs");

  const body = step(dirs, run, "task-shelve", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, shelved: 2, discarded: [], count: 0 });
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), sha(dirs, "refs/omni/base/US-1")], [head, base]);
  assert.deepEqual([where(dir), sha(dirs, landedRef), existsSync(taskFile(dirs))], [[base, "deliver/board", ""], base, false]);
});

test("task-shelve throws away what the task left uncommitted, as park does, and says what; a task without a commit keeps no branch", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = step(dirs, run, "task-open", { key: "US-1" });
  writeFileSync(join(dir, "README"), "left uncommitted\n");
  writeFileSync(join(dir, "stray.txt"), "untracked\n");

  const body = step(dirs, run, "task-shelve", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, shelved: 0, discarded: ["README", "stray.txt"], count: 2 });
  assert.deepEqual([where(dir), git(dirs.repo, "branch", "--list", "story/US-1"), existsSync(taskFile(dirs))], [[base, "deliver/board", ""], "", false]);
});

test("a task-shelve cut off after its reset, before it cleared the record, is carried on by its repeat, which leaves story/<key> where the first try put it, not at the folder's HEAD, and answers with the commits it keeps", async (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  const { held, env } = holdAt(dirs, "HOLD_BEFORE");
  const obj = { opId: "shelve-cut", key: "US-1" };

  await cutOff(t, dirs, run, "task-shelve", obj, () => existsSync(held), env);
  const cut = [appliedOf(dirs, run, "task-shelve")["shelve-cut"].pending, where(dir), taskOf(dirs)];
  const again = step(dirs, run, "task-shelve", obj);

  assert.deepEqual(cut, [true, [base, "deliver/board", ""], { key: "US-1", base }]);
  assert.deepEqual(pick(again), { ok: true, shelved: 1, discarded: [], count: 0 });
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), sha(dirs, "refs/omni/base/US-1"), where(dir), existsSync(taskFile(dirs))], [head, base, [base, "deliver/board", ""], false]);
});

test("task-shelve of a key that is not the task open in the delivery folder does nothing and says so: with no task open, and with another one, whose work stays", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const { run } = start(dirs);

  const none = step(dirs, run, "task-shelve", { key: "US-2" });
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  writeFileSync(join(dir, "wip.rs"), "wip\n");
  const other = step(dirs, run, "task-shelve", { key: "US-2" });

  assert.deepEqual(pick(none), { ok: true, shelved: 0, discarded: [], count: 0, nothing: true, reason: `no task is open in ${work(dirs)}` });
  assert.deepEqual(pick(other), { ok: true, shelved: 0, discarded: [], count: 0, nothing: true, reason: `the task open in ${dir} is US-1, not US-2` });
  assert.deepEqual([where(dir), taskOf(dirs), git(dirs.repo, "branch", "--list", "story/*")], [[head, "deliver/board", "?? wip.rs\n"], { key: "US-1", base }, ""]);
});

test("task-shelve refuses, for good, a task whose delivery folder is gone, and its record stays", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = taskWork(dirs, run, "US-1");
  git(dirs.repo, "worktree", "remove", "--force", dir);

  const body = step(dirs, run, "task-shelve", { key: "US-1" });

  assert.deepEqual([body.ok, body.retry, body.error], [false, false, `no delivery worktree ${dir}: task-open makes it`]);
  assert.deepEqual(taskOf(dirs), { key: "US-1", base });
});

test("task-shelve of a task whose folder work-base left detached at the landed commit keeps the commits of deliver/<slug>, and puts the folder back on the branch", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base, head } = taskWork(dirs, run, "US-1");
  step(dirs, run, "work-base");

  const body = step(dirs, run, "task-shelve", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, shelved: 1, discarded: [], count: 0 });
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), where(dir)], [head, [base, "deliver/board", ""]]);
});

test("task-shelve of a task that left a detached HEAD with a commit of its own keeps that commit with those under it, and puts the folder back on deliver/<slug> at the base", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = taskWork(dirs, run, "US-1");
  git(dir, "checkout", "-q", "--detach");
  const loose = commit(dir, "fix.rs");

  const body = step(dirs, run, "task-shelve", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, shelved: 2, discarded: [], count: 0 });
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), where(dir)], [loose, [base, "deliver/board", ""]]);
});

test("task-shelve first ends what would stop it: an index.lock a stopped command left goes, and a rebase in progress is aborted, which gives the task's commit back for story/<key>", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = step(dirs, run, "task-open", { key: "US-1" });
  const head = conflicting(dir);
  assert.throws(() => git(dir, "rebase", "other"));
  const lock = join(dirs.repo, ".git", "worktrees", "_deliver", "index.lock");
  writeFileSync(lock, "");

  const body = step(dirs, run, "task-shelve", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, shelved: 1, discarded: [], count: 0 });
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), where(dir)], [head, [base, "deliver/board", ""]]);
  assert.deepEqual([existsSync(lock), existsSync(join(dirs.repo, ".git", "worktrees", "_deliver", "rebase-merge"))], [false, false]);
});

test("task-shelve ends a cherry-pick in progress and keeps what it picked: none is in progress after, so that the next task-open can bring commits back", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run } = start(dirs);
  const { dir, base } = step(dirs, run, "task-open", { key: "US-1" });
  conflicting(dir);
  git(dir, "checkout", "-q", "other");
  commit(dir, "more.rs");
  git(dir, "checkout", "-q", "-b", "side", "deliver/board~1");
  const first = commit(dir, "side.rs");
  git(dir, "checkout", "-q", "deliver/board");
  // side.rs is picked, then other's README stops the cherry-pick, with more.rs left to pick.
  assert.throws(() => git(dir, "cherry-pick", first, "other~1", "other"));
  const picked = git(dir, "rev-parse", "HEAD").trim();

  const body = step(dirs, run, "task-shelve", { key: "US-1" });

  assert.deepEqual(pick(body), { ok: true, shelved: 2, discarded: ["README"], count: 1 });
  assert.deepEqual([sha(dirs, "refs/heads/story/US-1"), where(dir)], [picked, [base, "deliver/board", ""]]);
  assert.doesNotMatch(git(dir, "status"), /cherry-pick/i);
});

test("a round in the delivery folder: a task is opened, committed, found ready and landed; the next is opened on what landed, committed and shelved; a later run opens it again, finds its commit back, and lands it", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const first = start(dirs);
  const one = taskWork(dirs, first.run, "US-1", "badge.rs");
  const ready = step(dirs, first.run, "task-ready", { key: "US-1" });
  const landed = step(dirs, first.run, "task-land", { key: "US-1", head: ready.head });
  const two = taskWork(dirs, first.run, "US-2", "label.rs");
  const shelved = step(dirs, first.run, "task-shelve", { key: "US-2" });

  const later = start(dirs, { op: "start-2", force: true });
  const opened = step(dirs, later.run, "task-open", { key: "US-2" });
  const again = step(dirs, later.run, "task-ready", { key: "US-2" });
  const done = step(dirs, later.run, "task-land", { key: "US-2", head: again.head });

  assert.deepEqual([one.base, ready.outcome, ready.head], [first.tip, "ready", one.head]);
  assert.deepEqual(pick(landed), { ok: true, landed: true, base: first.tip, final: one.head });
  assert.deepEqual([two.base, pick(shelved)], [one.head, { ok: true, shelved: 1, discarded: [], count: 0 }]);
  assert.deepEqual([later.ok, later.tip], [true, one.head]);
  assert.deepEqual(pick(opened), { ok: true, dir: one.dir, base: one.head, restored: true });
  assert.deepEqual([again.outcome, again.head], ["ready", two.head]);
  assert.deepEqual(pick(done), { ok: true, landed: true, base: one.head, final: two.head });
  assert.deepEqual([sha(dirs, landedRef), where(one.dir), dirs.story("US-1").status, dirs.story("US-2").status], [two.head, [two.head, "deliver/board", ""], "done", "done"]);
  assert.deepEqual([git(dirs.repo, "branch", "--list", "story/*"), git(dirs.repo, "for-each-ref", "refs/omni/base")], ["", ""]);
});

// ---- finish -----------------------------------------------------------------------------

test("finish stops the run's jobs that still run, posts the report on the run's thread from a body file, with the blocked stories and their threads from the board, keeps it as report.md, and gives the lock up", async (t) => {
  const dirs = scratch(t, [
    story("US-1", { status: "reviewed", criteria: [{ text: "The badge is red", human_check: false }, { text: "It looks right", human_check: true }] }),
    story("US-2", { blocked: true, links: [{ doc_id: "doc-spec", node_id: "n1", label: "spec" }, questionLink("th-1")] }),
    story("US-3", { blocked: true }),
    story("US-4", { status: "cancelled", blocked: true, links: [questionLink("th-2")] }),
  ], [thread("th-1", "US-2: Which red?")]);
  const { run, lane, thread: runThread } = start(dirs);
  const wt = storyWork(dirs, run, "US-1");
  const feat = git(wt, "rev-parse", "HEAD").trim().slice(0, 7);
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  const { base } = step(dirs, run, "lane-prepare", { key: "US-1" });
  const fast = step(dirs, run, "job-start", { name: "fast", key: "US-1", cmd: "true", cwd: lane });
  step(dirs, run, "job-wait", { id: fast.id, maxSeconds: 30 });
  const tests = commit(lane, "badge.test").slice(0, 7);
  step(dirs, run, "lane-land", { key: "US-1", base });
  const stack = step(dirs, run, "job-start", { name: "stack", key: "US-1", cmd: "sleep 30", cwd: lane });
  const { pgid } = jobOf(dirs, run, stack.id);
  const report = {
    outcomes: [{ key: "US-1", outcome: "done" }, { key: "US-2", outcome: "blocked", detail: "a question for the human" }],
    council: { settled: 2, majority: 1, asked: 1 },
    journeys: ["healthy: the badge flow works"],
    notes: ["The lane stopped once: the stack did not start."],
  };

  const body = step(dirs, run, "finish", { report });

  assert.deepEqual(pick(body), { ok: true, thread: runThread, posted: true, report: runFile(dirs, run, "report.md"), stopped: [stack.id], pr: null, pushed: false, why: "the checkout has no remote" });
  assert.ok(await eventually(() => gone(-pgid)), "the running job was stopped");
  assert.equal(existsSync(dirs.lock), false);
  const posts = dirs.state().threads.find((th) => th.id === runThread).posts;
  const text = readFileSync(body.report, "utf8");
  assert.deepEqual(posts, [{ summary: `Report of ${run}`, body: text }]);
  const post = dirs.state().calls.find((c) => c.argv[0] === "post" && c.argv[1] === runThread);
  assert.equal(existsSync(post.argv[post.argv.indexOf("--body-file") + 1]), false, "the body file is gone once posted");
  const [top, timings] = text.split("## Timings\n");
  assert.equal(top, `# board: build report of ${run}
No pull request: the checkout has no remote. The work is on the branch deliver/board.

The lane stopped once: the stack did not start.

## Built
- US-1 Story US-1: ${feat} feat: badge.rs; ${tests} feat: badge.test

## Waiting on a question
- US-2 Story US-2: thread th-1
- US-3 Story US-3: blocked

Answer on the track's Behaviour screen; the next build takes these tasks up.

## Failed
- none

## Waiting for another task
- none

## Not started
- none

## Not compared with its board
- none

## Pending human checks
- US-1: It looks right

## Council
- 2 questions settled by the council, 1 of them by a majority of 2, 1 sent to the human

## Journeys
- healthy: the badge flow works

`);
  const time = String.raw`(?:<1s|\d+s)`;
  assert.match(timings, new RegExp(String.raw`^The run took ${time}\.\n\n\| Story \| Total \| implementing \| review \| testing \| rebase \| fast \| stack \|\n\|---\|---\|---\|---\|---\|---\|---\|---\|\n\| US-1 \| ${time} \| - \| - \| ${time} \| ${time} \| ${time} \| ${time} \|\n\nA time with \(n\) after it adds up n of them: claims of the stage, rebases, or runs of the job\.\n$`));
});

const noReport = { outcomes: [], council: { settled: 0, asked: 0 } };

test("a finish that cannot read the board says so in the report's sections that come from it, instead of none", (t) => {
  const dirs = scratch(t, [story("US-1", { blocked: true, criteria: [{ text: "It looks right", human_check: true, pending: true }] })]);
  const { run, thread: runThread } = start(dirs);
  const down = join(dirs.root, "down");
  writeFileSync(down, "Connection refused\n");

  const body = step(dirs, run, "finish", { report: noReport }, { FAKE_OMNI_DOWN: down });

  const text = readFileSync(body.report, "utf8");
  assert.deepEqual([body.ok, dirs.state().threads.find((th) => th.id === runThread).posts.length], [true, 1]);
  for (const section of ["Waiting on a question", "Waiting for another task", "Not started", "Pending human checks"]) assert.ok(text.includes(`\n## ${section}\n- unknown: the board could not be read (Connection refused)\n\n`), text);
});

// The report's section with this heading, without it.
const sectionOf = (text, heading) => text.split(`\n## ${heading}\n`)[1].split("\n\n## ")[0];

test("the report lists each task once: waiting on an open question with its node path and recommendation, on an open thread, or blocked; parked with its last try's findings cut to 300 characters, or failed with its error's first line; waiting for another task through a chain with every key; else not started; and the boards not compared", (t) => {
  const attempt3 = [
    { stage: "review", text: "[attempt 1] Old one", files: [], resolved: true },
    { stage: "review", text: "[attempt 2] Still blue", files: [], resolved: false },
    { stage: "testing", text: `[attempt 3] ${"x".repeat(400)}`, files: [], resolved: false },
    { stage: "testing", text: "[attempt 3] The badge\n\nis blue", files: [], resolved: false },
  ];
  const dirs = scratch(t, [
    story("US-1", { blocked: true, decisions: [asked("Which red?", "q-1"), asked("How big?", "q-2"), asked("Done?", "q-3")] }),
    story("US-2", { blocked: true, links: [questionLink("th-1"), questionLink("th-2")] }),
    story("US-3", { blocked: true, decisions: [asked("Gone?", "q-9")] }),
    story("US-4", { findings: attempt3 }),
    story("US-5"),
    story("US-6", { blocked_by: ["US-7"] }),
    story("US-7", { blocked_by: ["US-4"] }),
    story("US-8", { blocked_by: ["US-12"] }),
    story("US-10", { findings: [{ stage: "review", text: "[attempt 3] Fixed since", files: [], resolved: true }] }),
    story("US-11", { status: "done" }),
    story("US-12", { status: "done" }),
  ], [thread("th-1", "US-2: Which red?"), thread("th-2", "US-2: Which size?", "Large")], {
    behaviour: { nodes: [{ id: "n1", path: "a" }], questions: [{ ...treeQuestion("q-1"), recommendation: "#c00" }, treeQuestion("q-2"), treeQuestion("q-3", "Yes")] },
  });
  const { run } = start(dirs);
  const report = {
    tries: 3,
    outcomes: [{ key: "US-5", outcome: "failed", detail: "\nthe courier returned nothing\nsecond line" }, { key: "US-4", outcome: "parked", detail: "failed 3 tries" }],
    council: { settled: 0, majority: 0, asked: 0 },
    uncompared: [{ key: "US-11", boards: ["b1", "b2"], reason: "The page did not open" }, { key: "US-12", boards: ["b3"], reason: "y".repeat(400) }],
  };

  const text = readFileSync(step(dirs, run, "finish", { report }).report, "utf8");

  assert.equal(sectionOf(text, "Waiting on a question"), [
    '- US-1 Story US-1: "Which red?" on a (recommended: #c00)',
    '- US-1 Story US-1: "How big?" on a',
    "- US-2 Story US-2: thread th-1",
    "- US-3 Story US-3: blocked: the question q-9 could not be read: not_found: no question q-9 in this track",
    "",
    "Answer on the track's Behaviour screen; the next build takes these tasks up.",
  ].join("\n"));
  assert.equal(sectionOf(text, "Failed"), [
    "- US-4 Story US-4: parked after 3 tries",
    `  - ${"x".repeat(299)}…`,
    "  - The badge is blue",
    "- US-5 Story US-5: failed: the courier returned nothing",
  ].join("\n"));
  assert.equal(sectionOf(text, "Waiting for another task"), "- US-6 Story US-6: waits for US-7, US-4\n- US-7 Story US-7: waits for US-4");
  assert.equal(sectionOf(text, "Not started"), "- US-8 Story US-8\n- US-10 Story US-10");
  assert.equal(sectionOf(text, "Not compared with its board"), `- US-11 Story US-11: b1, b2: The page did not open\n- US-12 Story US-12: b3: ${"y".repeat(300)}`);
  assert.equal(sectionOf(text, "Journeys"), "- none");
  assert.deepEqual(text.split("\n").filter((l) => l.startsWith("## ")), ["## Built", "## Waiting on a question", "## Failed", "## Waiting for another task", "## Not started", "## Not compared with its board", "## Pending human checks", "## Council", "## Journeys", "## Timings"]);
});

test("the report lists a parked task's finding without the end of the failed check's output, which the finding on the board keeps: what a check printed reaches neither the pull request's text nor the Run thread", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const { run, lane, thread: runThread } = start(dirs);
  const printed = "DATABASE_URL=postgres://app:s3cret@db.example.com/app";
  const { id } = step(dirs, run, "job-start", { name: "stack", cmd: `echo ${printed}; exit 1`, cwd: lane });
  step(dirs, run, "job-wait", { id, maxSeconds: 30 });
  step(dirs, run, "finding", { key: "US-1", stage: "testing", findings: [{ text: "The stack check failed.", files: [], job: id }] });

  const body = step(dirs, run, "finish", { report: { ...noReport, tries: 1 } });

  const text = readFileSync(body.report, "utf8");
  assert.equal(sectionOf(text, "Failed"), "- US-1 Story US-1: parked after 1 tries\n  - The stack check failed.");
  assert.ok(!text.includes("s3cret"), text);
  assert.ok(!dirs.state().threads.find((th) => th.id === runThread).posts[0].body.includes("s3cret"));
  assert.equal(dirs.story("US-1").findings[0].text, `[attempt 1] The stack check failed.\n\nThe end of its output:\n\`\`\`\n${printed}\n\`\`\``);
});

test("the report lists a setup task that landed under Built, with the commits up to its head, and closes Waiting on a question with no line about answers when no task waits", (t) => {
  const { dirs, run } = setupRun(t, [setupStory("US-1", { status: "implementing" })]);
  gitInit(dirs);
  const first = commit(dirs.repo, "README").slice(0, 7);
  const second = commit(dirs.repo, "main.rs").slice(0, 7);
  step(dirs, run, "setup-land", { key: "US-1" });

  const text = readFileSync(step(dirs, run, "finish", { report: noReport }).report, "utf8");

  assert.equal(sectionOf(text, "Built"), `- US-1 Set up the project: ${first} feat: README; ${second} feat: main.rs`);
  assert.equal(sectionOf(text, "Waiting on a question"), "- none");
});

test("a finish whose post failed keeps the report as report.md, gives the lock up, and says it may be tried again; its repeat with the same opId goes on without the lock and posts the report once", (t) => {
  const dirs = scratch(t);
  const { run, thread: runThread } = start(dirs);
  const obj = { opId: "finish-1", report: noReport };
  const threads = dirs.state().threads;
  // omni cannot find the Run thread for a while.
  dirs.edit((s) => { s.threads = []; });

  const failed = step(dirs, run, "finish", obj);
  const lockAfter = existsSync(dirs.lock);
  dirs.edit((s) => { s.threads = threads; });
  const again = step(dirs, run, "finish", obj);

  assert.deepEqual([failed.ok, failed.posted, failed.retry, failed.report, lockAfter], [false, false, true, runFile(dirs, run, "report.md"), false]);
  assert.match(failed.error, /^the report could not be posted: /);
  assert.deepEqual(pick(again), { ok: true, thread: runThread, posted: true, report: failed.report, stopped: [], pr: null, pushed: false, why: "the checkout has no remote" });
  assert.deepEqual(dirs.state().threads.find((th) => th.id === runThread).posts.map((p) => [p.summary, p.body]), [[`Report of ${run}`, readFileSync(failed.report, "utf8")]]);
  assert.equal(existsSync(dirs.lock), false);
});

test("a finish cut off right after its post finds the report on the Run thread, and its repeat does not post it again", async (t) => {
  const dirs = scratch(t);
  const { run, thread: runThread } = start(dirs);
  const obj = { opId: "finish-cut", report: noReport };
  const posts = () => dirs.state().threads.find((th) => th.id === runThread).posts;

  await cutOff(t, dirs, run, "finish", obj, () => posts().length === 1, { FAKE_OMNI_HANG_AFTER: `post ${runThread}` });
  const again = step(dirs, run, "finish", obj);

  assert.deepEqual([again.ok, again.posted], [true, true]);
  assert.deepEqual(posts().map((p) => p.summary), [`Report of ${run}`]);
  assert.equal(existsSync(dirs.lock), false);
});

test("the report's timings sort the job columns by name, show a time under a second as <1s, say what a count means, open no stage for a claim the board refused, and time the rebase apart from the lane's checkout", (t) => {
  const dirs = scratch(t, [story("US-1", { status: "reviewed" }), story("US-2")]);
  const { run, lane } = start(dirs);
  storyWork(dirs, run, "US-1");
  step(dirs, run, "claim", { key: "US-1", stage: "testing" });
  // The lane's checkout takes 2 s, and the rebase none of it.
  hook(dirs, "post-checkout", '[ -d "$(git rev-parse --git-path rebase-merge)" ] || sleep 2');
  step(dirs, run, "lane-prepare", { key: "US-1" });
  // Their ids sort the other way: US-1-zeta-1 before US-2-alpha-1.
  for (const [key, name] of [["US-1", "zeta"], ["US-2", "alpha"]]) step(dirs, run, "job-wait", { id: step(dirs, run, "job-start", { name, key, cmd: "true", cwd: lane }).id, maxSeconds: 30 });
  const refused = step(dirs, run, "claim", { key: "US-1", stage: "review" });

  const body = step(dirs, run, "finish", { report: noReport });

  assert.equal(refused.ok, false);
  const timings = readFileSync(body.report, "utf8").split("## Timings\n")[1];
  const time = String.raw`(?:<1s|\d+s)`;
  assert.match(timings, new RegExp(String.raw`^The run took ${time}\.\n\n\| Story \| Total \| implementing \| review \| testing \| rebase \| alpha \| zeta \|\n\|---\|---\|---\|---\|---\|---\|---\|---\|\n\| US-1 \| ${time} \| - \| - \| [1-9]\d*s \| <1s \| - \| <1s \|\n\| US-2 \| ${time} \| - \| - \| - \| - \| <1s \| - \|\n\nA time with \(n\) after it adds up n of them: claims of the stage, rebases, or runs of the job\.\n$`), timings);
});

test("the report's timings count a rework as the start of implementing: the time a task's next try takes is under implementing, not under the stage that sent it back", async (t) => {
  const dirs = scratch(t, [story("US-1", { status: "implemented" })]);
  const { run } = start(dirs);
  step(dirs, run, "claim", { key: "US-1", stage: "review" });
  step(dirs, run, "finding", { key: "US-1", stage: "review", findings: [{ text: "The badge is blue", files: [] }] });
  step(dirs, run, "rework", { key: "US-1" });
  // The implementer of the second try takes 3 s.
  await pause(3000);
  step(dirs, run, "context", { key: "US-1" });

  const body = step(dirs, run, "finish", { report: noReport });

  const timings = readFileSync(body.report, "utf8").split("## Timings\n")[1];
  assert.match(timings, /\n\| US-1 \| \d+s \| (?:[3-9]|\d\d)s \| (?:<1s|[12]s) \| - \| - \|\n/, timings);
});

// ---- the pull request -------------------------------------------------------------------

const fakeGh = fileURLToPath(new URL("./fixtures/fake-gh.mjs", import.meta.url));
// The fake gh first on PATH, its state in the scratch folder; `script` puts
// shell lines before it hands over to the fake.
function withGh(dirs, state = null, script = "") {
  const statePath = join(dirs.root, "gh-state.json");
  if (state) writeFileSync(statePath, JSON.stringify({ prs: [], calls: [], fail: null, ...state }));
  writeFileSync(join(dirs.root, "bin", "gh"), `#!/bin/sh\n${script}exec "${process.execPath}" "${fakeGh}" "$@"\n`);
  chmodSync(join(dirs.root, "bin", "gh"), 0o755);
  dirs.env.FAKE_GH_STATE = statePath;
  const read = () => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : { prs: [], calls: [] });
  return { read, calls: () => read().calls.map((c) => c.argv) };
}
// A bare repository in the scratch folder as the checkout's remote, with main pushed to it.
function withRemote(dirs, name = "origin") {
  const bare = join(dirs.root, `${name}.git`);
  git(dirs.root, "init", "-q", "--bare", bare);
  git(dirs.repo, "remote", "add", name, bare);
  git(dirs.repo, "push", "-q", name, "main");
  return { bare, at: (ref) => (spawnSync("git", ["-C", bare, "rev-parse", "--verify", "--quiet", ref], { encoding: "utf8" }).stdout || "").trim() };
}
const secondLine = (file) => readFileSync(file, "utf8").split("\n")[1];

test("finish pushes deliver/<slug> to the remote of the base branch and opens one pull request into the base, titled with the track, whose body is the report without its second line, which names the pull request on the Run thread and in report.md", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const remote = withRemote(dirs, "upstream");
  git(dirs.repo, "config", "branch.main.remote", "upstream");
  const gh = withGh(dirs);
  const { run, thread: runThread } = start(dirs);
  const tip = landOn(dirs, "deliver/board", "badge.rs");

  const body = step(dirs, run, "finish", { report: noReport });

  assert.deepEqual([body.ok, body.pr, body.pushed, body.why], [true, { url: "https://example.com/pr/1", created: true }, true, null]);
  assert.equal(remote.at("refs/heads/deliver/board"), tip);
  const text = readFileSync(body.report, "utf8");
  const [title, second, ...rest] = text.split("\n");
  assert.equal(second, "Pull request: https://example.com/pr/1");
  const [pr] = gh.read().prs;
  assert.deepEqual([pr.head, pr.base, pr.title, pr.body], ["deliver/board", "main", "board", [title, ...rest].join("\n")]);
  assert.deepEqual(gh.calls().map((argv) => argv.slice(0, -1)), [["pr", "list", "--head", "deliver/board", "--state", "open", "--json"], ["pr", "create", "--base", "main", "--head", "deliver/board", "--title", "board", "--body-file"]]);
  assert.equal(dirs.state().threads.find((th) => th.id === runThread).posts[0].body, text);
  assert.equal(existsSync(dirs.lock), false);
});

test("finish pushes nothing and opens no pull request, and the report's second line says why and names the branch, with the first reason that holds: no branch checked out, no remote, the base not on the remote, no gh, gh that cannot list pull requests, a branch with nothing the base lacks; a setup run that never opened the repository says the track has no branch yet", (t) => {
  const cases = [
    ["the checkout has no branch checked out", (dirs) => { withRemote(dirs); withGh(dirs); git(dirs.repo, "checkout", "-q", "--detach"); }],
    ["the checkout has no remote", (dirs) => { withGh(dirs); }],
    ["main is not on origin", (dirs) => { withGh(dirs); git(dirs.repo, "remote", "add", "origin", join(dirs.root, "nowhere.git")); }],
    ["the gh command is not installed", (dirs) => {
      withRemote(dirs);
      // Only omni and git on PATH.
      symlinkSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(dirs.root, "bin", "git"));
      dirs.env.PATH = join(dirs.root, "bin");
    }],
    ["gh cannot list pull requests on origin: HTTP 502: Bad Gateway", (dirs) => { withRemote(dirs); withGh(dirs, { fail: "\nHTTP 502: Bad Gateway\nmore" }); }],
    ["deliver/board holds nothing that main lacks", (dirs) => { withRemote(dirs); withGh(dirs); }, false],
  ];
  for (const [why, prepare, ahead = true] of cases) {
    const dirs = scratch(t, [story("US-1")]);
    prepare(dirs);
    const { run } = start(dirs);
    if (ahead) landOn(dirs, "deliver/board", "badge.rs");

    const body = step(dirs, run, "finish", { report: noReport });

    assert.deepEqual([body.ok, body.pr, body.pushed, body.why], [true, null, false, why], why);
    assert.equal(secondLine(body.report), `No pull request: ${why}. The work is on the branch deliver/board.`);
    const ghState = join(dirs.root, "gh-state.json");
    const created = existsSync(ghState) ? JSON.parse(readFileSync(ghState, "utf8")).calls.filter((c) => c.argv[1] === "create") : [];
    assert.deepEqual(created, [], why);
    const bare = join(dirs.root, "origin.git");
    if (existsSync(bare)) assert.equal(spawnSync("git", ["-C", bare, "rev-parse", "--verify", "--quiet", "refs/heads/deliver/board"]).status, 1, why);
  }
  const { dirs, run } = setupRun(t);
  const body = step(dirs, run, "finish", { report: noReport });
  assert.deepEqual([body.pr, body.pushed, body.why, secondLine(body.report)], [null, false, "the track has no branch yet", "No pull request: the track has no branch yet."]);
});

test("a push or a gh pr create that fails does not stop finish: the report is posted with the error's first line as why the pull request is missing, and the lock is given up", (t) => {
  const pushing = scratch(t, [story("US-1")]);
  withRemote(pushing);
  withGh(pushing);
  const first = start(pushing);
  landOn(pushing, "deliver/board", "badge.rs");
  git(pushing.repo, "remote", "set-url", "origin", join(pushing.root, "gone.git"));

  const failedPush = step(pushing, first.run, "finish", { report: noReport });

  assert.deepEqual([failedPush.ok, failedPush.posted, failedPush.pr, failedPush.pushed], [true, true, null, false]);
  assert.match(failedPush.why, /gone\.git/);
  assert.equal(secondLine(failedPush.report), `No pull request: ${failedPush.why}. The work is on the branch deliver/board.`);
  assert.equal(existsSync(pushing.lock), false);

  const creating = scratch(t, [story("US-1")]);
  const remote = withRemote(creating);
  withGh(creating, null, 'if [ "$2" = create ]; then printf "\\nGraphQL: the head is not on the remote\\n" >&2; exit 1; fi\n');
  const second = start(creating);
  const tip = landOn(creating, "deliver/board", "badge.rs");

  const failedCreate = step(creating, second.run, "finish", { report: noReport });

  assert.deepEqual([failedCreate.ok, failedCreate.posted, failedCreate.pr, failedCreate.pushed, failedCreate.why], [true, true, null, true, "GraphQL: the head is not on the remote"]);
  assert.equal(remote.at("refs/heads/deliver/board"), tip);
  assert.equal(secondLine(failedCreate.report), "No pull request: GraphQL: the head is not on the remote. The work is on the branch deliver/board.");
  assert.equal(existsSync(creating.lock), false);
});

test("a later run updates the open pull request of deliver/<slug>: it pushes, replaces its body with the new report and creates none; a gh pr edit that fails is a failed create", (t) => {
  const open = { number: 4, url: "https://example.com/pr/4", head: "deliver/board", base: "main", state: "open", title: "board", headRefOid: null, body: "Old report\n" };
  const dirs = scratch(t, [story("US-1")]);
  const remote = withRemote(dirs);
  const gh = withGh(dirs, { prs: [open] });
  const { run } = start(dirs);
  const tip = landOn(dirs, "deliver/board", "badge.rs");

  const body = step(dirs, run, "finish", { report: noReport });

  assert.deepEqual([body.pr, body.pushed, body.why], [{ url: "https://example.com/pr/4", created: false }, true, null]);
  assert.equal(remote.at("refs/heads/deliver/board"), tip);
  const [title, , ...rest] = readFileSync(body.report, "utf8").split("\n");
  assert.deepEqual(gh.read().prs.map((pr) => [pr.number, pr.body]), [[4, [title, ...rest].join("\n")]]);
  assert.deepEqual(gh.calls().map((argv) => argv.slice(0, 3)), [["pr", "list", "--head"], ["pr", "edit", "4"]]);
  assert.equal(secondLine(body.report), "Pull request: https://example.com/pr/4");

  const failing = scratch(t, [story("US-1")]);
  withRemote(failing);
  withGh(failing, { prs: [open] }, 'if [ "$2" = edit ]; then echo "GraphQL: could not edit" >&2; exit 1; fi\n');
  const second = start(failing);
  landOn(failing, "deliver/board", "badge.rs");

  const failed = step(failing, second.run, "finish", { report: noReport });

  assert.deepEqual([failed.ok, failed.pr, failed.pushed, failed.why], [true, null, true, "GraphQL: could not edit"]);
  assert.equal(secondLine(failed.report), "No pull request: GraphQL: could not edit. The work is on the branch deliver/board.");
});

// deliver/<slug> at a tip X that HEAD does not hold, and HEAD at a commit X lacks.
function divergedBranch(dirs) {
  const old = landOn(dirs, "deliver/board", "badge.rs");
  const head = commit(dirs.repo, "other.rs");
  return { old, head };
}
const mergedPr = (oid) => ({ number: 2, url: "https://example.com/pr/2", head: "deliver/board", base: "main", state: "merged", title: "board", headRefOid: oid, body: "" });

test("repo-open starts deliver/<slug> again at HEAD, by a compare-and-swap from its tip, when they have diverged and gh lists a merged pull request whose head was that tip: it logs so, and .omni/restarted-<slug> keeps the old tip; start does the same, and a later restart keeps the oldest tip there", (t) => {
  const dirs = scratch(t, [setupStory("US-1"), story("US-2")]);
  withRemote(dirs);
  const { run } = start(dirs);
  dirs.edit((s) => { s.stories[0].status = "done"; });
  const { old, head } = divergedBranch(dirs);
  const gh = withGh(dirs, { prs: [mergedPr(old)] });

  const body = step(dirs, run, "repo-open", {});

  assert.deepEqual([body.ok, body.tip, sha(dirs, "refs/heads/deliver/board")], [true, head, head]);
  assert.ok(body.log.includes(`deliver/board starts again at ${head.slice(0, 7)}: its pull request was merged`), body.log.join("\n"));
  const restartedFile = (d) => join(d.repo, ".omni", "restarted-board");
  assert.equal(readFileSync(restartedFile(dirs), "utf8").trim(), old);
  assert.deepEqual(gh.calls(), [["pr", "list", "--head", "deliver/board", "--state", "merged", "--json", "headRefOid"]]);

  const normal = scratch(t, [story("US-1")]);
  withRemote(normal);
  const branch = divergedBranch(normal);
  withGh(normal, { prs: [mergedPr(branch.old)] });

  const started = start(normal);

  assert.deepEqual([started.ok, started.tip, started.restarted], [true, branch.head, undefined]);
  assert.ok(started.log.includes(`deliver/board starts again at ${branch.head.slice(0, 7)}: its pull request was merged`), started.log.join("\n"));
  assert.equal(readFileSync(restartedFile(normal), "utf8").trim(), branch.old);
  step(normal, started.run, "finish", { report: noReport });
  const later = { old: landOn(normal, "deliver/board", "count.rs"), head: commit(normal.repo, "later.rs") };
  withGh(normal, { prs: [mergedPr(later.old)] });

  const again = start(normal, { op: "start-later" });

  assert.deepEqual([again.ok, again.tip], [true, later.head], again.error);
  assert.equal(readFileSync(restartedFile(normal), "utf8").trim(), branch.old);
});

test("repo-open and start refuse deliver/<slug> and HEAD that have diverged when no merged pull request has the branch's tip, or gh is missing: the branch stays", (t) => {
  for (const [what, prepare] of [
    ["another tip merged", (dirs) => withGh(dirs, { prs: [mergedPr("0".repeat(40)), { ...mergedPr(null), state: "open" }] })],
    ["gh that fails", (dirs) => withGh(dirs, { fail: "HTTP 502" })],
    ["no gh", (dirs) => {
      symlinkSync(execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim(), join(dirs.root, "bin", "git"));
      dirs.env.PATH = join(dirs.root, "bin");
    }],
  ]) {
    const dirs = scratch(t, [setupStory("US-1"), story("US-2")]);
    withRemote(dirs);
    const { run } = start(dirs);
    dirs.edit((s) => { s.stories[0].status = "done"; });
    const { old } = divergedBranch(dirs);
    prepare(dirs);

    const body = step(dirs, run, "repo-open", {});

    assert.deepEqual([body.ok, body.retry], [false, false], what);
    assert.match(body.error, /^deliver\/board and HEAD have diverged/, what);
    assert.equal(sha(dirs, "refs/heads/deliver/board"), old, what);
    dirs.edit((s) => { s.stories[0].status = "backlog"; });
    step(dirs, run, "finish", { report: noReport });
    dirs.edit((s) => { s.stories[0].status = "done"; });
    const again = start(dirs, { op: "start-again" });
    assert.deepEqual([again.ok, again.error], [false, body.error], what);
  }
});

test("after a restart finish pushes with a lease on the merged tip: a remote branch still there moves; one deleted after the merge is made again; one that moved elsewhere is a failed push and stays", (t) => {
  const cases = [
    ["at the merged tip", () => {}, true],
    ["deleted", (dirs) => git(dirs.repo, "push", "-q", "origin", ":refs/heads/deliver/board"), true],
    ["moved", (dirs) => git(dirs.repo, "push", "-q", "-f", "origin", "main:refs/heads/deliver/board"), false],
  ];
  for (const [what, remoteChange, pushed] of cases) {
    const dirs = scratch(t, [story("US-1")]);
    const remote = withRemote(dirs);
    const { old } = divergedBranch(dirs);
    git(dirs.repo, "push", "-q", "origin", "deliver/board");
    remoteChange(dirs);
    const before = remote.at("refs/heads/deliver/board");
    const gh = withGh(dirs, { prs: [mergedPr(old)] });
    const { run } = start(dirs);
    const tip = landOn(dirs, "deliver/board", "count.rs");

    const body = step(dirs, run, "finish", { report: noReport });

    assert.equal(body.pushed, pushed, `${what}: ${body.why}`);
    if (pushed) {
      assert.deepEqual([remote.at("refs/heads/deliver/board"), body.pr, gh.read().prs.filter((pr) => pr.state === "open").length], [tip, { url: "https://example.com/pr/3", created: true }, 1], what);
    } else {
      assert.deepEqual([remote.at("refs/heads/deliver/board"), body.pr], [before, null], what);
      assert.equal(body.why, "! [rejected] deliver/board -> deliver/board (stale info)", what);
    }
  }
});

test("every gh call names the repository of the remote's URL when it has the shape of a hosted one: finish's list and create, and start's look for a merged pull request; a local path names none", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const remote = withRemote(dirs);
  git(dirs.repo, "remote", "set-url", "origin", "https://example.com/acme/app.git");
  git(dirs.repo, "config", "remote.origin.pushurl", remote.bare);
  const gh = withGh(dirs);
  const { run } = start(dirs);
  const tip = landOn(dirs, "deliver/board", "badge.rs");

  const body = step(dirs, run, "finish", { report: noReport });

  assert.deepEqual([body.pushed, body.why, remote.at("refs/heads/deliver/board")], [true, null, tip]);
  assert.deepEqual(gh.calls().map((argv) => [argv[1], argv.slice(-2)]), [["list", ["--repo", "example.com/acme/app"]], ["create", ["--repo", "example.com/acme/app"]]]);

  for (const [url, repo] of [["git@example.com:acme/app.git", ["--repo", "example.com/acme/app"]], ["ssh://git@example.com/acme/app", ["--repo", "example.com/acme/app"]], [null, []]]) {
    const restarting = scratch(t, [story("US-1")]);
    const bare = withRemote(restarting).bare;
    if (url) {
      git(restarting.repo, "remote", "set-url", "origin", url);
      git(restarting.repo, "config", "remote.origin.pushurl", bare);
    }
    const { old } = divergedBranch(restarting);
    const calls = withGh(restarting, { prs: [mergedPr(old)] });

    const started = start(restarting);

    assert.equal(started.ok, true, started.error);
    assert.deepEqual(calls.calls(), [["pr", "list", "--head", "deliver/board", "--state", "merged", "--json", "headRefOid", ...repo]], url);
  }
});

test("a restart's lease outlives the run that made it: run 1 starts deliver/<slug> again and lands nothing, run 2 lands a task and its push moves the remote branch from the merged tip and removes .omni/restarted-<slug>", (t) => {
  const dirs = scratch(t, [story("US-1")]);
  const remote = withRemote(dirs);
  const { old } = divergedBranch(dirs);
  git(dirs.repo, "push", "-q", "origin", "deliver/board");
  withGh(dirs, { prs: [mergedPr(old)] });
  const first = start(dirs);

  const nothing = step(dirs, first.run, "finish", { report: noReport });

  assert.deepEqual([nothing.pushed, remote.at("refs/heads/deliver/board")], [false, old], nothing.why);
  const second = start(dirs, { op: "start-2" });
  assert.equal(second.ok, true, second.error);
  const tip = landOn(dirs, "deliver/board", "count.rs");

  const body = step(dirs, second.run, "finish", { report: noReport });

  assert.equal(body.pushed, true, body.why);
  assert.equal(remote.at("refs/heads/deliver/board"), tip);
  assert.equal(existsSync(join(dirs.repo, ".omni", "restarted-board")), false);
});

test("a task branch cut from deliver/<slug> before its pull request was squash-merged lands after the restart, also runs later: lane-prepare moves only the task's own commits onto the new tip", (t) => {
  const dirs = scratch(t, [story("US-1"), story("US-2")]);
  const remote = withRemote(dirs);
  const { run } = start(dirs);
  // US-1 landed in two commits; US-2 was cut after them and has work of its own.
  landOn(dirs, "deliver/board", "badge.rs");
  const edit = join(dirs.root, "land-edit");
  git(dirs.repo, "worktree", "add", "-q", edit, "deliver/board");
  writeFileSync(join(edit, "badge.rs"), "badge.rs, counted\n");
  git(edit, "commit", "-q", "-am", "feat: count badges");
  git(dirs.repo, "worktree", "remove", edit);
  const old = sha(dirs, "refs/heads/deliver/board");
  const wt = storyWork(dirs, run, "US-2", "count.rs");
  step(dirs, run, "finish", { report: noReport });
  // The pull request is merged by squash: one commit on main with US-1's end result.
  writeFileSync(join(dirs.repo, "badge.rs"), "badge.rs, counted\n");
  git(dirs.repo, "add", "badge.rs");
  git(dirs.repo, "commit", "-q", "-m", "feat: board (#2)");
  withGh(dirs, { prs: [mergedPr(old)] });
  const second = start(dirs, { op: "start-2" });
  assert.equal(second.ok, true, second.error);
  // Another task lands and is pushed, so the restart's lease is used up.
  const pushed = landOn(dirs, "deliver/board", "later.rs");
  assert.equal(step(dirs, second.run, "finish", { report: noReport }).pushed, true);
  assert.equal(remote.at("refs/heads/deliver/board"), pushed);
  const third = start(dirs, { op: "start-3" });

  const body = step(dirs, third.run, "lane-prepare", { key: "US-2" });

  assert.deepEqual(pick(body), { ok: true, key: "US-2", outcome: "ready", base: pushed, candidate: sha(dirs, "refs/heads/story/US-2") });
  assert.deepEqual(git(wt, "log", "--format=%s", `${pushed}..HEAD`).trim().split("\n"), ["feat: count.rs"]);
});

test("a pull request's body longer than 60,000 characters goes without its Timings; still longer, it is cut so that it and a last line naming the Run thread are 60,000 characters at most, and that line comes only when text was cut", () => {
  const timings = `\n\n## Timings\n${"t".repeat(5000)}\n`;
  const fits = `# f: build report of r\n\n${"a".repeat(58000)}${timings}`;
  const without = `# f: build report of r\n\n${"a".repeat(58000)}\n`;
  const long = `# f: build report of r\n\n${"a".repeat(70000)}${timings}`;

  assert.equal(prBody(without, "r"), without);
  assert.equal(prBody(fits, "r"), without);
  const cutOne = prBody(long, "r");
  assert.ok(cutOne.length <= 60000, String(cutOne.length));
  assert.ok(cutOne.endsWith("\n\nThe full report is on the Run thread of r in OmniState.\n"), cutOne.slice(-100));
  assert.ok(cutOne.startsWith("# f: build report of r\n\naaa"));
  assert.ok(!cutOne.includes("## Timings"));
});

// ---- the size of what a courier carries back ----------------------------------------------

test("no output the script reads passes 2,000 characters, however long a story's text, criteria, decisions and findings, a thread's answer or a job's log: a courier copies every byte back", (t) => {
  const huge = (label, n) => `${label}: ${'a "quoted" line\\ with a backslash, and a new one\n'.repeat(n)}`;
  const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const files = many(30, (j) => `src/a-rather-long-folder-name/and-a-longer-file-name-${j}.rs`);
  const big = {
    title: huge("title", 10),
    text: huge("story", 2000),
    criteria: many(30, (i) => ({ text: huge(`criterion ${i}`, 40), human_check: i % 5 === 0 })),
    decisions: many(30, (i) => ({ question: huge(`question ${i}`, 40), choice: huge(`choice ${i}`, 40), by: i % 2 ? "agent" : "human" })),
    findings: [
      ...many(10, (i) => ({ stage: "review", text: `[attempt 1] ${huge(`answered ${i}`, 80)}`, files, resolved: true })),
      ...many(10, (i) => ({ stage: "review", text: `[attempt 1] ${huge(`open ${i}`, 80)}`, files, resolved: false })),
      ...many(10, (i) => ({ stage: "testing", text: `[attempt 2] ${huge(`check ${i}`, 80)}`, files: [], resolved: false })),
      ...many(5, (i) => ({ stage: "testing", text: huge(`conflict ${i}`, 80), files, resolved: false })),
    ],
    files_planned: files,
    links: [{ doc_id: "doc-spec", node_id: "n1", label: huge("label", 5) }],
  };
  const dirs = scratch(t, [
    story("US-1", big),
    story("US-2", { ...big, status: "implemented" }),
    story("US-3", { ...big, blocked: true, links: [questionLink("th-1")] }),
  ], [thread("th-1", huge("US-3: which?", 40), huge("the answer", 200))], { docs: { "doc-spec": `<p data-omni-id="n1">${huge("doc", 2000)}</p>` } });
  const sizes = [];
  // A step as a courier runs it, with the length of what it printed.
  const sized = (argv) => {
    const r = spawnSync(process.execPath, [helper, ...argv], { cwd: dirs.repo, env: dirs.env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const body = JSON.parse(r.stdout).body;
    assert.equal(body.ok, true, `${argv[0]}: ${body.error}`);
    sizes.push([argv[0], r.stdout.length]);
    return body;
  };
  const go = (name, fields = {}) => sized(stepArgv(dirs, run, name, { opId: `${name}-${++ops}`, ...fields }));
  const { run, lane } = sized(startArgv());

  go("checks-set", { checks: { seed: "./seed", lint: "./lint" } });
  go("unblock-pass");
  go("clarity-pending");
  for (const key of ["US-1", "US-2", "US-3"]) go("context", { key });
  go("decision", { key: "US-1", question: huge("a new question", 100), choice: huge("a new choice", 100), by: "agent" });
  go("clarity-record", { key: "US-1" });
  go("list");
  go("claim", { key: "US-1", stage: "implementing" });
  const wt = go("worktree", { key: "US-1" }).path;
  commit(wt, "badge.rs");
  go("files", { key: "US-1" });
  go("move", { key: "US-1", to: "implemented" });
  go("claim", { key: "US-1", stage: "review" });
  go("move", { key: "US-1", to: "reviewed" });
  go("claim", { key: "US-1", stage: "testing" });
  const { base, candidate } = go("lane-prepare", { key: "US-1" });
  const { id } = go("job-start", { name: "fast", key: "US-1", cmd: `i=0; while [ $i -lt 2000 ]; do echo "error \\"$i\\" at C:\\\\path\\\\to\\\\file.rs, line $i"; i=$((i+1)); done; exit 1`, cwd: lane });
  go("job-wait", { id, maxSeconds: 30 });
  go("job-kill", { id });
  go("lane-clean");
  go("lane-base");
  go("lane-reset");
  go("lane-candidate", { candidate });
  go("lane-land", { key: "US-1", base });
  go("claim", { key: "US-2", stage: "review" });
  go("finding", { key: "US-2", stage: "testing", findings: [{ text: huge("a check failed", 100), files, job: id }, { text: huge("a defect", 100), files }], counts: true });
  go("rework", { key: "US-2" });
  go("release", { key: "US-2" });
  go("thread-open", { key: "US-2", title: huge("US-2: a question", 5), body: huge("the options", 200), job: id });
  go("park", { key: "US-2" });
  go("unblock", { key: "US-2" });
  // The batches the script sends carry several bodies in one answer.
  const together = (...list) => sized(stepArgv(dirs, run, "batch", { opId: `batch-${++ops}`, steps: list.map(([name, fields = {}]) => ({ name, fields })) }));
  together(["unblock-pass"], ["clarity-pending"]);
  together(["claim", { key: "US-2", stage: "implementing" }], ["context", { key: "US-2" }], ["worktree", { key: "US-2" }]);
  together(["release", { key: "US-2" }], ["context", { key: "US-1" }], ["context", { key: "US-2" }], ["context", { key: "US-3" }]);
  go("block", { key: "US-2" });
  go("sleep", { seconds: 0 });
  go("finish", { report: { outcomes: [{ key: "US-1", outcome: "done" }, { key: "US-2", outcome: "failed", detail: huge("an error", 100) }], council: { settled: 1, asked: 1 }, journeys: [huge("a journey", 100)], notes: [huge("a note", 100)] } });

  t.diagnostic(`the largest outputs: ${JSON.stringify([...sizes].sort((a, b) => b[1] - a[1]).slice(0, 3))}`);
  const over = sizes.filter(([, n]) => n > 2000);
  assert.deepEqual(over, [], `the largest: ${JSON.stringify([...sizes].sort((a, b) => b[1] - a[1]).slice(0, 5))}`);
  assert.ok(sizes.length >= 39, sizes.length);
});

// ---- a run across parts -----------------------------------------------------------------

// A slice cut across two parts: US-1, on the track svc of the part svc in the
// checkout svc, blocks US-2 on the track board; US-3 on board waits on
// nothing, and US-4 on svc is no task of the run's.
function twoParts(t, us1 = {}, extra = {}) {
  return scratch(t, [story("US-1", { track: "svc", ...us1 }), story("US-2", { track: "board", blocked_by: ["US-1"] }), story("US-3", { track: "board" }), story("US-4", { track: "svc" })], [], extra, { svc: true });
}
const svcSha = (dirs, rev) => git(dirs.svc, "rev-parse", rev).trim();
const detachedAt = (dir) => [git(dir, "rev-parse", "HEAD").trim(), git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim()];

test("a start whose track waits on a task of another part's track opens that part's repository too: deliver/<slug of the start track> at its HEAD, its lane and its tip worktree detached there, its lock under the run's id, .omni/ excluded; run.json keeps the unit, and the body gives it to the script; a track that waits on no other opens nothing more and asks omni nothing more", (t) => {
  const dirs = twoParts(t);

  const body = start(dirs);

  assert.equal(body.ok, true, body.error);
  const head = svcSha(dirs, "HEAD");
  assert.deepEqual(body.units, [{ track: "svc", part: "svc", root: dirs.svc, laneDir: dirs.svcLane, branch: "deliver/board", checks: body.checks, tip: head, tipDir: dirs.svcTip, tree: false }]);
  assert.deepEqual([body.branch, body.lane, body.root], ["deliver/board", dirs.lane, dirs.repo]);
  assert.equal(svcSha(dirs, "refs/heads/deliver/board"), head);
  assert.deepEqual([detachedAt(dirs.svcLane), detachedAt(dirs.svcTip)], [[head, "HEAD"], [head, "HEAD"]]);
  assert.deepEqual([readLock(dirs).run, JSON.parse(readFileSync(dirs.svcLock, "utf8")).run], [body.run, body.run]);
  assert.match(readFileSync(join(dirs.svc, ".git", "info", "exclude"), "utf8"), /^\.omni\/$/m);
  const info = JSON.parse(readFileSync(runFile(dirs, body.run, "run.json"), "utf8"));
  assert.deepEqual([info.slug, info.units], ["board", { svc: { part: "svc", root: dirs.svc, partDir: "api", needs: ["US-1"], checks: body.checks, tip: head, base: "main" } }]);

  const alone = scratch(t, [story("US-1", { track: "board" }), story("US-2", { track: "svc" })], [], {}, { svc: true });
  const one = start(alone);
  assert.equal(one.ok, true, one.error);
  const runJson = JSON.parse(readFileSync(runFile(alone, one.run, "run.json"), "utf8"));
  assert.deepEqual([one.units, runJson.units, runJson.slug, existsSync(alone.svcLock), existsSync(join(alone.root, "svc-stories"))], [undefined, undefined, undefined, false, false]);
  assert.deepEqual(alone.state().calls.filter((c) => ["track", "part"].includes(c.argv[0])), []);
});

test("a start whose foreign part has no folder linked here, or one outside a git checkout, stops before any work, naming the part and the omni link command, and leaves no lock and no thread", (t) => {
  for (const [what, path, error] of [
    ["no folder", null, /^the part svc of the track svc, whose US-1 the track board waits on, has no folder linked here \(not_linked: .*\): run omni link <project> --part svc=<path> in the folder that holds it, then start again$/],
    ["no checkout", "elsewhere", /elsewhere, the folder of the part svc of the track svc, is not in a git checkout with a commit: run omni link <project> --part svc=<path> with the part's folder in its checkout, then start again$/],
  ]) {
    const dirs = twoParts(t);
    if (path) mkdirSync(join(dirs.root, path));
    dirs.edit((s) => { s.parts.svc = path && join(dirs.root, path); });

    const body = start(dirs);

    assert.deepEqual([body.ok, body.retry], [false, false], what);
    assert.match(body.error, error, what);
    assert.deepEqual([existsSync(dirs.lock), existsSync(dirs.svcLock), dirs.state().threads, git(dirs.svc, "branch", "--list", "deliver/board")], [false, false, [], ""], what);
  }
});

test("list gives the foreign tasks the run builds first, with trackOf naming their track, then the start track's; a task of the foreign track the run does not build is left out", (t) => {
  const dirs = twoParts(t);
  const { run } = start(dirs);

  const body = step(dirs, run, "list");

  assert.deepEqual([body.pickable, body.trackOf, body.waiting], [["US-1", "US-3"], { "US-1": "svc" }, []]);
});

test("a foreign task's steps, sent with its track, act in its part's repository: its worktree, lane-prepare and lane-land there, which moves that repository's deliver/<slug> and its tip worktree and leaves the start repository alone; run.json's landing names the track and the repository, its dependant becomes pickable, and the report names both; a track the run does not build is refused", (t) => {
  const dirs = twoParts(t, { status: "reviewed" });
  const { run, tip: appTip } = start(dirs);
  const head = svcSha(dirs, "HEAD");

  const wt = step(dirs, run, "worktree", { key: "US-1", track: "svc" });
  assert.deepEqual(pick(wt), { ok: true, key: "US-1", path: join(dirs.root, "svc-stories", "US-1"), branch: "story/US-1", created: true });
  commit(wt.path, "api/endpoint.rs");
  step(dirs, run, "claim", { key: "US-1", stage: "testing", track: "svc" });
  const prepared = step(dirs, run, "lane-prepare", { key: "US-1", track: "svc" });
  assert.deepEqual([prepared.outcome, prepared.base, detachedAt(dirs.svcLane)], ["ready", head, [prepared.candidate, "HEAD"]]);

  const landed = step(dirs, run, "lane-land", { key: "US-1", base: prepared.base, track: "svc" });

  assert.deepEqual([landed.ok, landed.landed, landed.final], [true, true, prepared.candidate]);
  assert.deepEqual([svcSha(dirs, "refs/heads/deliver/board"), detachedAt(dirs.svcTip)], [prepared.candidate, [prepared.candidate, "HEAD"]]);
  assert.deepEqual([sha(dirs, "refs/heads/deliver/board"), git(dirs.repo, "branch", "--list", "story/*")], [appTip, ""]);
  assert.equal(dirs.story("US-1").status, "done");
  assert.deepEqual(JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8")).landed, [{ key: "US-1", base: head, final: prepared.candidate, track: "svc", root: dirs.svc }]);
  assert.deepEqual(step(dirs, run, "list").pickable, ["US-2", "US-3"]);
  const nowhere = step(dirs, run, "list", { track: "nope" });
  assert.deepEqual([nowhere.ok, nowhere.error], [false, `no track "nope" in run ${run}, which builds board, svc`]);

  const body = step(dirs, run, "finish", { report: noReport });

  const text = readFileSync(body.report, "utf8");
  assert.equal(secondLine(body.report), "Pull requests: app: none, the checkout has no remote; the work is on the branch deliver/board; svc: none, the checkout has no remote; the work is on the branch deliver/board");
  assert.ok(text.includes(`\n## Built\n- US-1 Story US-1 (track svc): in svc: ${prepared.candidate.slice(0, 7)} feat: api/endpoint.rs\n`), text);
  assert.ok(text.includes("\n## Not started\n- US-2 Story US-2\n- US-3 Story US-3\n\n"), text);
  assert.deepEqual([existsSync(dirs.lock), existsSync(dirs.svcLock)], [false, false]);
});

test("every job of a run with a foreign part gets OMNI_PART_<PART>_ROOT, the tip worktree of its repository, and OMNI_PART_<PART>_DIR, the part's folder there", (t) => {
  const dirs = twoParts(t);
  const { run, lane } = start(dirs);
  const out = join(dirs.root, "env.txt");

  const job = step(dirs, run, "job-start", { name: "stack_up", cmd: `printf '%s\\n%s\\n' "$OMNI_PART_SVC_ROOT" "$OMNI_PART_SVC_DIR" > '${out}'`, cwd: lane, waitSeconds: 30 });

  assert.deepEqual([job.ok, job.done, job.result.ok], [true, true, true]);
  assert.equal(readFileSync(out, "utf8"), `${dirs.svcTip}\n${join(dirs.svcTip, "api")}\n`);
});

test("finish in a run across two repositories pushes each one's deliver/<slug> and opens a pull request in each, both titled with the start track and with the report as their text, whose second line lists both; the locks of both are given up and the Run thread gets one report", (t) => {
  const dirs = twoParts(t);
  const app = withRemote(dirs);
  git(dirs.repo, "remote", "set-url", "origin", "https://example.com/acme/app.git");
  git(dirs.repo, "config", "remote.origin.pushurl", app.bare);
  const svcBare = join(dirs.root, "svc-origin.git");
  git(dirs.root, "init", "-q", "--bare", svcBare);
  git(dirs.svc, "remote", "add", "origin", "https://example.com/acme/svc.git");
  git(dirs.svc, "config", "remote.origin.pushurl", svcBare);
  git(dirs.svc, "push", "-q", "origin", "main");
  const gh = withGh(dirs);
  const { run, thread: runThread } = start(dirs);
  const appTip = landOn(dirs, "deliver/board", "badge.rs");
  const svcTip = landOn({ root: dirs.root, repo: dirs.svc }, "deliver/board", "endpoint.rs");

  const body = step(dirs, run, "finish", { report: noReport });

  assert.deepEqual([body.ok, body.pr, body.prs.map((p) => [p.root, p.pr && p.pr.url, p.pushed, p.why])], [true, { url: "https://example.com/pr/1", created: true }, [[dirs.repo, "https://example.com/pr/1", true, null], [dirs.svc, "https://example.com/pr/2", true, null]]]);
  assert.deepEqual([app.at("refs/heads/deliver/board"), git(svcBare, "rev-parse", "refs/heads/deliver/board").trim()], [appTip, svcTip]);
  const [title, second, ...rest] = readFileSync(body.report, "utf8").split("\n");
  assert.equal(second, "Pull requests: app: https://example.com/pr/1; svc: https://example.com/pr/2");
  assert.deepEqual(gh.read().prs.map((pr) => [pr.repo, pr.head, pr.base, pr.title, pr.body]), [["example.com/acme/app", "deliver/board", "main", "board", [title, ...rest].join("\n")], ["example.com/acme/svc", "deliver/board", "main", "board", [title, ...rest].join("\n")]]);
  assert.equal(dirs.state().threads.find((th) => th.id === runThread).posts.length, 1);
  assert.deepEqual([existsSync(dirs.lock), existsSync(dirs.svcLock)], [false, false]);
});

test("the base of a run is the branch each of its repositories had checked out at the start, which run.json keeps: after the human switched branch in both checkouts, tests-due still counts from the merge-base with it and finish pushes to its remote and opens the pull request into it; a run.json without a base, of a run started before it was kept, takes the branch checked out", (t) => {
  const dirs = twoParts(t);
  const svc = { root: dirs.root, repo: dirs.svc };
  withRemote(dirs);
  withRemote(svc, "upstream");
  git(dirs.svc, "config", "branch.main.remote", "upstream");
  const gh = withGh(dirs);
  const { run } = start(dirs);
  const heads = [sha(dirs, "HEAD"), svcSha(dirs, "HEAD")];
  landOn(dirs, "deliver/board", "badge.rs");
  landOn(svc, "deliver/board", "endpoint.rs");
  // The human switches branch in both checkouts during the run, to look at what landed.
  for (const repo of [dirs.repo, dirs.svc]) git(repo, "checkout", "-q", "-b", "look", "deliver/board");

  const from = [step(dirs, run, "tests-due").from, step(dirs, run, "tests-due", { track: "svc" }).from];
  const body = step(dirs, run, "finish", { report: noReport });

  assert.deepEqual(from, heads);
  // look is on neither remote. Neither remote names a hosted repository, so
  // the fake gh keeps one pull request for both: svc updates the one app opened.
  assert.deepEqual(body.prs.map((p) => [p.pushed, p.why]), [[true, null], [true, null]]);
  assert.deepEqual(gh.read().prs.map((pr) => pr.base), ["main"]);

  const old = scratch(t, [story("US-1")]);
  withRemote(old);
  withGh(old);
  const before = start(old);
  landOn(old, "deliver/board", "badge.rs");
  const file = runFile(old, before.run, "run.json");
  const { base, ...info } = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify(info));
  git(old.repo, "checkout", "-q", "-b", "look");

  const fell = step(old, before.run, "finish", { report: noReport });

  assert.deepEqual([base, fell.pushed, fell.why], ["main", false, "look is not on origin"]);
});

test("a foreign task's steps of the delivery folder, sent with its track, act in its part's repository: its folder <stories dir>/_deliver, its record and its landed ref are there, and the start repository gets none; run.json's landing names the track and the repository", (t) => {
  const dirs = twoParts(t, { status: "reviewed" });
  const { run } = start(dirs);
  const base = svcSha(dirs, "HEAD");
  const dir = join(dirs.root, "svc-stories", "_deliver");

  const opened = step(dirs, run, "task-open", { key: "US-1", track: "svc" });
  const head = commit(dir, "api/endpoint.rs");
  const ready = step(dirs, run, "task-ready", { key: "US-1", track: "svc" });
  const record = JSON.parse(readFileSync(join(dirs.svc, ".omni", "task-board.json"), "utf8"));
  const landed = step(dirs, run, "task-land", { key: "US-1", head, track: "svc" });

  assert.deepEqual(pick(opened), { ok: true, dir, base, restored: false });
  assert.deepEqual([ready.outcome, ready.head, record], ["ready", head, { key: "US-1", base }]);
  assert.deepEqual(pick(landed), { ok: true, landed: true, base, final: head });
  assert.deepEqual([svcSha(dirs, "refs/omni/landed/board"), where(dir), dirs.story("US-1").status], [head, [head, "deliver/board", ""], "done"]);
  assert.deepEqual([existsSync(work(dirs)), git(dirs.repo, "for-each-ref", "refs/omni"), existsSync(taskFile(dirs))], [false, "", false]);
  assert.deepEqual(JSON.parse(readFileSync(runFile(dirs, run, "run.json"), "utf8")).landed, [{ key: "US-1", base, final: head, track: "svc", root: dirs.svc }]);
});
