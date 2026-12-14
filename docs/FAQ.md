# Troubleshooting Agentcraft

Run `agentcraft doctor` with the same account and workspace you use for `agentcraft start`. The doctor checks the game server and sends a short model request for each profile. Use `--offline` to omit those network checks.

## The CLI and browser show different bots

Check the workspace path printed by the doctor. A command's `--home` takes priority over `AGENTCRAFT_HOME`, which defaults to `~/.agentcraft`. In Docker, run the command in the service with the same volume mounted at `/data`. Check the port of the dashboard you opened. After changing a port or Web enablement, restart the supervisor. After an edit conflict, reload and apply the intended changes again. Keep one supervisor per workspace.

## Minecraft refuses the connection

Open the world to LAN or start the Java server, then test the host, port and game version under **Minecraft server**. A LAN port may change each time the world reopens. From a container, use an address reachable from the container, such as the Compose service name. For a Microsoft login, follow the device sign-in instructions in the terminal. Check server permissions and the allowlist. A successful status ping alone cannot confirm admission to the game.

## No models appear, or a key is missing

Use **Model providers** to test discovery. Supply the server root for Ollama and the API base for an OpenAI-compatible server, often ending in `/v1`. If listing is unavailable, enter the exact model ID in the bot editor and test the selection. Confirm the service supports the chosen tool and image options. For CPU inference, increase the timeout in Setup.

Changing an endpoint or its provider type requires a matching credential. Rerun Setup to replace the key or configure the environment variable for the provider. Pass that variable to the running service too. Keep credentials, account caches and control tokens private.

## Vision does not start

Check the profile's image and tool capabilities, the native vision setting, and Fair Play. Use `agentcraft doctor --install-browser` to install Chromium. Consult the [26.3 vision guide](../VISION-26.3.md) for the matching client assets. Ensure the workspace cache is writable.

## A mission stopped making progress

Check **Missions** for a pause, an input request or a recorded blocker. Review **World** for tools, food, hazards and unloaded terrain, then check **Logs** for connection or provider errors. Restore a lost connection or provide missing information before resuming. Preserve the mission directory for recovery. Never delete lock files while workers are running.

## A dependency is missing

For an archive install, verify its checksum and reinstall the release using [the installation instructions](../README.md). For source checkouts use Node 24 and run `npm ci --ignore-scripts` followed by `npm run build` to prepare the exact patched dependencies. Do not copy node_modules from an older revision.
