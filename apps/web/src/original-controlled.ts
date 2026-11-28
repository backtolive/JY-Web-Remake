/** Bind the original events content package to the host game for unified session use.
 * The original events use virtual map IDs (e.g. "original.jy.events:map/start") that
 * don't exist in the host game. We inject a permissive dummy map so the location
 * check passes. Resources are empty (no battle/animation/selection commands that
 * reference external resources). */
import { bindControlledEventHost, resolveControlledEventContent } from '@jy/game-core';
import type { ResolvedContent, ResolvedControlledEventContent, BoundControlledEventContent, GameMap } from '@jy/game-core';

/** Create a permissive dummy map that accepts any (x, y) location. */
function dummyMap(id: string): GameMap {
  return { id, name: id, width: 9999, height: 9999, blocked: [], npcs: [], portals: [] };
}

export async function resolveOriginalEventsForHost(
  host: ResolvedContent,
  parsed: unknown,
): Promise<BoundControlledEventContent> {
  const content = await resolveControlledEventContent(parsed);
  // Collect all resource references from the events.
  const mapIds = new Set<string>([content.data.entry.mapId]);
  const encounters: Record<string, { name: string }> = {};
  const animations: Record<string, { name: string }> = {};
  const characters: Record<string, { name: string }> = {};
  for (const [id, entry] of Object.entries(content.data.events)) {
    for (const step of entry.steps) {
      if (step.op !== 'invoke') continue;
      const cmd = step.command;
      if (cmd.kind === 'transition') mapIds.add(cmd.destination.mapId);
      if (cmd.kind === 'battle') encounters[cmd.encounterId] = { name: cmd.encounterId };
      if (cmd.kind === 'animation') animations[cmd.animationId] = { name: cmd.animationId };
      if (cmd.kind === 'selection') for (const cid of cmd.candidates) characters[cid] = { name: cid };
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
  const resources = { encounters, animations, characters };
  return bindControlledEventHost(content, augmentedHost, resources);
}
