// @ts-check
import {system, world} from "@minecraft/server";

const STORAGE_KEY = "custom:saved_cable_coords";
const DIR_OFFSETS = {
  north: { dx: 0,  dy: 0,  dz: -1 },
  south: { dx: 0,  dy: 0,  dz: 1  },
  west:  { dx: -1, dy: 0,  dz: 0  },
  east:  { dx: 1,  dy: 0,  dz: 0  },
  up:    { dx: 0,  dy: 1,  dz: 0  },
  down:  { dx: 0,  dy: -1, dz: 0  }
};

// 0 = Idle, 1 = Side[1] -> Side[0] (Power_left), 2 = Side[0] -> Side[1] (Power_right)
const blockStates = new Map();
const detectorPower = new Map();

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

function getSavedCoords() {
  const raw = world.getDynamicProperty(STORAGE_KEY);
  if (typeof raw !== "string") return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function saveCoords(coords) {
  world.setDynamicProperty(STORAGE_KEY, JSON.stringify(coords));
}

function getBlockKey(block) {
  const { x, y, z } = block.location;
  return `${block.dimension.id}_${x}_${y}_${z}`;
}

function getStep(from, to) {
  const diff = to - from;
  return diff === 0 ? 0 : Math.sign(diff);
}

// ============================================================================
// PASSTHROUGH REDSTONE LOGIC
// ============================================================================

function getSidePower(block) {
  if (!block) return 0;
  if (block.typeId === "minecraft:redstone_wire") {
    return Number(block.permutation.getState("redstone_signal") ?? 0);
  }
  return block.getRedstonePower() ?? 0;
}

// Mirrors your Game Lab draw() state machine for one axis [side0, side1]
// Returns { dir, out0, out1, power }
function stepGameLabAxis(side0, side1, state) {
  const r0 = state.out0 ? state.power : getSidePower(side0); // Redstone[0]
  const r1 = state.out1 ? state.power : getSidePower(side1); // Redstone[1]
  // Note: If a face is currently an output, read the OTHER face as the true input
  const in0 = getSidePower(side0);
  const in1 = getSidePower(side1);

  if (in0 < state.power && state.dir === 2) {
    // Power_right(2): Turn off right side
    state.out1 = false;
    state.power = in0;
    if (in0 < 1) {
      state.dir = 0;
      state.power = 0;
    }
  } else if (in1 < state.power && state.dir === 1) {
    // Power_left(2): Turn off left side
    state.out0 = false;
    state.power = in1;
    if (in1 < 1) {
      state.dir = 0;
      state.power = 0;
    }
  } else if (in1 > in0 && state.dir !== 2) {
    // Power_left(1): Turn on left side
    state.out0 = true;
    state.out1 = false;
    state.power = in1;
    state.dir = 1;
  } else if (in0 > in1 && state.dir !== 1) {
    // Power_right(1): Turn on right side
    state.out1 = true;
    state.out0 = false;
    state.power = in0;
    state.dir = 2;
  }

  return state;
}

// mode 1 = Turn ON side (set to power), mode 2 = Turn OFF side (set to 0)
function setSideState(block, mode, power = 0) {
  if (!block || block.typeId !== "minecraft:redstone_wire") return;
  const targetSignal = mode === 1 ? Math.max(0, Math.min(15, power)) : 0;
  const perm = block.permutation;
  if ((perm.getState("redstone_signal") ?? 0) !== targetSignal) {
    block.setPermutation(perm.withState("redstone_signal", targetSignal));
  }
}

// Runs your exact Game Lab draw() state machine on one 2-sided axis [side0, side1]
function updateAxis(side0, side1, dir) {
  const r0 = getSidePower(side0); // Redstone[0]
  const r1 = getSidePower(side1); // Redstone[1]

  // 1. Direction == 2 (side0 -> side1): input dropped below output, pull side1 down!
  if (r0 < r1 && dir === 2) {
    setSideState(side1, 2); // Power_right(2) -> Turn OFF side1
    if (r0 < 1) dir = 0;
  // 2. Direction == 1 (side1 -> side0): input dropped below output, pull side0 down!
  } else if (r1 < r0 && dir === 1) {
    setSideState(side0, 2); // Power_left(2) -> Turn OFF side0
    if (r1 < 1) dir = 0;
  // 3. Idle or rising signal on side1 -> lock Direction = 1 and push to side0
  } else if (r1 > r0) {
    setSideState(side0, 1, r1); // Power_left(1) -> Turn ON side0
    dir = 1;
  // 4. Idle or rising signal on side0 -> lock Direction = 2 and push to side1
  } else if (r0 > r1) {
    setSideState(side1, 1, r0); // Power_right(1) -> Turn ON side1
    dir = 2;
  }

  return dir;
}

/*
 *
 *
 *
*/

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
  blockComponentRegistry.registerCustomComponent("custom:redstone_detector", {
    onTick(event) {
      const { block } = event;
      const key = getBlockKey(block);
      const powerLevel = block.getRedstonePower() ?? 0;
      const prev = detectorPower.get(key) ?? 0;

      if (powerLevel !== prev) {
        detectorPower.set(key, powerLevel);
        const { x, y, z } = block.location;
        world.sendMessage(`§a[Detector @ ${x}, ${y}, ${z}]§r Power level: §e${powerLevel}§r`);
      }
    },

    onPlayerBreak(event) {
      detectorPower.delete(getBlockKey(event.block));
    }
  });

  // 2. Analog Redstone Clock: Swings smoothly from 0 -> 15 -> 0
  blockComponentRegistry.registerCustomComponent("custom:redstone_clock", {
    onTick(event) {
      const { block } = event;
      const permutation = block.permutation;

      // @ts-ignore - custom block state in JSON
      let power = Number(permutation.getState("custom:power") ?? 0);
      // @ts-ignore - custom block state in JSON
      let rising = Boolean(permutation.getState("custom:rising") ?? true);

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
          // @ts-ignore
          .withState("custom:power", power)
          // @ts-ignore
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
    onPlace(event) {
      const { block } = event;
      const { x, y, z } = block.location;
      const dimensionId = block.dimension.id;

      const facing = String(
        block.permutation.getState("minecraft:facing_direction") ??
        block.permutation.getState("minecraft:cardinal_direction") ??
        ""
      );

      const offset = DIR_OFFSETS[facing];
      const coords = getSavedCoords();

      let extended = true;

      if (offset) {
        const targetX = x + offset.dx;
        const targetY = y + offset.dy;
        const targetZ = z + offset.dz;

        for (const coord of coords) {
          if (coord.dimension !== dimensionId) continue;

          const inRangeX = targetX >= Math.min(coord.x, coord.Length.x) && targetX <= Math.max(coord.x, coord.Length.x);
          const inRangeY = targetY >= Math.min(coord.y, coord.Length.y) && targetY <= Math.max(coord.y, coord.Length.y);
          const inRangeZ = targetZ >= Math.min(coord.z, coord.Length.z) && targetZ <= Math.max(coord.z, coord.Length.z);

          if (inRangeX && inRangeY && inRangeZ) {
            world.sendMessage("Test-1");
            if (targetX === coord.x && targetY === coord.y && targetZ === coord.z &&
                !(coord.x === coord.Length.x && coord.y === coord.Length.y && coord.z === coord.Length.z)) {
              coord.x = x;
              coord.y = y;
              coord.z = z;
            } else {
              coord.Length = { x, y, z };
            }
            extended = false;
            break;
          }
        }
      }

      if (extended) {
        coords.push({ x, y, z, dimension: dimensionId, Length: { x, y, z } });
      }
      renderCableBeam(coords);
      saveCoords(coords);

      world.sendMessage(`${JSON.stringify(coords)}`);
      world.sendMessage(`§aSaved block at ${x}, ${y}, ${z} (Total: ${coords.length})`);
    },

    onPlayerBreak(event) {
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

      world.sendMessage(`§cRemoved block at ${targetX}, ${targetY}, ${targetZ} (Total: ${coords.length})`);
    }
  });

  blockComponentRegistry.registerCustomComponent("custom:number_storage", {
    onPlace(event) {
      world.setDynamicProperty(getBlockKey(event.block), 0);
    },

    onPlayerInteract(event) {
      const { block, player } = event;
      const key = getBlockKey(block);

      const current = Number(world.getDynamicProperty(key) ?? 0);
      const updated = current + 100;

      world.setDynamicProperty(key, updated);
      player?.sendMessage(`§aBlock value is now: §e${updated}`);
    },

    onPlayerBreak(event) {
      world.setDynamicProperty(getBlockKey(event.block), undefined);
    }
  });

  
  blockComponentRegistry.registerCustomComponent("custom:passthrough_logic", {
    onTick(event) {
      const { block } = event;
      const key = getBlockKey(block);
      const state = blockStates.get(key) ?? {
        ns: { dir: 0, out0: false, out1: false, power: 0 },
        ew: { dir: 0, out0: false, out1: false, power: 0 }
      };

      state.ns = stepGameLabAxis(block.north(), block.south(), state.ns);
      state.ew = stepGameLabAxis(block.west(), block.east(), state.ew);

      const power = Math.max(state.ns.power, state.ew.power);
      let perm = block.permutation;
      // @ts-ignore
      perm = perm.withState("custom:power", power);
      // @ts-ignore
      perm = perm.withState("custom:out_n", state.ns.out0);
      // @ts-ignore
      perm = perm.withState("custom:out_s", state.ns.out1);
      // @ts-ignore
      perm = perm.withState("custom:out_w", state.ew.out0);
      // @ts-ignore
      perm = perm.withState("custom:out_e", state.ew.out1);

      block.setPermutation(perm);
      blockStates.set(key, state);
    },

    onPlayerBreak(event) {
      blockStates.delete(getBlockKey(event.block));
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
//   customCommandRegistry.registerCommand(
//     {
//       name: "custom:coords",
//       description: "Lists all saved cable coordinates",
//       permissionLevel: CommandPermissionLevel.GameDirectors
//     },
//     (origin) => {
//       // Runs on the main thread when /custom:coords is executed
//       system.run(() => {
//         const coords = getSavedCoords();
//         const msg = `§eSaved Cables (${coords.length}):§r ${JSON.stringify(coords)}`;
//         if (origin.sourceEntity) {
//           origin.sourceEntity.sendMessage(msg);
//         } else {
//           world.sendMessage(msg);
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