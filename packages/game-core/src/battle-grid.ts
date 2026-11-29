/** Grid-based turn-based battle engine (Community Implementation).
 * Uses martial arts damage/range data from RANGER.GRP for attack resolution.
 * The engine owns no naming conventions; all content comes from the host.
 *
 * Battle flow:
 * 1. Player units act in speed order (move/attack/defend/flee)
 * 2. Enemy units act in speed order (AI: move toward nearest player, attack if in range)
 * 3. Repeat until one side is eliminated or player flees
 */

// ─── Types ───────────────────────────────────────────────────────────────────

export interface BattleMartialArt {
  /** Content package key, e.g. "original.jy.events:martial-art/1" */
  id: string;
  name: string;
  /** Damage value at the unit's current level (from martialArts damage[level-1]) */
  damage: number;
  /** Attack range in tiles (from martialArts range[level-1]); 1 = adjacent only */
  range: number;
}

export interface BattleUnit {
  id: string;
  name: string;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  attack: number;
  defense: number;
  speed: number;
  /** Grid position */
  x: number;
  y: number;
  isPlayer: boolean;
  /** Available martial arts (sorted by damage desc) */
  arts: BattleMartialArt[];
  /** True while the unit is defending this round (halves incoming damage) */
  defending: boolean;
  /** True if the unit has acted this round */
  hasActed: boolean;
}

export interface BattleLogEntry {
  round: number;
  actorId: string;
  actorName: string;
  action: 'move' | 'attack' | 'defend' | 'flee' | 'killed';
  targetId?: string;
  targetName?: string;
  damage?: number;
  message: string;
}

export interface BattleGridState {
  schemaVersion: 1;
  width: number;
  height: number;
  units: BattleUnit[];
  round: number;
  /** 'player-phase' → player units act; 'enemy-phase' → enemy units act */
  phase: 'player-phase' | 'enemy-phase';
  /** Index into units array for the current actor */
  currentUnitIndex: number;
  log: BattleLogEntry[];
  outcome: 'ongoing' | 'victory' | 'defeat' | 'fled';
  /** Terrain obstacles: "x,y" strings where units cannot move */
  obstacles: Set<string>;
  /** RNG seed for deterministic flee rolls */
  seed?: number;
}

export type BattleAction =
  | { type: 'move'; unitId: string; dx: number; dy: number }
  | { type: 'attack'; unitId: string; targetId: string; artIndex?: number }
  | { type: 'defend'; unitId: string }
  | { type: 'flee'; unitId: string };

// ─── Constants ───────────────────────────────────────────────────────────────

const DEFAULT_WIDTH = 64;
const DEFAULT_HEIGHT = 64;
const FLEE_SUCCESS_RATE = 0.6;

/** Water tile IDs (tileID div 2) that are impassable (from kys_battle.pas SeekPath2). */
const WATER_TILE_RANGES: Array<[number, number]> = [
  [179, 190], [224, 232], [662, 674],
];
const WATER_TILE_SINGLETONS = new Set([261, 511]);

/** Check if a ground tile ID is water (impassable). */
export function isWaterTile(groundValue: number): boolean {
  const tileId = Math.abs(groundValue) / 2;
  if (WATER_TILE_SINGLETONS.has(tileId)) return true;
  for (const [lo, hi] of WATER_TILE_RANGES) {
    if (tileId >= lo && tileId <= hi) return true;
  }
  return false;
}

// ─── Creation ────────────────────────────────────────────────────────────────

export interface BattleGridOptions {
  width?: number;
  height?: number;
  playerUnits: Omit<BattleUnit, 'hasActed'>[];
  enemyUnits: Omit<BattleUnit, 'hasActed'>[];
  /** Optional obstacle positions as "x,y" strings */
  obstacles?: string[];
  /** RNG seed for deterministic flee rolls */
  seed?: number;
  /** Ground terrain layer (64×64 = 4096 int16 values from ALLSIN.GRP layer 0).
   * Water tiles are automatically impassable. */
  ground?: number[];
  /** Building layer (64×64 = 4096 int16 values from ALLSIN.GRP layer 1).
   * Values > 0 are impassable. */
  building?: number[];
}

export function createBattleGrid(options: BattleGridOptions): BattleGridState {
  const width = options.width ?? DEFAULT_WIDTH;
  const height = options.height ?? DEFAULT_HEIGHT;
  const obstacles = new Set(options.obstacles ?? []);

  // Add terrain obstacles from ground (water) and building layers
  if (options.ground) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const gval = options.ground[idx];
        if (gval !== undefined && isWaterTile(gval)) {
          obstacles.add(`${x},${y}`);
        }
      }
    }
  }
  if (options.building) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const bval = options.building[idx];
        if (bval !== undefined && bval > 0) {
          obstacles.add(`${x},${y}`);
        }
      }
    }
  }

  const units: BattleUnit[] = [
    ...options.playerUnits.map(u => ({ ...u, defending: u.defending ?? false, hasActed: false })),
    ...options.enemyUnits.map(u => ({ ...u, defending: u.defending ?? false, hasActed: false })),
  ];

  // Validate positions
  for (const u of units) {
    if (u.x < 0 || u.x >= width || u.y < 0 || u.y >= height) {
      throw new Error(`BATTLE_POS_OUT_OF_BOUNDS: ${u.id} at (${u.x},${u.y})`);
    }
    const key = `${u.x},${u.y}`;
    if (obstacles.has(key)) {
      throw new Error(`BATTLE_POS_ON_OBSTACLE: ${u.id} at (${u.x},${u.y})`);
    }
  }
  // Check for overlapping units
  const seen = new Set<string>();
  for (const u of units) {
    const key = `${u.x},${u.y}`;
    if (seen.has(key)) throw new Error(`BATTLE_POS_OVERLAP: ${u.id} at (${u.x},${u.y})`);
    seen.add(key);
  }

  return {
    schemaVersion: 1,
    width,
    height,
    units,
    round: 1,
    phase: 'player-phase',
    currentUnitIndex: 0,
    log: [],
    outcome: 'ongoing',
    obstacles,
    seed: options.seed,
  };
}

// ─── Query helpers ───────────────────────────────────────────────────────────

/** Manhattan distance between two units. */
export function tileDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

/** Check if a target is within attack range (Manhattan distance <= range). */
export function isInRange(attacker: BattleUnit, target: BattleUnit, range: number): boolean {
  return tileDistance(attacker, target) <= range;
}

/** Get all living units on a side. */
export function getLivingUnits(state: BattleGridState, isPlayer: boolean): BattleUnit[] {
  return state.units.filter(u => u.isPlayer === isPlayer && u.hp > 0);
}

/** Check if a grid position is valid and unoccupied. */
export function isValidPosition(state: BattleGridState, x: number, y: number, excludeUnitId?: string): boolean {
  if (x < 0 || x >= state.width || y < 0 || y >= state.height) return false;
  if (state.obstacles.has(`${x},${y}`)) return false;
  return !state.units.some(u => u.id !== excludeUnitId && u.hp > 0 && u.x === x && u.y === y);
}

/** Get available actions for a unit. */
export function getAvailableActions(state: BattleGridState, unitId: string): BattleAction[] {
  const unit = state.units.find(u => u.id === unitId);
  if (!unit || unit.hp <= 0 || unit.hasActed) return [];

  const actions: BattleAction[] = [];

  // Move: 4 directions, up to 3 tiles (all intermediate tiles must be clear)
  const MOVE_RANGE = 3;
  for (const [ddx, ddy] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
    for (let step = 1; step <= MOVE_RANGE; step++) {
      const nx = unit.x + ddx * step;
      const ny = unit.y + ddy * step;
      if (!isValidPosition(state, nx, ny, unitId)) break; // blocked
      actions.push({ type: 'move', unitId, dx: ddx * step, dy: ddy * step });
    }
  }

  // Attack: any enemy in range of any art
  const enemies = state.units.filter(u => u.isPlayer !== unit.isPlayer && u.hp > 0);
  for (const target of enemies) {
    for (let ai = 0; ai < unit.arts.length; ai++) {
      const art = unit.arts[ai];
      if (art && isInRange(unit, target, art.range)) {
        actions.push({ type: 'attack', unitId, targetId: target.id, artIndex: ai });
        break; // one attack action per target (best art)
      }
    }
  }

  // Defend
  actions.push({ type: 'defend', unitId });

  // Flee (player units only)
  if (unit.isPlayer) {
    actions.push({ type: 'flee', unitId });
  }

  return actions;
}

// ─── Action execution ────────────────────────────────────────────────────────

/** Execute a battle action and return the new state. Pure function: does not mutate input. */
// ─── Damage calculation ──────────────────────────────────────────────────────

/**
 * Damage formula ported from kys_battle.pas `CalHurtValue`
 * (bolstycjw/kys-jedisdl, community reconstruction of the DOS engine).
 *
 * Source-confirmed steps (Pascal):
 *   att  = Rrole.Attack + mhurt div 3        (mhurt = art Attack[level-1])
 *   def  = Rrole.Defence * 2
 *   r    = att - def + random(20) - random(20)
 *   dis  = min(10, |dx| + |dy|)
 *   r    = max(r, att div 10 + random(10) - random(10))
 *   r    = r * (100 - (dis - 1) * 3) div 100
 *   r <= 0 → random(10) + 1;  cap 9999
 *
 * NOT ported (no data in the current content package — Unknown):
 *   team Knowledge bonus, MagicType attributes (Fist/Sword/Knife/Unusual),
 *   Hurt damage discount, weapon/armor/neigong equipment bonuses.
 */
export function calculateBattleDamage(
  attacker: BattleUnit,
  target: BattleUnit,
  art: BattleMartialArt,
): number {
  const rand = (n: number) => Math.floor(Math.random() * n); // Pascal random(n) ∈ [0, n)
  const att = attacker.attack + Math.floor(art.damage / 3);
  const def = target.defense * 2;
  let result = att - def + rand(20) - rand(20);
  const dis = Math.min(10, Math.abs(attacker.x - target.x) + Math.abs(attacker.y - target.y));
  result = Math.max(result, Math.floor(att / 10) + rand(10) - rand(10));
  result = Math.floor(result * (100 - (dis - 1) * 3) / 100);
  if (result <= 0) result = rand(10) + 1;
  if (result > 9999) result = 9999;
  return result;
}

export function executeBattleAction(prev: BattleGridState, action: BattleAction): BattleGridState {
  if (prev.outcome !== 'ongoing') return prev;

  // Clone state
  const state: BattleGridState = {
    ...prev,
    units: prev.units.map(u => ({ ...u, arts: u.arts })),
    log: [...prev.log],
    obstacles: new Set(prev.obstacles),
  };

  const unit = state.units.find(u => u.id === action.unitId);
  if (!unit || unit.hp <= 0) return prev;

  switch (action.type) {
    case 'move': {
      const nx = unit.x + action.dx;
      const ny = unit.y + action.dy;
      if (!isValidPosition(state, nx, ny, unit.id)) return prev;
      unit.x = nx;
      unit.y = ny;
      unit.hasActed = true;
      state.log.push({
        round: state.round, actorId: unit.id, actorName: unit.name,
        action: 'move', message: `${unit.name} 移動到 (${nx},${ny})`,
      });
      break;
    }
    case 'attack': {
      const target = state.units.find(u => u.id === action.targetId);
      if (!target || target.hp <= 0) return prev;
      const art = unit.arts[action.artIndex ?? 0] ?? unit.arts[0];
      if (!art || !isInRange(unit, target, art.range)) return prev;

      // Damage calculation: kys_battle.pas CalHurtValue port (see calculateBattleDamage).
      // Defending mitigation (×0.5) is a Community Implementation layer on top.
      const finalDamage = Math.max(1, Math.floor(calculateBattleDamage(unit, target, art) * (target.defending ? 0.5 : 1)));
      target.hp = Math.max(0, target.hp - finalDamage);
      unit.hasActed = true;

      state.log.push({
        round: state.round, actorId: unit.id, actorName: unit.name,
        action: 'attack', targetId: target.id, targetName: target.name,
        damage: finalDamage,
        message: `${unit.name} 使用 ${art.name} 攻擊 ${target.name}，造成 ${finalDamage} 傷害`,
      });

      if (target.hp <= 0) {
        state.log.push({
          round: state.round, actorId: target.id, actorName: target.name,
          action: 'killed', message: `${target.name} 被擊敗！`,
        });
      }
      break;
    }
    case 'defend': {
      unit.defending = true;
      unit.hasActed = true;
      state.log.push({
        round: state.round, actorId: unit.id, actorName: unit.name,
        action: 'defend', message: `${unit.name} 進入防禦態勢`,
      });
      break;
    }
    case 'flee': {
      // Simple probability check (deterministic if seed provided)
      const roll = (prev.seed ?? Date.now()) % 100 / 100;
      if (roll < FLEE_SUCCESS_RATE) {
        state.outcome = 'fled';
        state.log.push({
          round: state.round, actorId: unit.id, actorName: unit.name,
          action: 'flee', message: `${unit.name} 成功逃離戰鬥！`,
        });
      } else {
        unit.hasActed = true;
        state.log.push({
          round: state.round, actorId: unit.id, actorName: unit.name,
          action: 'flee', message: `${unit.name} 逃跑失敗！`,
        });
      }
      break;
    }
  }

  // Check outcome
  if (state.outcome === 'ongoing') {
    const playersAlive = state.units.some(u => u.isPlayer && u.hp > 0);
    const enemiesAlive = state.units.some(u => !u.isPlayer && u.hp > 0);
    if (!enemiesAlive) state.outcome = 'victory';
    if (!playersAlive) state.outcome = 'defeat';
  }

  // Advance turn if action was successful and battle continues
  if (state.outcome === 'ongoing') {
    advanceTurn(state);
  }

  return state;
}

// ─── Turn management ─────────────────────────────────────────────────────────

function advanceTurn(state: BattleGridState): void {
  // Find next unit that hasn't acted in current phase
  let idx = state.currentUnitIndex;
  const total = state.units.length;

  for (let i = 0; i < total; i++) {
    idx = (state.currentUnitIndex + 1 + i) % total;
    const u = state.units[idx];
    if (u && u.hp > 0 && !u.hasActed && u.isPlayer === (state.phase === 'player-phase')) {
      state.currentUnitIndex = idx;
      return;
    }
  }

  // All units in current phase have acted → switch phase
  if (state.phase === 'player-phase') {
    state.phase = 'enemy-phase';
    state.currentUnitIndex = findFirstEnemy(state);
  } else {
    // New round
    state.round++;
    state.phase = 'player-phase';
    // Reset hasActed and defending
    for (const u of state.units) {
      u.hasActed = false;
      u.defending = false;
    }
    state.currentUnitIndex = findFirstPlayer(state);
  }
}

function findFirstPlayer(state: BattleGridState): number {
  // Sort by speed desc for turn order
  const players = state.units
    .map((u, i) => ({ u, i }))
    .filter(({ u }) => u.isPlayer && u.hp > 0)
    .sort((a, b) => b.u.speed - a.u.speed);
  const first = players[0];
  return first ? first.i : 0;
}

function findFirstEnemy(state: BattleGridState): number {
  const enemies = state.units
    .map((u, i) => ({ u, i }))
    .filter(({ u }) => !u.isPlayer && u.hp > 0)
    .sort((a, b) => b.u.speed - a.u.speed);
  const first = enemies[0];
  return first ? first.i : 0;
}

// ─── Enemy AI ────────────────────────────────────────────────────────────────

/** BFS distance field from (fx, fy) over walkable cells.
 * Obstacles and living units are impassable (except `excludeUnitId`).
 * Returns -1 for unreachable cells. */
export function bfsDistances(state: BattleGridState, fx: number, fy: number, excludeUnitId?: string): number[] {
  const { width, height } = state;
  const dist = new Array<number>(width * height).fill(-1);
  if (fx < 0 || fx >= width || fy < 0 || fy >= height) return dist;
  const blocked = new Set<string>(state.obstacles);
  for (const u of state.units) {
    if (u.hp > 0 && u.id !== excludeUnitId) blocked.add(`${u.x},${u.y}`);
  }
  dist[fy * width + fx] = 0;
  const queue: number[] = [fy * width + fx];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    const cx = cur % width;
    const cy = Math.floor(cur / width);
    const d = dist[cur]!;
    for (const [ddx, ddy] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
      const nx = cx + ddx;
      const ny = cy + ddy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const ni = ny * width + nx;
      if (dist[ni] !== -1 || blocked.has(`${nx},${ny}`)) continue;
      dist[ni] = d + 1;
      queue.push(ni);
    }
  }
  return dist;
}

/** Enemy AI: attack the nearest player if in range, otherwise take the
 * available move that minimizes BFS distance to the target (path around
 * obstacles); defend when no reachable move improves the position. */
export function enemyAIAction(state: BattleGridState, unitId: string): BattleAction {
  const unit = state.units.find(u => u.id === unitId);
  if (!unit || unit.hp <= 0) return { type: 'defend', unitId };

  const players = state.units.filter(u => u.isPlayer && u.hp > 0);
  if (players.length === 0) return { type: 'defend', unitId };

  // Find nearest player
  let nearest = players[0]!;
  let nearestDist = tileDistance(unit, nearest);
  for (const p of players) {
    const d = tileDistance(unit, p);
    if (d < nearestDist) { nearest = p; nearestDist = d; }
  }

  // Check if any art can hit the nearest player
  for (let ai = 0; ai < unit.arts.length; ai++) {
    const art = unit.arts[ai];
    if (art && isInRange(unit, nearest, art.range)) {
      return { type: 'attack', unitId, targetId: nearest.id, artIndex: ai };
    }
  }

  // Move: pick the available move action that minimizes BFS distance to the target
  const moves = getAvailableActions(state, unitId).filter(a => a.type === 'move');
  if (moves.length > 0) {
    const field = bfsDistances(state, nearest.x, nearest.y, unitId);
    let best: BattleAction | undefined;
    let bestDist = Infinity;
    for (const a of moves) {
      const tx = unit.x + a.dx;
      const ty = unit.y + a.dy;
      const d = field[ty * state.width + tx] ?? -1;
      if (d < 0 || d >= bestDist) continue;
      bestDist = d;
      best = a;
    }
    if (best) return best;
  }

  return { type: 'defend', unitId };
}

/** Auto-resolve all enemy actions for the current enemy phase. */
export function resolveEnemyPhase(state: BattleGridState): BattleGridState {
  let current = state;
  let safety = 0;
  while (current.outcome === 'ongoing' && current.phase === 'enemy-phase' && safety < 100) {
    const unit = current.units[current.currentUnitIndex];
    if (!unit || unit.hp <= 0 || unit.hasActed) {
      // Advance to next enemy
      advanceTurn(current);
      if (current.phase !== 'enemy-phase') break;
      continue;
    }
    const action = enemyAIAction(current, unit.id);
    current = executeBattleAction(current, action);
    safety++;
  }
  return current;
}

// ─── Serialization ───────────────────────────────────────────────────────────

/** Serialize battle state to a JSON-safe object (Set → array). */
export function serializeBattleState(state: BattleGridState): Record<string, unknown> {
  return {
    schemaVersion: state.schemaVersion,
    width: state.width,
    height: state.height,
    units: state.units,
    round: state.round,
    phase: state.phase,
    currentUnitIndex: state.currentUnitIndex,
    log: state.log,
    outcome: state.outcome,
    obstacles: [...state.obstacles],
  };
}

/** Deserialize battle state from a JSON-safe object. */
export function deserializeBattleState(raw: Record<string, unknown>): BattleGridState {
  return {
    schemaVersion: raw.schemaVersion as 1,
    width: raw.width as number,
    height: raw.height as number,
    units: raw.units as BattleUnit[],
    round: raw.round as number,
    phase: raw.phase as 'player-phase' | 'enemy-phase',
    currentUnitIndex: raw.currentUnitIndex as number,
    log: raw.log as BattleLogEntry[],
    outcome: raw.outcome as 'ongoing' | 'victory' | 'defeat' | 'fled',
    obstacles: new Set(raw.obstacles as string[]),
  };
}
