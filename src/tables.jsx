import React,{useEffect,useMemo,useState} from 'react';
import {Badge,Battery,Empty,Icon,Pagination,Signal,date,duration,titleCase} from './ui.jsx';

export function useTable(rows,initial='name'){
  const [sort,setSort]=useState(initial),[asc,setAsc]=useState(true),[page,setPage]=useState(1),[size,setSize]=useState(10),[search,setSearch]=useState('');
  const filtered=useMemo(()=>rows.filter(x=>JSON.stringify([x.name,x.networkLabel,x.issues]).toLowerCase().includes(search.toLowerCase())).toSorted((a,b)=>{const av=a[sort],bv=b[sort];if(av===null||av===undefined)return bv===null||bv===undefined?0:1;if(bv===null||bv===undefined)return -1;return (typeof av==='number'&&typeof bv==='number'?av-bv:String(av).localeCompare(String(bv)))*(asc?1:-1);}),[rows,search,sort,asc]);
  useEffect(()=>setPage(1),[search,sort,asc]);useEffect(()=>{if(page>Math.max(1,Math.ceil(filtered.length/size)))setPage(1);},[filtered.length,size,page]);
  const toggle=key=>{setSort(key);setAsc(sort===key?!asc:true);};
  return {rows:filtered.slice((page-1)*size,page*size),filtered,page,setPage,size,setSize,search,setSearch,sort,asc,toggle};
}
export function SortHead({children,column,table}){return <th aria-sort={table.sort===column?(table.asc?'ascending':'descending'):'none'}><button onClick={()=>table.toggle(column)}>{children}<Icon name="sort" size={13}/></button></th>;}
export function DeviceTable({title,rows,healthy=false,onMenu,onReport,now,canReport=true,canMenu=true}){
  const table=useTable(rows),p=table;
  return <section className={'panel device-panel '+(healthy?'healthy-panel':'')} aria-label={title}><header className="panel-heading"><h2>{title} <span className="count">{rows.length}</span></h2><div className="table-tools"><label className="search compact"><Icon name="search"/><input aria-label={'Search '+title.toLowerCase()} placeholder="Search devices…" value={p.search} onChange={e=>p.setSearch(e.target.value)}/></label><select aria-label={'Sort '+title.toLowerCase()} value={p.sort} onChange={e=>{p.setSort?.(e.target.value);p.toggle(e.target.value);}}><option value="name">Sort: Device</option><option value="networkLabel">Sort: Network</option><option value="lastLiveAt">Sort: Last heard</option><option value="battery">Sort: Battery</option><option value="lqi">Sort: Signal</option></select></div></header>
    {p.filtered.length?<div className="table-scroll device-scroll"><table><thead><tr><SortHead column="name" table={p}>Device</SortHead><SortHead column="networkLabel" table={p}>Network</SortHead><SortHead column="status" table={p}>Health / issues</SortHead><SortHead column="lastLiveAt" table={p}>Last heard</SortHead><SortHead column="battery" table={p}>Battery</SortHead><SortHead column="lqi" table={p}>Signal</SortHead><th><span className="sr-only">Actions</span></th></tr></thead><tbody>{p.rows.map(d=><tr key={d.id} onContextMenu={e=>{e.preventDefault();onMenu({type:'device',row:d,x:e.clientX,y:e.clientY});}}><td><button className="device-name" disabled={!canReport} onClick={()=>onReport(d.id)}><Icon name="device" size={18}/><span>{d.name}</span></button><small className="row-subtitle">{d.room||d.model}</small></td><td>{d.networkLabel}</td><td><div className="badges">{d.status==='healthy'?<Badge tone="healthy"><i className="status-dot"/>Healthy</Badge>:d.status==='unknown'?<Badge tone="neutral">{d.sourceStatus==='online'?'Awaiting live report':'Source unavailable'}</Badge>:d.status==='excluded'?<Badge>Excluded</Badge>:d.issues.length?d.issues.map(i=><Badge key={i.category} tone={i.priority==='critical'?'critical':'warning'}>{i.label}{i.shunted?' · Shunted':''}</Badge>):<Badge tone="critical">Offline</Badge>}</div></td><td><span title={date(d.lastLiveAt,true)}>{d.lastLiveAt?duration(now-d.lastLiveAt)+' ago':'Never heard live'}</span></td><td><Battery value={d.battery}/></td><td><Signal value={d.lqi}/></td><td><button className="icon-button" disabled={!canMenu} aria-label={'Actions for '+d.name} onClick={e=>{const r=e.currentTarget.getBoundingClientRect();onMenu({type:'device',row:d,x:r.right,y:r.bottom});}}><Icon name="dots"/></button></td></tr>)}</tbody></table></div>:<Empty>{p.search?'No devices match this search.':healthy?'Healthy devices appear here after live reports arrive.':'No devices currently need attention.'}</Empty>}
    <Pagination total={p.filtered.length} {...p}/>
  </section>;
}


const alarmNumber=new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
const alarmValue=reading=>Number.isFinite(reading?.value)?alarmNumber.format(reading.value)+(reading.unit?(reading.unit.startsWith('%')?'':' ')+reading.unit:''):null;
function AlarmReadings({trigger,current}) {
  if(!trigger||!current)return null;
  const raised=alarmValue(trigger),now=alarmValue(current);
  const currentTone=current.status==='normal'?'healthy':current.status==='alert'?'critical':current.status==='warning'?'warning':'neutral';
  return <div className="alarm-readings">
    <div className="alarm-trigger" aria-label="At trigger"><span>At trigger</span><strong title={date(trigger.at,true)}>{raised??trigger.text??'Not recorded'}</strong>{raised&&trigger.text?<small>{trigger.text}</small>:null}</div>
    <div className="alarm-current" aria-label="Current reading"><span>Now</span>{now?<strong>{now}</strong>:null}<Badge tone={currentTone}>{current.statusLabel}</Badge>{current.text?<small>{current.text}</small>:null}{current.at?<small title={current.source??''}>Report {date(current.at,true)}</small>:null}</div>
  </div>;
}

export function AlarmStack({alarms,restoredCount,selected,setSelected,onMenu,onAck,onProcessRestored,now,filter,setFilter,paused,canOperate=true,canMenu=true}){
  const [sort,setSort]=useState('priority'),[asc,setAsc]=useState(true),[page,setPage]=useState(1),[size,setSize]=useState(10);
  const [processing,setProcessing]=useState(false);
  async function processRestored(){
    if(processing||!restoredCount)return;
    setProcessing(true);
    try{await onProcessRestored();}
    finally{setProcessing(false);}
  }
  const visible=alarms.filter(a=>filter==='shunted'?a.shunted:!a.shunted&&!a.monitoringSuspended&&(filter==='all'||filter==='acknowledged'&&a.ack_at||filter===a.priority));
  const sorted=visible.toSorted((a,b)=>{const av=sort==='priority'?(a.priority==='critical'?0:1):sort==='name'?a.deviceName:sort==='category'?a.issue:sort==='state'?(a.ack_at?1:0):sort==='duration'?(a.restored_at||now)-a.opened_at:a.opened_at,bv=sort==='priority'?(b.priority==='critical'?0:1):sort==='name'?b.deviceName:sort==='category'?b.issue:sort==='state'?(b.ack_at?1:0):sort==='duration'?(b.restored_at||now)-b.opened_at:b.opened_at;return (typeof av==='number'?av-bv:String(av).localeCompare(String(bv)))*(asc?1:-1)||a.opened_at-b.opened_at;});
  const changeSort=key=>{setSort(key);setAsc(sort===key?!asc:true);};
  const head=(text,key)=><th aria-sort={sort===key?(asc?'ascending':'descending'):'none'}><button onClick={()=>changeSort(key)}>{text}<Icon name="sort" size={13}/></button></th>;
  useEffect(()=>setPage(1),[filter,sort,asc]);useEffect(()=>{if((page-1)*size>=sorted.length)setPage(1);},[sorted.length,page,size]);
  const working=alarms.filter(a=>!a.shunted&&!a.monitoringSuspended),unack=working.filter(a=>!a.ack_at).length;
  return <section className="panel alarm-panel" aria-label="Alarm stack">
    <header className="panel-heading alarm-stack-heading">
      <div className="heading-inline"><h2>Alarm stack</h2><span className="muted">{working.length} alarms · {unack} unacknowledged</span></div>
      {canOperate?<div className="alarm-stack-actions">
        <button type="button" disabled={!restoredCount||processing} onClick={processRestored} title="Process restored alarms across all networks and filters">
          {processing?'Processing…':`Process all restored${restoredCount?` (${restoredCount})`:''}`}
        </button>
        <button type="button" className="primary" disabled={!selected.size||processing} onClick={onAck}>
          <Icon name="check"/>Acknowledge selected{selected.size?' ('+selected.size+')':''}
        </button>
      </div>:null}
    </header>
    <div className="alarm-summary">{[['critical','Critical','warning'],['warning','Warning','warning'],['acknowledged','Acknowledged','check'],['shunted','Shunted','shield']].map(([key,label,icon])=><button key={key} className={'counter '+key+(filter===key?' chosen':'')} aria-pressed={filter===key} onClick={()=>setFilter(filter===key?'all':key)}><Icon name={icon}/><span>{label}</span><b>{key==='shunted'?alarms.filter(a=>a.shunted).length:key==='acknowledged'?working.filter(a=>a.ack_at).length:working.filter(a=>a.priority===key).length}</b></button>)}</div>
    {paused?<div className="selection-notice">Updates paused while alarms are selected. Clear the selection to resume.</div>:null}
    {sorted.length?<div className="table-scroll alarm-scroll"><table><thead><tr><th className="check-cell"><input type="checkbox" disabled={!canOperate} aria-label="Select alarms on this page" checked={sorted.slice((page-1)*size,page*size).every(a=>selected.has(a.id))} onChange={e=>{const next=new Set(selected);sorted.slice((page-1)*size,page*size).forEach(a=>e.target.checked?next.add(a.id):next.delete(a.id));setSelected(next);}}/></th>{head('Priority','priority')}{head('Device / network','name')}{head('Issue','category')}{head('Raised','opened_at')}{head('Duration','duration')}{head('Acknowledgement','state')}<th><span className="sr-only">Actions</span></th></tr></thead><tbody>{sorted.slice((page-1)*size,page*size).map(a=><tr key={a.id} className={'alarm-row '+a.priority+(selected.has(a.id)?' selected':'')} onContextMenu={e=>{e.preventDefault();onMenu({type:'alarm',row:a,x:e.clientX,y:e.clientY});}}><td className="check-cell"><input type="checkbox" disabled={!canOperate} aria-label={'Select '+a.deviceName+' '+a.issue} checked={selected.has(a.id)} onChange={e=>{const next=new Set(selected);e.target.checked?next.add(a.id):next.delete(a.id);setSelected(next);}}/></td><td><Badge tone={a.priority} icon="warning">{titleCase(a.priority)}</Badge></td><td><strong>{a.deviceName}</strong><small className="row-subtitle">{a.networkLabel}</small></td><td title={a.description}>{a.issue}<AlarmReadings trigger={a.trigger} current={a.current}/>{a.restored_at?<span className="restored-label"> · Restored</span>:null}{a.humidityLatched?<small className="row-subtitle">Latched until processed</small>:null}</td><td title={date(a.opened_at,true)}>{date(a.opened_at)}</td><td>{duration((a.restored_at||now)-a.opened_at)}</td><td><Badge tone={a.shunted?'neutral':a.ack_at?'acknowledged':'unacknowledged'}>{a.shunted?'Shunted':a.ack_at?'Acknowledged':'Unacknowledged'}</Badge></td><td><button className="icon-button" disabled={!canMenu} aria-label={'Alarm actions for '+a.deviceName+' '+a.issue} onClick={e=>{const r=e.currentTarget.getBoundingClientRect();onMenu({type:'alarm',row:a,x:r.right,y:r.bottom});}}><Icon name="dots"/></button></td></tr>)}</tbody></table></div>:<Empty>{filter==='all'?'No alarms requiring attention.':`No ${filter} alarms.`}</Empty>}
    {sorted.length>10?<Pagination total={sorted.length} page={page} setPage={setPage} size={size} setSize={setSize}/>:null}
  </section>;
}
