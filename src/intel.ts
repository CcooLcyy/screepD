import { AiRoomSnapshot, AiSnapshot, ROLE_NAMES, RoleName } from "./domain/strategy";

const SNAPSHOT_INTERVAL = 25;

export function updateAiSnapshot(): void {
  if (!Memory.ai) {
    Memory.ai = {};
  }

  if (Memory.ai.snapshot && Game.time % SNAPSHOT_INTERVAL !== 0) {
    return;
  }

  const rooms: Record<string, AiRoomSnapshot> = {};

  for (const room of Object.values(Game.rooms)) {
    if (!room.controller?.my) {
      continue;
    }

    rooms[room.name] = summarizeRoom(room);
  }

  const snapshot: AiSnapshot = {
    tick: Game.time,
    rooms
  };

  Memory.ai.snapshot = snapshot;
}

function summarizeRoom(room: Room): AiRoomSnapshot {
  const creeps = emptyRoleCounts();

  for (const creep of Object.values(Game.creeps)) {
    if (creep.memory.homeRoom !== room.name || !creep.memory.role) {
      continue;
    }

    creeps[creep.memory.role] += 1;
  }

  return {
    name: room.name,
    rcl: room.controller?.level ?? 0,
    controllerProgress: room.controller?.progress ?? 0,
    controllerProgressTotal: room.controller?.progressTotal ?? 0,
    energyAvailable: room.energyAvailable,
    energyCapacityAvailable: room.energyCapacityAvailable,
    storageEnergy: room.storage?.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0,
    terminalEnergy: room.terminal?.store.getUsedCapacity(RESOURCE_ENERGY) ?? 0,
    sources: room.find(FIND_SOURCES).length,
    constructionSites: room.find(FIND_MY_CONSTRUCTION_SITES).length,
    hostiles: room.find(FIND_HOSTILE_CREEPS).length,
    towers: room.find(FIND_MY_STRUCTURES, {
      filter: (structure) => structure.structureType === STRUCTURE_TOWER
    }).length,
    spawnIdle: room.find(FIND_MY_SPAWNS, {
      filter: (spawn) => !spawn.spawning
    }).length,
    creeps
  };
}

function emptyRoleCounts(): Record<RoleName, number> {
  return ROLE_NAMES.reduce(
    (counts, role) => {
      counts[role] = 0;
      return counts;
    },
    {} as Record<RoleName, number>
  );
}
