import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../server/store.mjs';
import {Engine} from '../server/engine.mjs';
import {SecurityEngine} from '../server/security.mjs';
import {FloorPlan} from '../server/floor-plan.mjs';
import {Bms} from '../server/bms.mjs';
import {createApp} from '../server/http.mjs';

function fixture(store = new Store()) {
  let now = Date.now();
  const engine = new Engine(store, {clock: () => now});
  const security = new SecurityEngine(store, {clock: () => now});
  store.saveNetwork({id: 'fixture', label: 'Fixture network', mode: 'zigbee2mqtt', baseTopic: 'zigbee2mqtt', enabled: true, connected: true, connectedAt: now - 1000, bridgeState: 'online', host: 'secret.fixture.test', password: store.seal('private-fixture-secret')});
  engine.ingest('fixture', 'zigbee2mqtt/bridge/devices', [1, 2, 3].map(i => ({ieee_address: '0x' + String(i).padStart(16, '0'), friendly_name: 'Sensor ' + i, power_source: 'Mains (single phase)'})));
  const devices = store.devices();
  for (const device of devices) {device.room = 'Study'; device.availability = 'online'; store.saveDevice(device);}
  const plan = new FloorPlan(engine, security), bms = new Bms(plan);
  const report = (index, payload, options) => security.ingest(devices[index].id, payload, options);
  const limits = (revision = 0) => ({revision, roomId: bms.state().rooms[0].id, thresholds: {temperature: {low: 18, high: 25}, humidity: {low: 30, high: 60}}});
  return {store, engine, security, plan, bms, devices, report, limits, advance: ms => {now += ms;}};
}

test('BMS evaluates every room sensor, preserves outliers and exact boundary values, and prioritizes legacy lux', () => {
  const f = fixture(); try {
    f.report(0, {temperature: 18, humidity: 60, illuminance: 1234, illuminance_lux: 0});
    f.report(1, {temperature: 25, humidity: 30});
    let state = f.bms.save(f.limits(), 'Fixture admin');
    assert.deepEqual(state.rooms[0].metrics.map(metric => metric.status), ['normal', 'normal', 'reading']);
    assert.deepEqual(state.rooms[0].metrics.map(metric => [metric.low, metric.high]), [[18, 25], [30, 60], [0, 0]]);
    f.report(0, {temperature: 17, humidity: 70}); f.report(1, {temperature: 26});
    state = f.bms.state();
    assert.equal(state.rooms[0].metrics[0].status, 'outside');
    assert.equal(state.rooms[0].metrics[1].status, 'high');
    assert.equal(state.rooms[0].metrics[0].sources[0].at, f.engine.now());
    assert.doesNotMatch(JSON.stringify(state), /secret.fixture|private-fixture|password|points|openings|image/);
    assert.equal(f.store.one("SELECT actor FROM events WHERE type='bms_thresholds_changed'").actor, 'Fixture admin');
  } finally {f.store.close();}
});

test('BMS hides retained, stale, offline, reconnect and invalid values independently by measurement', () => {
  const f = fixture(); try {
    f.report(0, {temperature: 22}, {retain: true});
    assert.equal(f.bms.state().rooms[0].metrics[0].status, 'unavailable');
    f.report(0, {temperature: 22, humidity: 50, illuminance: 20});
    f.advance(61 * 60000);
    f.report(0, {humidity: 51});
    let metrics = f.bms.state().rooms[0].metrics;
    assert.deepEqual(metrics.map(metric => metric.status), ['unavailable', 'unconfigured', 'unavailable']);
    const device = f.store.device(f.devices[0].id); device.availability = 'offline'; f.store.saveDevice(device);
    assert.ok(f.bms.state().rooms[0].metrics.every(metric => metric.status === 'unavailable'));
    device.availability = 'online'; f.store.saveDevice(device);
    const network = f.store.network('fixture'); network.connectedAt = f.engine.now(); f.store.saveNetwork(network);
    assert.ok(f.bms.state().rooms[0].metrics.every(metric => metric.status === 'unavailable'));
    f.report(0, {temperature: '22', humidity: 101, illuminance: -1});
    assert.ok(f.bms.state().rooms[0].metrics.every(metric => metric.status === 'unavailable'));
    f.report(0, {temperature: 0, humidity: 0, illuminance: 0});
    assert.ok(f.bms.state().rooms[0].metrics.every(metric => metric.low === 0));
  } finally {f.store.close();}
});

test('floor room identity and assignments take priority, same-named floors stay separate, and excluded devices stay hidden', () => {
  const f = fixture(); try {
    f.store.set('floorPlanLayout', {version: 1, revision: 7, floors: ['lower', 'upper'].map((id, index) => ({id, name: id, markers: [], rooms: [{id: 'room', name: 'Study', deviceIds: [f.devices[index].id]}]}))});
    let rooms = f.bms.state().rooms;
    assert.equal(rooms.length, 3); assert.equal(new Set(rooms.map(room => room.id)).size, 3);
    assert.deepEqual(rooms.map(room => room.deviceIds), f.devices.map(device => [device.id]));
    f.bms.save(f.limits(), 'Fixture');
    const layout = f.plan.layout(); layout.floors[0].rooms[0].name = 'Renamed'; f.store.set('floorPlanLayout', layout);
    assert.equal(f.bms.state().rooms[0].metrics[0].thresholds.low, 18);
    const retired = f.store.device(f.devices[0].id); retired.retiredAt = f.engine.now(); f.store.saveDevice(retired);
    rooms = f.bms.state().rooms; assert.deepEqual(rooms[0].deviceIds, []);
    assert.ok(rooms[0].metrics.every(metric => metric.status === 'unavailable'));
    assert.equal(f.plan.layout().revision, 7);
  } finally {f.store.close();}
});

test('limits start off, accept one-sided limits and clearing, reject malformed writes atomically and enforce revisions', () => {
  const f = fixture(); try {
    f.report(0, {temperature: 20});
    assert.equal(f.bms.state().rooms[0].metrics[0].status, 'unconfigured');
    const first = f.limits(); f.bms.save(first, 'Fixture');
    assert.throws(() => f.bms.save(first, 'Fixture'), {statusCode: 409});
    const payload = f.limits(1); payload.thresholds.temperature = {low: null, high: 19};
    f.bms.save(payload, 'Fixture'); assert.equal(f.bms.state().rooms[0].metrics[0].status, 'high');
    const before = structuredClone(f.bms.configuration());
    for (const mutate of [
      body => {body.thresholds.temperature.low = '18';}, body => {body.thresholds.temperature.low = 25;},
      body => {body.thresholds.humidity.high = 101;}, body => {body.thresholds.temperature.high = false;},
      body => {body.thresholds.temperature.extra = 1;}, body => {delete body.thresholds.temperature.low;},
      body => {body.thresholds.illuminance = {low: 1, high: 2};}, body => {body.roomId = 'missing';},
    ]) {const body = f.limits(2); mutate(body); assert.throws(() => f.bms.save(body, 'Fixture')); assert.deepEqual(f.bms.configuration(), before);}
    const clear = f.limits(2); clear.thresholds = {temperature: {low: null, high: null}, humidity: {low: null, high: null}};
    f.bms.save(clear, 'Fixture'); assert.equal(f.bms.state().rooms[0].metrics[0].status, 'unconfigured');
    assert.equal(new Bms(f.plan).state().revision, 3);
  } finally {f.store.close();}
});

test('unassigned environment sensors stay visible and join device rooms after assignment', () => {
  const f = fixture(); try {
    const device = f.store.device(f.devices[0].id); device.room = ''; f.store.saveDevice(device);
    f.report(0, {illuminance: 0, temperature: 21});
    let state = f.bms.state();
    assert.equal(state.unassigned.length, 1); assert.equal(state.unassigned[0].metrics[2].low, 0);
    assert.throws(() => f.bms.save({...f.limits(), roomId: state.unassigned[0].id}, 'Fixture'), {statusCode: 409});
    device.room = 'Studio'; f.store.saveDevice(device);
    state = f.bms.state(); assert.equal(state.unassigned.length, 0);
    assert.equal(state.rooms.find(room => room.name === 'Studio').metrics[0].low, 21);
  } finally {f.store.close();}
});

test('room limits survive an actual SQLite reopen without persisting live measurements', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'zigbee-bms-test-')), file = path.join(folder, 'health.db');
  const f = fixture(new Store(file));
  try {f.report(0, {temperature: 27}); f.bms.save(f.limits(), 'Fixture'); f.bms.directory.save({revision:f.bms.directory.revision(),action:'rename',roomId:f.bms.state().rooms[0].id,name:'Renamed study'},'Fixture');} finally {f.store.close();}
  const store = new Store(file);
  try {
    const engine = new Engine(store), security = new SecurityEngine(store), bms = new Bms(new FloorPlan(engine, security));
    assert.equal(bms.state().revision, 1); assert.equal(bms.state().rooms[0].metrics[0].thresholds.high, 25);
    assert.equal(bms.state().rooms[0].name,'Renamed study'); assert.ok(store.devices().every(device=>device.room==='Renamed study'));
    assert.equal(bms.state().rooms[0].metrics[0].status, 'unavailable');
  } finally {store.close(); assert.ok(path.resolve(folder).startsWith(path.resolve(os.tmpdir()) + path.sep + 'zigbee-bms-test-')); fs.rmSync(folder, {recursive: true, force: true});}
});

test('BMS HTTP requires health visibility and threshold permission, rejects cross-site writes and propagates conflicts', async () => {
  const f = fixture(), password = 'synthetic-bms-password';
  const server = createApp(f.engine, {security: f.security, password});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const request = (route, body, cookie, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request(url + '/api/' + route, {method: body === undefined ? 'GET' : 'POST', headers: {'Content-Type': 'application/json', ...(cookie ? {cookie} : {}), ...headers}}, response => {
      const parts = []; response.on('data', chunk => parts.push(chunk)); response.on('error', reject);
      response.on('end', () => {try {resolve({status: response.statusCode, body: JSON.parse(Buffer.concat(parts).toString()), cookie: response.headers['set-cookie']?.[0]?.split(';')[0]});} catch (error) {reject(error);}});
    });
    req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try {
    assert.equal((await request('bms')).status, 401);
    const admin = (await request('login', {username: 'admin', password})).cookie;
    assert.equal((await request('bms', undefined, admin)).body.canEdit, true);
    assert.equal((await request('bms/rooms')).status,401);
    for (const [username, permissions] of [['reader', ['viewHealth']], ['security', ['viewSecurity']], ['editor', ['viewHealth', 'manageThresholds']], ['thresholdonly', ['manageThresholds']], ['roomeditor',['viewHealth','manageDevices']], ['deviceonly',['manageDevices']]]) {
      assert.equal((await request('users', {username, role: 'viewer', password, permissions}, admin)).status, 201);
      const cookie = (await request('login', {username, password})).cookie;
      const read = await request('bms', undefined, cookie);
      assert.equal(read.status, permissions.includes('viewHealth') ? 200 : 403);
      if (read.status === 200) assert.equal(read.body.canEdit, username === 'editor');
      assert.equal((await request('bms/thresholds', f.limits(), cookie)).status, username === 'editor' ? 200 : 403);
      const humidity={revision:f.bms.configuration().revision,enabled:false,warning:65,alert:70};
      assert.equal((await request('bms/humidity-policy',humidity,cookie)).status,username==='editor'?200:403);
      const directory=await request('bms/rooms',undefined,cookie);
      assert.equal(directory.status,permissions.includes('viewHealth')?200:403);
      if(directory.status===200)assert.equal(directory.body.canEdit,username==='roomeditor');
      assert.equal((await request('bms/rooms',{revision:f.bms.directory.revision(),action:'create',name:'Fixture office'},cookie)).status,username==='roomeditor'?200:403);
    }
    assert.equal((await request('bms/thresholds', f.limits(1), admin, {'Sec-Fetch-Site': 'cross-site'})).status, 403);
    assert.equal((await request('bms/thresholds', f.limits(), admin)).status, 409);
    assert.equal((await request('bms/thresholds', f.limits(f.bms.configuration().revision), admin)).status, 200);
    assert.equal((await request('bms/humidity-policy',{revision:f.bms.configuration().revision,enabled:true,warning:65,alert:70},admin,{'Sec-Fetch-Site':'cross-site'})).status,403);
    const roomsBody={revision:f.bms.directory.revision(),action:'rename',roomId:f.bms.directory.state().rooms[0].id,name:'Renamed study'};
    assert.equal((await request('bms/rooms',roomsBody,admin,{'Sec-Fetch-Site':'cross-site'})).status,403);
    assert.equal((await request('bms/rooms',{...roomsBody,revision:'0'.repeat(64)},admin)).status,409);
    assert.equal((await request('bms/rooms',roomsBody,admin)).status,200);
  } finally {server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); f.store.close();}
});
