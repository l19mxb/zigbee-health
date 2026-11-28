import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {Store} from '../server/store.mjs';
import {Engine} from '../server/engine.mjs';
import {SecurityEngine} from '../server/security.mjs';
import {FloorPlan} from '../server/floor-plan.mjs';
import {Bms} from '../server/bms.mjs';
import {PushService} from '../server/push.mjs';

function fixture({demo=false}={}) {
  const s=new Store();let now=Date.now();
  const e=new Engine(s,{demo,clock:()=>now}),security=new SecurityEngine(s,{clock:()=>now}),bms=new Bms(new FloorPlan(e,security));
  s.saveNetwork({id:'fixture',label:'Fixture Zigbee',mode:'zigbee2mqtt',baseTopic:'zigbee2mqtt',enabled:true,connected:true,connectedAt:now-1000,bridgeState:'online'});
  e.ingest('fixture','zigbee2mqtt/bridge/devices',[1,2].map(i=>({ieee_address:'0x'+String(i).padStart(16,'0'),friendly_name:'Fixture humidity '+i,power_source:'Battery'})));
  const devices=s.devices();for(const d of devices){d.room='Study';d.availability='online';s.saveDevice(d);}
  s.set('email',{enabled:true,recovery:true});
  const report=(index,value,options)=>security.ingest(devices[index].id,{humidity:value},options);
  const enable=(enabled=true,extra={})=>bms.saveHumidityPolicy({revision:bms.configuration().revision,enabled,warning:65,alert:70,...extra},'Fixture');
  const tick=(advance=0)=>{now+=advance;bms.tick();e.queueNotifications();};
  const incidents=()=>s.all("SELECT * FROM incidents WHERE category LIKE 'bms_humidity:%' ORDER BY opened_at");
  const messages=[],deliver=()=>e.deliver(async message=>{messages.push(message);});
  return {s,e,security,bms,devices,report,enable,tick,incidents,messages,deliver,now:()=>now,advance:ms=>{now+=ms;},close:()=>s.close()};
}

test('humidity policy starts disabled without startup writes and preserves room limits on both save paths',()=>{
  const f=fixture();try{
    const before=f.s.all('SELECT * FROM settings ORDER BY key');f.report(0,80);f.tick(130000);
    assert.deepEqual(f.s.all('SELECT * FROM settings ORDER BY key'),before);assert.equal(f.incidents().length,0);
    f.enable();const state=f.bms.state();
    assert.equal(state.rooms[0].metrics[1].status,'alert');
    f.bms.save({revision:state.revision,roomId:state.rooms[0].id,thresholds:{temperature:{low:18,high:25},humidity:{low:null,high:null}}},'Fixture');
    assert.equal(f.bms.humidityPolicy().enabled,true);
    f.enable(true,{warning:64});assert.equal(f.bms.configuration().rooms[0].thresholds.temperature.low,18);
    for(const input of [{warning:80,alert:70},{warning:'65'},{alert:101},{enabled:1}])assert.throws(()=>f.enable(true,input));
    assert.throws(()=>f.bms.saveHumidityPolicy({revision:0,enabled:true,warning:65,alert:70},'Fixture'),{statusCode:409});
  }finally{f.close();}
});

test('65 is a warning, exactly 70 remains a warning, above 70 is an alert, with sustained entry',()=>{
  for(const [value,status,priority]of [[64.9,'normal',null],[65,'warning','warning'],[70,'warning','warning'],[70.1,'alert','critical']]){
    const f=fixture();try{
      f.enable();f.report(0,value);f.tick();assert.equal(f.bms.state().rooms[0].metrics[1].status,status);
      f.tick(119999);assert.equal(f.incidents().length,0);f.tick(1);
      assert.equal(f.incidents()[0]?.priority??null,priority);
      assert.equal(f.s.all('SELECT * FROM outbox').length,priority?1:0);
    }finally{f.close();}
  }
});

test('one room latches until processing; fluctuations and escalation preserve acknowledgement without resending',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,66);f.report(1,68);f.tick();f.tick(120000);await f.deliver();
    const original=f.incidents()[0],bindings=f.s.get('bmsHumidityRuntime');assert.equal(f.incidents().length,1);assert.equal(f.messages.length,1);assert.match(f.messages[0].subject,/Humidity warning/);assert.match(f.messages[0].text,/Study: humidity 68/);
    for(let i=0;i<10;i++){f.tick(5000);await f.deliver();}assert.equal(f.messages.length,1);
    f.e.acknowledge([original.id],'Fixture operator');f.report(1,75);f.tick();f.tick(119999);assert.equal(f.incidents()[0].priority,'warning');
    f.tick(1);await f.deliver();const escalated=f.incidents()[0];
    assert.equal(escalated.id,original.id);assert.equal(escalated.priority,'critical');assert.equal(escalated.rearm,0);assert.ok(escalated.ack_at);assert.equal(escalated.ack_by,'Fixture operator');
    assert.deepEqual(f.s.get('bmsHumidityRuntime'),bindings);
    assert.equal(f.messages.length,1);
    f.tick(10000);await f.deliver();assert.equal(f.messages.length,1);
    f.report(1,68);f.tick();f.tick(60000);await f.deliver();assert.equal(f.incidents()[0].priority,'critical');assert.equal(f.messages.length,1);
    f.report(0,60);f.report(1,64);f.tick();f.tick(60000);await f.deliver();assert.ok(f.incidents()[0].restored_at);assert.equal(f.messages.length,1);
    for(const humidity of [80,64,66,64,75,64]){f.report(1,humidity);f.tick();f.tick(humidity>=65?120000:60000);await f.deliver();assert.equal(f.incidents().length,1);assert.equal(f.messages.length,1);assert.ok(f.incidents()[0].ack_at);}
    f.e.process(original.id,'Fixture operator');f.report(1,80);f.tick();f.tick(120000);await f.deliver();
    assert.equal(f.incidents().length,2);assert.equal(f.messages.length,2);assert.notEqual(f.incidents()[1].id,original.id);
  }finally{f.close();}
});

test('high humidity starts with only the alert, and a queued lower severity cannot send after escalation',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,80);f.tick();f.tick(120000);await f.deliver();
    assert.equal(f.messages.length,1);assert.match(f.messages[0].subject,/Humidity alert/);assert.equal(f.incidents().length,1);
  }finally{f.close();}
  const g=fixture();try{
    g.enable();g.report(0,66);g.tick();g.tick(120000);
    g.report(0,80);g.tick();g.tick(120000);await g.deliver();
    assert.equal(g.messages.length,1);assert.match(g.messages[0].subject,/Humidity alert/);
    assert.equal(g.s.one("SELECT count(*) AS n FROM outbox WHERE status='suppressed'").n,0);
  }finally{g.close();}
});

test('retained, stale and disconnected sources cannot raise, recover or deliver humidity messages',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,80,{retain:true});f.tick();f.tick(120000);assert.equal(f.incidents().length,0);
    f.report(0,80);f.tick();f.tick(120000);assert.equal(f.incidents().length,1);
    const n=f.s.network('fixture');n.connected=false;f.s.saveNetwork(n);
    const memory=f.e.snapshot().alarms.find(alarm=>alarm.id===f.incidents()[0].id);assert.equal(memory.humidityLatched,true);assert.equal(memory.monitoringSuspended,false);
    assert.equal(new PushService(f.e).eligible(f.incidents()[0],'alarm',0),false);
    await f.deliver();assert.equal(f.messages.length,0);
    f.tick(300000);assert.equal(f.incidents()[0].restored_at,null);
    n.connected=true;n.connectedAt=f.now();f.s.saveNetwork(n);f.tick();assert.equal(f.bms.state().rooms[0].metrics[1].status,'unavailable');
    f.report(0,60);f.tick();f.tick(60000);assert.ok(f.incidents()[0].restored_at);await f.deliver();assert.equal(f.messages.length,0);
  }finally{f.close();}
});

test('outages reset pending persistence and disabling/re-enabling cannot reuse an old candidate',()=>{
  const f=fixture();try{
    f.enable();f.report(0,80);f.tick();f.tick(100000);
    const n=f.s.network('fixture');n.connected=false;f.s.saveNetwork(n);f.tick(300000);
    n.connected=true;n.connectedAt=f.now();f.s.saveNetwork(n);f.report(0,80);f.tick();f.tick(119999);assert.equal(f.incidents().length,0);f.tick(1);assert.equal(f.incidents().length,1);
    f.enable(false);assert.equal(f.incidents()[0].resolution,'Room humidity monitoring disabled');f.enable();f.tick();f.tick(120000);assert.equal(f.incidents().length,1);f.e.process(f.incidents()[0].id,'Fixture');f.tick();assert.equal(f.incidents().length,2);
  }finally{f.close();}
});

test('unassigned humidity sensors are covered and distinct floor rooms sharing a sensor keep distinct identities',()=>{
  const f=fixture();try{
    const d=f.s.device(f.devices[0].id);d.room='';f.s.saveDevice(d);f.enable();f.report(0,80);f.tick();f.tick(120000);assert.equal(f.incidents().length,1);assert.match(f.incidents()[0].description,/Fixture humidity 1/);
    f.s.set('floorPlanLayout',{version:1,revision:1,floors:['lower','upper'].map(id=>({id,name:id,markers:[],rooms:[{id:'room',name:'Study',deviceIds:[d.id]}]}))});
    f.tick();f.tick(120000);assert.equal(f.incidents().filter(i=>!i.restored_at).length,2);
    assert.equal(new Set(f.incidents().filter(i=>!i.restored_at).map(i=>i.category)).size,2);
  }finally{f.close();}
});

test('acknowledgements and shunts suppress pending messages, and simulation never delivers',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,80);f.tick();f.tick(120000);const i=f.incidents()[0];
    f.e.acknowledge([i.id],'Fixture');await f.deliver();assert.equal(f.messages.length,0);
    assert.equal(new PushService(f.e).eligible(f.incidents()[0],'alarm',0),false);
  }finally{f.close();}
  const h=fixture();try{
    h.enable();h.report(0,80);h.tick();h.tick(120000);const incident=h.incidents()[0];
    h.e.shunt({scopeType:'device',scopeId:incident.device_id,category:incident.category,durationMin:5,reason:'Fixture room maintenance'},'Fixture');
    await h.deliver();assert.equal(h.messages.length,0);
  }finally{h.close();}
  const g=fixture({demo:true});try{
    g.enable();g.report(0,80);g.tick();g.tick(120000);await g.deliver();assert.equal(g.messages.length,0);assert.equal(g.s.all('SELECT * FROM outbox').length,0);
  }finally{g.close();}
});

test('restarting monitor instances keeps accepted incidents without replay and waits for new live readings',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,80);f.tick();f.tick(120000);await f.deliver();const original=f.incidents()[0];
    const security=new SecurityEngine(f.s,{clock:f.now}),restarted=new Bms(new FloorPlan(f.e,security));
    const before=f.s.all('SELECT * FROM settings ORDER BY key');
    restarted.tick();assert.deepEqual(f.s.all('SELECT * FROM settings ORDER BY key'),before);
    assert.equal(new PushService(f.e).eligible(original,'alarm',original.rearm),false);
    security.ingest(f.devices[0].id,{humidity:80});restarted.tick();f.e.queueNotifications();await f.deliver();
    assert.equal(f.incidents().length,1);assert.equal(f.messages.length,1);
    assert.equal(f.incidents()[0].id,original.id);
  }finally{f.close();}
});

test('a restored unprocessed room stays latched through restart until explicitly processed',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,80);f.tick();f.tick(120000);await f.deliver();const original=f.incidents()[0];
    f.report(0,64);f.tick();f.tick(60000);assert.ok(f.incidents()[0].restored_at);
    const security=new SecurityEngine(f.s,{clock:f.now}),restarted=new Bms(new FloorPlan(f.e,security));
    const before=f.s.all('SELECT * FROM settings ORDER BY key');restarted.tick();assert.deepEqual(f.s.all('SELECT * FROM settings ORDER BY key'),before);
    security.ingest(f.devices[0].id,{humidity:80});restarted.tick();f.advance(120000);restarted.tick();f.e.queueNotifications();await f.deliver();
    assert.equal(f.incidents().length,1);assert.equal(f.incidents()[0].id,original.id);assert.equal(f.incidents()[0].restored_at,null);assert.equal(f.messages.length,1);
    assert.throws(()=>f.e.process(original.id,'Fixture'),/Only restored/);
  }finally{f.close();}
});

test('legacy queued generations, duplicate unprocessed incidents and recovery messages cannot replay accepted room alerts',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,80);f.tick();f.tick(120000);await f.deliver();const old=f.incidents()[0];
    f.s.run('UPDATE incidents SET restored_at=? WHERE id=?',f.now(),old.id);
    const legacyId=crypto.randomUUID();
    f.s.run('INSERT INTO incidents(id,device_id,network_id,category,priority,opened_at,description,rearm) VALUES(?,?,?,?,?,?,?,3)',legacyId,old.device_id,old.network_id,old.category,'critical',f.now()+1,'Legacy repeated humidity alarm');
    f.s.run("INSERT INTO outbox VALUES(?,?, 'alarm',3,?,'queued',NULL,NULL)",crypto.randomUUID(),legacyId,f.now());
    f.tick();await f.deliver();assert.equal(f.messages.length,1);assert.equal(f.s.one("SELECT status FROM outbox WHERE incident_id=?",legacyId).status,'suppressed');
    f.report(0,64);f.tick();f.tick(60000);
    f.s.run("INSERT INTO outbox VALUES(?,?, 'recovery',3,?,'queued',NULL,NULL)",crypto.randomUUID(),legacyId,f.now());
    await f.deliver();assert.equal(f.messages.length,1);assert.equal(f.s.one("SELECT status FROM outbox WHERE incident_id=? AND kind='recovery'",legacyId).status,'suppressed');
    assert.equal(f.e.processAllRestored('Fixture'),2);f.report(0,80);f.tick();f.tick(120000);await f.deliver();assert.equal(f.messages.length,2);
  }finally{f.close();}
});

test('ending or expiring a humidity shunt never rearms its latch while ordinary health shunts still rearm',async()=>{
  const f=fixture();try{
    f.enable();f.report(0,80);f.tick();f.tick(120000);await f.deliver();const original=f.incidents()[0];
    f.e.acknowledge([original.id],'Fixture');
    const shunt=f.e.shunt({scopeType:'device',scopeId:original.device_id,category:original.category,durationMin:1,reason:'Fixture'},'Fixture');
    f.e.cancelShunt(shunt.id,'Fixture');f.tick();await f.deliver();assert.equal(f.messages.length,1);assert.equal(f.incidents()[0].rearm,0);assert.ok(f.incidents()[0].ack_at);
    f.e.shunt({scopeType:'device',scopeId:original.device_id,category:original.category,durationMin:1,reason:'Fixture expiry'},'Fixture');
    f.e.condition({scope:original.device_id,deviceId:original.device_id,networkId:'fixture',category:'battery',value:true,description:'Fixture battery',thresholds:{...f.e.thresholds(),faultDelaySec:0}});
    const ordinary=f.s.one("SELECT * FROM incidents WHERE category='battery'");f.e.acknowledge([ordinary.id],'Fixture');
    const broad=f.e.shunt({scopeType:'device',scopeId:original.device_id,durationMin:1,reason:'Fixture all health'},'Fixture');f.e.cancelShunt(broad.id,'Fixture');
    assert.equal(f.s.one('SELECT rearm FROM incidents WHERE id=?',ordinary.id).rearm,1);
    f.tick(61000);f.e.tick();await f.deliver();assert.equal(f.incidents()[0].rearm,0);assert.ok(f.incidents()[0].ack_at);
  }finally{f.close();}
});

test('each browser gets one humidity notification per processed cycle, independently from email',async()=>{
  const f=fixture();try{
    const sent=[],push=new PushService(f.e,{send:async(...args)=>sent.push(args)});
    push.configure({enabled:true,recovery:true,includeDeviceNames:true,publicOrigin:'https://humidity.example.test'},'Fixture');
    const subscribe=suffix=>{const key=crypto.createECDH('prime256v1');key.generateKeys();return push.subscribe({endpoint:'https://fcm.googleapis.com/fcm/send/humidity-fixture-'+suffix,keys:{p256dh:key.getPublicKey().toString('base64url'),auth:crypto.randomBytes(16).toString('base64url')}},'Fixture '+suffix,'Fixture').id;};
    const first=subscribe('one'),second=subscribe('two');f.enable();f.report(0,66);f.tick();f.tick(120000);await f.deliver();push.queue();await push.deliver();assert.equal(sent.length,2);
    for(const humidity of [80,64,70,64,80,64]){f.report(0,humidity);f.tick();f.tick(humidity>=65?120000:60000);await f.deliver();push.queue();await push.deliver();}
    assert.equal(f.messages.length,1);assert.equal(sent.length,2);assert.equal(f.incidents().length,1);
    assert.equal(f.s.one("SELECT count(*) n FROM push_outbox WHERE kind='recovery'").n,0);
    for(const id of [first,second])assert.equal(f.s.one("SELECT count(*) n FROM push_outbox WHERE subscription_id=? AND status='accepted'",id).n,1);
    f.e.processAllRestored('Fixture');f.report(0,80);f.tick();f.tick(120000);await f.deliver();push.queue();await push.deliver();assert.equal(f.messages.length,2);assert.equal(sent.length,4);
  }finally{f.close();}
});
