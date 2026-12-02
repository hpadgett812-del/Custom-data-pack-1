import {system, world, CommandPermissionLevel, CustomCommandParamType } from "@minecraft/server";

const SIDES = [
  { name: "north", getNeighbor: (b) => b.north(), exitFace: "south" },
  { name: "south", getNeighbor: (b) => b.south(), exitFace: "north" },
  { name: "east",  getNeighbor: (b) => b.east(),  exitFace: "west"  },
  { name: "west",  getNeighbor: (b) => b.west(),  exitFace: "east"  }
];
const STORAGE_KEY = "custom:saved_cable_coords";

// Tracks the last exit face and a brief cooldown per block location
// Key: "dimension_x_y_z" -> { lastExit: string, cooldown: number }
const blockMemory = new Map();

function getKey(block) {
  const { x, y, z } = block.location;
  return `${block.dimension.id}_${x}_${y}_${z}`;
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
      coords.push({ x, y, z, dimension: dimensionId });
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
      saveCoords(coords);

      world.sendMessage(`§cRemoved block at ${x}, ${y}, ${z} (Total: ${coords.length})`);
    }
  });

  // 4. cable:
  blockComponentRegistry.registerCustomComponent("custom:Save_cables", {
    // 1. Add coordinates when placed
    onPlace(event) {
      const { block } = event;
      const { x, y, z } = block.location;
      const dimensionId = block.dimension.id;

      const coords = getSavedCoords();
      coords.push({ x, y, z, dimension: dimensionId });
      saveCoords(coords);

      world.sendMessage(coords);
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
      saveCoords(coords);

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
      const perm = block.permutation;
      const currentFace = perm.getState("custom:output_face");
      const key = getKey(block);
      const lockedExit = lockedExitMap.get(key) ?? null;

      // 1. If currently outputting, ONLY monitor the original input side
      if (currentFace !== "none") {
        const activeChannel = SIDES.find((s) => s.exitFace === currentFace);
        const inputNeighbor = activeChannel?.getNeighbor(block);
        const inputPower = inputNeighbor ? (inputNeighbor.getRedstonePower() ?? 0) : 0;

        if (inputPower <= 0) {
          // Turn off output, but keep the exit side LOCKED until its dust drains to 0
          lockedExitMap.set(key, currentFace);
          block.setPermutation(perm.withState("custom:output_face", "none"));
        }
        return;
      }

      // 2. If an exit side is locked, wait until its Redstone power hits 0 before unlocking
      if (lockedExit !== null) {
        const exitSide = SIDES.find((s) => s.face === lockedExit);
        const exitNeighbor = exitSide?.getNeighbor(block);
        const exitPower = exitNeighbor ? (exitNeighbor.getRedstonePower() ?? 0) : 0;

        if (exitPower > 0) {
          return; // Still draining—stay locked!
        }
        lockedExitMap.delete(key); // Fully drained—unlock!
      }

      // 3. Scan for a new input (ignoring whichever side was just locked)
      for (const side of SIDES) {
        if (side.face === lockedExit) continue;

        const neighbor = side.getNeighbor(block);
        const power = neighbor ? (neighbor.getRedstonePower() ?? 0) : 0;

        if (power > 0) {
          lockedExitMap.set(key, side.exitFace);
          block.setPermutation(perm.withState("custom:output_face", side.exitFace));
          return;
        }
      }
    },

    onPlayerBreak(event) {
      lockedExitMap.delete(getKey(event.block));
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
// system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
//   customCommandRegistry.registerCommand(
//     {
//       name: "custom:heal",
//       description: "Restores health to a player",
//       permissionLevel: CommandPermissionLevel.GameDirectors, // Requires operator/cheats
//       mandatoryParameters: [
//         { name: "target", type: CustomCommandParamType.PlayerSelector }
//       ]
//     },
//     (origin, targets) => {
//       // Runs on the main thread when /custom:heal is executed
//       system.run(() => {
//         for (const player of targets) {
//           const health = player.getComponent("minecraft:health");
//           health?.resetToMaxValue();
//           player.sendMessage("§aYou have been healed!");
//         }
//       });
//     }
//   );
// });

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