---
name: omni-proof
description: Work out how a track's work is proven and write it into OmniState as the track's test rig, which says what must be started, how a tester signs in and gets data, and has a probe for every outcome in the behaviour tree, each line run once before any task is cut. Use when a track's how is settled and the human wants to know its work can be verified, when a track's rig stopped working, or says 'omni-proof'.
---

Write a track's **test rig** into OmniState, before anyone builds the track: the instructions a tester in the delivery run follows for each task. It starts what the task needs, tests, and stops what it started, so nothing runs between tasks. The rig is one doc in the track, titled `Test rig`, in the pillar `architecture`.

The commands are the repository's own: its scripts for linting, testing, starting and stopping. The rig picks the ones this track needs, and adds what the track needs on top: sign-in, tokens, data, and a **probe** per outcome.

A rig holds what you **ran**. Every line in it is a command or an observation from this run; what you could not run stands under `Unproven` with the reason.

You write it alone, with one exception: a sign-in only a person can make ([Sign-in and tokens](#sign-in-and-tokens)). The human reads the result and answers with comments.

## Start

1. Read the track from `OMNI_TRACK`; without it, ask the human which track. Follow the Start steps of the `omni` skill, with a run name such as `proof-1` and the role `proof`. When `omni whoami` answers `not_found`, the folder's link points at a project that is gone: stop and tell the human to run `omni link`.
2. Find `Operations`: `omni doc list --track "<name>" --pillar architecture`. A track whose tasks were cut without a how has none: go on, and take its parts as step 3 says.
3. Read what exists:
   - **Parts**: the `Parts` table of `Operations` gives every owning part with its folder and reach. Without that table, in a how written before it existed or in a track with no how, take the parts from the folder's link (`omni link --json`), from the tracks named `<this track's name> · <part>` (`omni track list`) and from the opening lines of `Operations` where there is one, and say so in the doc.
   - **Guides**: per part its `Setup guide` (`omni doc list --part "<part>" --pillar spec`), and the project's (`--global`). A project set up by its first task has `Setup` in `architecture` instead.
   - **Scripts**: in each part's folder (`omni part where <part>`), the repository's own commands: its package scripts, its make or task-runner targets, and the dev scripts its guide names.
   - **Behaviour tree**: `omni behaviour list --json` gives every node. Then read each **branch once**: `omni behaviour read <node>` for every node that has leaves below it prints the nodes above it, its decisions and the rules that reach it. For a leaf, take only its own text: `omni behaviour read <leaf> --json | jq '{node, questions}'`, since the rest repeats its branch.
   - **Design**: `omni doc list --track "<name>" --pillar ui`.
   - An earlier `Test rig` in the track: then [Run again](#run-again) comes first.
4. Tell the human what you found, one line per source:

   > Parts: web (same checkout), booking-api (local). Guides: both. Scripts: dev, lint and test in web; run and test in booking-api's Makefile. Tree: 3 stories, 27 leaves settled, 2 waiting. Earlier rig: none.

## The code's checks

The repository's commands that check the code with nothing running: lint, typecheck, the unit tests. Run each once, per part the track changes, and record the command and the seconds it took. Done when each ran to its end; one that fails on the code as it stands is recorded as failing, with its last lines.

## What starts

Pick the smallest set of parts that can show the track's outcomes.

- **From local code**: the track's part, and every owning part of a new or changed operation or table.
- **From elsewhere**: each other part the flows pass through, from where its guide says a local run gets it: a deployed development environment, or a stand-in.

Then bring it all up once, in the order the parts need. Per part, record how it runs (`local code`, `deployed: <environment>` or `stand-in`), the script of the repository that started it, the seconds it took and its **ready sign**: what tells a script it is up (an address that answers, a log line). Done when every ready sign showed.

- A copy the human already has running is theirs: use it, leave it running, and record its start as `not run: a copy was up`.
- A part that must run from local code and has no local way goes under [Unproven](#unproven).
- A secret is named by its file and what it must hold; its value stays unread.

## Sign-in and tokens

Per part a tester talks to, which of three ways it has:

- `seed`: a command creates a test user and hands out its session, key or sign-in. Each tester runs it for a user of its own.
- `saved session`: a service outside the machine takes the password, so the human signs in first. Their session, with its cookies and tokens, is stored in a file, and every tester starts its browser from that file.
- `none`.

To tell the first two apart, list the hosts the sign-in page calls: a host outside the machine that takes the password means `saved session`. An agent types a sign-in only into a form whose calls all stay on the machine.

A token one part needs to call another is named by where it comes from, never by its value.

A `saved session` whose file is missing or has run out is the one thing you ask the human for:

1. Open a visible browser on the sign-in page and ask the human to sign in there (with agent-browser: `agent-browser --headed --session signin open <url>`).
2. Store the session in `~/.config/omni/sessions/<project>/<part>.json`, readable by the user only (`agent-browser --session signin state save <file>`, then `chmod 600`). The file holds live tokens: pass its path to the browser tool, and leave its content unread.
3. Start a fresh session from the file and open a page only a signed-in user gets. That is the first probe of the [dry run](#dry-run).
4. Record in the doc the file's path, the two commands that renew it, and how long a session lasts where the sign-in service says.

When the human is away or says no, put the sign-in under [Unproven](#unproven) and carry on with the channels that need no session.

Done when a fresh session, holding only what this section says, got a page or an answer that only a signed-in user gets, or the sign-in stands under `Unproven`.

## Data

What the copy holds when it starts, and the recipe by which a tester makes a record of its own: the operation, with its route and what it takes. Done when you made one record by the recipe and saw it through a channel.

A store that other people share, such as a development database, needs one more line: which records a tester may write to (test units, a test organisation). Take it from the part's guide or from the skill that writes to that store. Where nothing says, write nothing there: the recipe goes under [Unproven](#unproven).

## Channels

A **channel** is a way to observe a running part. Prove each one the probes will use with one observation, and record its tool or command.

| The part is | Channels |
|---|---|
| A service | `request` (a call and its answer), `store` (the rows after it), `log`, `message` (what it sends on) |
| A worker or consumer | `message` (put one in), then `store`, `log`, `message` |
| A web app | `browser`: page text, a screenshot, the console, the requests the page made |
| A desktop app | `browser` through the shell's driver where this machine has one; else the web layer in a browser with the native calls stubbed, and each native command called alone through `output` |
| A command-line tool or library | `output` (exit code, text, files written), `test` |

`browser` is a headless browser that gives each tester a session of its own.

## Probes

A **probe** is one action on the rig and what it must observe:

> Two sessions open the same free time. The first books it. The second presses Book and sees "That time was just taken", and the list of free times reloads.

Write one probe per **settled** leaf of each user story in scope: status `done`, no open question, `needs_pass` false. Any other leaf waits, and the report names it.

Per probe, decide:

- **Outcome**: what the node says the user sees, or the product stores or sends, in the node's own words where they are exact.
- **Cases**: a node's behaviour can name several ways into the same outcome (six ways to cancel, a mouse and a touch screen). The probe has a step for each case, with what is observed after it.
- **Channel**: where that outcome exists. What the user sees is probed where they see it. What is stored or sent with nothing shown is probed at `store` or `message`. A rule that is pure calculation is `test`, and the tasks step puts it under a task's `Tests:`.
- **Data**: what must exist first, made by the probe through the recipe. A probe that changes or deletes a record makes that record itself, so probes can run side by side.
- **Needs**: the parts of [What starts](#what-starts) that must be running for it. A tester starts only what its task's probes need, and a probe on `test` or `output` needs none.

Then hold the probe to the **red test**: picture the build that gets this node wrong, the way its sibling nodes describe the other outcome. The probe must observe something else on that build. A probe that reads the same on both proves nothing: sharpen what it observes to a text, a value or a status.

In a `browser` probe, name an element by its role and the part of its name that stays: a link reads `Projects`, then `Projects, 1` once one exists.

A node whose screen has a design board gets a second probe, `browser` with the board's ID: the screen in each state the board shows.

### Dry run

The dry run comes once the session is stored, since most probes need it. Run the first probe of each user story's normal path, and one probe for every other channel the rig uses, against the code as it stands. Each must go **red at the outcome**: the parts answer, the session is signed in, the data exists, and only the unbuilt outcome is missing. Red before the outcome is a fault in the rig: fix it and run again. Done when every channel has a row in `Dry run`.

### Unproven

A leaf no channel on this machine can show, a part that cannot start as the track needs it, and a sign-in or data recipe you could not prove go under `Unproven` with the reason and your pick of a way out: `human check` (a person looks once it is built), `gate` (the part is merged and deployed first, as the tasks step cuts it) or `new start` (what a part's start would have to learn, such as running another part from local code). The human answers with a comment.

## Stop

Stop what you started and record two commands apart: the one that **stops** the copy and keeps its data, and the one that **resets** it to empty. A tester runs the stop after every task. Done when nothing is left: no process, no container, no claimed port.

## The doc

`omni doc create --track "<name>" --kind html --pillar architecture --title "Test rig"`, an html doc (the `omni` skill's `html-docs.md`), one line or row per fact, so a comment can point at it:

- An opening line: the track, the commit of each repository and the day it was proven at.
- `The code's checks`: a row per command with `Part`, `Command` and `Seconds`.
- `What starts`: a row per part with `Part`, `Runs`, `Started by`, `Ready sign` and `Seconds`.
- `Sign-in and tokens`, `Data`, `Channels`: as their sections say.
- `Probes`: an `h2` per user story, then a table with `Node` (its `id`, `version` and path, copied from `omni behaviour list --json`), `Outcome`, `Channel`, `Probe`, `Data` and `Needs`.
- `Dry run`: `Probe`, `Went red at`, `Seconds`.
- `Unproven`.
- `Stop`.

```html
<tr><td>n_41 v3 <code>Book a time / the time was just taken</code></td><td>The page shows "That time was just taken" and the free times reload.</td><td>browser</td><td>Two sessions open the same free time; the first books it; the second presses Book.</td><td>A workshop of its own with one free time</td><td>web, booking-api</td></tr>
```

## Run again

1. Comments first: run the `omni` skill's main loop on the doc. A comment on an `Unproven` row is the human's answer to it.
2. Bring the rig up again as [What starts](#what-starts) says and prove sign-in, data and channels again. Edit only the lines that changed, so comments stay on nodes that exist.
3. Hold the probes against the tree by `id` and `version`: a settled leaf without a row gets one, a row whose leaf has a higher version is written again, and a row whose leaf is gone or out of scope is removed.
4. Dry-run again. A probe of a leaf whose task has landed must now go green; one that stays red goes in the report.

## Done

Done when all of these hold:

- every part under `What starts` showed its ready sign in this run, started by you or already up, or stands under `Unproven`;
- a fresh session got signed in by what the doc says and one record was made by the recipe, or each stands under `Unproven`;
- every settled leaf in scope has a probe that passes the red test, or a row under `Unproven`;
- `Dry run` has a row per channel, each red at the outcome;
- what you started is stopped, and the human has the report.

The report, in the chat:

- The link to the doc (the `omni` skill's Recipes say how a link is built).
- **Starts**: each part, how it runs and the seconds; the sign-in way per part.
- **Probes**: how many per channel, and the leaves that wait.
- **Unproven**: each row with your pick.
- What comes next: "Comment on any row. Cut the tasks with omni-stories when the rig reads right."

Leave out a part that has nothing in it.

## After this step

The tasks step links each criterion to the `Probes` row of its node. In a delivery run, the tester of a task reads this doc: it runs the code's checks, starts what the task's probes need, starts its browser from the stored session, runs the probes, and stops what it started.
