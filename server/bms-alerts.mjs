import {createHash} from 'node:crypto';

export const isBmsHumidity = category => /^bms_humidity:[a-f0-9]{24}$/.test(category ?? '');
const categoryFor = id => 'bms_humidity:' + createHash('sha256').update(id).digest('hex').slice(0,24);
const runtimeKey = 'bmsHumidityRuntime';

/** Room humidity incidents use the existing health acknowledgement and delivery queues. */
export class BmsAlerts {
  constructor(bms) { this.bms=bms; this.e=bms.engine; this.s=bms.store; this.startedAt=this.e.now(); this.live=new Map(); this.unavailable=new Set(); }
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
      const category=categoryFor(group.id);
      if(prior&&prior.anchorId!==anchorId)this.closeBinding(prior,'Room humidity sensor assignment changed');
      const binding={id:group.id,anchorId,category,unassigned:group.unassigned===true,candidate:prior?.candidate??null,since:prior?.since??null};
      const value=humidity?.high??null;
      const level=value===null?null:value>policy.alert?2:value>=policy.warning?1:0;
      live.set(category,{id:group.id,room:group.name,value,level,anchorId});
      if(level===null){this.unavailable.add(category);next.push(binding);continue;}
      if(binding.candidate!==level||binding.since===null||binding.since<this.startedAt||this.unavailable.has(category)){binding.candidate=level;binding.since=now;}
      this.unavailable.delete(category);
      const active=this.e.active(anchorId,category),current=active?(active.priority==='critical'?2:1):0;
      const delay=level>current?this.e.thresholds().faultDelaySec:this.e.thresholds().recoveryDelaySec;
      if(level!==current&&now-binding.since>=delay*1000){
        const description=group.name+': humidity '+value+'% RH · '+(level===2?'Alert above '+policy.alert+'%':level===1?'Warning at '+policy.warning+'%':'below '+policy.warning+'%');
        if(!active&&level>0)this.e.condition({scope:anchorId,deviceId:anchorId,networkId:anchor.networkId,category,value:true,priority:level===2?'critical':'warning',description,thresholds:{...this.e.thresholds(),faultDelaySec:0}});
        else if(active&&level===0){this.s.run('UPDATE incidents SET description=? WHERE id=?',description,active.id);this.e.condition({scope:anchorId,deviceId:anchorId,networkId:active.network_id,category,value:false,description,thresholds:{...this.e.thresholds(),recoveryDelaySec:0}});}
        else if(active){
          const escalation=level>current;
          this.s.run('UPDATE incidents SET priority=?,description=?,rearm=rearm+?,ack_at=CASE WHEN ? THEN NULL ELSE ack_at END,ack_by=CASE WHEN ? THEN NULL ELSE ack_by END WHERE id=?',level===2?'critical':'warning',description,escalation?1:0,escalation?1:0,escalation?1:0,active.id);
          this.s.event(escalation?'bms_humidity_escalated':'bms_humidity_warning',description,{deviceId:anchorId,networkId:active.network_id,incidentId:active.id,at:now});
        }
      }
      next.push(binding);
    }
    for(const old of previous)if(!next.some(binding=>binding.id===old.id))this.closeBinding(old,'Room humidity monitoring assignment removed');
    this.live=live;
    if(JSON.stringify(previous)!==JSON.stringify(next))this.s.set(runtimeKey,next);
  }
  canNotify(incident) {
    if(!this.bms.humidityPolicy().enabled)return false;
    const live=this.live.get(incident.category);
    if(!live||live.value===null||live.anchorId!==incident.device_id)return false;
    const state=this.bms.state(),group=[...state.rooms,...state.unassigned].find(room=>room.id===live.id);
    const value=group?.metrics.find(metric=>metric.key==='humidity')?.high;
    if(value===null||value===undefined)return false;
    const policy=this.bms.humidityPolicy(),level=value>policy.alert?2:value>=policy.warning?1:0;
    return incident.restored_at!=null?level===0:level===(incident.priority==='critical'?2:1);
  }
  disable() {
    const bindings=this.s.get(runtimeKey)??[];
    for(const binding of bindings)this.closeBinding(binding,'Room humidity monitoring disabled');
    if(bindings.length)this.s.set(runtimeKey,bindings.map(binding=>({...binding,candidate:null,since:null})));
    this.live.clear();
  }
}
