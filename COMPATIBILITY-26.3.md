# Minecraft Java 26.3 compatibility

Agentcraft uses registry releases plus a tested set of compatibility changes. This is a downstream integration. See [PrismarineJS discussion 4190](https://github.com/PrismarineJS/mineflayer/discussions/4190) and the [patch register](patches/README.md).

The developer build applies every patch, copies the 26.3 data overlay, regenerates the minecraft-data loader and compiles the viewer. Consumer installs use these prepared files. Replacing the runtime's protocol, chunk, physics or item packages separately can break the registry. A plain npm ci in a source checkout must be followed by npm run build.

The agent requires Node.js. A **local test server** needs Java 25 and a vanilla 26.3 server jar. To run the isolated live suites, see [release checks](INSTALL-STATUS.md). Use a server you are authorized to operate. Microsoft authentication requires a separately licensed account. Offline mode is intended for private test servers.

Automatic detection uses the advertised Minecraft version. When a translating proxy advertises no version or an unsupported one, select the actual client protocol explicitly. The connection check rejects a known conflicting supported version. Configure a distinct world_id when server identity metadata is unavailable or two worlds deliberately share a seed.
