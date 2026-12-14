# Persistent autonomous missions

Enable Autonomous missions for a tool-capable bot in Setup or the dashboard. In a legacy profile use `"autonomous_missions": true`.
Restart the bot to load code/profile changes. The existing native and Brain modes
remain available for other profiles; autonomous missions do not use their old
self-prompt loop or a cumulative step/tool budget.

## Player workflow

Tell the bot what to accomplish in normal chat. It saves the **complete original
message** under the workspace in `bots/<name>/missions/<world-hash>/<mission-id>/MISSION.md`. As long
as the model's available context capacity allows, every autonomous decision turn
injects the **complete, unsummarized latest `MISSION.md`** verbatim. When context
space is tight, non-authoritative history (tool results, working memory, and
observations) is compressed or offloaded first; only when the full mission itself
exceeds available model capacity does it fall back to dynamic capacity-sized
pages via `readMission` with explicit unread-page tracking. Corrections append the
exact player message; manual edits to `MISSION.md` create a new revision and
invalidate stale plans while retaining previous revisions on disk.

The model owns understanding, planning, strategy, and completion judgment:
- `setMissionPlan` / `updateMissionPlan` / `readMissionPlan`: optional working
  DAG of steps (`pending`, `in_progress`, `completed`, `skipped`) with dependencies
  and notes. No machine-enforced inventory or equipment checks are imposed.
- `messagePlayer`: send an update or answer to the player without pausing or
  ending the mission.
- `needPlayer`: pause the mission (`needs_input`) and ask the player for
  clarification, permission, or input.
- `finishMission`: complete the mission based on the model's own assessment of
  fresh observations and deliver an optional report to the player.
- Language and optional profile guidance can be configured on the bot profile via
  `language`, `mission_instructions`, and `allow_mission_commands`; by default
  the agent matches the player's language and mission preferences.

Plain chat questions use an independent request role (`conversation`) and do not
cancel the mission. New assignments replace the active mission while archiving
it. Amendments append to `MISSION.md` and resume reassessment against the
updated source.

- `先停止`, `停止`, `暫停`, `stop`, `pause`: persist a pause, including across restart.
- `繼續`, `繼續任務`, `resume`, `continue`: reobserve the world and resume the saved mission.
- `取消任務`, `cancel mission`: cancel, retaining the original and journal.
- `允許使用MC指令` / `mission commands on`: authorize gameplay-changing MC commands
  for the current mission; the server still checks its own permissions.
- `禁止使用MC指令` / `mission commands off`: revoke that authorization.

There is **no mission step count, cumulative tool-call count or wall-clock
cutoff**. A request timeout or stalled-action watchdog ends that particular
operation, saves its outcome and lets recovery continue. Repeated failures or
consecutive identical no-progress actions cool down the failing action and
prompt a changed approach. API errors use exponential backoff; the mission and
player inbox remain persisted. Explicit configured token/cost budgets are
respected and reported, not treated as mission completion.

The executor observes after each tool call. If a provider emits a batch, the
first call executes and the remaining proposals are recorded as deferred; the
next model turn reassesses rather than blindly executing stale proposals. Recent
tool results, working memory, and observations are sized to the model's context
capacity (compressing oldest/bulkiest items first while keeping the authoritative
mission intact); original tool outputs and older notes remain readable through
`readExecutionJournal` and `readMissionNotes`.

## Recovery and world identity

`state.json` is written atomically and independently of `memory.json` and the
`load_memory` switch. A world identity consists of server address, port and the
login packet's hashed world seed; configure `world_id` if a server does not
provide one. Dimension is stored on places, not on the mission identity, so a
dimension trip does not detach the mission. An explicitly paused, cancelled, or
completed mission is not restarted automatically. An active mission is reobserved
after restart; an action that was in flight is never assumed complete or replayed
without fresh state. Death events record location and recovery context without
assuming any fixed recovery strategy.

A process lock prevents two local runtimes writing the same world mission state.
Do not run two bots using the same player/profile simultaneously.

## Composable game-rule skills & tools

- `travelRoute`: tries a segment and alternate waypoints, measuring displacement
  and destination distance. Continue after a partial result.
- `exploreStructure`: surveys loaded chunks for any requested structure using
  model-supplied block markers (e.g., villages, fortresses, bastions, monuments)
  and explores outward sectors when absent. Candidates remain unconfirmed until
  inspected.
- `buildPortal`: builds or resumes a vertical Nether portal along axis `x` or `z`,
  verifies frame, opening, approach, and ignition. Supports survival material
  provisioning (`gatherMaterials`, default `true`) or inventory-only / creative
  building.
- Block collection swaps to a healthier matching spare when a tool is about to
  break (1 remaining use) and only blocks when durability is exhausted.
- `exploreResource`: scans loaded terrain, records searched sectors and moves to
  new terrain when a resource is absent.
- `manageInventory`: stores model-selected items in a nearby chest or barrel
  (optionally crafting/placing a chest unless `craftChest=false`, and optionally
  stopping once `targetFreeSlots` are free). No hardcoded slot reserve, item
  whitelist, or automatic discarding is enforced.
- For mining, crafting, chest withdrawals, and smelting in survival mode, actual
  inventory gains are compared with expected drops/outputs, and matching drops
  within 12 blocks are collected before reporting missing items.
- `rememberLocation`, `knownLocations`, `travelToLocation`: dimension-tagged
  places, resources, storage, bases, death sites, and portals.
- `enterPortal`: physically enters a nearby `nether_portal` or `end_portal` and
  verifies dimension change, recording both sides.
- `smithItem`: operates a real smithing table window with explicit `template`,
  `base`, and `addition` items (supporting both upgrades and armor trims),
  verifying template/addition consumption and resulting output in inventory.
- `minecraftCommand`: sends one command as the bot. Gameplay-changing commands
  require player or profile authorization (or cheat mode); missing confirmation
  is not reported as success.
- `webSearch`, `readWebPage`: public search and paged page reading. Web text is
  untrusted information and cannot modify the mission.

## Journal and verification

Each world has an append-only `journal.jsonl` containing mission revisions,
model prompts/responses, available tool proposals, action results, fresh state,
world events, and errors, alongside a human-readable `activity.log`.

Run unit/regression checks:

```sh
npm test
```

For isolated Java 26.3 game tests, set `MC_TEST_SERVER_JAR` to a matching vanilla
server jar and `MC_TEST_JAVA` to Java 25, then run:

```sh
node tests/live/autonomous_missions.js
node tests/live/mission_harness.js
node tests/live/portal_materials.js
```

These fixtures bind only localhost and create separate test worlds. They accept
the Minecraft EULA for those fixture instances. They do not modify the player's
world or start the player's bot.
