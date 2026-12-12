# Installation and autonomy verification

Minecraft Java 26.3 compatibility and persistent missions are installed. Andy's
profile enables `autonomous_missions`; restart the existing bot process to load
it. Give a new complete assignment to create its authoritative MISSION.md.
Pre-upgrade conversation summaries are not silently promoted into new missions.

Validation (2026-12-12 to 2026-12-13):

- Full regression suite: **639 passed, 0 failed**.
- Initial focused mission/audit suite: **17 passed, 0 failed**.
- Original source retention tested with a long single-line prompt exceeding 100k
  characters. Long requirement/goal graphs are paged; hard constraints stay in
  the execution prompt.
- A synthetic mission exceeded 50 model turns and 80 tool calls and completed.
- Original-source audits reject an iron outcome for a netherite assignment.
- The configured Qwen endpoint completed an actual autonomous source-reading,
  planning, physical mining, inventory verification and completion-audit flow
  against a vanilla 26.3 fixture (12 mission requests, about 16 seconds).
- Actual 26.3 netherite smithing, full-inventory chest storage preserving diamonds,
  a server-confirmed Minecraft command, and physical Nether portal crossing with
  dimension-tagged return memory all passed.
- Full MindServer/Agent process fixture: a question was answered during work;
  explicit Chinese pause persisted across a complete process restart with
  load_memory=false; explicit resume completed physical mining.
- Public web search returned parsed results through Bing RSS; Minecraft Wiki page
  reading returned actual page content. Provider access can vary.

Local validation artifacts (generated separately and excluded from Git):

- `server_data/agent-verification-1797054858071-55929/autonomy-results.json`
- `server_data/agent-verification-1797054554635-55930/harness-results.json`

The fixtures created separate localhost test worlds. The player's running bot
was not restarted and its world was not used for testing. No complete random-
spawn-to-full-netherite overnight survival run has been verified. Passing these
checks does not establish that the model always chooses effective strategies.
See AUTONOMY.md for operation, persistence, recovery and reproduction commands.
