import { system, world } from "@minecraft/server";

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
  blockComponentRegistry.registerCustomComponent("custom:cable_splitter", {
  });

  // 4. cable: 

  blockComponentRegistry.registerCustomComponent("custom:cable", {
  });
});














