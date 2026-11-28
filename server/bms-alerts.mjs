import {createHash} from 'node:crypto';

export const isBmsHumidity = category => /^bms_humidity:[a-f0-9]{24}$/.test(category ?? '');
export const humidityCategoryFor = id => 'bms_humidity:' + createHash('sha256').update(id).digest('hex').slice(0,24);
const runtimeKey = 'bmsHumidityRuntime';

/** Room humidity incidents use the existing health acknowledgement and delivery queues. */
export class BmsAlerts {
  constructor(bms) { this.bms=bms; this.e=bms.engine; this.s=bms.store; this.live=new Map(); this.candidates=new Map(); }
  pending(category) {
    return this.s.one('SELECT * FROM incidents WHERE category=? AND processed_at IS NULL ORDER BY opened_at DESC,id DESC LIMIT 1',category);
  }
  groups() {
    const state=this.bms.state(),previous=this.s.get(runtimeKey) ?? [];
    const groups=[...state.rooms,...state.unassigned];
    const existing=new Set(groups.map(room=>room.id));
    const assigned=new Set(state.rooms.flatMap(room=>room.deviceIds));
    // Keep an unassigned sensor's incident identity while it awaits a new report
    // after reconnect/restart. Saved measurements never establish a live value.
    for(const binding of previous){
      if(existing.has(binding.id))continue;
      const device=this.s.device(binding.anchorId);
      if(!binding.unassigned||!device||device.disabled||device.retiredAt||device.room?.trim()||assigned.has(device.id))continue;
      groups.push({id:binding.id,name:device.name,unassigned:true,deviceIds:[device.id],metrics:[]});
    }
    return groups;
  }
  closeBinding(binding,reason) {
    this.candidates.delete(binding.category);
    const incident=this.e.active(binding.anchorId,binding.category);
    if(incident){this.s.run('UPDATE incidents SET restored_at=?,resolution=? WHERE id=?',this.e.now(),reason,incident.id);this.s.event('bms_monitoring_changed',reason,{deviceId:binding.anchorId,networkId:incident.network_id,incidentId:incident.id,at:this.e.now()});}
    this.s.run('DELETE FROM conditions WHERE scope=? AND category=?',binding.anchorId,binding.category);
  }
  tick() {
    const policy=this.bms.humidityPolicy();
    if(!policy.enabled){this.live.clear();return;}
    const now=this.e.now(),previous=this.s.get(runtimeKey) ?? [],byId=new Map(previous.map(binding=>[binding.id,binding]));
    const next=[],live=new Map();
    for(const group of this.groups()){
      const humidity=group.metrics.find(metric=>metric.key==='humidity');
      const prior=byId.get(group.id);
      const ids=new Set(group.deviceIds);
      const anchorId=prior&&ids.has(prior.anchorId)?prior.anchorId:humidity?.sources.map(source=>source.deviceId).sort()[0];
      if(!anchorId)continue;
      const anchor=this.s.device(anchorId);if(!anchor||anchor.disabled||anchor.retiredAt)continue;
      const category=humidityCategoryFor(group.id);
      if(prior&&prior.anchorId!==anchorId)this.closeBinding(prior,'Room humidity sensor assignment changed');
      const binding={id:group.id,anchorId,category,unassigned:group.unassigned===true};
      const value=humidity?.high??null;
      const level=value===null?null:value>policy.alert?2:value>=policy.warning?1:0;
      live.set(category,{id:group.id,room:group.name,value,level,anchorId});
      if(level===null){this.candidates.delete(category);next.push(binding);continue;}
      let candidate=this.candidates.get(category);
      if(!candidate||candidate.level!==level){candidate={level,since:now};this.candidates.set(category,candidate);}
      // An unprocessed room incident is the latch, including after recovery or restart.
      // Severity may increase, but acknowledgement and notification generation never reset.
      const pending=this.pending(category);
      const active=pending&&pending.restored_at===null;
      const delay=level>0?this.e.thresholds().faultDelaySec:this.e.thresholds().recoveryDelaySec;
      const changed=!pending?level>0:!pending.resolution&&(level===0?active:!active||level===2&&pending.priority!=='critical');
      if(changed&&now-candidate.since>=delay*1000){
        const description=group.name+': humidity '+value+'% RH · '+(level===2?'Alert above '+policy.alert+'%':level===1?'Warning at '+policy.warning+'%':'below '+policy.warning+'%');
        if(!pending)this.e.condition({scope:anchorId,deviceId:anchorId,networkId:anchor.networkId,category,value:true,priority:level===2?'critical':'warning',description,thresholds:{...this.e.thresholds(),faultDelaySec:0}});
        else this.s.transaction(()=>{
          const priority=level===2?'critical':pending.priority;
          this.s.run('UPDATE incidents SET priority=?,description=?,restored_at=? WHERE id=?',priority,description,level===0?now:null,pending.id);
          this.s.run('INSERT INTO conditions VALUES(?,?,?,?,?) ON CONFLICT(scope,category) DO UPDATE SET since=excluded.since,recover_since=excluded.recover_since,last_known=excluded.last_known',pending.device_id,category,level>0?candidate.since:null,level===0?candidate.since:null,level>0?1:0);
          this.s.event(level===0?'alarm_restored':active?'bms_humidity_escalated':'bms_humidity_reactivated',description,{deviceId:pending.device_id,networkId:pending.network_id,incidentId:pending.id,at:now});
        });
      }
      next.push(binding);
    }
    for(const old of previous)if(!next.some(binding=>binding.id===old.id))this.closeBinding(old,'Room humidity monitoring assignment removed');
    this.live=live;
    const canonical = bindings => JSON.stringify([...bindings].sort((a,b)=>a.id.localeCompare(b.id)));
    if(canonical(previous)!==canonical(next))this.s.set(runtimeKey,next);
  }
  reading(incident) {
    if(!this.bms.humidityPolicy().enabled)return null;
    const live=this.live.get(incident.category);
    if(!live||live.value===null)return null;
    const state=this.bms.state(),group=[...state.rooms,...state.unassigned].find(room=>room.id===live.id);
    const value=group?.metrics.find(metric=>metric.key==='humidity')?.high;
    return value??null;
  }
  canNotify(incident,{kind='alarm',channel,subscriptionId=null}={}) {
    if(kind!=='alarm'||incident.processed_at!=null||incident.restored_at!=null||incident.resolution||this.pending(incident.category)?.id!==incident.id)return false;
    const value=this.reading(incident);
    if(value===null||value<this.bms.humidityPolicy().warning)return false;
    // Existing generations from before latching was installed cannot replay either.
    // Suppressed/uncertain attempts also remain final for this unprocessed cycle.
    if(channel==='email'&&this.s.one("SELECT o.id FROM outbox o JOIN incidents i ON i.id=o.incident_id WHERE i.category=? AND i.processed_at IS NULL AND o.kind='alarm' AND o.status<>'queued' LIMIT 1",incident.category))return false;
    if(channel==='push'&&subscriptionId&&this.s.one("SELECT o.id FROM push_outbox o JOIN incidents i ON i.id=o.incident_id WHERE i.category=? AND i.processed_at IS NULL AND o.subscription_id=? AND o.kind='alarm' AND o.status<>'queued' LIMIT 1",incident.category,subscriptionId))return false;
    return true;
  }
  disable() {
    const bindings=this.s.get(runtimeKey)??[];
    for(const binding of bindings)this.closeBinding(binding,'Room humidity monitoring disabled');
    this.live.clear();this.candidates.clear();
  }
}
