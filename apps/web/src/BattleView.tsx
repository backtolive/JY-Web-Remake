/** Grid-based battle view (Community Implementation).
 * Renders a viewport of the 64×64 battle grid with units, terrain,
 * and action controls. Uses the battle-grid.ts engine for combat resolution. */
import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import type { BattleGridState, BattleAction, BattleUnit } from '@jy/game-core';
import {
  createBattleGrid, executeBattleAction, resolveEnemyPhase,
  getAvailableActions, serializeBattleState, deserializeBattleState, isInRange, isWaterTile,
} from '@jy/game-core';

// ─── Props ───────────────────────────────────────────────────────────────────

export interface BattleViewProps {
  /** Encounter data from the content package */
  encounter: { enemyName: string; enemyHp: number; enemyAttack: number; enemyDefense: number;
    enemies?: Array<{ name: string; hp: number; attack: number; defense: number; x: number; y: number }>;
    team?: Array<{ roleId: number; x: number; y: number }> };
  /** Player stats from roleAttributes */
  player: { name: string; hp: number; mp: number; attack: number; defense: number; speed: number };
  /** Player martial arts (from content package martialArts) */
  playerArts: Array<{ id: string; name: string; damage: number; range: number }>;
  /** Ground terrain (64×64 int16 from ALLSIN.GRP) */
  ground?: number[];
  /** Building terrain (64×64 int16 from ALLSIN.GRP) */
  building?: number[];
  /** Called when the battle ends with a result */
  onResult: (outcome: 'victory' | 'defeat' | 'escape') => void;
}

// ─── Viewport constants ──────────────────────────────────────────────────────

const VIEW_W = 16;
const VIEW_H = 16;
const CELL = 22; // px per cell

// ─── Component ───────────────────────────────────────────────────────────────

export function BattleView({ encounter, player, playerArts, ground, building, onResult }: BattleViewProps) {
  const [battle, setBattle] = useState<BattleGridState | null>(null);
  const [viewX, setViewX] = useState(0);
  const [viewY, setViewY] = useState(0);
  const [hoverCell, setHoverCell] = useState<{ x: number; y: number } | null>(null);
  /** Index of the martial art selected for the active player unit */
  const [selectedArt, setSelectedArt] = useState(0);
  const logRef = useRef<HTMLDivElement>(null);

  // Sort arts by damage desc so the strongest is the default selection
  const sortedArts = [...playerArts].sort((a, b) => b.damage - a.damage);

  // Reset art selection only when a *different* player unit becomes active
  // (not on player→enemy→player transitions, which would clear the pick each round)
  const activePlayerUnitId = battle?.units[battle.currentUnitIndex]?.isPlayer
    ? battle.units[battle.currentUnitIndex]?.id : undefined;
  useEffect(() => { setSelectedArt(0); }, [activePlayerUnitId]);

  // Initialize battle grid
  useEffect(() => {
    // Use WAR.STA team position if available, else default
    const teamPos = encounter.team?.[0];
    const px = teamPos?.x ?? 8;
    const py = teamPos?.y ?? 28;

    const playerUnits: Omit<BattleUnit, 'hasActed'>[] = [{
      id: 'player-0', name: player.name,
      hp: player.hp, maxHp: player.hp,
      mp: player.mp, maxMp: player.mp,
      attack: player.attack, defense: player.defense, speed: player.speed,
      x: px, y: py, isPlayer: true,
      arts: sortedArts.map(a => ({ id: a.id, name: a.name, damage: a.damage, range: a.range })),
      defending: false,
    }];

    // Use WAR.STA enemy data if available (multiple enemies with real positions)
    const enemyData = encounter.enemies?.length
      ? encounter.enemies
      : [{ name: encounter.enemyName, hp: encounter.enemyHp, attack: encounter.enemyAttack, defense: encounter.enemyDefense, x: px + 6, y: py - 4 }];

    const enemyUnits: Omit<BattleUnit, 'hasActed'>[] = enemyData.map((e, i) => ({
      id: `enemy-${i}`, name: e.name,
      hp: e.hp, maxHp: e.hp,
      mp: 0, maxMp: 0,
      attack: e.attack, defense: e.defense, speed: 10,
      x: e.x, y: e.y, isPlayer: false,
      arts: [{ id: `enemy-${i}-attack`, name: '普通攻擊', damage: Math.floor(e.attack / 2), range: 1 }],
      defending: false,
    }));

    // Terrain blocking check (mirrors engine: water ground tiles + building > 0)
    const isBlockedCell = (x: number, y: number): boolean => {
      if (x < 0 || x >= 64 || y < 0 || y >= 64) return true;
      const idx = y * 64 + x;
      const g = ground?.[idx];
      if (g !== undefined && isWaterTile(g)) return true;
      const b = building?.[idx];
      return b !== undefined && b > 0;
    };
    /** Nudge any unit that spawns on an obstacle to the nearest free cell. */
    const nudgeSpawns = () => {
      const occupied = new Set<string>();
      for (const u of [...playerUnits, ...enemyUnits]) {
        if (!isBlockedCell(u.x, u.y)) { occupied.add(`${u.x},${u.y}`); continue; }
        for (let r = 1; r < 12; r++) {
          let found = false;
          for (let dx = -r; dx <= r && !found; dx++) {
            for (let dy = -r; dy <= r; dy++) {
              const cx = u.x + dx, cy = u.y + dy;
              if (isBlockedCell(cx, cy) || occupied.has(`${cx},${cy}`)) continue;
              u.x = cx; u.y = cy;
              occupied.add(`${cx},${cy}`);
              found = true;
              break;
            }
          }
          if (found) break;
        }
      }
    };
    const centerViewport = () => {
      // Center viewport between player and nearest enemy for engagement
      const allEnemies = enemyUnits;
      const nearest = allEnemies.reduce((best, e) => {
        const d = Math.abs(e.x - px) + Math.abs(e.y - py);
        const bd = Math.abs(best.x - px) + Math.abs(best.y - py);
        return d < bd ? e : best;
      }, allEnemies[0]!);
      const dist = Math.abs(nearest.x - px) + Math.abs(nearest.y - py);
      const cx = dist <= 24 ? Math.round((px + nearest.x) / 2) : px;
      const cy = dist <= 24 ? Math.round((py + nearest.y) / 2) : py;
      setViewX(Math.max(0, Math.min(64 - VIEW_W, cx - Math.floor(VIEW_W / 2))));
      setViewY(Math.max(0, Math.min(64 - VIEW_H, cy - Math.floor(VIEW_H / 2))));
    };

    try {
      let grid: BattleGridState;
      try {
        grid = createBattleGrid({
          playerUnits, enemyUnits,
          ground: ground ?? undefined,
          building: building ?? undefined,
        });
      } catch (e) {
        // Spawn position on a terrain obstacle: nudge and retry
        if (e instanceof Error && e.message.startsWith('BATTLE_POS_ON_OBSTACLE')) {
          nudgeSpawns();
          grid = createBattleGrid({
            playerUnits, enemyUnits,
            ground: ground ?? undefined,
            building: building ?? undefined,
          });
        } else throw e;
      }
      setBattle(grid);
      centerViewport();
    } catch {
      // Fallback: no terrain
      nudgeSpawns();
      const grid = createBattleGrid({ playerUnits, enemyUnits });
      setBattle(grid);
      centerViewport();
    }
  }, []);

  // Center on active unit, biased toward nearest enemy for engagement
  useEffect(() => {
    if (!battle) return;
    const unit = battle.units[battle.currentUnitIndex];
    if (!unit) return;
    // Find nearest living enemy to bias the viewport
    const enemies = battle.units.filter(u => !u.isPlayer && u.hp > 0);
    let cx = unit.x, cy = unit.y;
    if (enemies.length > 0) {
      const nearest = enemies.reduce((best, e) => {
        const d = Math.abs(e.x - unit.x) + Math.abs(e.y - unit.y);
        const bd = Math.abs(best.x - unit.x) + Math.abs(best.y - unit.y);
        return d < bd ? e : best;
      });
      // Bias toward enemy if within 24 tiles (viewport can show both)
      const dist = Math.abs(nearest.x - unit.x) + Math.abs(nearest.y - unit.y);
      if (dist <= 24) {
        cx = Math.round((unit.x + nearest.x) / 2);
        cy = Math.round((unit.y + nearest.y) / 2);
      }
    }
    setViewX(Math.max(0, Math.min(64 - VIEW_W, cx - Math.floor(VIEW_W / 2))));
    setViewY(Math.max(0, Math.min(64 - VIEW_H, cy - Math.floor(VIEW_H / 2))));
  }, [battle?.currentUnitIndex, battle?.phase]);

  // Auto-scroll log
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [battle?.log.length]);

  // Execute an action
  const doAction = useCallback((action: BattleAction) => {
    setBattle(prev => {
      if (!prev) return prev;
      let next = executeBattleAction(prev, action);
      // If enemy phase, auto-resolve
      if (next.outcome === 'ongoing' && next.phase === 'enemy-phase') {
        next = resolveEnemyPhase(next);
      }
      return next;
    });
  }, []);

  // Click on a cell
  const onCellClick = useCallback((gridX: number, gridY: number) => {
    if (!battle || battle.outcome !== 'ongoing') return;
    if (battle.phase !== 'player-phase') return;
    const activeUnit = battle.units[battle.currentUnitIndex];
    if (!activeUnit || !activeUnit.isPlayer) return;

    // Check if clicking on an enemy in range → attack
    const target = battle.units.find(u => u.x === gridX && u.y === gridY && u.hp > 0 && !u.isPlayer);
    if (target) {
      const actions = getAvailableActions(battle, activeUnit.id);
      // Prefer the player-selected art if it reaches the target
      const selArt = activeUnit.arts[selectedArt];
      const preferred = selArt && isInRange(activeUnit, target, selArt.range)
        ? actions.find(a => a.type === 'attack' && a.targetId === target.id && a.artIndex === selectedArt)
        : undefined;
      const attack = preferred ?? actions.find(a => a.type === 'attack' && a.targetId === target.id);
      if (attack) { doAction(attack); return; }
    }

    // Check if clicking a valid move target
    const actions = getAvailableActions(battle, activeUnit.id);
    const move = actions.find(a => a.type === 'move' &&
      (activeUnit.x + a.dx === gridX && activeUnit.y + a.dy === gridY));
    if (move) { doAction(move); return; }
  }, [battle, doAction, selectedArt]);

  if (!battle) return <div className="bv-loading">戰鬥載入中…</div>;

  const activeUnit = battle.units[battle.currentUnitIndex];
  const actions = battle.phase === 'player-phase' && activeUnit?.isPlayer
    ? getAvailableActions(battle, activeUnit.id) : [];

  // Build lookup maps for rendering
  const unitAt = new Map<string, BattleUnit>();
  for (const u of battle.units) {
    if (u.hp > 0) unitAt.set(`${u.x},${u.y}`, u);
  }
  const moveTargets = new Set<string>();
  const attackTargets = new Set<string>();
  const selArt = activeUnit?.isPlayer ? activeUnit.arts[selectedArt] : undefined;
  for (const a of actions) {
    if (a.type === 'move') moveTargets.add(`${activeUnit!.x + a.dx},${activeUnit!.y + a.dy}`);
    if (a.type === 'attack') {
      const t = battle.units.find(u => u.id === a.targetId);
      if (!t) continue;
      // Highlight only targets reachable by the currently selected art
      // (fallback: if no art selected, use engine's first-in-range art)
      if (!selArt || isInRange(activeUnit!, t, selArt.range)) {
        attackTargets.add(`${t.x},${t.y}`);
      }
    }
  }

  // Render viewport cells
  const cells: ReactNode[] = [];
  for (let vy = 0; vy < VIEW_H; vy++) {
    for (let vx = 0; vx < VIEW_W; vx++) {
      const gx = viewX + vx;
      const gy = viewY + vy;
      if (gx < 0 || gx >= 64 || gy < 0 || gy >= 64) {
        cells.push(<div key={`${vx},${vy}`} className="bv-cell bv-cell-out" />);
        continue;
      }
      const key = `${gx},${gy}`;
      const unit = unitAt.get(key);
      const isObstacle = battle.obstacles.has(key);
      const isMoveTarget = moveTargets.has(key);
      const isAttackTarget = attackTargets.has(key);
      const isActive = unit?.id === activeUnit?.id;
      const isHover = hoverCell?.x === gx && hoverCell?.y === gy;

      let cls = 'bv-cell';
      if (isObstacle && !unit) cls += ' bv-cell-obstacle';
      if (isMoveTarget) cls += ' bv-cell-move';
      if (isAttackTarget) cls += ' bv-cell-attack';
      if (isHover) cls += ' bv-cell-hover';

      cells.push(
        <div key={key} className={cls} data-x={gx} data-y={gy}
          onClick={() => onCellClick(gx, gy)}
          onMouseEnter={() => setHoverCell({ x: gx, y: gy })}
          onMouseLeave={() => setHoverCell(null)}
        >
          {unit && (
            <div className={`bv-unit bv-unit-${unit.isPlayer ? 'player' : 'enemy'}${isActive ? ' bv-unit-active' : ''}`}>
              <span className="bv-unit-name">{unit.name.slice(0, 4)}</span>
              <div className="bv-hp-bar"><div className="bv-hp-fill" style={{ width: `${(unit.hp / unit.maxHp) * 100}%` }} /></div>
            </div>
          )}
        </div>
      );
    }
  }

  const outcomeText = battle.outcome === 'victory' ? '勝利！' :
    battle.outcome === 'defeat' ? '失敗…' :
    battle.outcome === 'fled' ? '成功撤退' : '';

  return (
    <div className="bv-container">
      <div className="bv-header">
        <span className="bv-round">回合 {battle.round}</span>
        <span className={`bv-phase bv-phase-${battle.phase}`}>
          {battle.phase === 'player-phase' ? '我方行動' : '敵方行動'}
        </span>
        {activeUnit && battle.outcome === 'ongoing' && (
          <span className="bv-actor">
            行動：{activeUnit.name}（HP {activeUnit.hp}/{activeUnit.maxHp}）
          </span>
        )}
      </div>

      <div className="bv-grid" style={{ gridTemplateColumns: `repeat(${VIEW_W}, ${CELL}px)` }}>
        {cells}
      </div>

      <div className="bv-controls">
        {battle.outcome === 'ongoing' && battle.phase === 'player-phase' && activeUnit?.isPlayer && (
          <>
            {activeUnit.arts.length > 0 && (
              <div className="bv-arts" aria-label="武功選擇">
                {activeUnit.arts.map((art, i) => (
                  <button key={art.id}
                    className={`bv-art-btn${i === selectedArt ? ' bv-art-selected' : ''}`}
                    onClick={() => setSelectedArt(i)}
                    title={`傷害 ${art.damage} · 範圍 ${art.range}`}
                  >
                    <span className="bv-art-name">{art.name}</span>
                    <span className="bv-art-meta">傷{art.damage} 距{art.range}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="bv-actions">
              {actions.filter(a => a.type === 'defend').map(a => (
                <button key="defend" className="bv-btn" onClick={() => doAction(a)}>🛡️ 防禦</button>
              ))}
              {actions.filter(a => a.type === 'flee').map(a => (
                <button key="flee" className="bv-btn bv-btn-flee" onClick={() => doAction(a)}>🏃 撤退</button>
              ))}
            </div>
            <p className="bv-hint">選擇武功 · 點綠色格移動 · 點紅色敵人攻擊（以所選武功的射程判定）</p>
          </>
        )}
        {battle.outcome !== 'ongoing' && (
          <div className="bv-result">
            <p className="bv-result-text">{outcomeText}</p>
            <button className="bv-btn bv-btn-primary" onClick={() => onResult(
              battle.outcome === 'victory' ? 'victory' : battle.outcome === 'defeat' ? 'defeat' : 'escape'
            )}>繼續</button>
          </div>
        )}
      </div>

      <div className="bv-log" ref={logRef}>
        {battle.log.slice(-20).map((entry, i) => (
          <div key={i} className={`bv-log-entry bv-log-${entry.action}`}>
            <span className="bv-log-round">R{entry.round}</span> {entry.message}
          </div>
        ))}
      </div>
    </div>
  );
}
