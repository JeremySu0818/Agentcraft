# Native vision on Minecraft Java 26.3

The local Prismarine Viewer overlay ports PR 526 at
d7d689abe89bd0dabecbf3ed7912334f737d3ca3 to the exact 26.3 registry and
SHA-1-verified official client. Generated textures and browser bundles stay
under node_modules. Source and MIT attribution are in
vendor/prismarine-viewer-26.3.

npm ci runs the version-data installer, patch-package, renderer asset generation
and browser bundling. A local official client can be supplied with
PRISMARINE_VIEWER_CLIENT_JAR. Otherwise the installer tries the standard local
Minecraft directory and downloads the pinned client to its cache if needed.

The configured settings enable allow_vision, native_vision and building_tools.
Andy explicitly declares tool_image_input for the tested custom OpenAI endpoint.
Other endpoints require their own compatible multimodal model and capability.
Autonomous mission requests now carry the recent actual screenshot attachments,
not just their filenames. Tools still provide precise geometry alongside images.
The model decides when to request screenshots.

Validation used an isolated vanilla 26.3 world. Both a surface scene and a
negative-Y scene rendered red and blue walls, a chest and terrain. The actual
Qwen4-35B-A3B-Fast endpoint received the screenshot through MissionRuntime and
the native image serializer and correctly described the two colors and chest.
Generated coverage contains 1286 blocks and 161 entities, with no reported
missing visible geometry. This is coverage validation, not exhaustive visual
inspection of every block or entity.

Light, shaders, animation and dynamic effects are approximations. There are no
live map pixels or complete mob animation. The fixture does not establish that
visual input alone makes long autonomous survival reliable.

The player's Andy was not started or joined to a world during this change.
