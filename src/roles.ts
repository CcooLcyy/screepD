import { RoleName } from "./domain/strategy";

const MINIMUM_SPAWN_ENERGY = 200;

export function runCreep(creep: Creep): void {
  if (!creep.memory.homeRoom) {
    creep.memory.homeRoom = creep.room.name;
  }

  switch (creep.memory.role) {
    case "harvester":
      runHarvester(creep);
      break;
    case "hauler":
      runHauler(creep);
      break;
    case "builder":
      runBuilder(creep);
      break;
    case "upgrader":
      runUpgrader(creep);
      break;
    default:
      creep.memory.role = "harvester";
      runHarvester(creep);
      break;
  }
}

export function roleBody(role: RoleName, energy: number): BodyPartConstant[] {
  switch (role) {
    case "harvester":
      return bodyFromPattern([WORK, WORK, CARRY, MOVE], energy, [WORK, CARRY, MOVE]);
    case "hauler":
      return bodyFromPattern([CARRY, CARRY, MOVE], energy, [CARRY, MOVE]);
    case "builder":
      return bodyFromPattern([WORK, CARRY, CARRY, MOVE], energy, [WORK, CARRY, MOVE]);
    case "upgrader":
      return bodyFromPattern([WORK, WORK, CARRY, MOVE], energy, [WORK, CARRY, MOVE]);
    default:
      return [WORK, CARRY, MOVE];
  }
}

export function bodyCost(body: BodyPartConstant[]): number {
  return body.reduce((total, part) => total + BODYPART_COST[part], 0);
}

function runHarvester(creep: Creep): void {
  updateWorkingState(creep);

  if (creep.memory.working) {
    const target = findEnergyConsumer(creep);
    if (target) {
      moveResult(creep, creep.transfer(target, RESOURCE_ENERGY), target);
      return;
    }

    runUpgrader(creep);
    return;
  }

  harvestFromSource(creep);
}

function runHauler(creep: Creep): void {
  updateWorkingState(creep);

  if (creep.memory.working) {
    const target = findEnergyConsumer(creep) ?? creep.room.storage;
    if (target) {
      moveResult(creep, creep.transfer(target, RESOURCE_ENERGY), target);
      return;
    }

    runUpgrader(creep);
    return;
  }

  if (pickupDroppedEnergy(creep)) {
    return;
  }

  if (withdrawStoredEnergy(creep)) {
    return;
  }

  harvestFromSource(creep);
}

function runBuilder(creep: Creep): void {
  updateWorkingState(creep);

  if (!creep.memory.working) {
    collectEnergy(creep);
    return;
  }

  const site = creep.pos.findClosestByPath(FIND_MY_CONSTRUCTION_SITES);
  if (site) {
    moveResult(creep, creep.build(site), site);
    return;
  }

  const target = findEnergyConsumer(creep);
  if (target) {
    moveResult(creep, creep.transfer(target, RESOURCE_ENERGY), target);
    return;
  }

  runUpgrader(creep);
}

function runUpgrader(creep: Creep): void {
  updateWorkingState(creep);

  if (!creep.memory.working) {
    collectEnergy(creep);
    return;
  }

  if (creep.room.controller) {
    moveResult(creep, creep.upgradeController(creep.room.controller), creep.room.controller);
  }
}

function collectEnergy(creep: Creep): void {
  if (pickupDroppedEnergy(creep)) {
    return;
  }

  if (withdrawStoredEnergy(creep)) {
    return;
  }

  if (shouldYieldSourceToHarvesters(creep)) {
    return;
  }

  harvestFromSource(creep);
}

function shouldYieldSourceToHarvesters(creep: Creep): boolean {
  if (
    creep.room.energyCapacityAvailable < MINIMUM_SPAWN_ENERGY ||
    creep.room.energyAvailable >= MINIMUM_SPAWN_ENERGY
  ) {
    return false;
  }

  return (
    creep.room.find(FIND_MY_CREEPS, {
      filter: (candidate) =>
        candidate.memory.homeRoom === creep.memory.homeRoom && candidate.memory.role === "harvester"
    }).length > 0
  );
}

function updateWorkingState(creep: Creep): void {
  if (creep.memory.working && creep.store.getUsedCapacity(RESOURCE_ENERGY) === 0) {
    creep.memory.working = false;
  }

  if (!creep.memory.working && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
    creep.memory.working = true;
  }
}

function pickupDroppedEnergy(creep: Creep): boolean {
  const dropped = creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
    filter: (resource) => resource.resourceType === RESOURCE_ENERGY && resource.amount >= 50
  });

  if (!dropped) {
    return false;
  }

  moveResult(creep, creep.pickup(dropped), dropped);
  return true;
}

function withdrawStoredEnergy(creep: Creep): boolean {
  const store = creep.pos.findClosestByPath(FIND_STRUCTURES, {
    filter: (structure) => {
      if (
        structure.structureType !== STRUCTURE_CONTAINER &&
        structure.structureType !== STRUCTURE_STORAGE &&
        structure.structureType !== STRUCTURE_LINK
      ) {
        return false;
      }

      return structure.store.getUsedCapacity(RESOURCE_ENERGY) > 0;
    }
  });

  if (!store) {
    return false;
  }

  moveResult(creep, creep.withdraw(store, RESOURCE_ENERGY), store);
  return true;
}

function harvestFromSource(creep: Creep): void {
  const source = creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE);
  if (source) {
    moveResult(creep, creep.harvest(source), source);
  }
}

function findEnergyConsumer(creep: Creep): AnyStoreStructure | null {
  return creep.pos.findClosestByPath(FIND_STRUCTURES, {
    filter: (structure): structure is AnyStoreStructure => {
      if (
        structure.structureType !== STRUCTURE_EXTENSION &&
        structure.structureType !== STRUCTURE_SPAWN &&
        structure.structureType !== STRUCTURE_TOWER
      ) {
        return false;
      }

      return structure.store.getFreeCapacity(RESOURCE_ENERGY) > 0;
    }
  });
}

function moveResult(creep: Creep, result: ScreepsReturnCode, target: RoomObject): void {
  if (result === ERR_NOT_IN_RANGE) {
    creep.moveTo(target, {
      reusePath: 10,
      visualizePathStyle: {
        stroke: "#ffaa00"
      }
    });
  }
}

function bodyFromPattern(
  preferred: BodyPartConstant[],
  energy: number,
  fallback: BodyPartConstant[]
): BodyPartConstant[] {
  const preferredCost = bodyCost(preferred);
  if (energy >= preferredCost) {
    return scalePattern(preferred, energy);
  }

  return fallback;
}

function scalePattern(pattern: BodyPartConstant[], energy: number): BodyPartConstant[] {
  const patternCost = bodyCost(pattern);
  const repeats = Math.max(1, Math.min(Math.floor(energy / patternCost), Math.floor(50 / pattern.length)));
  const body: BodyPartConstant[] = [];

  for (let index = 0; index < repeats; index += 1) {
    body.push(...pattern);
  }

  return body;
}
