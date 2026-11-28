// Extract battle field terrain from ALLSIN.GRP (100 fields × 64×64 × 2 layers).
// Each field: 49152 bytes = 6 layers × 64×64 × 2 bytes (int16).
// Layer 0: Ground terrain tile IDs
// Layer 1: Building tile IDs (0 = none, >0 = building)
// Layers 2-5: Unused/other
// Usage: node tools/extractor/extract-battle-fields.mjs [output.json]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const ALLSIN_FILE = resolve('original/dos/ALLSIN.GRP');
const FIELD_SIZE = 6 * 64 * 64 * 2; // 49152 bytes
const LAYER_SIZE = 64 * 64 * 2; // 8192 bytes

const buf = readFileSync(ALLSIN_FILE);
const count = Math.floor(buf.length / FIELD_SIZE);
const sha = createHash('sha256').update(buf).digest('hex');

const fields = [];
for (let f = 0; f < count; f++) {
  const base = f * FIELD_SIZE;
  // Ground layer (layer 0)
  const ground = Array.from({ length: 4096 }, (_, i) => buf.readInt16LE(base + i * 2));
  // Building layer (layer 1)
  const building = Array.from({ length: 4096 }, (_, i) => buf.readInt16LE(base + LAYER_SIZE + i * 2));

  // Count unique ground values for diagnostics
  const groundUnique = new Set(ground);
  const buildingCount = building.filter(v => v > 0).length;

  fields.push({
    index: f,
    ground,
    building,
    stats: {
      groundUnique: groundUnique.size,
      buildingTiles: buildingCount,
    },
  });
}

const output = {
  source: { file: ALLSIN_FILE, sha256: sha, byteLength: buf.length },
  table: { fieldSize: FIELD_SIZE, count, gridSize: 64 },
  fields,
};

const outPath = resolve(process.argv[2] ?? 'assets/generated/battle-fields/battle-fields.local.json');
mkdirSync(resolve(outPath, '..'), { recursive: true });
writeFileSync(outPath, JSON.stringify(output), 'utf8');
console.log(JSON.stringify({
  destination: outPath,
  count: fields.length,
  sha256: sha,
  sample: fields.slice(0, 3).map(f => `field${f.index}(ground:${f.stats.groundUnique}unique,building:${f.stats.buildingTiles}tiles)`),
}));
