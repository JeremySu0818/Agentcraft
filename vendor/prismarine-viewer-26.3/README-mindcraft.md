# Minecraft Java 26.3 renderer overlay

Source adapted from PrismarineJS/prismarine-viewer PR 526, authored in
VolmitSoftware/prismarine-viewer at commit
d7d689abe89bd0dabecbf3ed7912334f737d3ca3, under the included MIT license.

This directory contains renderer source and mapping code. Official client
textures, generated model assets and browser bundles are generated locally
under node_modules and are not committed.

Changes for this checkout include exact 26.3 registry and asset paths, the
26.3 official client SHA-1, model-builder lambda evaluation used by this
client, omission of 26.4-only frostbite texture generation, and preservation
of the baseline air/stair meshing fix. Legacy asset files shipped with the
npm package remain in place.

Run scripts/install-26.3-viewer.cjs after the version-data installer and
patch-package. It copies this overlay into the installed viewer, generates
the 26.3 assets from the verified official client and rebuilds both browser
bundles. PRISMARINE_VIEWER_CLIENT_JAR can point to a local official 26.3 jar.
The ordinary Minecraft installation location is tried automatically, then
the generator can download and cache the pinned jar from Mojang.

Model extraction evaluates only declarative geometry builders. Block entities,
items and entity layers use the 26.3 assets and current registry. Dynamic
lighting, live map pixels, full mob animation and exact vanilla shader
appearance are not provided by this renderer.
