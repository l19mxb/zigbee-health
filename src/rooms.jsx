import React, {useEffect, useState} from 'react';
import {request} from './api.jsx';
import {Field, Icon, Modal} from './ui.jsx';

function RoomName({room, busy, error, onClose, onSave}) {
  const [name, setName] = useState(room?.name ?? '');
  return <Modal title={room ? `Rename ${room.name}` : 'New room'} onClose={busy ? () => {} : onClose}><form onSubmit={event => {event.preventDefault(); onSave(name.trim());}}>
    <Field label="Room name" autoFocus required maxLength={100} value={name} disabled={busy} onChange={event => setName(event.target.value)}/>
    <p className="muted small">{room ? 'The new name applies to the whole room. Its limits and humidity alert history stay with it.' : 'Create a room, then select the sensors that belong in it.'}</p>
    {error ? <p role="alert" className="error-text">{error}</p> : null}
    <div className="bms-dialog-actions"><button type="button" disabled={busy} onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>{busy ? 'Saving…' : room ? 'Save room name' : 'Create room'}</button></div>
  </form></Modal>;
}

export default function Rooms({onBack, initialDeviceId}) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [query, setQuery] = useState(''), [filter, setFilter] = useState(initialDeviceId ? 'unassigned' : 'all'), [selected, setSelected] = useState(() => new Set(initialDeviceId ? [initialDeviceId] : [])), [target, setTarget] = useState(''), [editing, setEditing] = useState(null);
  async function load() {setBusy(true); try {setData(await request('bms/rooms')); setError(''); setSelected(new Set());} catch (err) {setError(err.message);} finally {setBusy(false);}}
  useEffect(() => {let cancelled = false; const controller = new AbortController(); request('bms/rooms', undefined, controller.signal).then(next => {if (!cancelled) setData(next);}).catch(err => {if (!cancelled && err.name !== 'AbortError') setError(err.message);}); return () => {cancelled = true; controller.abort();};}, []);
  async function save(change) {
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await request('bms/rooms', {revision: data.revision, ...change}); setData(next); setEditing(null);
      if (change.action === 'move') {setSelected(new Set()); setNotice(`${change.deviceIds.length} sensor${change.deviceIds.length === 1 ? '' : 's'} ${change.roomId === null ? 'unassigned' : 'moved'}.`);}
      else if (change.action === 'create') {setTarget(next.rooms.find(room => !data.rooms.some(old => old.id === room.id))?.id ?? ''); setNotice('Room created. Select sensors and move them into it.');}
      else {setNotice(change.action === 'rename' ? 'Room name updated everywhere.' : 'Empty room removed.'); if (change.action === 'remove') {setFilter('all'); setTarget('');}}
    } catch (err) {setError(err.message);} finally {setBusy(false);}
  }
  if (!data) return <section className="panel bms-loading"><button onClick={onBack}>Back to monitoring</button><p role={error ? 'alert' : undefined}>{error || 'Opening room management…'}</p></section>;
  const roomById = new Map(data.rooms.map(room => [room.id, room]));
  const roomLabel = room => room.kind === 'floor' ? `${room.name} · ${room.floor}` : room.name;
  const visible = data.devices.filter(device => (filter === 'all' || filter === 'unassigned' ? filter === 'all' || !device.roomIds.length : device.roomIds.includes(filter)) && [device.name, device.network, ...device.roomIds.map(id => roomById.get(id)?.name)].join(' ').toLowerCase().includes(query.toLowerCase()));
  const allChecked = visible.length > 0 && visible.every(device => selected.has(device.id));
  const chosenRoom = roomById.get(filter);
  const toggle = id => setSelected(current => {const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next;});
  return <div className="bms-page rooms-page">
    <div className="panel rooms-heading"><div><button className="rooms-back" onClick={onBack} disabled={busy}>‹ Back to monitoring</button><h2>Manage rooms</h2><p>Rename once. Select several sensors and move them together.</p></div>{data.canEdit ? <button className="primary" disabled={busy} onClick={() => {setError(''); setEditing({create: true});}}>New room</button> : null}</div>
    {error && !editing ? <div role="alert" className="notice critical">{error} <button disabled={busy} onClick={load}>Reload rooms</button></div> : null}
    {notice ? <p className="bms-saved" role="status">{notice}</p> : null}
    <div className="rooms-layout"><section className="panel rooms-list" aria-label="Room list"><h3>Rooms <span className="muted">{data.rooms.length}</span></h3>
      <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>All sensors <b>{data.devices.length}</b></button>
      <button className={filter === 'unassigned' ? 'active' : ''} onClick={() => setFilter('unassigned')}>Unassigned <b>{data.devices.filter(device => !device.roomIds.length).length}</b></button>
      {data.rooms.map(room => <div className="rooms-list-row" key={room.id}><button className={filter === room.id ? 'active' : ''} onClick={() => setFilter(room.id)}><span>{room.name}{room.kind === 'floor' ? <small>{room.floor}</small> : null}</span><b>{room.deviceIds.length}</b></button>{data.canEdit ? <button className="rooms-rename" aria-label={`Rename ${roomLabel(room)}`} disabled={busy} onClick={() => {setError(''); setEditing(room);}}>Rename</button> : null}</div>)}
      {!data.rooms.length ? <p className="muted small">Create your first room to group its sensors.</p> : null}
    </section><section className="panel rooms-sensors" aria-label="Room sensors">
      <div className="rooms-sensors-heading"><div><h3>{chosenRoom ? roomLabel(chosenRoom) : filter === 'unassigned' ? 'Unassigned sensors' : 'All sensors'}</h3><p className="muted small">{visible.length} shown · {selected.size} selected</p></div>{data.canEdit && chosenRoom?.kind === 'room' && !chosenRoom.deviceIds.length ? <button disabled={busy} onClick={() => save({action: 'remove', roomId: chosenRoom.id})}>Remove empty room</button> : null}</div>
      <label className="search rooms-search"><Icon name="search"/><input aria-label="Search sensors" placeholder="Search sensors or rooms" value={query} onChange={event => setQuery(event.target.value)}/></label>
      {data.canEdit ? <div className="rooms-move"><Field label="Move selected sensors to"><select value={target} disabled={busy} onChange={event => setTarget(event.target.value)}><option value="">Choose a room…</option><option value="unassigned">No room (unassign)</option>{data.rooms.map(room => <option key={room.id} value={room.id}>{roomLabel(room)}</option>)}</select></Field><button className="primary" disabled={busy || !selected.size || !target || selected.size > 256} onClick={() => save({action: 'move', roomId: target === 'unassigned' ? null : target, deviceIds: [...selected]})}>{busy ? 'Saving…' : `Move ${selected.size || ''} sensor${selected.size === 1 ? '' : 's'}`}</button>{selected.size ? <button disabled={busy} onClick={() => setSelected(new Set())}>Clear selection</button> : null}</div> : null}
      <p className="small muted">Moving a sensor replaces its current room assignments. Device pins on the floor plan stay in place.</p>
      <div className="rooms-device-list">{data.canEdit && visible.length ? <label className="rooms-select-all"><input type="checkbox" aria-label="Select all shown sensors" checked={allChecked} disabled={busy} onChange={() => setSelected(current => {const next = new Set(current); for (const device of visible) {if (allChecked) next.delete(device.id); else next.add(device.id);} return next;})}/>Select all shown</label> : null}
        {visible.map(device => <label className="rooms-device" key={device.id}>{data.canEdit ? <input type="checkbox" aria-label={`Select ${device.name}`} checked={selected.has(device.id)} disabled={busy} onChange={() => toggle(device.id)}/> : null}<span><strong>{device.name}</strong><small>{device.network}</small></span><span className="rooms-device-room">{device.roomIds.map(id => roomById.get(id)).filter(Boolean).map(roomLabel).join(', ') || 'Unassigned'}</span></label>)}
        {!visible.length ? <p className="rooms-no-results muted">{query ? 'No sensors match your search.' : 'No sensors in this room yet. Select All sensors to move some here.'}</p> : null}
      </div>
    </section></div>
    {editing ? <RoomName key={editing.id ?? 'new'} room={editing.create ? null : editing} busy={busy} error={error} onClose={() => {setEditing(null); setError('');}} onSave={name => save({action: editing.create ? 'create' : 'rename', ...(editing.id ? {roomId: editing.id} : {}), name})}/> : null}
  </div>;
}
