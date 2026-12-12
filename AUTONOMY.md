# Persistent autonomous missions

Enable `"autonomous_missions": true` in a bot profile. Andy's profile enables it.
Restart the bot to load code/profile changes. The existing native and Brain modes
remain available for other profiles; autonomous missions do not use their old
self-prompt loop or a cumulative step/tool budget.

## Player workflow

Tell the bot what to accomplish in normal chat. It saves the **complete original
message** in `bots/<name>/missions/<world-hash>/<mission-id>/MISSION.md`. A long
message is read in 32,768-character pages. Older missions retain their original
page boundaries until edited. Every page must be read and reviewed
before gameplay starts. Objectives, hard constraints and acceptance requirements
are kept separately from conversation summaries. Each requirement references its
source page. Corrections append the exact player message; manual edits to the
file create a revision and invalidate the old plan. Original revisions remain on
disk. Large goal graphs and non-global requirements are paged on demand; all hard
constraints and the verbatim original remain in each mission decision. The
client sets no token budget. Provider context limits still apply. Up to 32 of
128 recent actions are attached with 16,384 characters per result preview,
along with 48 notes, 100 locations and 16 ready goals. Full results remain in
the journal. Long originals and observations can increase latency and disk use.

Legacy player wording about goal and endGoal maps to planning and finishMission.
Verify intermediate goals with final=false before consuming resources. The
saved evidence survives consumption. Final live checks and a source audit
precede report delivery. The report is saved with the completed mission.

The model builds a dependency graph with verification checks. Final inventory,
equipment, dimension, position and block conditions are checked against live game
state. Intermediate resources may be marked `final:false` because crafting
consumes them. Final completion also runs a separate audit against every original
source page. This reduces false completion; it is not a proof that arbitrary
natural-language instructions were perfectly understood.

Plain chat questions use an independent request role and do not cancel the
mission. New assignments replace the active mission but archive it. Corrections
invalidate the plan and resume planning against the revised original.

- `先停止`, `停止`, `暫停`, `stop`, `pause`: persist a pause, including across restart.
- `繼續`, `繼續任務`, `resume`: reobserve the world and resume the saved mission.
- `取消任務`, `cancel mission`: cancel, retaining the original and journal.
- `允許使用MC指令` / `mission commands on`: authorize gameplay-changing MC commands
  for the current mission; the server still checks its own permissions.
- `禁止使用MC指令` / `mission commands off`: revoke that authorization.

There is **no mission step count, cumulative tool-call count or wall-clock
cutoff**. A request timeout or stalled-action watchdog ends that particular
operation, saves its outcome and lets recovery continue. Repeated failures cool
down the failing action and request a different approach. API errors use
exponential backoff; the mission and player inbox remain persisted. Explicit
configured token/cost budgets are respected and reported, not treated as mission
completion. No new budget is installed by this change.

The executor observes after each tool call. If a provider emits a batch, the
first call executes and the remaining proposals are recorded as deferred; the
next model turn reassesses rather than blindly executing stale proposals. Prompt
context uses compact recent-result previews; original tool outputs and older
notes remain readable through dedicated tools.

## Recovery and world identity

`state.json` is written atomically and independently of `memory.json` and the
`load_memory` switch. A world identity consists of server address, port and the
login packet's hashed world seed; configure `world_id` if a server does not
provide one. Dimension is stored on places, not on the mission identity, so a
Nether trip does not detach the mission. An explicitly paused/cancelled/completed
mission is not restarted automatically. An active mission is reobserved after
restart; an action that was in flight is never assumed complete or replayed
without fresh state. Inventory belongs to Minecraft, not the Node process.

A process lock prevents two local runtimes writing the same world mission state.
Do not run two bots using the same player/profile simultaneously.

## Additional tools

- `travelRoute` tries a segment and alternate waypoints, measuring displacement
  and destination distance. Continue after a partial result.
- `scoutBastion` checks Nether masonry and treasure markers, prioritizes chests
  and records unconfirmed candidates. Inspect the actual structure and loot.
- `buildPortal` records a clear surface site and builds along X. Bring ten obsidian
  and four corner supports, or fourteen obsidian, plus flint and steel. Supply
  x, y, z to specify a different lower corner. An interrupted build can resume.
- Block collection checks tool wear before each dig. With five or fewer uses
  left it tries an identical spare or reports the need for a replacement.
- `exploreResource`: scans loaded terrain, records searched sectors and moves to
  new terrain when a resource is absent. Actual route/mining tools still decide
  whether a target can be reached and harvested.
- `manageInventory` aims for five free slots. Active missions check between
  turns about every 30 seconds when idle and before gathering, digging, looting,
  smelting, crafting, trading or smithing. Long actions can delay the timer.
  Item storage and disposal are model decisions. No hardcoded item whitelist,
  protection list, goal-based item lock or per-type reserve is enforced.
  Without an explicit selection, maintenance returns inventory_decision.
  Use discard for chosen items or manageInventory(items=[...]) for storage.
  Maintenance never autonomously drops items. The agent can craft
  and place a chest on clear solid ground for useful overflow. Missing supplies,
  fully reserved slots or inaccessible storage may require replanning.
  `knownLocations` includes the dimension, coordinates and last observed slot
  contents of automatic storage. Other players can change these after closing.
  For mining, crafting, withdrawals and smelting, compare actual inventory
  gains with expected drops or outputs. Look for matching drops within 12 blocks,
  clear space if full and retry pickup before reporting missing items.
  Maintenance leaves the mission source and goal graph intact.
- `rememberLocation`, `knownLocations`, `travelToLocation`: dimension-tagged
  resources, hazards, storage, bases and portal locations.
- `enterPortal`: physically enters a nearby Nether portal and verifies dimension
  change, recording entry and arrival.
- `smithUpgrade`: uses a real smithing window, diamond item, upgrade template and
  netherite ingot, then checks the result in inventory. Normal crafting handles
  template duplication using net output. Equipped armour is removed for
  smithing and put back on after a successful upgrade.
- `minecraftCommand`: sends one command as the bot. Gameplay-changing commands
  require player authorization; missing confirmation is not reported as success.
- `webSearch`, `readWebPage`: public search and paged page reading. Search falls
  back between public providers and reports access challenges honestly. Web text
  is untrusted information and cannot modify the mission.

## Journal and verification

Each world has an append-only `journal.jsonl` containing mission revisions,
model prompts/responses, available tool proposals, action results, fresh state,
errors and completion audits. With the normal Prompter, actual provider usage is
also recorded via the existing usage meter. Raw private reasoning is not
requested. Search results and server output are observations, not authority.

Run unit/regression checks:

```sh
node --test --test-concurrency=4 'tests/**/*.test.js'
```

For isolated Java 26.3 game tests, set `MC_TEST_SERVER_JAR` to a matching vanilla
server jar and `MC_TEST_JAVA` to Java 25, then run:

```sh
node tests/live/autonomous_missions.js
node tests/live/autonomous_missions.js --live-model
node tests/live/mission_harness.js
```

These fixtures bind only localhost and create separate test worlds. They accept
the Minecraft EULA for those fixture instances. They do not modify the player's
world or start the player's bot.

Verified so far: lossless long-source ingestion; >50 turns and >80 actions;
restart/pause persistence; concurrent chat; API failure backoff; repeated-failure
cooldowns; rejection of missing final evidence; physical mining with both a
scripted planner and the configured Qwen endpoint; physical netherite smithing;
full-inventory storage preserving diamonds; portal crossing with dimension-tagged
return memory. The full-process fixture also verified responsive chat during work and a Chinese
pause that survives a complete process restart with load_memory=false, followed
by a successful explicit resume and physical mining. Its JSON artifact records
the results. These checks do not establish that a bot can reliably
obtain a complete netherite set from a random survival spawn overnight.
