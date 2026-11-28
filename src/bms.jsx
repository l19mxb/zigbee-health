import React, {useEffect, useState} from 'react';
import {request} from './api.jsx';
import {Badge, Field, Icon, Modal, date} from './ui.jsx';
import './bms.css';

const number = new Intl.NumberFormat(undefined, {maximumFractionDigits: 1});
const labels = {normal: 'Within limits', low: 'Below limit', high: 'Above limit', outside: 'Outside limits', warning:'Warning',alert:'Alert',unavailable: 'Unavailable', unconfigured: 'Limits not set', reading: 'Live reading'};
const tone = status => status==='alert'?'critical':['low', 'high', 'outside','warning'].includes(status) ? 'warning' : status === 'normal' ? 'healthy' : 'neutral';
const limitText = metric => {
  if(metric.key==='humidity'&&metric.humidityPolicy?.enabled)return `Warning ≥ ${number.format(metric.humidityPolicy.warning)}% · Alert > ${number.format(metric.humidityPolicy.alert)}%`;
  const {low, high} = metric.thresholds;
  return low === null && high === null ? 'No limits set' : low === null ? `≤ ${number.format(high)} ${metric.unit}` : high === null ? `≥ ${number.format(low)} ${metric.unit}` : `${number.format(low)}–${number.format(high)} ${metric.unit}`;
};

function HumidityPolicy({data,onSaved,onEditing}) {
  const [draft,setDraft]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const policy=draft??data.humidityPolicy;
  const edit=change=>{setDraft({...policy,...change});onEditing(true);setError('');};
  return <section className="panel bms-policy" aria-label="All-room humidity alerts"><div><h2>Humidity warnings & alerts</h2><p>Applies to every room and humidity sensor, including sensors waiting for a room assignment.</p></div>
    {data.canEdit?<form onSubmit={async event=>{event.preventDefault();setBusy(true);setError('');try{const next=await request('bms/humidity-policy',{revision:data.revision,enabled:policy.enabled,warning:Number(policy.warning),alert:Number(policy.alert)});onSaved(next);setDraft(null);onEditing(false);}catch(err){setError(err.message);}finally{setBusy(false);}}}>
      <label className="checkbox-field"><input type="checkbox" checked={policy.enabled} disabled={busy} onChange={event=>edit({enabled:event.target.checked})}/>Enable all-room humidity alerts</label>
      <div className="bms-policy-fields"><Field label="Humidity warning threshold" type="number" min={0} max={100} step="0.1" required value={policy.warning} disabled={busy} unit="% RH" onChange={event=>edit({warning:event.target.value})}/><Field label="Humidity alert threshold" type="number" min={0} max={100} step="0.1" required value={policy.alert} disabled={busy} unit="% RH" onChange={event=>edit({alert:event.target.value})}/><button className="primary" disabled={!draft||busy}>{busy?'Saving…':'Save humidity alerts'}</button>{draft?<button type="button" disabled={busy} onClick={()=>{setDraft(null);onEditing(false);setError('');}}>Cancel</button>:null}</div>
      {error?<p className="error-text" role="alert">{error}</p>:null}
    </form>:<p><strong>{policy.enabled?'Enabled':'Disabled'}</strong> · Warning at {policy.warning}% RH · Alert above {policy.alert}% RH</p>}
    <p className="small muted">Warning starts at the warning threshold; Alert starts above the alert threshold. Notifications use the existing health delivery settings. A change must persist for {data.humidityPolicy.faultDelaySec} seconds; recovery takes {data.humidityPolicy.recoveryDelaySec} seconds. Repeated readings do not send repeated messages.</p>
  </section>;
}

function ThresholdEditor({room, revision, onClose, onSaved}) {
  const [values, setValues] = useState(() => Object.fromEntries(room.metrics.slice(0, 2).map(metric => [metric.key, {low: metric.thresholds.low ?? '', high: metric.thresholds.high ?? ''}])));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function submit(event) {
    event.preventDefault();
    const thresholds = Object.fromEntries(Object.entries(values).map(([key, range]) => [key, Object.fromEntries(Object.entries(range).map(([bound, value]) => [bound, value === '' ? null : Number(value)]))]));
    for (const range of Object.values(thresholds)) if (range.low !== null && range.high !== null && range.low >= range.high) {setError('Each low limit must be below its high limit.'); return;}
    setBusy(true); setError('');
    try { const state = await request('bms/thresholds', {roomId: room.id, revision, thresholds}); onSaved(state); }
    catch (err) {setError(err.message);}
    finally {setBusy(false);}
  }
  return <Modal title={`Room limits · ${room.name}`} onClose={busy ? () => {} : onClose}>
    <form onSubmit={submit} className="bms-limit-form">
      <p className="muted">Set the range you want to monitor for this room. Leave a limit blank to turn that limit off.</p>
      {room.metrics.slice(0, 2).map(metric => <fieldset key={metric.key}><legend>{metric.label} <span className="muted">({metric.unit})</span></legend><div className="bms-limit-fields">
        {['low', 'high'].map(bound => <Field key={bound} label={`${metric.label} ${bound} limit`} type="number" step="0.1" min={metric.key === 'humidity' ? 0 : -100} max={metric.key === 'humidity' ? 100 : 150} placeholder="Off" value={values[metric.key][bound]} disabled={busy} onChange={event => setValues(current => ({...current, [metric.key]: {...current[metric.key], [bound]: event.target.value}}))}/>)}
      </div></fieldset>)}
      <p className="small muted">Limits update the BMS status display. Light levels are shown in lux.</p>
      {error ? <p role="alert" className="error-text">{error}</p> : null}
      <div className="bms-dialog-actions"><button type="button" onClick={onClose} disabled={busy}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save room limits'}</button></div>
    </form>
  </Modal>;
}

function Metric({metric, unavailable}) {
  const status = unavailable ? 'unavailable' : metric.status;
  const value = status === 'unavailable' ? '—' : metric.low === metric.high ? number.format(metric.low) : `${number.format(metric.low)}–${number.format(metric.high)}`;
  return <div className={'bms-metric bms-' + status}>
    <div className="bms-metric-title">{metric.label}<Badge tone={tone(status)}>{labels[status]}</Badge></div>
    <div className="bms-value">{value}<span>{metric.unit}</span></div>
    {metric.key !== 'illuminance' ? <p className="bms-range">Limits: {limitText(metric)}</p> : <p className="bms-range">{status === 'unavailable' ? 'No fresh light reading' : `${metric.sources.length} light sensor${metric.sources.length === 1 ? '' : 's'} reporting`}</p>}
  </div>;
}

function RoomAssignment({room, names, onClose, onSaved}) {
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <Modal title={`Assign room · ${room.name}`} onClose={busy ? () => {} : onClose}><form onSubmit={async event => {
    event.preventDefault(); setBusy(true); setError('');
    try {await request('device', {id: room.deviceIds[0], room: name.trim()}); onSaved();} catch (err) {setError(err.message);} finally {setBusy(false);}
  }}><p className="muted">Save a room for this sensor in Device management. Sensors with the same room name appear together in BMS.</p><Field label="Room name" required maxLength={100} list="bms-room-names" value={name} disabled={busy} onChange={event => setName(event.target.value)}/><datalist id="bms-room-names">{names.map(value => <option key={value} value={value}/>)}</datalist>{error ? <p role="alert" className="error-text">{error}</p> : null}<div className="bms-dialog-actions"><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save room assignment'}</button></div></form></Modal>;
}

export default function Bms({onFloorPlan, canManageDevices}) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [query, setQuery] = useState(''), [filter, setFilter] = useState('all'), [editing, setEditing] = useState(null), [saved, setSaved] = useState(false),[policyEditing,setPolicyEditing]=useState(false);
  const isEditing = editing !== null||policyEditing;
  useEffect(() => {
    if (isEditing) return;
    let cancelled = false, active;
    const refresh = async () => {
      active?.abort(); active = new AbortController();
      try {const next = await request('bms', undefined, active.signal); if (!cancelled) {setData(next); setError('');}}
      catch (err) {if (!cancelled && err.name !== 'AbortError') setError(err.message);}
    };
    void refresh(); const timer = setInterval(refresh, 5000);
    return () => {cancelled = true; clearInterval(timer); active?.abort();};
  }, [isEditing]);
  if (!data) return <div className="panel bms-loading">{error ? <p role="alert">{error}</p> : <p>Opening room monitoring…</p>}</div>;
  const attention = room => room.metrics.some(metric => ['low', 'high', 'outside','warning','alert'].includes(metric.status));
  const allRooms = [...data.rooms, ...(data.unassigned ?? [])];
  const rooms = allRooms.filter(room => [room.name, room.floor, ...room.sources.map(source => source.name)].join(' ').toLowerCase().includes(query.toLowerCase()) && (filter === 'all' || !error && attention(room)));
  return <div className="bms-page">
    {error ? <div className="notice critical" role="alert">Live BMS readings unavailable. {error}</div> : null}
    <div className="panel bms-overview"><div><span className="bms-eyebrow">ROOM ENVIRONMENT</span><h2>Temperature, humidity & light</h2><p>Room limits at a glance. Readings update every five seconds.</p></div><div className="bms-totals"><span><strong>{data.rooms.length}</strong> {data.rooms.length===1?'room':'rooms'}</span><span><strong>{error ? '—' : allRooms.filter(attention).length}</strong> outside limits</span></div></div>
    <HumidityPolicy data={data} onEditing={setPolicyEditing} onSaved={next=>{setData(next);setSaved('Humidity alerts saved.');}}/>
    <div className="bms-toolbar"><label className="search"><Icon name="search"/><input aria-label="Search BMS rooms" placeholder="Search rooms or sensors" value={query} onChange={event => setQuery(event.target.value)}/></label><select aria-label="Filter BMS rooms" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">All rooms</option><option value="attention">Outside limits</option></select><button onClick={onFloorPlan}><Icon name="map"/>Room assignments</button></div>
    <p className="bms-help muted">Rooms use Floor Plan assignments or the room saved in Device management. Multiple readings show a minimum–maximum range; each sensor is checked against the limits.</p>
    {saved ? <p role="status" className="bms-saved">{saved}</p> : null}
    {!allRooms.length ? <div className="panel bms-empty"><Icon name="map" size={32}/><h2>Add your rooms</h2><p>Assign sensors to rooms in Floor Plan, or give devices a room in Device management.</p><button className="primary" onClick={onFloorPlan}>Open Floor Plan</button></div> : !rooms.length ? <div className="panel bms-empty"><p>No rooms match this filter.</p></div> : <div className="bms-rooms">{rooms.map(room => <section className="panel bms-room" key={room.id} aria-label={`${room.name} environment`}>
      <header className="bms-room-heading"><div><span className="bms-eyebrow">{room.floor}</span><h2>{room.name}</h2></div>{room.unassigned ? canManageDevices ? <button aria-label={`Assign room for ${room.name}`} onClick={() => {setEditing(room); setSaved(false);}}>Assign room</button> : null : data.canEdit ? <button aria-label={`Edit limits for ${room.name}`} onClick={() => {setEditing(room); setSaved(false);}}><Icon name="settings" size={16}/>Edit limits</button> : null}</header>
      {room.unassigned ? <p className="bms-unassigned muted">Assign this sensor to a room to configure its temperature and humidity limits.</p> : null}
      <div className="bms-metrics">{room.metrics.map(metric => <Metric key={metric.key} metric={metric} unavailable={!!error}/>)}</div>
      <details className="bms-sources"><summary>{room.deviceIds.length} {room.unassigned ? 'sensor' : 'assigned device'}{room.deviceIds.length === 1 ? '' : 's'} · Sensor readings</summary><div>{room.metrics.flatMap(metric => error ? [] : metric.sources.map(source => <p key={`${metric.key}:${source.deviceId}`}><span><strong>{source.deviceName}</strong><small>{source.network} · {metric.label} · {date(source.at, true)}</small></span><b>{number.format(source.value)} {metric.unit}</b></p>))}{!room.metrics.some(metric => metric.sources.length) || error ? <p className="muted">Waiting for fresh environment readings from this room.</p> : null}<p className="small muted">Only fresh readings from online devices are shown. A sensor may report temperature, humidity and light at different times.</p></div></details>
    </section>)}</div>}
    {editing ? editing.unassigned ? <RoomAssignment room={editing} names={[...new Set(data.rooms.filter(room => room.floor === 'Device rooms').map(room => room.name))]} onClose={() => setEditing(null)} onSaved={() => {setEditing(null);}}/> : <ThresholdEditor room={editing} revision={data.revision} onClose={() => setEditing(null)} onSaved={next => {setData(next); setError(''); setEditing(null); setSaved('Room limits saved.');}}/> : null}
  </div>;
}
