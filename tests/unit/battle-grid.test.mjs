import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBattleGrid, executeBattleAction, getAvailableActions,
  tileDistance, isInRange, getLivingUnits, isValidPosition, isWaterTile,
  enemyAIAction, resolveEnemyPhase, serializeBattleState, deserializeBattleState,
  bfsDistances, calculateBattleDamage,
} from '../../packages/game-core/src/battle-grid.ts';

function makePlayer(over = {}) {
  return {
    id: 'p1', name: '玩家', hp: 100, maxHp: 100, mp: 50, maxMp: 50,
    attack: 30, defense: 10, speed: 10, x: 2, y: 2, isPlayer: true,
    arts: [
      { id: 'art/0', name: '普通攻擊', damage: 0, range: 1 },
      { id: 'art/1', name: '野球拳', damage: 40, range: 1 },
    ],
    ...over,
  };
}

function makeEnemy(over = {}) {
  return {
    id: 'e1', name: '敵人', hp: 80, maxHp: 80, mp: 20, maxMp: 20,
    attack: 25, defense: 8, speed: 8, x: 5, y: 2, isPlayer: false,
    arts: [
      { id: 'art/0', name: '普通攻擊', damage: 10, range: 1 },
    ],
    ...over,
  };
}

describe('battle-grid', () => {
  describe('createBattleGrid', () => {
    it('creates a valid grid with player and enemy units', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy()],
      });
      assert.equal(state.width, 64);
      assert.equal(state.height, 64);
      assert.equal(state.units.length, 2);
      assert.equal(state.round, 1);
      assert.equal(state.phase, 'player-phase');
      assert.equal(state.outcome, 'ongoing');
    });

    it('rejects out-of-bounds positions', () => {
      assert.throws(() => createBattleGrid({
        playerUnits: [makePlayer({ x: 99, y: 2 })],
        enemyUnits: [makeEnemy()],
      }), /OUT_OF_BOUNDS/);
    });

    it('rejects overlapping units', () => {
      assert.throws(() => createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy({ x: 2, y: 2 })],
      }), /OVERLAP/);
    });

    it('rejects units on obstacles', () => {
      assert.throws(() => createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy()],
        obstacles: ['2,2'],
      }), /OBSTACLE/);
    });

    it('supports custom grid size', () => {
      const state = createBattleGrid({
        width: 10, height: 8,
        playerUnits: [makePlayer({ x: 0, y: 0 })],
        enemyUnits: [makeEnemy({ x: 9, y: 7 })],
      });
      assert.equal(state.width, 10);
      assert.equal(state.height, 8);
    });
  });

  describe('tileDistance / isInRange', () => {
    it('computes Manhattan distance', () => {
      assert.equal(tileDistance({ x: 0, y: 0 }, { x: 3, y: 4 }), 7);
      assert.equal(tileDistance({ x: 5, y: 5 }, { x: 5, y: 5 }), 0);
    });

    it('checks range correctly', () => {
      const a = makePlayer({ x: 0, y: 0 });
      const b = makeEnemy({ x: 1, y: 0 });
      assert.equal(isInRange(a, b, 1), true);
      assert.equal(isInRange(a, b, 0), false);
      const c = makeEnemy({ x: 3, y: 0 });
      assert.equal(isInRange(a, c, 3), true);
      assert.equal(isInRange(a, c, 2), false);
    });
  });

  describe('getAvailableActions', () => {
    it('returns move/attack/defend/flee for a player unit', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2 })],
        enemyUnits: [makeEnemy({ x: 3, y: 2 })],
      });
      const actions = getAvailableActions(state, 'p1');
      const types = new Set(actions.map(a => a.type));
      assert.equal(types.has('move'), true);
      assert.equal(types.has('attack'), true);
      assert.equal(types.has('defend'), true);
      assert.equal(types.has('flee'), true);
    });

    it('does not return flee for enemy units', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy()],
      });
      const actions = getAvailableActions(state, 'e1');
      assert.equal(actions.some(a => a.type === 'flee'), false);
    });

    it('returns empty for dead units', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ hp: 0 })],
        enemyUnits: [makeEnemy()],
      });
      assert.equal(getAvailableActions(state, 'p1').length, 0);
    });
  });

  describe('executeBattleAction', () => {
    it('moves a unit to an adjacent tile', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2 })],
        enemyUnits: [makeEnemy({ x: 5, y: 2 })],
      });
      const next = executeBattleAction(state, { type: 'move', unitId: 'p1', dx: 1, dy: 0 });
      const p1 = next.units.find(u => u.id === 'p1');
      assert.equal(p1.x, 3);
      assert.equal(p1.y, 2);
      assert.equal(p1.hasActed, true);
    });

    it('rejects moving to an occupied tile', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2 })],
        enemyUnits: [makeEnemy({ x: 3, y: 2 })],
      });
      const next = executeBattleAction(state, { type: 'move', unitId: 'p1', dx: 1, dy: 0 });
      const p1 = next.units.find(u => u.id === 'p1');
      assert.equal(p1.x, 2); // unchanged
    });

    it('attacks a target in range and deals damage', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2, attack: 30 })],
        enemyUnits: [makeEnemy({ x: 3, y: 2, defense: 10, hp: 80 })],
      });
      const next = executeBattleAction(state, { type: 'attack', unitId: 'p1', targetId: 'e1', artIndex: 1 });
      const e1 = next.units.find(u => u.id === 'e1');
      // CalHurtValue port: att = 30 + floor(40/3) = 43; def = 10*2 = 20
      // result = 23 + rand(20)-rand(20) ∈ [4,42]; floor att/10±9; dis=1 → no falloff
      const damage = 80 - e1.hp;
      assert.ok(damage >= 4 && damage <= 42, `damage ${damage} out of range [4,42]`);
      assert.equal(next.log.length, 1);
      assert.equal(next.log[0].action, 'attack');
      assert.equal(next.log[0].damage, damage);
    });

    it('halves damage when target is defending', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2, attack: 30 })],
        enemyUnits: [makeEnemy({ x: 3, y: 2, defense: 10, hp: 80, defending: true })],
      });
      const next = executeBattleAction(state, { type: 'attack', unitId: 'p1', targetId: 'e1', artIndex: 1 });
      const e1 = next.units.find(u => u.id === 'e1');
      // CalHurtValue [4,42] * 0.5 (defending) → [2,21]
      const damage = 80 - e1.hp;
      assert.ok(damage >= 2 && damage <= 21, `damage ${damage} out of range [2,21]`);
    });

    it('kills a unit when HP reaches 0', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2, attack: 100 })],
        enemyUnits: [makeEnemy({ x: 3, y: 2, hp: 10, defense: 0 })],
      });
      const next = executeBattleAction(state, { type: 'attack', unitId: 'p1', targetId: 'e1', artIndex: 1 });
      assert.equal(next.outcome, 'victory');
      assert.equal(next.units.find(u => u.id === 'e1').hp, 0);
    });

    it('defend sets the defending flag', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy({ x: 5, y: 5 })],
      });
      const next = executeBattleAction(state, { type: 'defend', unitId: 'p1' });
      assert.equal(next.units.find(u => u.id === 'p1').defending, true);
    });
  });

  describe('turn management', () => {
    it('advances to next unit after an action', () => {
      const state = createBattleGrid({
        playerUnits: [
          makePlayer({ id: 'p1', speed: 10 }),
          makePlayer({ id: 'p2', x: 3, y: 2, speed: 5 }),
        ],
        enemyUnits: [makeEnemy({ x: 5, y: 5 })],
      });
      const next = executeBattleAction(state, { type: 'defend', unitId: 'p1' });
      assert.equal(next.currentUnitIndex, state.units.findIndex(u => u.id === 'p2'));
    });

    it('switches to enemy phase after all players acted', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy({ x: 5, y: 5 })],
      });
      const next = executeBattleAction(state, { type: 'defend', unitId: 'p1' });
      assert.equal(next.phase, 'enemy-phase');
    });

    it('increments round after enemy phase completes', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy({ x: 5, y: 5 })],
      });
      // Player defends → enemy phase
      let next = executeBattleAction(state, { type: 'defend', unitId: 'p1' });
      assert.equal(next.phase, 'enemy-phase');
      // Resolve enemy phase
      next = resolveEnemyPhase(next);
      assert.equal(next.phase, 'player-phase');
      assert.equal(next.round, 2);
    });
  });

  describe('enemy AI', () => {
    it('attacks when in range', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 3, y: 2 })],
        enemyUnits: [makeEnemy({ x: 4, y: 2 })],
      });
      const action = enemyAIAction(state, 'e1');
      assert.equal(action.type, 'attack');
    });

    it('moves toward player when out of range', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2 })],
        enemyUnits: [makeEnemy({ x: 8, y: 2 })],
      });
      const action = enemyAIAction(state, 'e1');
      assert.equal(action.type, 'move');
    });

    it('resolveEnemyPhase auto-resolves all enemy actions', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2 })],
        enemyUnits: [
          makeEnemy({ id: 'e1', x: 8, y: 2 }),
          makeEnemy({ id: 'e2', x: 8, y: 4 }),
        ],
      });
      // Advance to enemy phase
      let next = executeBattleAction(state, { type: 'defend', unitId: 'p1' });
      assert.equal(next.phase, 'enemy-phase');
      next = resolveEnemyPhase(next);
      assert.equal(next.phase, 'player-phase');
      assert.equal(next.round, 2);
      // Enemies should have moved closer
      const e1 = next.units.find(u => u.id === 'e1');
      assert.ok(e1.x < 8, 'enemy should have moved left');
    });
  });

  describe('serialization', () => {
    it('round-trips battle state through serialize/deserialize', () => {
      const state = createBattleGrid({
        playerUnits: [makePlayer()],
        enemyUnits: [makeEnemy()],
        obstacles: ['5,5', '6,6'],
      });
      const serialized = serializeBattleState(state);
      const deserialized = deserializeBattleState(serialized);
      assert.equal(deserialized.width, state.width);
      assert.equal(deserialized.height, state.height);
      assert.equal(deserialized.units.length, state.units.length);
      assert.equal(deserialized.obstacles.size, 2);
      assert.equal(deserialized.obstacles.has('5,5'), true);
    });
  });

  describe('full battle simulation', () => {
    it('resolves a complete battle to victory', () => {
      let state = createBattleGrid({
        playerUnits: [makePlayer({ x: 2, y: 2, attack: 50, hp: 200 })],
        enemyUnits: [makeEnemy({ x: 4, y: 2, hp: 50, attack: 5 })],
      });
      let safety = 0;
      while (state.outcome === 'ongoing' && safety < 50) {
        if (state.phase === 'player-phase') {
          const unit = state.units[state.currentUnitIndex];
          if (unit && unit.hp > 0 && !unit.hasActed && unit.isPlayer) {
            // Attack if in range, else move
            const actions = getAvailableActions(state, unit.id);
            const atk = actions.find(a => a.type === 'attack');
            state = executeBattleAction(state, atk ?? actions[0]);
          } else {
            advanceToNext(state);
          }
        } else {
          state = resolveEnemyPhase(state);
        }
        safety++;
      }
      assert.equal(state.outcome, 'victory');
      assert.ok(state.log.length > 0);
    });
  });
});

describe('battle-grid terrain (ALLSIN.GRP ground/building layers)', () => {
  const W = 64;
  const blank = () => new Array(W * 64).fill(0);

  it('isWaterTile classifies water tile IDs (kys_battle.pas SeekPath2 ranges)', () => {
    // tileId = |value| / 2; water ranges [179,190] [224,232] [662,674]; singletons 261, 511
    assert.equal(isWaterTile(179 * 2), true);
    assert.equal(isWaterTile(-190 * 2), true);
    assert.equal(isWaterTile(224 * 2), true);
    assert.equal(isWaterTile(232 * 2), true);
    assert.equal(isWaterTile(662 * 2), true);
    assert.equal(isWaterTile(674 * 2), true);
    assert.equal(isWaterTile(261 * 2), true);
    assert.equal(isWaterTile(511 * 2), true);
    assert.equal(isWaterTile(178 * 2), false);
    assert.equal(isWaterTile(191 * 2), false);
    assert.equal(isWaterTile(233 * 2), false);
    assert.equal(isWaterTile(100 * 2), false);
    assert.equal(isWaterTile(0), false);
  });

  it('ground water tiles become impassable obstacles', () => {
    const ground = blank();
    ground[2 * W + 4] = 179 * 2; // (4,2) water
    const state = createBattleGrid({
      playerUnits: [makePlayer({ x: 2, y: 2 })],
      enemyUnits: [makeEnemy({ x: 8, y: 2 })],
      ground,
    });
    assert.ok(state.obstacles.has('4,2'));
    assert.ok(!state.obstacles.has('3,2'));
  });

  it('building tiles (>0) become impassable obstacles', () => {
    const building = blank();
    building[3 * W + 6] = 20; // (6,3)
    const state = createBattleGrid({
      playerUnits: [makePlayer({ x: 4, y: 3 })],
      enemyUnits: [makeEnemy({ x: 9, y: 3 })],
      building,
    });
    assert.ok(state.obstacles.has('6,3'));
    assert.ok(!state.obstacles.has('5,3'));
  });

  it('units cannot move onto water tiles', () => {
    const ground = blank();
    ground[2 * W + 3] = 224 * 2; // (3,2) water, adjacent to player at (2,2)
    const state = createBattleGrid({
      playerUnits: [makePlayer({ x: 2, y: 2 })],
      enemyUnits: [makeEnemy({ x: 10, y: 10 })],
      ground,
    });
    const actions = getAvailableActions(state, 'p1');
    const moves = actions.filter(a => a.type === 'move');
    assert.ok(!moves.some(a => 2 + a.dx === 3 && 2 + a.dy === 2), 'no move onto water');
    assert.ok(moves.some(a => 2 + a.dx === 2 && 2 + a.dy === 1), 'other directions still available');
  });

  it('rejects spawn on a terrain obstacle', () => {
    const building = blank();
    building[2 * W + 2] = 5; // (2,2)
    assert.throws(() => createBattleGrid({
      playerUnits: [makePlayer({ x: 2, y: 2 })],
      enemyUnits: [makeEnemy({ x: 8, y: 8 })],
      building,
    }), /OBSTACLE/);
  });

  it('bfsDistances matches Manhattan distance in open terrain', () => {
    const state = createBattleGrid({
      playerUnits: [makePlayer({ x: 10, y: 10 })],
      enemyUnits: [makeEnemy({ x: 20, y: 20 })],
    });
    const field = bfsDistances(state, 10, 10, 'e1');
    assert.equal(field[20 * W + 20], 20);
    assert.equal(field[10 * W + 13], 3);
  });

  it('bfsDistances routes around a wall', () => {
    // Wall at y=5 for x=0..8, gap at x=9
    const obstacles = [];
    for (let x = 0; x <= 8; x++) obstacles.push(`${x},5`);
    const state = createBattleGrid({
      playerUnits: [makePlayer({ x: 2, y: 2 })],
      enemyUnits: [makeEnemy({ x: 2, y: 8 })],
      obstacles,
    });
    const field = bfsDistances(state, 2, 2, 'e1');
    // Direct path is 6 but blocked; via gap (9,5): 2+7+1+1+7+2 = 20
    assert.equal(field[8 * W + 2], 20);
    assert.equal(field[5 * W + 9], 10); // gap cell
    assert.equal(field[5 * W + 2], -1); // behind the wall, unreachable
  });

  it('enemy AI moves toward the player using BFS through open space', () => {
    const obstacles = [];
    for (let x = 0; x <= 8; x++) obstacles.push(`${x},5`);
    const state = createBattleGrid({
      playerUnits: [makePlayer({ x: 2, y: 2 })],
      enemyUnits: [makeEnemy({ x: 2, y: 8 })],
      obstacles,
    });
    const action = enemyAIAction(state, 'e1');
    assert.equal(action.type, 'move');
    // (5,8) has the lowest BFS distance (17) — a straight up move would hit the
    // wall, so BFS detours toward the gap at x=9; greedy (dy=-1) would not do this
    assert.equal(action.dx, 3);
    assert.equal(action.dy, 0);
  });

  it('enemy AI defends when fully surrounded by obstacles', () => {
    const state = createBattleGrid({
      playerUnits: [makePlayer({ x: 2, y: 2 })],
      enemyUnits: [makeEnemy({ x: 5, y: 5 })],
      obstacles: ['4,5', '6,5', '5,4', '5,6'],
    });
    const action = enemyAIAction(state, 'e1');
    assert.equal(action.type, 'defend');
  });
});

describe('calculateBattleDamage (kys_battle.pas CalHurtValue port)', () => {
  const baseAttacker = {
    id: 'p', name: 'P', hp: 100, maxHp: 100, mp: 0, maxMp: 0,
    attack: 30, defense: 0, speed: 10, x: 0, y: 0, isPlayer: true,
    arts: [], defending: false, hasActed: false,
  };
  const baseTarget = {
    id: 'e', name: 'E', hp: 100, maxHp: 100, mp: 0, maxMp: 0,
    attack: 0, defense: 10, speed: 10, x: 3, y: 2, isPlayer: false,
    arts: [], defending: false, hasActed: false,
  };
  const art = { id: 'a', name: 'A', damage: 40, range: 2 };

  // Stub Math.random so rand(n) = floor(0.5 * n) is deterministic.
  function withFixedRandom(fn) {
    const orig = Math.random;
    Math.random = () => 0.5;
    try { return fn(); } finally { Math.random = orig; }
  }

  it('computes att - def with per-tile distance falloff', () => {
    withFixedRandom(() => {
      // att = 30 + floor(40/3) = 43; def = 10*2 = 20
      // result = 43 - 20 + (10-10) = 23; dis = |3|+|2| = 5
      // floor: max(23, floor(43/10)+(5-5)) = 23
      // falloff: 23 * (100 - (5-1)*3) / 100 = 23 * 0.88 = 20.24 → 20
      assert.equal(calculateBattleDamage(baseAttacker, baseTarget, art), 20);
    });
  });

  it('applies no falloff at adjacent range (dis = 1)', () => {
    withFixedRandom(() => {
      const adjacent = { ...baseTarget, x: 1, y: 0 };
      // result = 23; dis = 1 → falloff ×1 → 23
      assert.equal(calculateBattleDamage(baseAttacker, adjacent, art), 23);
    });
  });

  it('caps distance falloff at dis = 10', () => {
    withFixedRandom(() => {
      const far = { ...baseTarget, x: 40, y: 40 }; // dis = 80 → capped 10
      // result = 23; dis = 10 → falloff (100 - 9*3)/100 = 0.73 → 23*0.73 = 16.79 → 16
      assert.equal(calculateBattleDamage(baseAttacker, far, art), 16);
    });
  });

  it('clamps to a minimum of 1 when net damage is non-positive', () => {
    withFixedRandom(() => {
      const weak = { ...baseAttacker, attack: 0 };
      const tanky = { ...baseTarget, defense: 100, x: 1, y: 0 };
      // att = 0 + 13 = 13; def = 200; result = -187
      // floor: max(-187, floor(13/10) + 0) = 1; dis = 1 → 1
      assert.equal(calculateBattleDamage(weak, tanky, art), 1);
    });
  });

  it('uses the floor (att div 10) to keep a weak art dealing some damage', () => {
    withFixedRandom(() => {
      // art damage 0 → att = 30; def = 10*2 = 20; result = 10
      // floor: max(10, floor(30/10) + 0) = max(10, 3) = 10; dis = 1 → 10
      const noDmg = { ...art, damage: 0 };
      const adjacent = { ...baseTarget, x: 1, y: 0 };
      assert.equal(calculateBattleDamage(baseAttacker, adjacent, noDmg), 10);
    });
  });
});

function advanceToNext(state) {
  // Find next actionable unit
  for (let i = 0; i < state.units.length; i++) {
    const idx = (state.currentUnitIndex + 1 + i) % state.units.length;
    const u = state.units[idx];
    if (u.hp > 0 && !u.hasActed && u.isPlayer === (state.phase === 'player-phase')) {
      state.currentUnitIndex = idx;
      return;
    }
  }
}
