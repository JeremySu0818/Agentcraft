# Attribution and distribution

Agentcraft is derived from [Mindcraft](https://github.com/mindcraft-bots/mindcraft) and [Mindcraft CE](https://github.com/mindcraft-ce/mindcraft-ce), MIT, copyright 2024 Kolby Nottingham. The original license and permission notice are retained in LICENSE. See the source repository for contributor history.

The build generates NOTICES.txt from the locked production graph. It lists package versions, declared licenses and project URLs, followed by supplied license and notice files. Some packages only declare a license in their manifest or README. The package retains their files. Recheck the inventory and asset rights before redistributing a changed build.

- Mineflayer, its protocol, chunk, registry, pathfinding, inventory, physics and related PrismarineJS modules retain their own licenses. See the [patch register](patches/README.md) in the source tree.
- The data overlay is derived from [suisarbre/minecraft-data](https://github.com/suisarbre/minecraft-data/tree/312f3cada17a7d9e2e1a1834fe26f17296163096). The 26.3 renderer derives from [VolmitSoftware/prismarine-viewer](https://github.com/VolmitSoftware/prismarine-viewer/tree/d7d689abe89bd0dabecbf3ed7912334f737d3ca3). The original viewer MIT license is retained under vendor and in the bundled viewer.
- Third-party software licenses do not convey rights to Minecraft assets, names or marks. The upstream minecraft-assets and viewer packages contain legacy game-related assets. The build excludes Minecraft server and client jars and generated 26.3 client textures. Vision obtains 26.3 assets on the user's machine. See the [Minecraft EULA](https://www.minecraft.net/eula) and [Usage Guidelines](https://www.minecraft.net/usage-guidelines).
- The container additionally uses the official Node Debian image, Chromium, fonts, tini and system libraries with their own notices in /usr/share/doc. Cartography and optional ViaProxy services are separate projects.
