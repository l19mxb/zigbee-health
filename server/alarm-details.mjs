import {isBmsHumidity, humidityCategoryFor} from './bms-alerts.mjs';

const variables={battery:'Battery',signal:'Link quality',offline:'Availability',stale:'Time since last report',flapping:'Offline episodes',missing:'Bridge inventory',broker:'Broker connection',bridge:'Bridge state',subscription:'Topic subscription'};
const unavailable=(variable,text='Awaiting a fresh reading',status='unavailable')=>({variable,value:null,unit:null,status,statusLabel:status==='retired'?'Retired':status==='disabled'?'Monitoring off':status==='changed'?'Monitoring changed':'Unavailable',text,at:null});
const observed=(variable,value,unit,status,statusLabel,at=null,text=null)=>({variable,value,unit,status,statusLabel,at,text});

function trigger(incident,event) {
  const variable=isBmsHumidity(incident.category)?'Humidity':variables[incident.category]??'Condition';
  if(!event)return {variable,recorded:false,value:null,unit:null,text:'Not recorded',at:incident.opened_at};
  let value=null,unit=null,text=event.message;
  const humidity=isBmsHumidity(incident.category)&&event.message.match(/: humidity (\d+(?:\.\d+)?)% RH · (Alert above|Warning at) (\d+(?:\.\d+)?)%$/u);
  const numeric=incident.category==='battery'?event.message.match(/: battery (\d+(?:\.\d+)?)%$/u):incident.category==='signal'?event.message.match(/: link quality (\d+(?:\.\d+)?) LQI$/u):null;
  if(humidity){value=Number(humidity[1]);unit='% RH';text=humidity[2]+' '+humidity[3]+'%';}
  else if(numeric){value=Number(numeric[1]);unit=incident.category==='battery'?'%':'LQI';text=null;}
  return {variable,recorded:true,value,unit,text,at:event.at};
}

function freshProperty(engine,device,network,property,min,max) {
  const epoch=network.connectedAt??0,record=engine.bms?.plan?.security?.readings?.get(device.id),reading=record?.values.get(property);
  const limits=engine.thresholds(device),timeout=device.power==='battery'?limits.batteryTimeoutMin:limits.mainsTimeoutMin;
  return record?.epoch===epoch&&reading?.at>=Math.max(epoch,engine.now()-timeout*60000)&&Number.isFinite(reading.value)&&reading.value>=min&&reading.value<=max?reading:null;
}

function current(engine,incident,device,network,humidityGroups) {
  const category=incident.category,variable=isBmsHumidity(category)?'Humidity':variables[category]??'Condition';
  if(isBmsHumidity(category)) {
    const group=humidityGroups.get(category),policy=engine.bms?.humidityPolicy();
    if(!group)return unavailable(variable,incident.resolution??'No current room assignment','changed');
    const metric=group.metrics.find(metric=>metric.key==='humidity');
    if(!policy?.enabled)return unavailable(variable,'Humidity policy is disabled','disabled');
    if(metric.high===null)return unavailable(variable);
    const sample=metric.sources.filter(source=>source.value===metric.high).sort((a,b)=>b.at-a.at)[0];
    const status=metric.high>policy.alert?'alert':metric.high>=policy.warning?'warning':'normal';
    return {...observed(variable,metric.high,'% RH',status,status==='alert'?'Alert':status==='warning'?'Warning':'Normal',sample?.at??null),source:sample?.deviceName??null};
  }
  if(!network)return unavailable(variable,'Network is unavailable');
  if(!network.enabled)return unavailable(variable,'Network monitoring is disabled','disabled');
  if(device?.retiredAt)return unavailable(variable,'Device is retired','retired');
  if(device?.disabled)return unavailable(variable,'Device monitoring is excluded','disabled');
  if(category==='broker')return observed(variable,null,null,network.connected?'normal':'alert',network.connected?'Connected':'Disconnected',network.connected?network.connectedAt:network.attemptAt);
  if(!network.connected)return unavailable(variable,'Broker is disconnected');
  if(category==='subscription')return observed(variable,null,null,network.subscriptionStatus==='ready'?'normal':network.subscriptionStatus==='denied'?'alert':'unavailable',network.subscriptionStatus==='ready'?'Subscribed':network.subscriptionStatus==='denied'?'Rejected':'Pending');
  if(category==='bridge')return observed(variable,null,null,network.bridgeState==='online'?'normal':network.bridgeState==='offline'?'alert':'unavailable',network.bridgeState==='online'?'Online':network.bridgeState==='offline'?'Offline':'Unknown',network.bridgeAt??null);
  if(engine.sourceStatus(network)!=='online')return unavailable(variable,'Bridge is unavailable');
  if(!device)return unavailable(variable,'Device is unavailable');
  const limits=engine.thresholds(device),epoch=network.connectedAt??0;
  if(category==='missing')return observed(variable,null,null,device.inventoryPresent===true?'normal':device.inventoryPresent===false?'alert':'unavailable',device.inventoryPresent===true?'Present':device.inventoryPresent===false?'Missing':'Unknown',network.inventoryAt??null);
  if(category==='offline') {
    if(Number.isFinite(device.availabilityAt)&&device.availabilityAt>=epoch&&!device.availabilityRetained&&['online','offline'].includes(device.availability))return observed(variable,null,null,device.availability==='online'?'normal':'alert',device.availability==='online'?'Online':'Offline',device.availabilityAt);
    const timeout=(device.power==='battery'?limits.batteryTimeoutMin:limits.mainsTimeoutMin)*60000;
    return device.lastLiveAt!=null&&device.lastLiveAt>=epoch&&device.lastLiveAt>=engine.now()-timeout?observed(variable,null,null,'normal','Reporting live',device.lastLiveAt):unavailable(variable,'Awaiting live availability');
  }
  if(device.availability==='offline'||device.inventoryPresent===false)return unavailable(variable,device.availability==='offline'?'Device is offline':'Device is missing from inventory');
  if(category==='battery'||category==='signal') {
    const reading=freshProperty(engine,device,network,category==='battery'?'battery':'linkquality',0,category==='battery'?100:255);
    if(!reading)return unavailable(variable);
    const alarm=category==='battery'?reading.value<=limits.lowBattery:reading.value<limits.weakSignal;
    const recovering=!incident.restored_at&&(category==='battery'?reading.value<limits.batteryRecovery:reading.value<limits.signalRecovery);
    return observed(variable,reading.value,category==='battery'?'%':'LQI',alarm?'warning':recovering?'warning':'normal',alarm?'Below limit':recovering?'Below recovery level':'Normal',reading.at);
  }
  if(category==='stale') {
    if(!device.lastLiveAt||device.lastLiveAt<epoch)return unavailable(variable,'Awaiting the first report after connection');
    const age=Math.max(0,(engine.now()-device.lastLiveAt)/60000),limit=device.power==='battery'?limits.batteryTimeoutMin:limits.mainsTimeoutMin;
    return observed(variable,age,'min',age>limit?'warning':'normal',age>limit?'Overdue':'Reporting',device.lastLiveAt);
  }
  if(category==='flapping') {
    const count=engine.s.one("SELECT count(*) n FROM incidents WHERE device_id=? AND category='offline' AND opened_at>=?",device.id,Math.max(engine.now()-limits.dropoutWindowHours*3600000,device.monitoringSince??0)).n;
    return observed(variable,count,'in '+limits.dropoutWindowHours+'h',count>=limits.dropoutCount?'warning':'normal',count>=limits.dropoutCount?'Repeated dropouts':'Normal',engine.now());
  }
  return unavailable(variable);
}

/** Read-only projection: immutable raise events beside current, freshness-checked observations. */
export function alarmDetails(engine,incidents,devices,networks) {
  const originals=new Map();
  if(incidents.length)for(const event of engine.s.all("SELECT e.incident_id,e.message,e.at FROM events e JOIN incidents i ON i.id=e.incident_id WHERE e.type='alarm_raised' AND i.processed_at IS NULL ORDER BY e.at,e.id"))if(!originals.has(event.incident_id))originals.set(event.incident_id,event);
  const state=incidents.some(incident=>isBmsHumidity(incident.category))?engine.bms?.state():null;
  const humidityGroups=new Map([...(state?.rooms??[]),...(state?.unassigned??[])].map(room=>[humidityCategoryFor(room.id),room]));
  return new Map(incidents.map(incident=>[incident.id,{trigger:trigger(incident,originals.get(incident.id)),current:current(engine,incident,devices.get(incident.device_id),networks.get(incident.network_id),humidityGroups)}]));
}
