# Text spatial observation and standard structure skills

A block-name list does not describe room geometry, a walkable position, or a usable
interaction face. The local obsidian incident repeatedly failed a visibility
path goal while the distance-only navigation wrapper reported arrival. The model
received no obstruction map explaining the discrepancy. The model-facing
building inspections were also disabled by the profile.

## Observation contract

The autonomous runtime adds a small local geometry summary to each decision.
It reports absolute feet coordinates, headroom, support, hazards, locally
connected standing cells, other possible standing cells and evidence about sky
access. It makes no claim to classify an entire biome or cave from these samples.

All observations use received chunk data. Occluded loaded blocks may be included.
An unloaded cell is explicitly unknown. Snapshot time, dimension, bounds and axes
are supplied. Collision shapes and block properties are retained. This works
without an image model or renderer.

The LLM can request more detail.

- surveyEnvironment returns a bounded terrain map and local movement facts.
  Default radius is four, maximum six. The local connectivity estimate allows
  walking and one-block drops. Steps, swimming, doors, entities and long-range
  paths need further inspection or an actual route query.
- inspectVolume returns exact inclusive XYZ bounds, at most 24 per axis and
  4096 cells, as Y layers with Z rows and X columns. Palette entries include
  shapes, block-state properties, fluids and hazards.
- inspectInteraction supplies target geometry, six-sided face samples,
  distance, ray obstruction and adjacent support blocks. Ray visibility does
  not imply that navigation to that face has succeeded.
- previewRoute computes a path without moving. Its planning budget is 200 ms
  with a first slice of 40 ms and search radius 48. A partial result does not
  establish reachability. Breaking and placing are opt-in for the preview.
- interactBlock digs or activates an exact coordinate and optional face. It
  checks reach and visibility and runs through ActionManager cancellation.
  Digging requires a harvestable tool and a confirmed world change. Activation
  asks the model to verify the resulting effect.

Building tools remain separate from image vision. Andy enables building_tools
for verified block placement, block-state inspection and nondestructive walking.
The spatial tools are available in autonomous mode independently of
allow_vision and native_vision.

## Action evidence

Actions attach before/after local cell changes, actual position and a fresh
geometry summary to their result. Up to 128 observed block updates are retained.
Updates describe server observations and do not prove that this action caused
every update. Differences cover the original small local volume, not all chunks.
Cross-dimension comparisons are discarded. Failed actions include a local map
and face diagnostics for known mining targets. Full evidence stays in the
execution journal, subject to the existing recent-context window.

The planner chooses whether to walk, dig, bridge, inspect or abandon a particular
approach. A proximity response explicitly says no motion took place and makes
no claim about face access. Mining can directly use a visible target already
within reach instead of attempting an unnecessary visibility path.

## Portal skill

buildPortal is a game-rule skill, not a mission planner. It accepts an explicit
origin, axis x or z, outer width 4–23, height 5–23 and optional requireSky.
The default does not require a particular dimension, surface or base location.
The End is rejected because Nether portals cannot activate there.

The skill checks frame cells, opening, foundation and approach clearance. It
reports precise obstacles without automatically clearing terrain. It reuses
existing obsidian, saves successful placements in a dimension-tagged construction
record and can resume a partially constructed frame. A missing corner can use an
ordinary solid block. It walks without digging or placing along the approach,
verifies frame and opening, activates a reachable top face, and verifies every
interior portal block. Large frames can require prepared platforms or scaffolds
within reach. Those requirements are returned to the LLM for planning.

The runtime does not prescribe a netherite progression or infer a template
reservation from the player's goals. The mission source and model decide skill
selection, intermediate goals and final requirements.

## Verification limits

Unit tests cover collision, fluids, unloaded cells, low ceilings, disconnected
standing regions, exact volume changes, reach and occlusion, both portal axes
and optional sky requirements. Live fixtures use isolated vanilla Java 26.3
worlds and retain JSON artifacts locally. These tests do not guarantee success
on arbitrary survival terrain or prove every model will interpret the map well.

References used with the installed pinned versions include the Mineflayer
[API](https://github.com/PrismarineJS/mineflayer/blob/master/docs/api.md)
and Pathfinder [API](https://github.com/PrismarineJS/mineflayer-pathfinder/blob/master/readme.md).
Implementation checks also inspected the installed collision shapes, raycast,
GoalLookAtBlock and getPathFromTo code.

## Materials inside buildPortal

Material acquisition is part of buildPortal by default. It deducts the existing
frame and inventory, protects recorded frames, foundations and approach strips,
and excludes blocks adjacent to active portal interiors. It mines local
obsidian with a usable diamond or netherite pickaxe, or converts reachable
Overworld lava sources with water and verifies the resulting block. Flowing lava
is not treated as a source. Mined materials must reach the inventory.

The skill can craft flint and steel, a required diamond pickaxe or bucket from
available ingredients. It can gather ordinary corner support blocks. It
does not implement a full progression from wood through diamonds. Missing
prerequisites, inaccessible sources, inventory space and unsuitable terrain
are returned as concrete blockers for the LLM. Search radius defaults to 32
and can be adjusted within 4–64. Water sources placed by the operation are
recorded with the construction job and reclaimed when reachable.

Set gatherMaterials=false to construct only from provided inventory. No separate
model-facing obsidian acquisition tool is introduced. The planner chooses whether
to delegate the combined operation or perform some prerequisites itself.
