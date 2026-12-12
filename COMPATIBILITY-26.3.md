# Experimental Minecraft Java 26.3 support

This checkout integrates unreleased PrismarineJS pull requests. It is not an
upstream-supported release. Dependency commits are pinned in package.json and
package-lock.json. The Minecraft data overlay comes from suisarbre/minecraft-data
commit 312f3cada17a7d9e2e1a1834fe26f17296163096; the upstream README declares the data MIT licensed.

`npm ci` installs the pinned dependencies, applies the version-data overlay,
regenerates the data loader and applies the existing movement/inventory patches.
Node 22.13+ and Java 25 are required. Native canvas/gl dependencies require their
normal platform build dependencies.

The example model is Qwen4-35B-A3B-Fast through an OpenAI-compatible endpoint.
Set the model URL in `andy.json` to your own endpoint before startup.
Custom OpenAI endpoints can omit a key: the adapter then omits Authorization.
Embedding calls are disabled because no embedding model was supplied.

Start with `npm start`. Open a Minecraft 26.3 world to LAN first. Use LAN port 25565.
The bot connects as Andy and does not require a server-side protocol proxy.
Keep the HTTP control UI on its default local interface.

Verification commands:

```
npm test
MC_TEST_VERSION=26.3 MC_TEST_JAVA=java MC_TEST_SERVER_JAR=/path/to/server.jar npm run test:live:mining
```

The live harness creates a separate flat test world bound to localhost, accepts
the Minecraft EULA for that test instance and exercises mining without LLM calls.
Do not interpret successful protocol loading as gameplay validation. Check the
live results and model-directed gameplay separately. Mod-specific blocks and
mechanics are not guaranteed to work.
