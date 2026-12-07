import {system, world, CommandPermissionLevel, CustomCommandParamType } from "@minecraft/server";
//import { DebugArrow, DebugText, debugDrawer } from "@minecraft/debug-utilities";

const CHANNELS = [
  { input: (b) => b.north(), output: (b) => b.south() },
  { input: (b) => b.south(), output: (b) => b.north() },
  { input: (b) => b.east(),  output: (b) => b.west()  },
  { input: (b) => b.west(),  output: (b) => b.east()  }
];
const STORAGE_KEY = "custom:saved_cable_coords";
const DIR_OFFSETS = {
  north: { dx: 0,  dy: 0,  dz: -1 },
  south: { dx: 0,  dy: 0,  dz: 1  },
  west:  { dx: -1, dy: 0,  dz: 0  },
  east:  { dx: 1,  dy: 0,  dz: 0  },
  up:    { dx: 0,  dy: 1,  dz: 0  },
  down:  { dx: 0,  dy: -1, dz: 0  }
};

// Tracks active direction per block ("north_to_south", "south_to_north", "east_to_west", "west_to_east", or null)
const activeFlow = new Map();

function getKey(block) {
  const { x, y, z } = block.location;
  return `${block.dimension.id}_${x}_${y}_${z}`;
}

function getStep(from, to) {
  const diff = to - from;
  return diff === 0 ? 0 : Math.sign(diff); // Always clean -1, 0, or +1 (never -0)
}

function getPower(block) {
  if (!block) return 0;
  // For redstone_wire, read its exact signal state directly so we don't misread block power
  if (block.typeId === "minecraft:redstone_wire") {
    return block.permutation.getState("redstone_signal") ?? 0;
  }
  return block.getRedstonePower() ?? 0;
}

function setWirePower(block, power) {
  if (!block || block.typeId !== "minecraft:redstone_wire") return;
  const perm = block.permutation;
  const current = perm.getState("redstone_signal") ?? 0;
  if (current !== power) {
    block.setPermutation(perm.withState("redstone_signal", power));
  }
}

// Helper: Load all saved coordinates from the world file
function getSavedCoords() {
  const raw = world.getDynamicProperty(STORAGE_KEY);
  return raw ? JSON.parse(raw) : [];
}

// Helper: Save the updated list back to the world file
function saveCoords(coordsList) {
  world.setDynamicProperty(STORAGE_KEY, JSON.stringify(coordsList));
}

// Helper to build a unique key per block location
function getBlockKey(block) {
  const { x, y, z } = block.location;
  return `num_${block.dimension.id}_${x}_${y}_${z}`;
}

// Stores { nsDir: 0 | 1 | 2, ewDir: 0 | 1 | 2 } per block coordinate
// 0 = Idle, 1 = Side[1] -> Side[0] (Power_left), 2 = Side[0] -> Side[1] (Power_right)
const blockStates = new Map();

function getKey(block) {
  const { x, y, z } = block.location;
  return `${block.dimension.id}_${x}_${y}_${z}`;
}

// Equivalent to reading Redstone[0] / Redstone[1]
function getSidePower(block) {
  if (!block) return 0;
  if (block.typeId === "minecraft:redstone_wire") {
    return block.permutation.getState("redstone_signal") ?? 0;
  }
  return block.getRedstonePower() ?? 0;
}

// Equivalent to Power_left / Power_right
function setSidePower(block, power) {
  if (!block || block.typeId !== "minecraft:redstone_wire") return;
  const clamped = Math.max(0, Math.min(15, power));
  const perm = block.permutation;
  if ((perm.getState("redstone_signal") ?? 0) !== clamped) {
    block.setPermutation(perm.withState("redstone_signal", clamped));
  }
}

// Runs your exact Game Lab draw() state machine on one 2-sided axis [side0, side1]
function updateAxis(side0, side1, dir) {
  const r0 = getSidePower(side0); // Redstone[0]
  const r1 = getSidePower(side1); // Redstone[1]

  // 1. Direction == 2 (side0 -> side1): input dropped below output, pull side1 down!
  if (r0 < r1 && dir === 2) {
    setSidePower(side1, r0); // Power_right(2)
    if (r0 < 1) dir = 0;
  }
  // 2. Direction == 1 (side1 -> side0): input dropped below output, pull side0 down!
  else if (r1 < r0 && dir === 1) {
    setSidePower(side0, r1); // Power_left(2)
    if (r1 < 1) dir = 0;
  }
  // 3. Idle or rising signal on side1 -> lock Direction = 1 and push to side0
  else if (r1 > r0) {
    setSidePower(side0, r1); // Power_left(1)
    dir = 1;
  }
  // 4. Idle or rising signal on side0 -> lock Direction = 2 and push to side1
  else if (r0 > r1) {
    setSidePower(side1, r0); // Power_right(1)
    dir = 2;
  }

  return dir;
}







function renderCableBeam(coords) {
  for (const coord of coords) {
    const dimension = world.getDimension(coord.dimension);

    // Step smoothly from start {x, y, z} to end {Length} in 0.5-block increments
    const dx = coord.Length.x - coord.x;
    const dy = coord.Length.y - coord.y;
    const dz = coord.Length.z - coord.z;
    const steps = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) * 2;

    for (let i = 0; i <= steps; i++) {
      const t = steps === 0 ? 0 : i / steps;
      const px = coord.x + dx * t + 0.5;
      const py = coord.y + dy * t + 1.15; // Floats cleanly just above the cable
      const pz = coord.z + dz * t + 0.5;

      try {
        dimension.spawnParticle("minecraft:endrod", { x: px, y: py, z: pz });
      } catch {
        // Ignore if chunk is unloaded
      }
    }
  }
}

// Refresh every 10 ticks (0.5 seconds)
system.runInterval(() => {
  const coords = getSavedCoords();
  if (coords.length > 0) {
    renderCableBeam(coords);
  }
}, 10);

/*
 *
 *
 * 
*/

// ============================================================================
// BLOCK COMPONENT HOOKS (blockComponentRegistry)
// Each hook receives a single `event` object with these destructurable properties:
// ============================================================================
// onPlace({ block, previousBlock, dimension })
// beforeOnPlayerPlace({ block, player, face, permutationToPlace, cancel }) // cancel = true blocks placement
// onPlayerBreak({ block, player, brokenBlockPermutation, dimension })
// onPlayerInteract({ block, player, face, faceLocation, dimension })
// onTick({ block, dimension })                                              // requires "minecraft:tick" in JSON
// onRedstoneUpdate({ block, powerLevel, previousPowerLevel, dimension })    // requires "minecraft:redstone_consumer" in JSON
// onStepOn({ block, entity, dimension })
// onStepOff({ block, entity, dimension })
// onEntityFallOn({ block, entity, fallDistance, dimension })
// onRandomTick({ block, dimension })                                        // requires "minecraft:random_ticking" in JSON
system.beforeEvents.startup.subscribe(({ blockComponentRegistry }) => {
  // 1. Redstone Detector: Sends power level to chat on update
  blockComponentRegistry.registerCustomComponent("custom:redstone_detector", {
    onRedstoneUpdate(event) {
      const { block, powerLevel } = event;
      const { x, y, z } = block.location;
      world.sendMessage(`§a[Detector @ ${x}, ${y}, ${z}]§r Power level: §e${powerLevel}§r`);
    }
  });

  // 2. Analog Redstone Clock: Swings smoothly from 0 -> 15 -> 0
  blockComponentRegistry.registerCustomComponent("custom:redstone_clock", {
    onTick(event) {
      const { block } = event;
      const permutation = block.permutation;

      let power = permutation.getState("custom:power");
      let rising = permutation.getState("custom:rising");

      if (rising) {
        power++;
        if (power >= 15) {
          power = 15;
          rising = false;
        }
      } else {
        power--;
        if (power <= 0) {
          power = 0;
          rising = true;
        }
      }

      block.setPermutation(
        permutation
          .withState("custom:power", power)
          .withState("custom:rising", rising)
      );
    }
  });


  // 3. cable splitter:
  blockComponentRegistry.registerCustomComponent("custom:Save_cable_splitters", {
    // 1. Add coordinates when placed
    onPlace(event) {
      const { block } = event;
      const { x, y, z } = block.location;
      const dimensionId = block.dimension.id;

      const coords = getSavedCoords();
      coords.push({ x, y, z, dimension: dimensionId, Length: {x, y, z} });
      renderCableBeam(coords)
      saveCoords(coords);

      world.sendMessage(`§aSaved block at ${x}, ${y}, ${z} (Total: ${coords.length})`);
    },

    // 2. Remove coordinates when broken so the list stays clean
    onPlayerBreak(event) {
      const { block } = event;
      const { x, y, z } = block.location;
      const dimensionId = block.dimension.id;

      const coords = getSavedCoords().filter(
        (pos) => !(pos.x == x && pos.y == y && pos.z == z && pos.dimension == dimensionId)
      );
      renderCableBeam(coords)
      saveCoords(coords);

      world.sendMessage(`§cRemoved block at ${x}, ${y}, ${z} (Total: ${coords.length})`);
    }
  });

  // 4. cable:
  blockComponentRegistry.registerCustomComponent("custom:Save_cables", {
    // 1. Add coordinates when placed
    onPlace(event) {
      const {block} = event;
      const {x, y, z} = block.location;
      const dimensionId = block.dimension.id;
      
      const facing =
        block.permutation.getState("minecraft:facing_direction") ??
        block.permutation.getState("minecraft:cardinal_direction");
      
      const offset = DIR_OFFSETS[facing];
      const coords = getSavedCoords();
      
      let extended = true;
      
      if (offset) {
        const targetX = x + offset.dx;
        const targetY = y + offset.dy;
        const targetZ = z + offset.dz;

        for (const coord of coords) {
          if (coord.dimension !== dimensionId) continue;
          const X2 = coord.Length.x// + x;
          const Y2 = coord.Length.y// + y;
          const Z2 = coord.Length.z// + z;

          const inRangeX = targetX >= Math.min(coord.x, X2) && targetX <= Math.max(coord.x, X2);
          const inRangeY = targetY >= Math.min(coord.y, Y2) && targetY <= Math.max(coord.y, Y2);
          const inRangeZ = targetZ >= Math.min(coord.z, Z2) && targetZ <= Math.max(coord.z, Z2);

          if (inRangeX && inRangeY && inRangeZ) {
            world.sendMessage("Test-1");
            // coord.Length = {coord.x - x, coord.y - y, coord.x - z};
            coord.Length = {x, y, z};
            extended = false;
            break;
          }
        }
      }
      
      if (extended) {
        //coords.push({ x, y, z, dimension: dimensionId, Length: {x:0, y:0, z:0} });
        coords.push({ x, y, z, dimension: dimensionId, Length: {x, y, z} });
      }
      renderCableBeam(coords)
      saveCoords(coords);
      
      world.sendMessage(`${coords}`);
      world.sendMessage(`§aSaved block at ${x}, ${y}, ${z} (Total: ${coords.length})`);
    },

    // 2. Remove coordinates when broken so the list stays clean
    onPlayerBreak(event) {
      // Inside onPlayerBreak(event):
      const { block } = event;
      const { x: targetX, y: targetY, z: targetZ } = block.location;
      const dimensionId = block.dimension.id;
      const coords = getSavedCoords();

      for (let i = 0; i < coords.length; i++) {
        const coord = coords[i];
        if (coord.dimension !== dimensionId) continue;

        const minX = Math.min(coord.x, coord.Length.x);
        const maxX = Math.max(coord.x, coord.Length.x);
        const minY = Math.min(coord.y, coord.Length.y);
        const maxY = Math.max(coord.y, coord.Length.y);
        const minZ = Math.min(coord.z, coord.Length.z);
        const maxZ = Math.max(coord.z, coord.Length.z);

        const onSegment =
          targetX >= minX && targetX <= maxX &&
          targetY >= minY && targetY <= maxY &&
          targetZ >= minZ && targetZ <= maxZ;
        if (!onSegment) continue;

        const isStart = targetX === coord.x && targetY === coord.y && targetZ === coord.z;
        const isEnd = targetX === coord.Length.x && targetY === coord.Length.y && targetZ === coord.Length.z;

        const stepX = getStep(coord.x, coord.Length.x);
        const stepY = getStep(coord.y, coord.Length.y);
        const stepZ = getStep(coord.z, coord.Length.z);

        if (isStart && isEnd) {
          coords.splice(i, 1);
        } else if (isStart) {
          coord.x += stepX;
          coord.y += stepY;
          coord.z += stepZ;
        } else if (isEnd) {
          coord.Length.x -= stepX;
          coord.Length.y -= stepY;
          coord.Length.z -= stepZ;
        } else {
          const originalEnd = { x: coord.Length.x, y: coord.Length.y, z: coord.Length.z };

          coord.Length = {
            x: targetX - stepX,
            y: targetY - stepY,
            z: targetZ - stepZ
          };

          coords.push({
            x: targetX + stepX,
            y: targetY + stepY,
            z: targetZ + stepZ,
            dimension: dimensionId,
            Length: originalEnd
          });
        }

        break;
      }

      saveCoords(coords);
      renderCableBeam(coords);

      world.sendMessage(`§cRemoved block at ${x}, ${y}, ${z} (Total: ${coords.length})`);
    }
  });

  blockComponentRegistry.registerCustomComponent("custom:number_storage", {
    // Initialize when placed
    onPlace(event) {
      world.setDynamicProperty(getBlockKey(event.block), 0);
    },

    // Read & update when right-clicked
    onPlayerInteract(event) {
      const { block, player } = event;
      const key = getBlockKey(block);

      const current = world.getDynamicProperty(key) ?? 0;
      const updated = current + 100; // Works with any number or decimal

      world.setDynamicProperty(key, updated);
      player?.sendMessage(`§aBlock value is now: §e${updated}`);
    },

    // Delete the saved number when broken so world data doesn't bloat
    onPlayerBreak(event) {
      world.setDynamicProperty(getBlockKey(event.block), undefined);
    }
  });

  
  blockComponentRegistry.registerCustomComponent("custom:passthrough_logic", {
    onTick(event) {
      const { block } = event;
      const key = getKey(block);
      const state = blockStates.get(key) ?? { nsDir: 0, ewDir: 0 };

      // Axis 1: North (Redstone[0]) <-> South (Redstone[1])
      state.nsDir = updateAxis(block.north(), block.south(), state.nsDir);

      // Axis 2: West (Redstone[0]) <-> East (Redstone[1])
      state.ewDir = updateAxis(block.west(), block.east(), state.ewDir);

      blockStates.set(key, state);
    },

    onPlayerBreak(event) {
      blockStates.delete(getKey(event.block));
    }
  });
});

/*
 *
 *
 * 
*/

// system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
//   itemComponentRegistry.registerCustomComponent("custom:lightning_wand", {
//     // Runs when right-clicking with the item
//     onUse(event) {
//       const { source } = event; // The player using the item
//       source.dimension.spawnEntity("minecraft:lightning_bolt", source.location);
//     },
//     // Runs when hitting a mob/player with the item
//     onHitEntity(event) {
//       const { hitEntity } = event;
//       hitEntity.setOnFire(5, true);
//     },
//     // Runs when finishing eating a food item
//     onConsume(event) {
//       event.source.addEffect("speed", 200, { amplifier: 1 });
//     }
//   });
// });

// /*
//  *
//  *
//  * 
// */

// // ============================================================================
// // ITEM COMPONENT HOOKS (itemComponentRegistry)
// // Each hook receives a single `event` object with these destructurable properties:
// // ============================================================================
// // onUse({ itemStack, source })                                              // right-click in air (source = Entity/Player)
// // onUseOn({ itemStack, source, block, blockFace, faceLocation, usedOnBlockPermutation }) // right-click on a block
// // onCompleteUse({ itemStack, source, useDuration })                         // finished charging/using (like a bow/food)
// // onConsume({ itemStack, source })                                          // finished eating/drinking ("minecraft:food")
// // onHitEntity({ itemStack, attackingEntity, hitEntity, hadEffect })         // melee hit on an entity
// // onMineBlock({ itemStack, source, block, minedBlockPermutation })          // finished breaking a block with the item
// // onBeforeDurabilityDamage({ itemStack, attackingEntity, hitEntity, durabilityDamage }) // modify event.durabilityDamage
system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
  customCommandRegistry.registerCommand(
    {
      name: "custom:heal",
      description: "Restores health to a player",
      permissionLevel: CommandPermissionLevel.GameDirectors, // Requires operator/cheats
      mandatoryParameters: [
        { name: "target", type: CustomCommandParamType.PlayerSelector }
      ]
    },
    (origin, targets) => {
      // Runs on the main thread when /custom:heal is executed
      system.run(() => {
        const coords = getSavedCoords();
        world.sendMessage(`${coords}`);
        for (const player of targets) {
          const health = player.getComponent("minecraft:health");
          health?.resetToMaxValue();
          player.sendMessage("§aYou have been healed!");
        }
      });
    }
  );
});

// /*
//  *
//  *
//  * 
// */

// system.beforeEvents.startup.subscribe(({ dimensionRegistry }) => {
//   dimensionRegistry.registerDimension("custom:void_arena");
// });

// /*
//  *
//  *
//  * 
// */

// system.beforeEvents.startup.subscribe(({ worldClockRegistry }) => {
//   worldClockRegistry.registerClock("custom:arena_clock", {
//     // Configure custom tick rate or time markers
//   });
// });

// /*
//  *
//  *
//  * 
// */

// system.beforeEvents.startup.subscribe(({
//   blockComponentRegistry,
//   itemComponentRegistry,
//   customCommandRegistry
// }) => {
//   blockComponentRegistry.registerCustomComponent("custom:my_block", { /* ... */ });
//   itemComponentRegistry.registerCustomComponent("custom:my_item", { /* ... */ });
//   customCommandRegistry.registerCommand(/* ... */);
// });