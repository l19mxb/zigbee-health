import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {Engine} from '../server/engine.mjs';
import {SecurityEngine} from '../server/security.mjs';
import {FloorPlan} from '../server/floor-plan.mjs';
import {Bms} from '../server/bms.mjs';

function fixture() {
  const s = new Store(); let now = Date.now();
  const e = new Engine(s, {clock: () => now}), security = new SecurityEngine(s, {clock: () => now}), bms = new Bms(new FloorPlan(e, security));
  s.saveNetwork({id:'fixture', label:'Fixture Zigbee', mode:'zigbee2mqtt', baseTopic:'zigbee2mqtt', enabled:true, connected:true, connectedAt:now-1000, bridgeState:'online', password:s.seal('private-fixture-secret')});
  e.ingest('fixture','zigbee2mqtt/bridge/devices',[1,2,3].map(i=>({ieee_address:'0x'+String(i).padStart(16,'0'), friendly_name:'Sensor '+i, power_source:'Battery'})));
  const devices = s.devices(); devices.forEach((device,index)=>s.saveDevice({...device, room:index<2?'Lviing':'Kitchen', availability:'online', overrides:{batteryLow:17}}));
  const rooms = bms.directory;
  const save = change => rooms.save({revision:rooms.revision(), ...change}, 'Fixture owner');
  const room = name => rooms.state().rooms.find(room=>room.name===name);
  const tick = (ms=0) => {now+=ms;bms.tick();e.queueNotifications();};
  return {s,e,security,bms,rooms,devices,save,room,tick};
}

test('room reads and reconstruction have no settings side effects or network secrets',()=>{
  const f=fixture();try{
    const before=f.s.all('SELECT * FROM settings ORDER BY key');
    assert.equal(f.rooms.state().rooms.length,2);
    new Bms(new FloorPlan(f.e,f.security)).directory.state();
    assert.deepEqual(f.s.all('SELECT * FROM settings ORDER BY key'),before);
    assert.doesNotMatch(JSON.stringify(f.rooms.state()),/private-fixture-secret|password|overrides|ieee/);
  }finally{f.s.close();}
});

test('one rename updates every member and keeps limits, monitoring identity and accepted notification deduplication',async()=>{
  const f=fixture();try{
    const id=f.room('Lviing').id, beforeDevices=f.s.devices();
    f.bms.save({revision:0,roomId:id,thresholds:{temperature:{low:18,high:25},humidity:{low:null,high:75}}},'Fixture');
    f.bms.saveHumidityPolicy({revision:1,enabled:true,warning:65,alert:70},'Fixture');f.s.set('email',{enabled:true});
    for(const device of f.devices.slice(0,2))f.security.ingest(device.id,{humidity:78});
    f.tick();f.tick(120000);const messages=[];await f.e.deliver(async message=>messages.push(message));
    const incident=f.s.one("SELECT * FROM incidents WHERE category LIKE 'bms_humidity:%'"),bindings=f.s.get('bmsHumidityRuntime');
    assert.equal(messages.length,1);
    f.save({action:'rename',roomId:id,name:'Living'});
    assert.equal(f.room('Living').id,id);assert.equal(f.room('Lviing'),undefined);
    assert.equal(f.bms.state().rooms.find(room=>room.id===id).metrics[0].thresholds.low,18);
    assert.deepEqual(f.s.devices().map(device=>({...device,room:beforeDevices.find(old=>old.id===device.id).room})),beforeDevices);
    assert.equal(f.s.devices().filter(device=>device.room==='Living').length,2);
    f.tick(10000);await f.e.deliver(async message=>messages.push(message));
    assert.deepEqual(f.s.get('bmsHumidityRuntime'),bindings);assert.equal(messages.length,1);
    assert.deepEqual(f.s.one('SELECT * FROM incidents WHERE id=?',incident.id),incident);
    const reopened=new Bms(new FloorPlan(f.e,f.security));assert.equal(reopened.rooms().rooms.find(room=>room.name==='Living').id,id);
  }finally{f.s.close();}
});

test('empty rooms persist; reusing an old name cannot collide with its renamed room ID',()=>{
  const f=fixture();try{
    const old=f.room('Lviing');f.save({action:'rename',roomId:old.id,name:'Living'});
    const d=f.s.device(f.devices[2].id);f.s.saveDevice({...d,room:'Lviing'});
    assert.notEqual(f.room('Lviing').id,old.id);
    f.save({action:'create',name:'Office'});const office=f.room('Office');assert.deepEqual(office.deviceIds,[]);
    f.save({action:'move',roomId:office.id,deviceIds:[f.devices[0].id,f.devices[1].id]});
    assert.deepEqual(f.room('Living').deviceIds,[]);assert.equal(f.room('Office').deviceIds.length,2);
    assert.throws(()=>f.save({action:'remove',roomId:office.id}),/Move or unassign/);
    f.save({action:'move',roomId:null,deviceIds:[f.devices[0].id,f.devices[1].id]});
    assert.equal(f.rooms.state().devices.filter(device=>!device.roomIds.length).length,2);
    f.save({action:'remove',roomId:office.id});assert.equal(f.room('Office'),undefined);
  }finally{f.s.close();}
});

test('bulk moves and floor-room renames preserve geometry, pins, images, inactive links and device settings',()=>{
  const f=fixture();try{
    const layout={version:1,revision:4,floors:[{id:'floor',name:'Ground',width:800,height:600,rooms:[{id:'drawn',name:'Den',points:[[0,0],[1,0],[1,1]],label:null,openings:[],deviceIds:[f.devices[0].id,'excluded']}],markers:[{deviceId:f.devices[0].id,position:[0.3,0.4]}]}]};
    f.s.saveDevice({id:'excluded',networkId:'fixture',ieee:'0x9',name:'Excluded sensor',disabled:true,room:'',overrides:{}});
    f.s.set('floorPlanLayout',layout);f.s.set('floorPlanImage:floor','fixture image bytes');
    const floorId=f.room('Den').id, before=f.s.devices();
    f.save({action:'rename',roomId:floorId,name:'Study'});
    assert.equal(f.room('Study').id,floorId);
    f.save({action:'move',roomId:floorId,deviceIds:[f.devices[1].id]});
    assert.deepEqual(f.s.get('floorPlanLayout').floors[0].rooms[0].deviceIds,[f.devices[0].id,'excluded',f.devices[1].id]);
    f.save({action:'move',roomId:f.room('Kitchen').id,deviceIds:[f.devices[0].id,f.devices[1].id]});
    const after=f.s.get('floorPlanLayout');assert.deepEqual(after.floors[0].rooms[0].deviceIds,['excluded']);
    const expected=structuredClone(layout);expected.revision=7;expected.floors[0].rooms[0].name='Study';expected.floors[0].rooms[0].deviceIds=['excluded'];
    assert.deepEqual(after,expected);assert.equal(f.s.get('floorPlanImage:floor'),'fixture image bytes');
    assert.deepEqual(f.s.devices().map(device=>({...device,room:before.find(old=>old.id===device.id).room})),before);
    assert.throws(()=>f.save({action:'remove',roomId:floorId}),/Floor Plan editor/);
  }finally{f.s.close();}
});

test('conflicts, duplicate names and invalid bulk moves roll back every write',()=>{
  const f=fixture();try{
    const stale=f.rooms.revision(),d=f.s.device(f.devices[0].id);f.s.saveDevice({...d,room:'New room'});
    const before={settings:f.s.all('SELECT * FROM settings'),devices:f.s.devices(),events:f.s.all('SELECT * FROM events')};
    assert.throws(()=>f.rooms.save({revision:stale,action:'rename',roomId:f.room('Kitchen').id,name:'Dining'},'Fixture'),{statusCode:409});
    for(const change of [{action:'create',name:' kitchen '},{action:'create',name:'bad\nname'},{action:'create',name:'x'.repeat(101)},{action:'move',roomId:null,deviceIds:[d.id,'missing']},{action:'move',roomId:null,deviceIds:[d.id,d.id]},{action:'rename',roomId:'missing',name:'Test'},{action:'create',name:'Office',extra:true}])assert.throws(()=>f.save(change));
    assert.deepEqual({settings:f.s.all('SELECT * FROM settings'),devices:f.s.devices(),events:f.s.all('SELECT * FROM events')},before);
  }finally{f.s.close();}
});

test('binding order changes after reconnect do not rewrite settings or change incident identity',()=>{
  const f=fixture();try{
    for(const d of f.s.devices())f.s.saveDevice({...d,room:''});
    f.bms.saveHumidityPolicy({revision:0,enabled:true,warning:65,alert:70},'Fixture');
    for(const d of f.devices)f.security.ingest(d.id,{humidity:80});f.tick();f.tick(120000);
    const bindings=f.s.get('bmsHumidityRuntime');f.s.set('bmsHumidityRuntime',bindings.toReversed());
    const before=f.s.one("SELECT value FROM settings WHERE key='bmsHumidityRuntime'");
    f.security.readings.clear();f.security.ingest(f.devices[1].id,{humidity:80});f.tick();
    assert.deepEqual(f.s.one("SELECT value FROM settings WHERE key='bmsHumidityRuntime'"),before);
    assert.equal(f.s.all("SELECT * FROM incidents WHERE category LIKE 'bms_humidity:%'").length,3);
  }finally{f.s.close();}
});
