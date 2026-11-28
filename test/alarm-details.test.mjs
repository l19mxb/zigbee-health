import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../server/store.mjs';
import {Engine} from '../server/engine.mjs';
import {SecurityEngine} from '../server/security.mjs';
import {FloorPlan} from '../server/floor-plan.mjs';
import {Bms} from '../server/bms.mjs';

function fixture(){
  const s=new Store();let now=Date.now();
  const e=new Engine(s,{clock:()=>now}),security=new SecurityEngine(s,{clock:()=>now});
  s.set('thresholds',{...e.thresholds(),faultDelaySec:0,recoveryDelaySec:0});
  s.saveNetwork({id:'fixture',label:'Fixture network',mode:'zigbee2mqtt',baseTopic:'zigbee2mqtt',enabled:true,connected:true,connectedAt:now-1000,bridgeState:'online',subscriptionStatus:'ready'});
  e.ingest('fixture','zigbee2mqtt/bridge/devices',[1,2].map(i=>({ieee_address:'0x'+String(i).padStart(16,'0'),friendly_name:'Sensor '+i,power_source:'Battery'})));
  const devices=s.devices();for(const d of devices)s.saveDevice({...d,room:'Study',availability:'online'});
  const bms=new Bms(new FloorPlan(e,security));bms.saveHumidityPolicy({revision:0,enabled:true,warning:65,alert:70},'Fixture');
  const report=(index,payload,options={})=>{e.ingest('fixture','zigbee2mqtt/'+devices[index].name,payload,options);security.ingest(devices[index].id,payload,options);};
  const alarm=category=>e.snapshot().alarms.find(i=>category==='humidity'?i.humidityLatched:i.category===category);
  return {s,e,security,bms,devices,report,alarm,advance:ms=>now+=ms};
}

test('original humidity trigger stays immutable while current value, source and status follow fresh readings',()=>{
  const f=fixture();try{
    f.report(0,{humidity:77});f.report(1,{humidity:80});f.e.tick();
    let alarm=f.alarm('humidity');const id=alarm.id;
    assert.equal(alarm.trigger.variable,'Humidity');assert.equal(alarm.trigger.value,80);assert.equal(alarm.trigger.unit,'% RH');assert.equal(alarm.trigger.text,'Alert above 70%');
    assert.equal(alarm.current.value,80);assert.equal(alarm.current.source,'Sensor 2');assert.equal(alarm.current.status,'alert');
    f.advance(1000);f.report(0,{humidity:62});f.report(1,{humidity:63});f.e.tick();alarm=f.alarm('humidity');
    assert.equal(alarm.id,id);assert.equal(alarm.trigger.value,80);assert.equal(alarm.current.value,63);assert.equal(alarm.current.status,'normal');assert.ok(alarm.restored_at);
    assert.match(alarm.description,/humidity 63/);assert.equal(alarm.rearm,0);
    f.report(1,{humidity:70});f.e.tick();assert.equal(f.alarm('humidity').current.status,'warning');
    f.report(1,{humidity:70.1});f.e.tick();assert.equal(f.alarm('humidity').current.status,'alert');assert.equal(f.alarm('humidity').trigger.value,80);
    f.report(0,{humidity:0});f.report(1,{humidity:0});f.e.tick();assert.equal(f.alarm('humidity').current.value,0);
  }finally{f.s.close();}
});

test('retained, expired, disconnected and previous-connection readings are unavailable, never normal',()=>{
  const f=fixture();try{
    f.report(0,{humidity:80});f.e.tick();const original=f.alarm('humidity').trigger;
    const n=f.s.network('fixture');n.connected=false;f.s.saveNetwork(n);
    assert.equal(f.alarm('humidity').current.status,'unavailable');assert.equal(f.alarm('humidity').current.value,null);
    n.connected=true;f.advance(1000);n.connectedAt=f.e.now();f.s.saveNetwork(n);
    f.report(0,{humidity:60},{retain:true});assert.equal(f.alarm('humidity').current.value,null);
    f.report(0,{humidity:60});assert.equal(f.alarm('humidity').current.value,60);
    f.advance(1501*60000);assert.equal(f.alarm('humidity').current.value,null);assert.deepEqual(f.alarm('humidity').trigger,original);
    new Bms(new FloorPlan(f.e,new SecurityEngine(f.s,{clock:()=>f.e.now()})));
    assert.equal(f.alarm('humidity').current.value,null);assert.equal(f.alarm('humidity').humidityLatched,true);
  }finally{f.s.close();}
});

test('battery and link quality show recorded trigger units, recovery state and independent measurement freshness',()=>{
  const f=fixture();try{
    f.report(0,{battery:10,linkquality:40});f.e.tick();
    assert.equal(f.alarm('battery').trigger.value,10);assert.equal(f.alarm('battery').trigger.unit,'%');
    assert.equal(f.alarm('signal').trigger.value,40);assert.equal(f.alarm('signal').trigger.unit,'LQI');
    f.advance(1000);f.report(0,{battery:22,linkquality:70});f.e.tick();
    assert.equal(f.alarm('battery').current.statusLabel,'Below recovery level');
    assert.equal(f.alarm('signal').current.statusLabel,'Below recovery level');
    f.report(0,{battery:30,linkquality:90});f.e.tick();
    assert.equal(f.alarm('battery').current.value,30);assert.equal(f.alarm('battery').current.status,'normal');assert.equal(f.alarm('battery').trigger.value,10);
    f.advance(1501*60000);f.report(0,{linkquality:100});
    assert.equal(f.alarm('battery').current.value,null);assert.equal(f.alarm('signal').current.value,100);
    f.report(0,{battery:'30',linkquality:-1});
    assert.equal(f.alarm('battery').current.value,null);assert.equal(f.alarm('signal').current.value,null);
  }finally{f.s.close();}
});

test('missing original raise events are labelled not recorded rather than using the overwritten description',()=>{
  const f=fixture();try{
    f.report(0,{humidity:80});f.e.tick();const id=f.alarm('humidity').id;
    f.report(0,{humidity:60});f.e.tick();f.s.run("DELETE FROM events WHERE incident_id=? AND type='alarm_raised'",id);
    const alarm=f.alarm('humidity');assert.equal(alarm.trigger.recorded,false);assert.equal(alarm.trigger.value,null);assert.equal(alarm.trigger.text,'Not recorded');assert.equal(alarm.current.value,60);
  }finally{f.s.close();}
});

test('removed room membership and disabled monitoring are explicit current states without changing alarm history',()=>{
  const f=fixture();try{
    f.report(0,{humidity:80});f.e.tick();const old=f.alarm('humidity');
    f.bms.saveHumidityPolicy({revision:1,enabled:false,warning:65,alert:70},'Fixture');
    assert.equal(f.alarm('humidity').current.status,'disabled');assert.equal(f.alarm('humidity').trigger.value,80);
    f.bms.saveHumidityPolicy({revision:2,enabled:true,warning:65,alert:70},'Fixture');
    for(const device of f.s.devices())f.s.saveDevice({...device,room:'New room'});
    const alarm=f.e.snapshot().alarms.find(i=>i.id===old.id);assert.equal(alarm.current.status,'changed');assert.equal(alarm.current.value,null);
  }finally{f.s.close();}
});

test('connection, subscription, availability and inventory alarms expose current conditions',()=>{
  const f=fixture();try{
    const base={scope:'network:fixture',networkId:'fixture',value:true,description:'Fixture condition',thresholds:{...f.e.thresholds(),faultDelaySec:0}};
    for(const category of ['broker','bridge','subscription'])f.e.condition({...base,category});
    assert.equal(f.alarm('broker').current.statusLabel,'Connected');assert.equal(f.alarm('bridge').current.statusLabel,'Online');assert.equal(f.alarm('subscription').current.statusLabel,'Subscribed');
    const n=f.s.network('fixture');n.subscriptionStatus='denied';f.s.saveNetwork(n);assert.equal(f.alarm('subscription').current.statusLabel,'Rejected');
    const device=f.s.device(f.devices[0].id);device.availability='offline';device.availabilityAt=f.e.now();device.availabilityRetained=false;f.s.saveDevice(device);
    f.e.condition({...base,scope:device.id,deviceId:device.id,category:'offline'});assert.equal(f.alarm('offline').current.statusLabel,'Offline');
    device.inventoryPresent=false;f.s.saveDevice(device);f.e.condition({...base,scope:device.id,deviceId:device.id,category:'missing'});assert.equal(f.alarm('missing').current.statusLabel,'Missing');
  }finally{f.s.close();}
});

test('projecting alarm readings never writes or changes notification/acknowledgement/processing state',()=>{
  const f=fixture();try{
    f.s.set('email',{enabled:true});f.report(0,{humidity:80,battery:10,linkquality:40});f.e.tick();
    const tables=['settings','incidents','events','conditions','outbox'],before=tables.map(table=>f.s.all('SELECT * FROM '+table));
    for(let i=0;i<5;i++)f.e.snapshot();
    assert.deepEqual(tables.map(table=>f.s.all('SELECT * FROM '+table)),before);
  }finally{f.s.close();}
});
