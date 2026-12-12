# Installation and autonomy status

Minecraft Java 26.3 compatibility and persistent autonomous missions are
installed. Andy's profile enables `autonomous_missions`; restart the bot process
to load changes.

## Design summary

The autonomous harness separates deterministic Minecraft capabilities from
model-owned reasoning:
- Lossless `MISSION.md` storage and revision history, paged on demand for huge
  prompts.
- Model-owned working plan (`setMissionPlan` / `updateMissionPlan` /
  `readMissionPlan`) and model-owned completion (`finishMission`, `needPlayer`,
  `messagePlayer`) with no mandatory verifier model or rigid checklist gate.
- Composable game-rule skills (`surveyEnvironment`, `inspectVolume`,
  `inspectInteraction`, `previewRoute`, `interactBlock`, `travelRoute`,
  `exploreResource`, `exploreStructure`, `buildPortal`, `enterPortal`,
  `smithItem`, `manageInventory`) plus standard Mineflayer action primitives.
- Persistent `journal.jsonl` and neutral `activity.log`.

See `AUTONOMY.md` and `SPATIAL.md` for architecture, persistence, recovery, and
verification commands.
