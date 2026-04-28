import { getActiveDirective, ROLE_NAMES, RoleName, RoomDirective } from "./domain/strategy";
import { bodyCost, roleBody, runCreep } from "./roles";

export function runScheduler(): void {
  cleanupDeadCreeps();

  const ownedRooms = Object.values(Game.rooms).filter((room) => room.controller?.my);
  const directive = getActiveDirective(
    ownedRooms.map((room) => room.name),
    Game.time
  );

  for (const room of ownedRooms) {
    scheduleRoom(room, directive.rooms[room.name]);
  }

  for (const creep of Object.values(Game.creeps)) {
    runCreep(creep);
  }
}

function scheduleRoom(room: Room, directive: RoomDirective): void {
  runTowers(room, directive);

  const spawn = room.find(FIND_MY_SPAWNS, {
    filter: (candidate) => !candidate.spawning
  })[0];

  if (!spawn) {
    return;
  }

  const counts = countRoomCreeps(room.name);
  const desired = desiredCounts(room, directive, counts);
  const nextRole = chooseSpawnRole(directive.spawnOrder, counts, desired);

  if (!nextRole) {
    return;
  }

  if (shouldWaitForRcl2RushUpgraderEnergy(room, directive, counts, nextRole)) {
    return;
  }

  const body = roleBody(nextRole, room.energyAvailable);
  if (bodyCost(body) > room.energyAvailable) {
    return;
  }

  const name = `${nextRole}-${room.name}-${Game.time}`;
  const result = spawn.spawnCreep(body, name, {
    memory: {
      role: nextRole,
      homeRoom: room.name,
      working: false
    }
  });

  if (result !== OK && !Memory.ai?.lastDirectiveError) {
    if (!Memory.ai) {
      Memory.ai = {};
    }
    Memory.ai.lastDirectiveError = `spawn ${nextRole} failed in ${room.name}: ${result}`;
  }
}

function runTowers(room: Room, directive: RoomDirective): void {
  const towers = room.find(FIND_MY_STRUCTURES, {
    filter: (structure): structure is StructureTower => structure.structureType === STRUCTURE_TOWER
  });

  if (towers.length === 0) {
    return;
  }

  const hostile = room.find(FIND_HOSTILE_CREEPS)[0];
  if (hostile) {
    for (const tower of towers) {
      tower.attack(hostile);
    }
    return;
  }

  if (directive.threatLevel === "defend" || directive.threatLevel === "evacuate") {
    return;
  }

  const injured = room.find(FIND_MY_CREEPS, {
    filter: (creep) => creep.hits < creep.hitsMax
  })[0];
  if (injured) {
    for (const tower of towers) {
      tower.heal(injured);
    }
  }
}

function chooseSpawnRole(
  spawnOrder: RoleName[],
  counts: Record<RoleName, number>,
  desired: Record<RoleName, number>
): RoleName | null {
  if (counts.harvester < Math.min(1, desired.harvester)) {
    return "harvester";
  }

  for (const role of spawnOrder) {
    if (counts[role] < desired[role]) {
      return role;
    }
  }

  for (const role of ROLE_NAMES) {
    if (counts[role] < desired[role]) {
      return role;
    }
  }

  return null;
}

function desiredCounts(
  room: Room,
  directive: RoomDirective,
  counts: Record<RoleName, number>
): Record<RoleName, number> {
  const sources = room.find(FIND_SOURCES).length;
  const constructionSites = room.find(FIND_MY_CONSTRUCTION_SITES).length;
  const hostiles = room.find(FIND_HOSTILE_CREEPS).length;
  const controller = room.controller;
  const hasStore = Boolean(room.storage) || hasContainer(room);
  const totalCreeps = ROLE_NAMES.reduce((sum, role) => sum + counts[role], 0);

  const isRcl2AggressiveControllerRush = isRcl2AggressiveRush(
    controller?.level, constructionSites, hostiles, directive
  );

  const defaults: Record<RoleName, number> = {
    harvester: Math.max(1, Math.min(4, sources * 2)),
    hauler: hasStore && totalCreeps >= 2 ? 1 : 0,
    builder: constructionSites > 0 ? 1 : 0,
    upgrader: room.controller ? 1 : 0
  };

  if (directive.threatLevel === "evacuate") {
    defaults.builder = 0;
    defaults.upgrader = 0;
  }

  const desired: Record<RoleName, number> = { ...defaults };
  for (const role of ROLE_NAMES) {
    const override = directive.roleTargets[role];
    if (typeof override === "number") {
      desired[role] = Math.min(20, Math.max(0, Math.floor(override)));
    }
  }

  desired.harvester = Math.max(1, desired.harvester);

  if (
    isRcl2AggressiveControllerRush &&
    sources === 1
  ) {
    desired.harvester = 1;
    desired.hauler = 0;
    desired.builder = 0;
    desired.upgrader = Math.max(desired.upgrader, 3);
  }

  if (totalCreeps === 0) {
    desired.harvester = 1;
    desired.hauler = 0;
    desired.builder = 0;
    desired.upgrader = 0;
  }

  return desired;
}

function shouldWaitForRcl2RushUpgraderEnergy(
  room: Room,
  directive: RoomDirective,
  counts: Record<RoleName, number>,
  nextRole: RoleName
): boolean {
  if (
    nextRole !== "upgrader" ||
    counts.harvester < 1 ||
    room.energyCapacityAvailable < 300 ||
    room.energyAvailable >= 300 ||
    room.energyAvailable >= room.energyCapacityAvailable
  ) {
    return false;
  }

  const sources = room.find(FIND_SOURCES).length;
  const constructionSites = room.find(FIND_MY_CONSTRUCTION_SITES).length;
  const hostiles = room.find(FIND_HOSTILE_CREEPS).length;
  return sources === 1 && isRcl2AggressiveRush(room.controller?.level, constructionSites, hostiles, directive);
}

function isRcl2AggressiveRush(
  controllerLevel: number | undefined,
  constructionSites: number,
  hostiles: number,
  directive: RoomDirective
): boolean {
  if (controllerLevel !== 2 || hostiles > 0) {
    return false;
  }

  if (directive.threatLevel === "defend" || directive.threatLevel === "evacuate") {
    return false;
  }

  return directive.controllerFocus === "rush" || constructionSites === 0;
}

function hasContainer(room: Room): boolean {
  return room.find(FIND_STRUCTURES, {
    filter: (structure) => structure.structureType === STRUCTURE_CONTAINER
  }).length > 0;
}

function countRoomCreeps(roomName: string): Record<RoleName, number> {
  const counts = ROLE_NAMES.reduce(
    (acc, role) => {
      acc[role] = 0;
      return acc;
    },
    {} as Record<RoleName, number>
  );

  for (const creep of Object.values(Game.creeps)) {
    const role = creep.memory.role;
    if (creep.memory.homeRoom === roomName && role && role in counts) {
      counts[role] += 1;
    }
  }

  return counts;
}

function cleanupDeadCreeps(): void {
  for (const name in Memory.creeps) {
    if (!Game.creeps[name]) {
      delete Memory.creeps[name];
    }
  }
}
