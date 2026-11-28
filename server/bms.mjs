import {BmsAlerts} from './bms-alerts.mjs';
const settingsKey = 'bms';
const measurements = [
  {key: 'temperature', label: 'Temperature', unit: '°C', min: -100, max: 150},
  {key: 'humidity', label: 'Humidity', unit: '% RH', min: 0, max: 100},
  {key: 'illuminance', label: 'Light level', unit: 'lx'},
];

export class BmsError extends Error {
  constructor(message, statusCode = 400) { super(message); this.statusCode = statusCode; }
}

export class Bms {
  constructor(floorPlan) { this.plan = floorPlan; this.engine = floorPlan.engine; this.store = this.engine.s; this.alerts=new BmsAlerts(this); this.engine.bms=this; }

  configuration() { return this.store.get(settingsKey) ?? {revision: 0, rooms: []}; }
  humidityPolicy() { return this.configuration().humidityPolicy ?? {enabled:false,warning:65,alert:70}; }
  tick() { this.alerts.tick(); }
  canNotify(incident) { return this.alerts.canNotify(incident); }

  saveHumidityPolicy(input,actor) {
    if(!input||Object.keys(input).some(key=>!['revision','enabled','warning','alert'].includes(key))||!Number.isSafeInteger(input.revision)||typeof input.enabled!=='boolean'||![input.warning,input.alert].every(value=>Number.isFinite(value)&&value>=0&&value<=100)||input.warning>=input.alert)throw new BmsError('Choose humidity warning and alert levels between 0 and 100, with warning below alert');
    return this.store.transaction(()=>{
      const current=this.configuration();
      if(input.revision!==current.revision)throw new BmsError('BMS settings changed. Reload before saving.',409);
      this.store.set(settingsKey,{...current,revision:current.revision+1,humidityPolicy:{enabled:input.enabled,warning:input.warning,alert:input.alert}});
      if(!input.enabled)this.alerts.disable();
      this.store.event('bms_humidity_policy_changed','All-room humidity warnings and alerts updated',{actor,at:this.engine.now()});
      return this.state(true);
    });
  }

  rooms() {
    const networks = new Map(this.store.networks().map(network => [network.id, network]));
    const devices = this.store.devices().filter(device => !device.retiredAt && !device.disabled && networks.get(device.networkId)?.mode !== 'mqtt');
    const ids = new Set(devices.map(device => device.id));
    const linked = new Set();
    const rooms = this.plan.layout().floors.flatMap(floor => floor.rooms.map(room => {
      const deviceIds = (room.deviceIds ?? []).filter(id => ids.has(id));
      deviceIds.forEach(id => linked.add(id));
      return {id: JSON.stringify(['floor', floor.id, room.id]), name: room.name, floor: floor.name, deviceIds};
    }));
    const named = new Map();
    for (const device of devices) {
      const name = device.room?.trim();
      if (!name || linked.has(device.id)) continue;
      if (!named.has(name)) named.set(name, {id: JSON.stringify(['device-room', name]), name, floor: 'Device rooms', deviceIds: []});
      named.get(name).deviceIds.push(device.id);
    }
    return {rooms: [...rooms, ...named.values()], devices, networks};
  }

  state(canEdit = false) {
    const config = this.configuration();
    const humidityPolicy=this.humidityPolicy();
    const ranges = new Map(config.rooms.map(room => [room.id, room]));
    const {rooms, devices, networks} = this.rooms();
    const sources = new Map(devices.map(device => {
      const network = networks.get(device.networkId);
      const readings = this.plan.deviceReadings(device, network, {health: true});
      const record = this.plan.security.readings.get(device.id);
      return [device.id, {id: device.id, name: device.name, network: network?.label ?? 'Missing network', readings: readings.map(reading => {
        const property = reading.key === 'illuminance' && record?.values.has('illuminance_lux') ? 'illuminance_lux' : reading.key;
        return {...reading, at: record?.values.get(property)?.at ?? null};
      })}];
    }));
    const assigned = new Set(rooms.flatMap(room => room.deviceIds));
    const unassigned = devices.filter(device => !assigned.has(device.id) && [...(this.plan.security.readings.get(device.id)?.values.keys() ?? [])].some(key => ['temperature', 'humidity', 'illuminance', 'illuminance_lux'].includes(key)))
      .map(device => ({id: JSON.stringify(['unassigned', device.id]), name: device.name, floor: 'Sensors without a room', deviceIds: [device.id], unassigned: true}));
    const project = room => {
      const roomSources = room.deviceIds.map(id => sources.get(id)).filter(Boolean);
      const thresholds = ranges.get(room.id)?.thresholds ?? {};
      const metrics = measurements.map(({key, label, unit}) => {
        const readings = roomSources.flatMap(source => source.readings.filter(reading => reading.key === key).map(reading => ({...reading, deviceId: source.id, deviceName: source.name, network: source.network})));
        const values = readings.map(reading => reading.value);
        const low = values.length ? Math.min(...values) : null, high = values.length ? Math.max(...values) : null;
        const range = thresholds[key] ?? {low: null, high: null};
        const below = low !== null && range.low !== null && low < range.low;
        const above = high !== null && range.high !== null && high > range.high;
        let status = !readings.length ? 'unavailable' : below && above ? 'outside' : below ? 'low' : above ? 'high'
          : key === 'illuminance' ? 'reading' : range.low === null && range.high === null ? 'unconfigured' : 'normal';
        if(key==='humidity'&&humidityPolicy.enabled&&readings.length)status=high>humidityPolicy.alert?'alert':high>=humidityPolicy.warning?'warning':status==='unconfigured'?'normal':status;
        return {key, label, unit, low, high, status, thresholds: range, sources: readings,...(key==='humidity'?{humidityPolicy}:{} )};
      });
      return {...room, metrics, sources: roomSources.map(({readings, ...source}) => ({...source, available: readings.length > 0}))};
    };
    return {at: this.engine.now(), revision: config.revision, canEdit, rooms: rooms.map(project), unassigned: unassigned.map(project),humidityPolicy:{...humidityPolicy,faultDelaySec:this.engine.thresholds().faultDelaySec,recoveryDelaySec:this.engine.thresholds().recoveryDelaySec}};
  }

  save(input, actor) {
    if (!input || Object.keys(input).some(key => !['roomId', 'revision', 'thresholds'].includes(key)) || typeof input.roomId !== 'string'
      || !Number.isSafeInteger(input.revision) || !input.thresholds || Array.isArray(input.thresholds) || typeof input.thresholds !== 'object') throw new BmsError('Invalid room thresholds');
    if (Object.keys(input.thresholds).some(key => !['temperature', 'humidity'].includes(key))) throw new BmsError('Only temperature and humidity thresholds can be configured');
    const thresholds = {};
    for (const {key, min, max} of measurements.slice(0, 2)) {
      const range = input.thresholds[key];
      if (!range || Array.isArray(range) || typeof range !== 'object' || Object.keys(range).length !== 2 || !Object.hasOwn(range, 'low') || !Object.hasOwn(range, 'high')) throw new BmsError('Provide low and high limits for ' + key);
      for (const value of [range.low, range.high]) if (value !== null && (!Number.isFinite(value) || value < min || value > max)) throw new BmsError('Invalid ' + key + ' limit');
      if (range.low !== null && range.high !== null && range.low >= range.high) throw new BmsError('The low limit must be below the high limit for ' + key);
      thresholds[key] = {low: range.low, high: range.high};
    }
    return this.store.transaction(() => {
      const current = this.configuration();
      if (input.revision !== current.revision) throw new BmsError('Room thresholds changed. Reload before saving.', 409);
      if (!this.rooms().rooms.some(room => room.id === input.roomId)) throw new BmsError('This room no longer exists. Reload the BMS page.', 409);
      const rooms = current.rooms.filter(room => room.id !== input.roomId);
      rooms.push({id: input.roomId, thresholds});
      this.store.set(settingsKey, {...current, revision: current.revision + 1, rooms});
      this.store.event('bms_thresholds_changed', 'Room temperature and humidity limits updated', {actor, at: this.engine.now()});
      return this.state(true);
    });
  }
}
