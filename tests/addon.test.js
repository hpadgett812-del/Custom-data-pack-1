import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// ============================================================================
// 1. VALIDATE ALL BP & RP JSON FILES AND CROSS-REFERENCES
// ============================================================================
test("All BP and RP JSON files are valid and non-empty", () => {
  const baseDir = "Custom-data-pack-1";
  const jsonFiles = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.name.endsWith(".json")) jsonFiles.push(fullPath);
    }
  }

  walk(baseDir);
  assert.ok(jsonFiles.length >= 7, "Expected at least 7 JSON files in BP and RP");

  for (const file of jsonFiles) {
    const raw = fs.readFileSync(file, "utf8");
    assert.ok(raw.trim().length > 0, `${file} is empty`);
    assert.doesNotThrow(() => JSON.parse(raw), `${file} has invalid JSON syntax`);
  }
});

// ============================================================================
// 2. TEST PERMUTATION-BASED PASSTHROUGH STATE MACHINE (stepGameLabAxis)
// ============================================================================
function wireWithOwner(signal = 0) {
  const w = {
    typeId: "minecraft:redstone_wire",
    signal,
    permutation: {
      getState(name) {
        return name === "redstone_signal" ? this._owner.signal : undefined;
      },
      withState(name, val) {
        if (name === "redstone_signal") this._owner.signal = val;
        return this;
      },
      _owner: null
    },
    setPermutation() {}
  };
  w.permutation._owner = w;
  return w;
}

function getSidePower(block) {
  if (!block) return 0;
  if (block.typeId === "minecraft:redstone_wire") {
    return Number(block.permutation.getState("redstone_signal") ?? 0);
  }
  return 0;
}

function stepGameLabAxis(side0, side1, state) {
  const in0 = getSidePower(side0);
  const in1 = getSidePower(side1);

  if (in0 < state.power && state.dir === 2) {
    // Power_right(2): Turn off right/south side
    state.out1 = false;
    state.power = in0;
    if (in0 < 1) {
      state.dir = 0;
      state.power = 0;
    }
  } else if (in1 < state.power && state.dir === 1) {
    // Power_left(2): Turn off left/north side
    state.out0 = false;
    state.power = in1;
    if (in1 < 1) {
      state.dir = 0;
      state.power = 0;
    }
  } else if (in1 > in0 && state.dir !== 2) {
    // Power_left(1): Turn on left/north side
    state.out0 = true;
    state.out1 = false;
    state.power = in1;
    state.dir = 1;
  } else if (in0 > in1 && state.dir !== 1) {
    // Power_right(1): Turn on right/south side
    state.out1 = true;
    state.out0 = false;
    state.power = in0;
    state.dir = 2;
  }

  return state;
}

test("stepGameLabAxis powers output face at full 15 and turns off cleanly when input drops", () => {
  const north = wireWithOwner(0);
  const south = wireWithOwner(0);
  let state = { dir: 0, out0: false, out1: false, power: 0 };

  // 1. Idle state stays 0 with both faces off
  state = stepGameLabAxis(north, south, state);
  assert.deepEqual(state, { dir: 0, out0: false, out1: false, power: 0 });

  // 2. Power North to 15 -> locks dir = 2, enables out1 (South) at full power 15
  north.signal = 15;
  state = stepGameLabAxis(north, south, state);
  assert.deepEqual(state, { dir: 2, out0: false, out1: true, power: 15 });

  // Simulate vanilla redstone_producer powering the South dust line to 15
  south.signal = 15;
  state = stepGameLabAxis(north, south, state);
  assert.deepEqual(state, { dir: 2, out0: false, out1: true, power: 15 });

  // 3. Turn North OFF (0) while South is still 15 -> out1 turns OFF and power snaps to 0
  north.signal = 0;
  state = stepGameLabAxis(north, south, state);
  assert.deepEqual(state, { dir: 0, out0: false, out1: false, power: 0 });

  // Simulate vanilla clearing South dust once out1 becomes false
  south.signal = 0;
  state = stepGameLabAxis(north, south, state);
  assert.deepEqual(state, { dir: 0, out0: false, out1: false, power: 0 });

  // 4. Reverse direction: power South to 15 -> locks dir = 1, enables out0 (North) at 15
  south.signal = 15;
  state = stepGameLabAxis(north, south, state);
  assert.deepEqual(state, { dir: 1, out0: true, out1: false, power: 15 });
});

// ============================================================================
// 3. TEST NEGATIVE-COORDINATE CABLE SPLITTING & TRIMMING
// ============================================================================
function getStep(from, to) {
  const diff = to - from;
  return diff === 0 ? 0 : Math.sign(diff);
}

function breakCableAt(coords, targetX, targetY, targetZ, dimensionId = "minecraft:overworld") {
  for (let i = 0; i < coords.length; i++) {
    const coord = coords[i];
    if (coord.dimension !== dimensionId) continue;

    const minX = Math.min(coord.x, coord.Length.x);
    const maxX = Math.max(coord.x, coord.Length.x);
    const minY = Math.min(coord.y, coord.Length.y);
    const maxY = Math.max(coord.y, coord.Length.y);
    const minZ = Math.min(coord.z, coord.Length.z);
    const maxZ = Math.max(coord.z, coord.Length.z);

    if (
      targetX < minX || targetX > maxX ||
      targetY < minY || targetY > maxY ||
      targetZ < minZ || targetZ > maxZ
    ) continue;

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
      const originalEnd = { ...coord.Length };
      coord.Length = { x: targetX - stepX, y: targetY - stepY, z: targetZ - stepZ };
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
  return coords;
}

test("Cable middle-break splits negative-coordinate segments accurately", () => {
  const cables = [
    { x: -10, y: 64, z: -20, dimension: "minecraft:overworld", Length: { x: -14, y: 64, z: -20 } }
  ];

  breakCableAt(cables, -12, 64, -20);

  assert.equal(cables.length, 2);
  assert.deepEqual(cables[0].Length, { x: -11, y: 64, z: -20 });
  assert.equal(cables[1].x, -13);
  assert.deepEqual(cables[1].Length, { x: -14, y: 64, z: -20 });
});
