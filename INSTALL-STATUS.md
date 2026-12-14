# Build, verify and release

Use Node 24 and npm 11. Test a clean checkout with a writable temporary directory and at least 8 GB of free storage for the checkout, prepared dependencies, archive and test installs.

```sh
npm ci --ignore-scripts
npm run build
npm run check:cycles
npm test
npm audit
npm pack
npm run test:package -- ./jeremysu0818-agentcraft-2.0.0.tgz
docker build -t agentcraft:local .
```

The package check installs the actual archive offline with lifecycle scripts disabled, verifies bundled registries and notices, and exercises noninteractive Setup, doctor, a Minecraft status server, a keyless model API fixture, the dashboard socket, language propagation and graceful exit. It complements the following real-service checks.

## Live release checks

Use a disposable host with Java 25, Chromium and a local vanilla 26.3 server jar. Only run the fixtures if you agree to the [Minecraft EULA](https://www.minecraft.net/eula). They create localhost-only offline test worlds with eula=true, issue game commands and retain reports under server_data. Set MC_TEST_SERVER_JAR to the jar's absolute path and MC_TEST_JAVA to your Java executable. Run `npm run test:live`. Do not run multiple copies on the same ports.

For the archive, install in a new directory with `npm install --offline --ignore-scripts /absolute/path/to/archive.tgz`. Export AC_BIN as the absolute path to its node_modules/.bin/agentcraft. Export AGENTCRAFT_TEST_HOME as a fresh disposable directory and AGENTCRAFT_HOME to the same path. Start a private Java 26.3 server and a local Ollama server with a tool and vision capable model. Use `"$AC_BIN" setup` to configure a single enabled, autonomous bot, discover its model and check the connection. Repeat and cancel, then run `"$AC_BIN" doctor`. From the source checkout run `node tests/live/dashboard.js`. It changes settings, sends messages, assigns and cancels a mission, edits and removes a second profile, restarts the worker and writes screenshots in the test home. Use an endpoint that supports discovery. Then run `node tests/live/vision_26_3.js --model` for real image inference.

Start the installed command and assign an inventory inspection. Check actual tool calls and completion in the journal. Repeat on the container with a named volume, including a forced container replacement during a mission. Check game state, mission controls and recovery after restart. Check the authenticated dashboard from a browser. Record Java, model, hardware, command results and any unverified platform combinations. Live model tests can incur costs. Never upload credentials, private prompts or world saves.

Run the interactive CLI check on a POSIX host with Python 3 and pexpect. Set AC_BIN, AGENTCRAFT_TEST_HOME and AGENTCRAFT_HOME as above. Set AC_GAME_PORT and AC_PORT to the game and dashboard ports. Run `python3 tests/live/setup_wizard.py` with an empty test home and local Ollama, then run `node tests/live/dashboard.js`. The wizard check selects the first discovered model, probes it, confirms the resulting config and tests cancellation. For container recovery, build with Compose, export AGENTCRAFT_CONFIG with a private game server and a keyless local model reachable from Docker, then run `bash tests/live/container.sh`. It removes its own disposable Compose project and volume.

## Publishing

Create a protected GitHub environment named minecraft-test. Set its variables MC_TEST_SERVER_URL to a direct HTTPS URL for the authorized 26.3 server jar and MC_TEST_SERVER_SHA256 to its verified SHA-256. Set MC_EULA_ACCEPTED to true only after acceptance by the operator. The tagged workflow checks the digest before starting Java. Keep the jar outside the repository and the distribution.

Use semantic versioning. Update package.json and package-lock.json together using npm version with --no-git-tag-version. Review notices, the packed file list, npm audit, all live checks and the exact tarball SHA-256 before tagging. Update the example archive filename when cutting a release. Tag the reviewed commit vX.Y.Z. The release workflow validates the tag and runs the package checks before the protected npm environment can publish. Configure repository ownership, required reviewers, npm scope rights and npm trusted publishing for the workflow first. Require live evidence for the same commit before approving the environment. Publish the tested archive unchanged. Use a new patch version for repairs. Keep older archives and workspace backups available for rollback.
