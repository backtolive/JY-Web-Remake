// Extract battle configurations from WAR.STA (186B × 140 records).
// Each record: TWarData (battle number, name, field, music, team, enemies).
// Usage: node tools/extractor/extract-war-sta.mjs [output.json]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const WAR_FILE = resolve('original/dos/WAR.STA');
const REC_SIZE = 186;

const buf = readFileSync(WAR_FILE);
const count = Math.floor(buf.length / REC_SIZE);
const big5 = new TextDecoder('big5');
const sha = createHash('sha256').update(buf).digest('hex');

const records = [];
for (let i = 0; i < count; i++) {
  const off = i * REC_SIZE;
  const warnum = buf.readInt16LE(off);
  const name = big5.decode(buf.subarray(off + 2, off + 12)).replace(/\0+$/, '');
  const bFieldNum = buf.readInt16LE(off + 12);
  const expGot = buf.readInt16LE(off + 14);
  const musicNum = buf.readInt16LE(off + 16);
  const teamMate = Array.from({ length: 6 }, (_, j) => buf.readInt16LE(off + 18 + j * 2));
  const autoTeamMate = Array.from({ length: 6 }, (_, j) => buf.readInt16LE(off + 30 + j * 2));
  const teamY = Array.from({ length: 6 }, (_, j) => buf.readInt16LE(off + 42 + j * 2));
  const teamX = Array.from({ length: 6 }, (_, j) => buf.readInt16LE(off + 54 + j * 2));
  const enemy = Array.from({ length: 20 }, (_, j) => buf.readInt16LE(off + 66 + j * 2));
  const enemyY = Array.from({ length: 20 }, (_, j) => buf.readInt16LE(off + 106 + j * 2));
  const enemyX = Array.from({ length: 20 }, (_, j) => buf.readInt16LE(off + 146 + j * 2));

  const enemies = [];
  for (let j = 0; j < 20; j++) {
    if (enemy[j] >= 0) {
      enemies.push({ roleId: enemy[j], x: enemyX[j], y: enemyY[j] });
    }
  }
  const team = [];
  for (let j = 0; j < 6; j++) {
    if (teamMate[j] >= 0) {
      team.push({ roleId: teamMate[j], x: teamX[j], y: teamY[j] });
    }
  }

  records.push({
    warnum, name, bFieldNum, expGot, musicNum,
    team, autoTeamMate: autoTeamMate.filter(a => a >= 0),
    enemies,
  });
}

const output = {
  source: { file: WAR_FILE, sha256: sha, byteLength: buf.length },
  table: { recordSize: REC_SIZE, count },
  records,
};

const outPath = resolve(process.argv[2] ?? 'assets/generated/war-sta/war-sta.local.json');
mkdirSync(resolve(outPath, '..'), { recursive: true });
writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log(JSON.stringify({
  destination: outPath,
  count: records.length,
  sha256: sha,
  sample: records.slice(0, 3).map(r => `${r.warnum}:${r.name}(field:${r.bFieldNum},enemies:${r.enemies.length})`),
}));
