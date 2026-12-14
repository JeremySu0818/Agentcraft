# First-person vision on Java 26.3

Choose an image-capable model, enable tool calling and turn on native vision in Setup. The local 3D viewer is optional. Strict Fair Play disables both when artificial renderer lighting would disclose unseen terrain.

The camera drives the bundled WebGL viewer on loopback via Playwright Core and Chromium. It does not need native Node canvas or headless GL modules. Set AGENTCRAFT_CHROMIUM to a browser executable or use `agentcraft doctor --install-browser` after setup. The wizard offers browser installation if needed. The container already contains Chromium.

The exact 26.3 client jar is read from the local Minecraft versions directory or PRISMARINE_VIEWER_CLIENT_JAR, or fetched from Mojang on first use. Its SHA-1 is checked against the pinned client identifier. Asset generation writes a manifest, block states, world bounds, geometry and textures under the workspace cache. A read-only package install works with a writable workspace. For offline installation supply the verified client jar and a browser beforehand.

Screenshots live in the bot's screenshots directory. Native requests attach JPEG or PNG data only to a configured image-capable transport. The camera is a renderer of loaded game data. Lighting, resource packs, custom server models and effects can differ from a desktop client. Use text spatial observations to confirm interactions.

`node tests/live/vision_26_3.js --model` uses the first enabled image-capable profile in the test workspace. It runs a separate vanilla server, captures surface and underground scenes, checks image transmission and asks the selected provider to identify the two colors and the chest. This can incur inference costs.
