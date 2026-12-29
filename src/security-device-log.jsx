import React,{useEffect,useMemo,useState} from 'react';
import {request} from './api.jsx';
import {Modal} from './ui.jsx';
import './security-device-log.css';

export default function SecurityDeviceLog({kiosk=false,requestApi=request,onClose}){
  const [data,setData]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    const route=kiosk?'kiosk/device-events':'security/device-events';
    let next;
    async function refresh(){
      try{
        const result=await requestApi(route,undefined,controller.signal);
        if(controller.signal.aborted)return;
        setData(result);
        setError('');
      }catch(error){
        if(controller.signal.aborted)return;
        setData(null);
        setError(error.message);
      }finally{
        if(!controller.signal.aborted)next=setTimeout(refresh,2000);
      }
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(next);};
  },[kiosk,requestApi]);

  const timezone=data?.timezone||'UTC';
  const format=useMemo(()=>new Intl.DateTimeFormat('en-GB',{
    timeZone:timezone,day:'numeric',month:'short',year:'numeric',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
  }),[timezone]);

  return <Modal title="Security device log" wide onClose={onClose}>
    {error?<p className="notice critical" role="alert">Device log unavailable. {error}</p>:!data?
      <p className="muted" role="status">Loading device events…</p>:<>
        <p className="small muted security-device-log-timezone">Updates automatically · {timezone}</p>
        {data.events.length?<div className="table-scroll security-device-log-table"><table aria-label="Security device events">
          <thead><tr><th scope="col">Device</th><th scope="col">Time</th><th scope="col">Status</th></tr></thead>
          <tbody>{data.events.map(event=><tr key={event.id}>
            <td><strong>{event.deviceName}</strong></td>
            <td><time dateTime={new Date(event.at).toISOString()}>{format.format(event.at)}</time></td>
            <td>{event.status}</td>
          </tr>)}</tbody>
        </table></div>:<p className="empty">No security device events yet.</p>}
      </>}
  </Modal>;
}
