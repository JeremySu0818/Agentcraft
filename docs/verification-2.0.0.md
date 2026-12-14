# Agentcraft 2.0.0 local release verification

This record covers the local working tree based on c6342b9. No npm publication, tag, hosted workflow execution or upstream submission was performed. See [build and release instructions](../INSTALL-STATUS.md) to reproduce the checks.

## Artifacts

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| jeremysu0818-agentcraft-2.0.0.tgz | 152777250 | `e550f928f1151797811d1514f751682202191804d81d1c174c6488d8c8ce52df` |
| agentcraft-2.0.0-linux-amd64.tar.gz | 690487624 | `82ef5f198b2c1b858ed85542a82e8e0dc0dd6d5703ea1e8fa034eddd2e5d8055` |

These hashes identify this build. Build tools, container base images, browser distributions and npm metadata can change. Recompute and review hashes for any subsequent build.

The Linux x86-64 test host used Node 24.21.0, npm 11.19.0, OpenJDK 25.0.5.1, Chromium through Playwright Core 1.66.0, rootless Docker 29.10.2 and Compose 5.8.1. The local vanilla Java 26.3 server jar had SHA-256 `d052f14d7a173734fba553711e5b570162e2f2a313267ee31a21b975a679be64`. Server and client jars are external. Live tests ran on isolated offline-mode worlds.

## Checks and evidence

- Node 22.24.0 and 24.21.0 each passed 775 regression tests with zero skipped or cancelled. Madge reported no circular imports in the scanned source. npm audit reported zero known vulnerabilities at the time of the check. Webpack issued three size and performance warnings for the viewer bundle.
- Installed the archive offline with scripts disabled, first into a fresh project and then a separate global prefix. Verified the package against a Minecraft status fixture, a keyless HTTP model fixture and a real dashboard socket. Relocated the global prefix outside the checkout before running the installed CLI. Compared installed JavaScript and public files with the working tree.
- Used `tests/live/setup_wizard.py` to drive Clack via a pseudo-terminal. Selected the discovered local model, confirmed the generated configuration and verified cancelling a second setup left the saved file unchanged. Doctor reached the actual game server and Ollama. Cedar joined with gemma4:e4b.
- Drove Chromium with `tests/live/dashboard.js` at 1366×850 and 390×844. Exercised invalid and valid server settings, language propagation in both directions, model discovery, provider and bot creation and removal, chat and command handling, mission assignment, pause, original text, resume, cancellation, observation, logs, stop, start, restart and reload. A separate token-protected Japanese session authenticated and reloaded successfully.
- Ran the 26.3 camera test outside the checkout against the installed code and a fresh workspace. The test verified the image bytes in Ollama's request. Qwen3.5:4b identified the left red wall, right blue wall and central chest at negative Y. Text-only substitutes cannot satisfy this check.
- Verified the optional Cartography feed separately with a real local service, token, world chunks, perception response and topography in mission context. Local OpenAI-compatible discovery also returned both installed models.
- Built the Dockerfile, then used `tests/live/container.sh` with a fresh Compose project. Juniper joined the server, paused a mission and survived container replacement after SIGKILL. The second worker read the same ID, original request and paused status. Resume, cancel, shutdown and lock cleanup passed. The isolated daemon used a host-network override with no published ports. The default Compose file passed configuration validation. The default bridge and port forwarding were not exercised.
- Compared 163 application and dashboard files between the container and npm installation. Loaded the exported image with `docker load` and started it again with a persistent volume. Harbor joined the 26.3 world. The image runs as the node user.

## Distinguishing gameplay and inference

The Java fixtures run real game physics and packets. Controlled model replies make multi-step scenarios repeatable. Live inference uses separate checks. For a disposable bot with tool calling, run `node tests/live/dashboard.js --model` with the installed CLI and workspace environment described in the release instructions. The browser assigns an inventory inspection and waits for completion. The test requires successful inventory and finishMission tool results in the journal for that new mission. It does not inject a verifier into normal gameplay.

## Limits

The tests did not exercise Microsoft device login, paid provider credentials, Windows, macOS or ARM. GPU rendering and local CPU inference latency depend on hardware. Heavy concurrent builds and inference can cause game connection timeouts. Preserve the world and model logs when diagnosing a failure. Keep credentials, prompts, private server addresses and account data out of published evidence.
