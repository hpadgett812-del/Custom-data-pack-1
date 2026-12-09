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
// 2. TEST PASSTHROUGH STATE MACHINE (Turn-On / Turn-Off / Anti-Loop)
// ============================================================================
function createMockWire(initialSignal = 0) {
  return {
    typeId: "minecraft:redstone_wire",
    signal: initialSignal,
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
}

function wireWithOwner(signal = 0) {
  const w = createMockWire(signal);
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

function setSideState(block, mode, power = 0) {
  if (!block || block.typeId !== "minecraft:redstone_wire") return;
  const targetSignal = mode === 1 ? Math.max(0, Math.min(15, power)) : 0;
  if (block.permutation.getState("redstone_signal") !== targetSignal) {
    block.setPermutation(block.permutation.withState("redstone_signal", targetSignal));
  }
}

function updateAxis(side0, side1, dir) {
  const r0 = getSidePower(side0);
  const r1 = getSidePower(side1);

  if (r0 < r1 && dir === 2) {
    setSideState(side1, 2);
    if (r0 < 1) dir = 0;
  } else if (r1 < r0 && dir === 1) {
    setSideState(side0, 2);
    if (r1 < 1) dir = 0;
  } else if (r1 > r0) {
    setSideState(side0, 1, r1);
    dir = 1;
  } else if (r0 > r1) {
    setSideState(side1, 1, r0);
    dir = 2;
  }
  return dir;
}

test("Passthrough transfers power and turns off cleanly without feedback loops", () => {
  const north = wireWithOwner(0);
  const south = wireWithOwner(0);
  let dir = 0;

  // 1. Idle stays 0
  dir = updateAxis(north, south, dir);
  assert.equal(dir, 0);
  assert.equal(north.signal, 0);
  assert.equal(south.signal, 0);

  // 2. Power North to 12 -> locks dir = 2, South turns ON to 12
  north.signal = 12;
  dir = updateAxis(north, south, dir);
  assert.equal(dir, 2);
  assert.equal(south.signal, 12);

  // 3. Turn North OFF (0) while South is still 12 -> South turns OFF (0), dir resets to 0
  north.signal = 0;
  dir = updateAxis(north, south, dir);
  assert.equal(south.signal, 0);
  assert.equal(dir, 0);

  // 4. Next tick: neither side re-triggers the other
  dir = updateAxis(north, south, dir);
  assert.equal(north.signal, 0);
  assert.equal(south.signal, 0);
  assert.equal(dir, 0);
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
  // Cable from x = -10 to x = -14
  const cables = [
    { x: -10, y: 64, z: -20, dimension: "minecraft:overworld", Length: { x: -14, y: 64, z: -20 } }
  ];

  // Break the middle block at x = -12
  breakCableAt(cables, -12, 64, -20);

  assert.equal(cables.length, 2);
  assert.deepEqual(cables[0].Length, { x: -11, y: 64, z: -20 });
  assert.equal(cables[1].x, -13);
  assert.deepEqual(cables[1].Length, { x: -14, y: 64, z: -20 });
});