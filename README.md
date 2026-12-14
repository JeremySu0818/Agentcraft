# Agentcraft

Run autonomous agents in Minecraft Java Edition. Chat with bots, give them persistent missions, inspect their surroundings and intervene from a local browser. Each bot has its own game connection, model, memory and execution journal. The interface supports English, 繁體中文, 简体中文 and 日本語.

**Unofficial project.** Agentcraft is independent of Mojang and Microsoft. Use it on servers where you have permission to run bots. Minecraft Java 26.3 uses a [documented compatibility overlay](COMPATIBILITY-26.3.md).

## Install

Use Node.js 24 LTS and npm 11. With a release archive in the current directory, run the following commands from a terminal.

```sh
npm install --global ./jeremysu0818-agentcraft-2.0.0.tgz
agentcraft setup
agentcraft start
```

The package name is `@jeremysu0818/agentcraft`. Once a version is published to your registry, use `npm install -g @jeremysu0818/agentcraft@2.0.0`. Check the scope before installing. The command is always `agentcraft`. The archive includes the patched runtime, protocol tables and viewer bundles. Installation requires disk space for about 1.5 GB of extracted files. It runs no install scripts and needs no Git checkout, compiler or Java runtime. Hosting a Minecraft server is a separate operation.

From source, run `npm ci --ignore-scripts && npm run build`, then `node main.js setup` and `node main.js start`. Run `npm pack` to produce the same distribution locally. Avoid editing installed files. To use the development checkout as a command, run `npm link` after building.

## First connection

1. Start a Java server, or open your world to LAN. Use its actual host and port. On the same machine use 127.0.0.1. Port −1 searches the specified host for a LAN game. Use an explicit version when a protocol proxy advertises a different version.
2. Run `agentcraft setup`. For an offline-mode server, pick a unique game name. For an online-mode server choose Microsoft, enter the account email and follow the device sign-in instructions in the terminal on first launch. Use an account entitled to play. Keep authentication caches private.
3. Pick a provider. Ollama uses its native server URL, normally http://127.0.0.1:11434. For LM Studio or another OpenAI-compatible service use its API base, including the path such as /v1. A key is optional on these endpoints. For a hosted service, enter a key in the masked prompt or use an environment variable. The model list comes from your endpoint. Enter the exact model ID manually when listing is unavailable.
4. Confirm tool and image support for your model. Native autonomous missions require function calling. Plain text models can still use chat and inline commands. Leave context at 0 to detect it, or supply the effective token capacity. For Ollama an explicit context sets num_ctx. Local CPU inference with many tools can take minutes. Increase the request timeout when needed. The model probe sends a short completion and may incur charges.
5. Choose play style, memory restoration, autonomous operation and optional mission guidance. Configure in-game replies, building tools, Fair Play, Cartography, native vision and the dashboard. Review and confirm. Cancelling leaves your saved configuration intact.
6. Run `agentcraft doctor` to repeat connection and dependency checks, then `agentcraft start`. Open the address printed in the terminal. The default is http://127.0.0.1:8080. Stop with Ctrl+C. A successful probe establishes endpoint access. Tool use, image interpretation and game login are exercised by the running bot.

## Work with a bot

Select a bot in the sidebar. **Chat** handles questions and player messages. **Missions** assigns an exact request, shows plans and counts, and lets you read the original, pause, resume or cancel. **World** shows health, inventory, terrain and nearby entities. **Logs** shows recent process output. A disabled profile can be started manually. Remove a bot from the dashboard after stopping it. Its data stays on disk.

A mission can outlive a process restart even if conversation restoration is off. The agent chooses tools, records evidence, asks for help and decides when to finish. It can make mistakes. Review its actions before granting additional server permissions. See [mission semantics](AUTONOMY.md) and [spatial tools](SPATIAL.md).

Use **Model providers** to add endpoints or verify discovery, then edit a bot to select a model. Multiple bots can share one connection. A saved key belongs to an endpoint and provider identity. Changing the endpoint requires a matching credential. Keys are excluded from dashboard responses. Re-running Setup merges the selected profile and retains other profiles.

`agentcraft language ja` or **Settings** changes the interface language across open dashboards. This is independent of the player's language, profile guidance and optional chat translation. Configuration changes restart affected workers. Port and Web enablement changes require restarting the supervisor. Concurrent edits based on an older revision are rejected.

## Data and security

The default workspace is `~/.agentcraft`. Set `AGENTCRAFT_HOME` or pass `--home DIR` consistently to use another location. Back up this directory before upgrades. Keep it outside your repository and outside shared web roots.

| Location | Contents |
| --- | --- |
| config.json | Settings, provider addresses and named bot profiles |
| credentials.json | Endpoint-bound keys or environment references. Plaintext, created with mode 0600 |
| bots/NAME/auth | Microsoft authentication cache |
| bots/NAME/missions | World-specific original requests, plans, notes and detailed journals |
| bots/NAME | Conversation memory, screenshots, generated skills and bot state |
| cache | Regenerable viewer data |

Treat journals, prompts, screenshots and game chat as sensitive. A hosted model receives game context. Cartography can send raw world chunks to the configured service. Use a trusted endpoint. Strict Fair Play filters searches and disables cameras which cannot reproduce darkness. It does not prevent third-party plugins or an external map service from reading loaded data. See [Fair Play](docs/fair-play.md) and [vision](VISION-26.3.md).

The dashboard grants operator control. Keep it on loopback. To bind elsewhere set `MINDCRAFT_BIND_HOST` and a strong `MINDCRAFT_CONTROL_TOKEN`. Use a private network or TLS reverse proxy preserving Host, Origin and WebSocket upgrades. Keep the viewer on loopback. Leave generated code execution disabled unless you have a dedicated sandbox. Do not run Agentcraft as root.

## Automation

The same setup accepts JSON on stdin, in a file or in `AGENTCRAFT_CONFIG`. Providers merge by id and profiles by name. Omitted settings retain their saved values. Use the following example after setting MODEL_ID to an installed, tool-capable Ollama model and adjusting the game port if needed.

```sh
node -e 'if(!process.env.MODEL_ID)throw Error("Set MODEL_ID"); console.log(JSON.stringify({
  settings:{host:"127.0.0.1",port:25565,minecraft_version:"26.3",ui_language:"zh-TW",request_timeout_seconds:900},
  providers:[{id:"local",type:"ollama",url:"http://127.0.0.1:11434",auth:false}],
  profiles:[{name:"River",provider:"local",model:process.env.MODEL_ID,tools:true,autonomous:true}]
}))' | agentcraft setup --non-interactive --config -
```

For authenticated endpoints set auth to true and supply `AGENTCRAFT_KEY_LOCAL` for the connection named local. Keep it available at startup. Hosted presets also use their standard key variables for their official URLs. Set `CARTOGRAPHY_TOKEN` during setup and startup for an authenticated map service. The `--offline` option skips server and model network checks. Preparing enabled vision features can still download browser or game assets.

## Docker

Set `MINDCRAFT_CONTROL_TOKEN` in the invoking shell before using Compose, build with `docker compose build`, then run `docker compose run --rm agentcraft setup` and `docker compose up -d agentcraft`. Read startup and device-login messages with `docker compose logs -f agentcraft`. Browse to http://127.0.0.1:8080 and enter the token. Use `docker compose down` to stop. Preserve the named data volume.

Inside the container, use the game server's service name or a reachable host address such as host.docker.internal. Loopback refers to the container itself. Keep the internal control port at 8080 when using the supplied mapping. Set AGENTCRAFT_PORT for a different host port. The image includes Chromium and runs as the node user. Supply a config via AGENTCRAFT_CONFIG and use `docker compose run --rm agentcraft setup --non-interactive` for unattended deployment. Inject the same credential variables into both containers using your deployment environment or Compose override.

## Existing installations and development

Use a new workspace first. For previous Mindcraft JSON profiles use `agentcraft start --profiles /path/to/profile.json`. This explicit compatibility mode takes advanced profiles directly and leaves the managed provider directory unchanged. Set AGENTCRAFT_KEYS_FILE to an absolute path if you need a legacy key file. Use SETTINGS_JSON for legacy launch overrides. Copy existing per-bot data into the corresponding workspace bot directory with both processes stopped. Never point different agents at the same bot directory simultaneously.

Read [verification and releases](INSTALL-STATUS.md), [upstream integration](docs/upstreams.md), [third-party notices](THIRD_PARTY.md) and the [MIT license](LICENSE).
