/** Bind the original events content package to the host game for unified session use.
 * The original events use virtual map IDs (e.g. "original.jy.events:map/start") that
 * don't exist in the host game. We inject a permissive dummy map so the location
 * check passes. Resources are empty (no battle/animation/selection commands that
 * reference external resources). */
import { bindControlledEventHost, resolveControlledEventContent } from '@jy/game-core';
import type { ResolvedContent, ResolvedControlledEventContent, BoundControlledEventContent, GameMap } from '@jy/game-core';

const EMPTY_RESOURCES = {
  encounters: {},
  animations: {},
  characters: {},
};

/** Create a permissive dummy map that accepts any (x, y) location. */
function dummyMap(id: string): GameMap {
  return { id, name: id, width: 9999, height: 9999, blocked: [], npcs: [], portals: [] };
}

export async function resolveOriginalEventsForHost(
  host: ResolvedContent,
  parsed: unknown,
): Promise<BoundControlledEventContent> {
  const content = await resolveControlledEventContent(parsed);
  // Collect all map IDs referenced by the original events (entry + transitions).
  const mapIds = new Set<string>([content.data.entry.mapId]);
  for (const entry of Object.values(content.data.events)) {
    for (const step of entry.steps) {
      if (step.op === 'invoke' && step.command.kind === 'transition') {
        mapIds.add(step.command.destination.mapId);
      }
    }
  }
  // Inject dummy maps for any virtual map IDs not in the host.
  const augmentedHost: ResolvedContent = {
    ...host,
    maps: {
      ...host.maps,
      ...Object.fromEntries([...mapIds].filter(id => !host.maps[id]).map(id => [id, dummyMap(id)])),
    },
  };
  return bindControlledEventHost(content, augmentedHost, EMPTY_RESOURCES);
}
