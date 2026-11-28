import {createHash, randomUUID} from 'node:crypto';

const key = 'roomDirectory';
export class RoomError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}
const requireValue = (value, message, status) => { if (!value) throw new RoomError(message, status); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Names can change; room IDs used by limits and humidity incidents stay fixed. */
export class Rooms {
  constructor(bms) { this.bms = bms; this.s = bms.store; this.plan = bms.plan; }
  saved() { return this.s.get(key) ?? {rooms: []}; }
  namedRooms(devices, linked) {
    const rooms = new Map(this.saved().rooms.map(room => [room.name, {...room, floor: 'Rooms', kind: 'room', deviceIds: []}]));
    const used = new Set([...rooms.values()].map(room => room.id));
    for (const device of devices) {
      const name = device.room?.trim();
      if (!name || linked.has(device.id)) continue;
      if (!rooms.has(name)) {
        let id = JSON.stringify(['device-room', name]), suffix = 0;
        while (used.has(id)) id = JSON.stringify(['device-room', name, ++suffix]);
        used.add(id); rooms.set(name, {id, name, floor: 'Rooms', kind: 'room', deviceIds: []});
      }
      rooms.get(name).deviceIds.push(device.id);
    }
    return [...rooms.values()];
  }
  revision() {
    const devices = this.s.devices().map(({id, networkId, room, disabled, retiredAt}) => ({id, networkId, room, disabled, retiredAt})).sort((a,b) => a.id.localeCompare(b.id));
    const networks = this.s.networks().map(({id, mode}) => ({id, mode})).sort((a,b) => a.id.localeCompare(b.id));
    return createHash('sha256').update(JSON.stringify([this.saved(), this.plan.layout(), devices, networks])).digest('hex');
  }
  state(canEdit = false) {
    const {rooms, devices, networks} = this.bms.rooms();
    return {revision: this.revision(), canEdit, rooms, devices: devices.map(({id, name, networkId}) => ({id, name, network: networks.get(networkId)?.label ?? 'Missing network', roomIds: rooms.filter(room => room.deviceIds.includes(id)).map(room => room.id)}))};
  }
  save(input, actor) {
    const allowed = {create: ['name'], rename: ['roomId', 'name'], move: ['roomId', 'deviceIds'], remove: ['roomId']};
    requireValue(input && Object.hasOwn(allowed, input.action) && Object.keys(input).every(field => ['action', 'revision', ...allowed[input.action]].includes(field)), 'Invalid room change');
    requireValue(typeof input.revision === 'string' && /^[a-f0-9]{64}$/.test(input.revision), 'Reload rooms before saving', 409);
    let name;
    if (['create', 'rename'].includes(input.action)) {
      requireValue(typeof input.name === 'string' && input.name.length <= 100 && input.name.trim() && !/[\u0000-\u001f\u007f]/u.test(input.name), 'Enter a room name of up to 100 characters');
      name = input.name.trim();
    }
    return this.s.transaction(() => {
      requireValue(input.revision === this.revision(), 'Rooms or sensor assignments changed. Reload rooms before saving.', 409);
      const current = this.state(true), target = current.rooms.find(room => room.id === input.roomId);
      if (input.action !== 'create' && !(input.action === 'move' && input.roomId === null)) requireValue(target, 'This room no longer exists. Reload rooms.', 409);
      if (name) requireValue(!current.rooms.some(room => room.id !== target?.id && room.name.toLocaleLowerCase() === name.toLocaleLowerCase()
        && (target?.kind !== 'floor' || room.kind !== 'floor' || room.floorId === target.floorId)), 'A room with that name already exists. Choose it when moving sensors, or use a different name.');
      // Register legacy device rooms only during an explicit edit. Reading or restarting never migrates settings.
      let directory = current.rooms.filter(room => room.kind === 'room').map(({id, name}) => ({id, name}));
      const layout = structuredClone(this.plan.layout()), beforeLayout = JSON.stringify(layout);
      const floorRoom = room => layout.floors.find(floor => floor.id === room.floorId)?.rooms.find(item => item.id === room.floorRoomId);
      if (input.action === 'create') directory.push({id: JSON.stringify(['room', randomUUID()]), name});
      if (input.action === 'rename') {
        if (target.kind === 'floor') {
          const room = floorRoom(target); room.name = name;
          for (const id of room.deviceIds ?? []) {
            const device = this.s.device(id);
            if (device?.room?.trim() === target.name) this.s.saveDevice({...device, room: name});
          }
        }
        else {
          directory.find(room => room.id === target.id).name = name;
          const eligible = new Set(this.s.networks().filter(network => network.mode !== 'mqtt').map(network => network.id));
          for (const device of this.s.devices()) if (eligible.has(device.networkId) && device.room?.trim() === target.name) this.s.saveDevice({...device, room: name});
        }
      }
      if (input.action === 'move') {
        requireValue(Array.isArray(input.deviceIds) && input.deviceIds.length > 0 && input.deviceIds.length <= 256 && new Set(input.deviceIds).size === input.deviceIds.length, 'Select between 1 and 256 different sensors');
        const visible = new Set(current.devices.map(device => device.id));
        requireValue(input.deviceIds.every(id => visible.has(id)), 'A selected sensor is unavailable or excluded. Reload rooms.', 409);
        const selected = new Set(input.deviceIds);
        for (const floor of layout.floors) for (const room of floor.rooms) {
          if (room.deviceIds?.some(id => selected.has(id))) room.deviceIds = room.deviceIds.filter(id => !selected.has(id));
        }
        if (target?.kind === 'floor') {
          const room = floorRoom(target); room.deviceIds = [...(room.deviceIds ?? []), ...selected];
          requireValue(room.deviceIds.length <= 64, 'A floor-plan room can contain up to 64 devices');
        }
        for (const id of selected) {const device = this.s.device(id); this.s.saveDevice({...device, room: target?.kind === 'room' ? target.name : ''});}
      }
      if (input.action === 'remove') {
        requireValue(target.kind === 'room', 'Remove a drawn room in the Floor Plan editor');
        requireValue(!target.deviceIds.length && !this.s.devices().some(device => device.room?.trim() === target.name), 'Move or unassign this room’s sensors before removing it');
        directory = directory.filter(room => room.id !== target.id);
      }
      requireValue(directory.length <= 800, 'Up to 800 named rooms can be saved');
      const links = layout.floors.flatMap(floor => floor.rooms).reduce((total, room) => total + (room.deviceIds?.length ?? 0), 0);
      requireValue(links <= 2048, 'Too many floor-plan room assignments');
      if (JSON.stringify(layout) !== beforeLayout) this.s.set('floorPlanLayout', {...layout, revision: layout.revision + 1});
      if (!same(this.saved().rooms, directory)) this.s.set(key, {rooms: directory});
      this.s.event('rooms_updated', input.action === 'rename' ? `Room renamed: ${target.name} → ${name}` : input.action === 'move' ? `${input.deviceIds.length} device(s) moved to ${target?.name ?? 'no room'}` : `Room ${input.action === 'create' ? 'created' : 'removed'}: ${name ?? target.name}`, {actor, at: this.bms.engine.now()});
      return this.state(true);
    });
  }
}
